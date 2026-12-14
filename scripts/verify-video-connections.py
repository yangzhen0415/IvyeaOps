"""Isolated ASGI video verification: mock provider only, never bills a model."""
import os,tempfile,asyncio,json
from pathlib import Path
root=Path(tempfile.mkdtemp(prefix='mark-video-isolation-'))
os.environ.update(IVYEA_OPS_ROOT=str(root),IVYEA_OPS_DATA_DIR=str(root/'data'),IVYEA_OPS_SECRET='video-isolation-test',IVYEA_OPS_ALLOWED_ORIGINS='http://testserver',IVYEA_OPS_SKIP_STARTUP_TASKS='1',IVYEA_OPS_LOG_FILE='0')
from fastapi.testclient import TestClient
from app.main import app
from app.core import security,hub_settings as hs
from app.core.config import settings
from app.services import users_service
from app.routers import video_studio as video
import httpx
from unittest.mock import patch
users_service.get_by_id=lambda uid: {'id':uid,'role':'user','status':'active','email':f'{uid}@example.test','permissions':[]} if uid in (101,202) else None
hs.save({'video_api_key':'admin-video-test'})
clients={uid:TestClient(app) for uid in ('admin',101,202)}
for uid,c in clients.items():c.cookies.set(settings.session_cookie_name,security.issue_session(uid,'admin' if uid=='admin' else 'user'))
a,b=clients[101],clients[202]
assert TestClient(app).get('/api/video-studio/config').status_code==401
assert not a.get('/api/video-studio/config').json()['ready']
for c,key in ((a,'video-key-a'),(b,'video-key-b')):
 r=c.patch('/api/connections',json={'settings':{'video_api_key':key,'video_base_url':'https://dashscope.aliyuncs.com/api/v1'}},headers={'origin':'http://testserver'});assert r.status_code==200,r.text
 assert key not in r.text and r.json()['configured']['video_api_key']
seen=[]
class FakeClient:
 def __init__(self,*a,**kw):pass
 async def __aenter__(self):return self
 async def __aexit__(self,*a):pass
 async def post(self,url,**kw):
  seen.append(kw['headers']['Authorization'])
  assert kw['json']['model']=='wan2.6-t2v'
  return httpx.Response(200,json={'output':{'task_id':'isolated-upstream'}},request=httpx.Request('POST',url))
 async def get(self,url,**kw):
  seen.append(kw['headers']['Authorization'])
  return httpx.Response(200,json={'output':{'task_status':'RUNNING'}},request=httpx.Request('GET',url))
with patch.object(video.httpx,'AsyncClient',FakeClient):
 for c in (a,b):
  r=c.post('/api/video-studio/jobs',json={'prompt':'A product video for test','duration':5},headers={'origin':'http://testserver'});assert r.status_code==200,r.text
  ident=r.json()['id'];assert c.get('/api/video-studio/jobs/'+ident).json()['status']=='RUNNING'
  other=b if c is a else a
  assert other.get('/api/video-studio/jobs/'+ident).status_code==404
  assert other.get('/api/video-studio/jobs/'+ident+'/content').status_code==404
assert seen==['Bearer video-key-a','Bearer video-key-a','Bearer video-key-b','Bearer video-key-b'],seen
assert len(a.get('/api/video-studio/jobs').json())==1 and len(b.get('/api/video-studio/jobs').json())==1
assert 'admin-video-test' not in json.dumps(seen)
print('PASS: video ASGI routes protected, separate user keys on submit/poll, no administrator fallback, masked settings, owner-only history/content; mocked provider, no billed calls')