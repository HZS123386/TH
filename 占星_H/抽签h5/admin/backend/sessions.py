"""One locally verified administrator. Session identifiers never leave this process in logs."""
from collections import deque
import hashlib
import hmac
from http.cookies import CookieError, SimpleCookie
import json
from pathlib import Path
import re
import secrets
from threading import BoundedSemaphore, Lock
import time

COOKIE = '__Host-fateastra-admin'
LIFETIME = 8 * 3600
WINDOW = 300


def cookie(token=''):
    return (f'{COOKIE}={token}; Path=/; HttpOnly; Secure; SameSite=Strict; '
            f'Max-Age={LIFETIME if token else 0}')


def key(header):
    jar = SimpleCookie()
    try:
        jar.load(header or '')
    except CookieError:
        return None
    if COOKIE in jar and re.fullmatch(r'[A-Za-z0-9_-]{43}', jar[COOKIE].value):
        return hashlib.sha256(jar[COOKIE].value.encode()).digest()


class Sessions:
    def __init__(self, username, verifier):
        match = re.fullmatch(r'scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{128})', verifier)
        if not username or not isinstance(username, str) or not match:
            raise ValueError('Invalid administrator configuration')
        self.username = username
        self.salt, self.digest = map(bytes.fromhex, match.groups())
        self.active = {}
        self.attempts = deque()
        self.mutex = Lock()
        self.verifying = BoundedSemaphore(1)

    @classmethod
    def load(cls, path=Path('/run/secrets/admin.json')):
        return cls(**json.loads(path.read_text('utf-8')))

    def login(self, ip, username, password, prior):
        now = time.monotonic()
        with self.mutex:
            while self.attempts and self.attempts[0][0] <= now - WINDOW:
                self.attempts.popleft()
            if len(self.attempts) >= 60 or sum(src == ip for _, src in self.attempts) >= 6:
                return 429, ''
            self.attempts.append((now, ip))
        if not self.verifying.acquire(timeout=1):
            return 429, ''
        try:
            digest = hashlib.scrypt(password.encode(), salt=self.salt, n=2**15, r=8, p=3,
                                    maxmem=64 * 1024 * 1024)
            if not (hmac.compare_digest(digest, self.digest) and
                    hmac.compare_digest(username.encode(), self.username.encode())):
                return 401, ''
        finally:
            self.verifying.release()
        token = secrets.token_urlsafe(32)
        with self.mutex:
            self.attempts = deque((t, src) for t, src in self.attempts if src != ip)
            self.active.pop(key(prior), None)
            self.active = {k: expiry for k, expiry in self.active.items() if expiry > now}
            if len(self.active) >= 64:
                del self.active[min(self.active, key=self.active.get)]
            self.active[hashlib.sha256(token.encode()).digest()] = now + LIFETIME
        return 200, token

    def authenticated(self, header):
        with self.mutex:
            return self.active.get(key(header), 0) > time.monotonic()

    def logout(self, header):
        with self.mutex:
            self.active.pop(key(header), None)
