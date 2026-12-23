"""Run only in an isolated, network-free candidate image before the release switch."""
import asyncio
from io import BytesIO
from types import SimpleNamespace
import zipfile

from fastapi import FastAPI
import httpx
from h5_admin.service import H5Admin, admin_router, admin_page_router


async def validate():
    # No account store, database credentials or external network in this test.
    app = FastAPI()
    auth = H5Admin(None, SimpleNamespace(admin_tarot_line_database_url='', admin_zx_host='fatehoro.top'), None)
    app.include_router(admin_router(auth))
    app.include_router(admin_page_router())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='https://fatehoro.top') as client:
        for asset in ['admin.js','admin.css','lots.js','lots.css']:
            response = await client.get('/admin/' + asset)
            assert response.status_code == 200 and len(response.content) > 1000
        for role in ('report_support','admin'):
            app.dependency_overrides[auth.session] = lambda: {'role': role}
            session = (await client.get('/api/admin/session')).json()
            assert session['zx_project'] and bool(session.get('lots_project')) == (role=='admin')
            for path in ('stats','export'):
                response = await client.get('/api/admin/lots/' + path)
                if role != 'admin':
                    assert response.status_code == 403
                    continue
                assert response.status_code == 200, (path,response.status_code)
                if path == 'stats':
                    data = response.json()
                    assert len(data['lots']) == 100 and len(data['periods']) == 30
                    print('Live 30d counts', {k:data['summary'][k] for k in ('views','visits','draws','payments','ready')})
                else:
                    assert zipfile.ZipFile(BytesIO(response.content)).testzip() is None
                    assert response.headers['content-disposition'].endswith('.xlsx"')
        assert (await client.get('/api/admin/lots/stats?unit=bad')).status_code == 422
        assert (await client.get('/api/admin/lots/stats',headers={'Host':'invalid.test'})).status_code == 403
        for view in ('overview','funnel','fortunes','orders','reports','line','sources'):
            r = await client.get('/api/admin/lots/stats?view=' + view)
            assert r.status_code == 200 and r.json()['view'] == view
            assert r.json()['sourceOptions'][:6] == ['Instagram（INS）','Facebook（FB）','LINE','TikTok','Google','YouTube']
        for source in ('Instagram（INS）', 'Facebook（FB）'):
            r = await client.get('/api/admin/lots/stats',params={'source':source,'unit':'week'})
            assert r.status_code == 200 and all(row['name']==source for row in r.json()['sources'])
            r = await client.get('/api/admin/lots/export',params={'source':source,'unit':'week'})
            assert r.status_code == 200
            with zipfile.ZipFile(BytesIO(r.content)) as z:
                assert source.encode() in z.read('xl/worksheets/sheet1.xml')
        for unit in ('day','week','month'):
            r = await client.get('/api/admin/lots/export?unit=' + unit)
            assert r.status_code == 200
            with zipfile.ZipFile(BytesIO(r.content)) as z:
                assert len([f for f in z.namelist() if f.startswith('xl/worksheets/sheet') and f.endswith('.xml')]) == 12
    print('Isolated FATE route, role, socket and spreadsheet checks passed',flush=True)


asyncio.run(validate())
