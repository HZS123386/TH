"""A private read-only statistics worker. No network port or H5 payment credentials."""
from http.server import BaseHTTPRequestHandler
import json
import os
import re
from pathlib import Path
from socketserver import ThreadingMixIn
from threading import BoundedSemaphore
from urllib.parse import parse_qsl, urlsplit
from statistics_lots import LOTS, Selection, display, query, snapshot
from workbook import workbook
from sessions import Sessions, cookie

SOCKET = Path('/run/fateastra/admin.sock')
HOST = 'fateastra.top'
BASE = '/api/admin/'
READS = BoundedSemaphore(2)
EXPORTS = BoundedSemaphore(1)


def database():
    files = list(Path('/orders').glob('live-*.sqlite'))
    if len(files) != 1 or files[0].is_symlink():
        raise RuntimeError('Expected a single live site database')
    return files[0]


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'private, no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        super().end_headers()

    def reply(self, status, result=None, session=None):
        body = json.dumps(result or {'ok': False}).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        if session is not None:
            self.send_header('Set-Cookie', cookie(session))
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        origin = self.headers.get('Origin')
        return (self.headers.get('Host') == HOST and
                (origin == 'https://' + HOST or (origin is None and self.command == 'GET')) and
                self.headers.get('Sec-Fetch-Site', 'same-origin') in ('same-origin', 'none'))

    def do_POST(self):
        if not self.allowed():
            return self.reply(403)
        if self.path not in (BASE+'login', BASE+'logout', BASE+'lots/claim'):
            return self.reply(404)
        if self.headers.get_content_type() != 'application/json' or 'Transfer-Encoding' in self.headers:
            return self.reply(415)
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 4096:
                return self.reply(413)
            data = json.loads(self.rfile.read(size).decode('utf8'))
            if not isinstance(data, dict):
                return self.reply(400)
        except (ValueError, RecursionError):
            return self.reply(400)
        auth = self.server.sessions
        prior = self.headers.get('Cookie')
        if self.path == BASE+'lots/claim':
            if not auth.authenticated(prior):
                return self.reply(401)
            return self.lookup_claim(data.get('code'))
        if self.path == BASE+'logout':
            auth.logout(prior)
            return self.reply(200, {'ok': True}, '')
        user, password = data.get('username'), data.get('password')
        if not all(isinstance(s, str) and 0 < len(s) <= 512 for s in (user,password)):
            return self.reply(400)
        try:
            status, token = auth.login(self.headers.get('X-Real-IP',''), user, password, prior)
        except UnicodeError:
            return self.reply(400)
        if status != 200:
            return self.reply(status)
        return self.reply(200, {'username': auth.username}, token)

    def lookup_claim(self, code):
        # Only authenticated administrators can verify a code. This never grants report access.
        if not isinstance(code, str) or not re.fullmatch(r'[Cc][0-9]{8}', code.strip()):
            return self.reply(422)
        if not READS.acquire(timeout=3):
            return self.reply(429)
        try:
            with snapshot(database()) as db:
                row = db.execute("""SELECT o.id,o.number,o.paid_at,o.amount
                    FROM line_claim_codes c JOIN orders o ON o.id=c.order_id
                    WHERE c.code=? AND o.status='paid' AND o.paid_at IS NOT NULL""",
                    (code.strip().upper(),)).fetchone()
        except Exception as error:
            print('Gift lookup unavailable:', type(error).__name__, flush=True)
            return self.reply(503)
        finally:
            READS.release()
        if not row:
            return self.reply(404)
        order_id, number, paid_at, amount = row
        return self.reply(200, {'order': order_id[:12], 'number': number, 'title': LOTS[number][0],
                                'paidAt': display(paid_at), 'amount': amount / 100})

    def do_GET(self):
        if not self.allowed():
            return self.reply(403)
        auth = self.server.sessions
        uri = urlsplit(self.path)
        if uri.path not in (BASE+'session', BASE+'lots/stats', BASE+'lots/export'):
            return self.reply(404)
        if not auth.authenticated(self.headers.get('Cookie')):
            return self.reply(401)
        if uri.path == BASE+'session':
            return self.reply(200, {'username': auth.username})
        try:
            pairs = parse_qsl(uri.query, max_num_fields=10)
            params = dict(pairs)
            if len(params) != len(pairs) or set(params) - {'view','unit','start','end','page','source','platform','system'}:
                raise ValueError('Invalid parameters')
            f = Selection.parse(params)
        except ValueError:
            return self.reply(422)
        export = uri.path == BASE+'lots/export'
        slot = EXPORTS if export else READS
        if not slot.acquire(timeout=3):
            return self.reply(429)
        try:
            # Keep the read transaction open while writing the lazy detail rows.
            with snapshot(database()) as db:
                data = query(db, f, export, stream=export)
                if export:
                    body = workbook(data, f)
                    mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                else:
                    body = json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
                    mime = 'application/json; charset=utf-8'
        except Exception as e:
            print('Statistics unavailable:', type(e).__name__, flush=True)
            return self.reply(503)
        finally:
            slot.release()
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        if export:
            print(json.dumps({'event':'admin_export','view':f.view,'unit':f.unit,'start':str(f.start),
                              'end':str(f.end),'rows':data['count'],'time':data['generated']}), flush=True)
            self.send_header('X-Detail-Count', str(data['count']))
            filename = f'FATE-lots-{f.view}-{f.unit}-{f.start}-{f.end}.xlsx'
            self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    from socketserver import UnixStreamServer

    class StatisticsServer(ThreadingMixIn, UnixStreamServer):
        daemon_threads = True

    auth = Sessions.load()
    database()
    if SOCKET.is_socket():
        SOCKET.unlink()
    os.umask(0o117)
    with StatisticsServer(str(SOCKET), Handler) as app:
        app.sessions = auth
        app.serve_forever()
