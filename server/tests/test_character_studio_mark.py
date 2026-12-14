import asyncio,io,time
from types import SimpleNamespace
from urllib.parse import urlsplit,parse_qs
from unittest.mock import patch,AsyncMock
import httpx,pytest
from PIL import Image
from fastapi import HTTPException,UploadFile
from app.routers import video_studio as v,video_tools as vt

@pytest.fixture
def store(tmp_path,monkeypatch):
 monkeypatch.setattr(v,'settings',SimpleNamespace(data_dir=tmp_path,secret_key='signed-source-test-only'))
 monkeypatch.setattr(v,'config',lambda:('https://dashscope.aliyuncs.com/api/v1','mock-key'))
 return tmp_path

def files(store,owner='101'):
 image='a'*32;audio='b'*32;motion='c'*32
 for kind,ident in [('image',image),('audio',audio),('motion',motion)]:
  path=v.source_path(owner,kind,ident);path.parent.mkdir(parents=True,exist_ok=True)
  if kind=='image':Image.new('RGB',(512,512)).save(path,format='JPEG')
  else:path.write_bytes(b'RIFFmockdata')
 return image,audio,motion

def test_signed_source_bound_and_expiring(store):
 image,audio,_=files(store);url=v.signed_source('101','audio',audio);q=parse_qs(urlsplit(url).query);expires=int(q['expires'][0]);signature=q['signature'][0]
 assert v.source('101','audio',audio,expires,signature).media_type=='audio/wav'
 for owner,kind,ident,exp,sig in [('202','audio',audio,expires,signature),('101','motion',audio,expires,signature),('101','audio',audio,expires-86401,signature),('101','audio',audio,expires,'é')]:
  with pytest.raises(HTTPException) as e:v.source(owner,kind,ident,exp,sig)
  assert e.value.status_code==403
 with pytest.raises(HTTPException):v.signed_source('202','image',image)

def test_modes_call_correct_payload_and_hold_sources(store):
 image,audio,motion=files(store);seen=[]
 class Client:
  def __init__(self,*a,**kw):pass
  async def __aenter__(self):return self
  async def __aexit__(self,*a):pass
  async def post(self,url,**kw):
   seen.append((url,kw['json']));assert kw['headers']['X-DashScope-Async']=='enable'
   return httpx.Response(200,json={'output':{'task_id':'mock-task'}},request=httpx.Request('POST',url))
 async def run():
  with patch.object(v.httpx,'AsyncClient',Client):
   for mode in ('avatar','motion'):
    await v.create(v.Create(prompt='character workflow',mode=mode,image_id=image,audio_id=audio,motion_id=motion),{'id':101})
  assert {r['mode'] for r in v.listing({'id':101})}=={'avatar','motion'}
  with pytest.raises(HTTPException) as e:v.delete_image(image,{'id':101})
  assert e.value.status_code==409
  with pytest.raises(HTTPException) as e:v.delete_source('audio',audio,{'id':101})
  assert e.value.status_code==409
 asyncio.run(run())
 assert all(url.endswith('/services/aigc/image2video/video-synthesis') for url,_ in seen)
 assert seen[0][1]['model']=='wan2.2-s2v' and 'audio_url' in seen[0][1]['input']
 assert seen[1][1]['model']=='wan2.2-animate-move' and 'video_url' in seen[1][1]['input']
 assert all('mock-key' not in str(payload['input']) for _,payload in seen)

def test_audio_duration_enforced_before_cloud(store):
 import json
 async def run():
  with patch.object(vt,'execute',AsyncMock(return_value=json.dumps({'format':{'duration':'20'},'streams':[{'codec_type':'audio'}]}).encode())):
   with pytest.raises(HTTPException) as e:await v.upload_audio(UploadFile(filename='x.wav',file=io.BytesIO(b'RIFFtest')),{'id':101})
   assert e.value.status_code==400
 asyncio.run(run())
 assert not list((store/'video-studio'/'sources'/'101'/'audio').iterdir())