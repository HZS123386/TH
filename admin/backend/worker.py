"""A private read-only statistics worker. No network port or H5 payment credentials."""
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
from socketserver import UnixStreamServer
from urllib.parse import parse_qsl, urlsplit
from statistics_lots import Selection, read_database
from workbook import workbook

SOCKET = Path('/run/fateastra/stats.sock')


def database():
    files = list(Path('/orders').glob('live-*.sqlite'))
    if len(files) != 1 or files[0].is_symlink():
        raise RuntimeError('Expected a single live site database')
    return files[0]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        uri = urlsplit(self.path)
        if uri.path not in ('/stats', '/export'):
            self.send_error(404)
            return
        try:
            pairs = parse_qsl(uri.query, max_num_fields=10)
            params = dict(pairs)
            if len(params) != len(pairs) or set(params) - {'view','unit','start','end','page','source','platform'}:
                raise ValueError('Invalid parameters')
            f = Selection.parse(params)
        except ValueError:
            self.send_error(422)
            return
        try:
            export = uri.path == '/export'
            data = read_database(database(), f, export)
            if export:
                body = workbook(data, f)
                mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            else:
                body = json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
                mime = 'application/json; charset=utf-8'
        except Exception as e:
            print('Statistics unavailable:', type(e).__name__, flush=True)
            self.send_error(503)
            return
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        if export:
            filename = f'FATE-lots-{f.view}-{f.unit}-{f.start}-{f.end}.xlsx'
            self.send_header('Content-Disposition', f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    database()
    if SOCKET.is_socket():
        SOCKET.unlink()
    os.umask(0o117)
    with UnixStreamServer(str(SOCKET), Handler) as app:
        app.serve_forever()
