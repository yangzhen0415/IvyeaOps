import os, tempfile, asyncio, json
from pathlib import Path
root=Path(tempfile.mkdtemp(prefix='mark-connections-isolation-'))
os.environ.update(IVYEA_OPS_ROOT=str(root), IVYEA_OPS_DATA_DIR=str(root/'data'), IVYEA_OPS_SECRET='isolated-acceptance-only', IVYEA_OPS_ALLOWED_ORIGINS='http://testserver', DEEPSEEK_API_KEY='platform-env-test', SORFTIME_KEY='platform-sorftime-env-test')
(root/'data').mkdir()
from fastapi.testclient import TestClient
from fastapi import Depends
from app.main import app
from app.core import security, hub_settings as hs
from app.core.config import settings
from app.services import users_service
from app.services import ai_synthesis_service as ai, sorftime_service as sorf
users_service.get_by_id=lambda uid: {'id':uid,'role':'user','status':'active','email':f'isolated{uid}@example.test','permissions':[]} if uid in (101,202) else None
hs.save({'assistant_provider':'openai','assistant_model':'admin-test-model','assistant_api_key':'admin-test-secret','sorftime_key':'admin-sorftime-secret'})
@app.get('/_isolation_probe',dependencies=[Depends(security.require_user)])
async def probe():
    async def nested():
        await asyncio.sleep(.001)
        return ai.assistant_text_cfg().get('api_key','')
    try: sorftime_url=sorf._url()
    except RuntimeError: sorftime_url='missing'
    return {'assistant':await asyncio.create_task(nested()),'image':hs.get('image_api_key'),'deepseek':ai._deepseek_key(),'sorftime':sorftime_url,'chain':ai._text_provider_chain()}
clients={i:TestClient(app) for i in ('admin',101,202)}
for uid,c in clients.items(): c.cookies.set(settings.session_cookie_name,security.issue_session(uid,'admin' if uid=='admin' else 'user'))
a,b,admin=clients[101],clients[202],clients['admin']
def update(c,settings_,clear=None):
    r=c.patch('/api/connections',json={'settings':settings_,'clear':clear or []},headers={'origin':'http://testserver'});assert r.status_code==200,r.text;return r
assert TestClient(app).get('/api/connections').status_code==401
assert a.get('/api/settings').status_code==403
for c in (a,b):
    v=c.get('/api/connections');assert v.status_code==200,v.text;assert not any(v.json()['configured'].values()),v.text
    p=c.get('/_isolation_probe').json();assert not p['assistant'] and not p['deepseek'] and p['sorftime']=='missing',p
update(a,{'assistant_provider':'openai','assistant_model':'model-a','assistant_api_key':'secret-a','image_api_key':'image-a','sorftime_key':'sorftime-a'})
update(b,{'assistant_provider':'openai','assistant_model':'model-b','assistant_api_key':'secret-b','image_api_key':'image-b','sorftime_key':'sorftime-b'})
for uid in (101,202,101,202):
    c=clients[uid];suffix='a' if uid==101 else 'b';p=c.get('/_isolation_probe').json()
    assert p['assistant']=='secret-'+suffix and p['image']=='image-'+suffix and p['sorftime'].endswith('key=sorftime-'+suffix),p
    assert not p['deepseek'] and all(v in ('assistant','deepseek') for v in p['chain'])
    view=c.get('/api/connections');assert 'secret-' not in view.text and 'sorftime-'+suffix not in view.text
update(a,{'assistant_api_key':''});assert a.get('/_isolation_probe').json()['assistant']=='secret-a'
update(a,{},['assistant_api_key']);assert not a.get('/_isolation_probe').json()['assistant']
assert b.get('/_isolation_probe').json()['assistant']=='secret-b'
assert admin.get('/_isolation_probe').json()['assistant']=='admin-test-secret'
for malicious in ({'password_hash':'x'},{'owner_id':'202'},{'assistant_base_url':'http://127.0.0.1'},{'assistant_base_url':'https://localhost'},{'assistant_base_url':'https://api.openai.com:8443'},{'assistant_base_url':'https://api.openai.com/v1?key=bad'}):
    assert a.patch('/api/connections',json={'settings':malicious},headers={'origin':'http://testserver'}).status_code==422
assert security.current_user.get() is None
assert (root/'data/users/101/connections.json').stat().st_mode & 0o777 == 0o600
print('PASS: signed-cookie ASGI auth; A/B storage and async runtime isolation; no admin/env fallback; masked responses; clear/keep; forbidden owner/config/URL changes; context reset; private file permissions')
# Mock only upstream network; exercise real HTTP route and current-user key resolution.
import httpx
from app.routers import personal_connections as connections
OriginalClient=httpx.AsyncClient
seen=[]
def handler(req):
    seen.append((req.headers.get('authorization'),str(req.url)))
    if req.url.path.endswith('/models'):return httpx.Response(200,json={'data':[]})
    payload=json.loads(req.content)
    if payload['method']=='initialize':return httpx.Response(200,json={'jsonrpc':'2.0','id':1,'result':{'protocolVersion':'2024-11-05','capabilities':{}}})
    if payload['method']=='notifications/initialized':return httpx.Response(202)
    return httpx.Response(200,json={'jsonrpc':'2.0','id':2,'result':{'tools':[]}})
connections.httpx.AsyncClient=lambda **kw:OriginalClient(**{**kw,"transport":httpx.MockTransport(handler)})
update(a,{'assistant_api_key':'secret-a'})
for c,suffix in ((a,'a'),(b,'b')):
    for kind in ('text','sorftime'):
        rr=c.post('/api/connections/test/'+kind,headers={'origin':'http://testserver'});assert rr.status_code==200,rr.text
assert seen[0][0]=='Bearer secret-a' and 'key=sorftime-a' in seen[1][1]
assert any(v[0]=='Bearer secret-b' for v in seen) and any('key=sorftime-b' in v[1] for v in seen)
print('PASS: personal text probes and MCP initialize/notification/tools-list use account credentials (mock upstream; no billed requests)')

for url in ("/api/platform-connections", "/api/automation/overview", "/api/store/inventory", "/api/inbox"):
    assert a.get(url).status_code == 403, url
raw=(root/"data/users/202/connections.json").read_text()
assert "secret-b" not in raw and "sorftime-b" not in raw and "enc:v1:" in raw
print("PASS: new platform APIs denied to regular users; personal credentials encrypted at rest")

from unittest.mock import patch
from app.core import public_api
with patch.object(public_api.socket, "getaddrinfo", return_value=[(2,1,6,"",("8.8.8.8",443))]):
    update(a, {"image_base_url":"https://brand-new-provider.example/custom/v1"})
    update(b, {"image_base_url":"https://app.yylx.io"})
assert a.get("/api/connections").json()["settings"]["image_base_url"] == "https://brand-new-provider.example/custom/v1"
assert b.get("/api/connections").json()["settings"]["image_base_url"] == "https://app.yylx.io/v1"
assert a.get("/api/connections").json()["settings"]["image_base_url"] != b.get("/api/connections").json()["settings"]["image_base_url"]
print("PASS: regular accounts save new public providers without allowlist; YYLX prefix normalized; account configuration remains isolated")
