"""Authenticated FATE workspace routes for the isolated Fateastra statistics reader."""
import os
import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response

SOCKET = Path('/run/fateastra/stats.sock')


def allowed(request: Request, current):
    host = os.environ.get('ADMIN_LOTS_HOST', '')
    return bool(host and request.url.hostname == host and current.get('role') == 'admin')


def routes(auth):
    router = APIRouter(prefix='/lots')

    @router.get('/stats')
    @router.get('/export')
    def report(request: Request, current=Depends(auth.session)):
        if not allowed(request, current):
            raise HTTPException(403, 'admin_permission_denied')
        auth.same_origin(request)
        export = request.url.path.endswith('/export')
        target = 'http://fateastra/' + ('export' if export else 'stats')
        try:
            with httpx.Client(transport=httpx.HTTPTransport(uds=str(SOCKET)), trust_env=False, timeout=45) as client:
                result = client.get(target, params=request.query_params.multi_items())
        except httpx.HTTPError:
            raise HTTPException(503, 'lot_stats_unavailable') from None
        if result.status_code != 200:
            if result.status_code == 429:
                raise HTTPException(429, 'lot_stats_busy')
            if result.status_code == 422:
                raise HTTPException(422, 'lot_range_invalid')
            raise HTTPException(503, 'lot_stats_unavailable')
        headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'}
        if export:
            headers['Content-Disposition'] = result.headers['Content-Disposition']
            print(json.dumps(dict(event='lot_export', actor=current.get('username'),
                time=datetime.now(timezone.utc).isoformat(), rows=result.headers.get('X-Detail-Count'),
                filters={k:request.query_params[k] for k in ('view','unit','start','end','source','platform','system')
                         if k in request.query_params}),ensure_ascii=False),flush=True)
        return Response(result.content, media_type=result.headers['Content-Type'], headers=headers)
    return router
