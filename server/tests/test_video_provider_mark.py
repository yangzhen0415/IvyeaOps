import asyncio,time
from types import SimpleNamespace
from contextlib import asynccontextmanager
from unittest.mock import patch
import httpx,pytest
from app.routers import video_studio as v

def test_submit_poll_and_private_media(tmp_path,monkeypatch):
 monkeypatch.setattr(v,'settings',SimpleNamespace(data_dir=tmp_path))
 monkeypatch.setattr(v,'config',lambda:('https://dashscope.aliyuncs.com/api/v1','mock-owner-key'))
 seen=[]
 class Media:
  def raise_for_status(self): pass
  async def aiter_bytes(self):yield b'\x00\x00\x00\x18ftypmp42mock-media'
 class Client:
  def __init__(self,*a,**kw):self.kw=kw
  async def __aenter__(self):return self
  async def __aexit__(self,*a):pass
  async def post(self,url,**kw):
   seen.append(kw['json']);assert kw['headers']['Authorization']=='Bearer mock-owner-key'
   return httpx.Response(200,json={'output':{'task_id':'mock-task'}},request=httpx.Request('POST',url))
  async def get(self,url,**kw):return httpx.Response(200,json={'output':{'task_status':'SUCCEEDED','video_url':'https://dashscope-result-bj.oss-accelerate.aliyuncs.com/test.mp4'}},request=httpx.Request('GET',url))
  @asynccontextmanager
  async def stream(self,method,url,**kw):
   assert not kw.get('headers') and self.kw.get('follow_redirects') is False
   yield Media()
 async def run():
  with patch.object(v.httpx,'AsyncClient',Client):
   ident=(await v.create(v.Create(prompt='product video test'),{'id':1}))['id']
   done=await v.poll(ident,{'id':1})
   assert done['status']=='SUCCEEDED' and done['result']==f'/api/video-studio/jobs/{ident}/content'
   assert 'owner' not in done and 'upstream' not in done
   assert (tmp_path/'video-studio'/'videos'/(ident+'.mp4')).read_bytes().endswith(b'mock-media')
   assert v.content(ident,{'id':1}).media_type=='video/mp4'
   with pytest.raises(Exception) as e:v.content(ident,{'id':2})
   assert e.value.status_code==404
   assert v.delete_job(ident,{'id':1})['ok']
   assert not (tmp_path/'video-studio'/'videos'/(ident+'.mp4')).exists()
 asyncio.run(run());assert seen[0]['model']=='wan2.6-t2v'

def test_stale_submitting_recovered(tmp_path,monkeypatch):
 monkeypatch.setattr(v,'settings',SimpleNamespace(data_dir=tmp_path))
 c=v.db()
 with c:c.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)',('stale','1','','text','SUBMITTING','',time.time()-190))
 assert v.listing({'id':1})[0]['status']=='FAILED'


@pytest.fixture
def wan(tmp_path, monkeypatch):
    monkeypatch.setattr(v, 'settings', SimpleNamespace(data_dir=tmp_path))
    monkeypatch.setattr(v, 'config', lambda: ('https://dashscope.aliyuncs.com/api/v1', 'mock-owner-key'))
    return {'id': 1}


@pytest.mark.parametrize('failure,expected', [
    ('rejected', 'AccessDenied'),
    ('timeout', '超时'),
    ('gateway', 'HTTP 502'),
    ('no_task', '任务号'),
])
def test_submit_failure_is_private_and_safe(wan, failure, expected):
    request_id = '0575a578-7035-48c5-aac4-6049b26533a1'
    async def post(client, url, **kwargs):
        if failure == 'timeout':
            raise httpx.ReadTimeout('mock-owner-key')
        if failure == 'gateway':
            return httpx.Response(502, text='<html>mock-owner-key</html>')
        if failure == 'no_task':
            return httpx.Response(200, json={'output': {}, 'message': 'mock-owner-key'})
        return httpx.Response(403, json={'code': 'AccessDenied', 'request_id': request_id,
                                        'message': 'mock-owner-key'})

    with patch.object(v.httpx.AsyncClient, 'post', autospec=True, side_effect=post) as send:
        with pytest.raises(v.HTTPException) as exc:
            asyncio.run(v.create(v.Create(prompt='product video'), wan))
        assert send.call_count == 1
    job, = v.listing(wan)
    assert job['status'] == 'FAILED' and job['error'] == exc.value.detail
    assert expected in job['error'] and 'mock-owner-key' not in str(job)
    assert (request_id in job['error']) == (failure == 'rejected')
    assert v.listing({'id': 2}) == []
    with pytest.raises(v.HTTPException) as denied:
        asyncio.run(v.poll(job['id'], {'id': 2}))
    assert denied.value.status_code == 404
    assert asyncio.run(v.poll(job['id'], wan))['error'] == job['error']
    v.delete_job(job['id'], wan)
    with v.db() as conn:
        assert conn.execute('SELECT count(*) FROM job_errors').fetchone()[0] == 0


def test_image_video_limit_and_async_failure(wan, tmp_path):
    image = 'b' * 32
    path = v.source_path('1', 'image', image)
    path.parent.mkdir(parents=True)
    path.write_bytes(b'mock-jpeg')
    with patch.object(v.httpx.AsyncClient, 'post', return_value=httpx.Response(
            200, json={'output': {'task_id': 'mock-task'}})) as send:
        with pytest.raises(v.HTTPException) as exc:
            asyncio.run(v.create(v.Create(prompt='a'*1741, image_id=image), wan))
        assert exc.value.status_code == 422 and not send.called and not v.listing(wan)
        ident = asyncio.run(v.create(v.Create(prompt='图'*1500, image_id=image), wan))['id']
        body = send.call_args.kwargs['json']
        assert body['model'] == 'wan2.6-i2v' and len(body['input']['prompt']) == 1500
        assert body['parameters']['resolution'] == '720P' and 'size' not in body['parameters']
    failed = httpx.Response(200, request=httpx.Request('GET', 'https://example.com'), json={
        'output': {'task_status': 'FAILED', 'code': 'DataInspectionFailed', 'message': 'mock-owner-key'}})
    with patch.object(v.httpx.AsyncClient, 'get', return_value=failed):
        job = asyncio.run(v.poll(ident, wan))
    assert 'DataInspectionFailed' in job['error'] and 'mock-owner-key' not in str(job)
    assert v.listing(wan)[0]['error'] == job['error']


@pytest.mark.parametrize('stage,status,body', [
    ('提交', 403, {'code': 'AccessDenied.Unpurchased'}),
    ('生成', 200, {'output': {'task_status': 'FAILED', 'code': 'AccessDenied.Unpurchased'}}),
])
def test_unpurchased_explains_service_activation(stage, status, body):
    body.update(request_id='0575a578-7035-48c5-aac4-6049b26533a1', message='private-key-must-not-leak')
    detail = v._video_error(httpx.Response(status), body, stage)
    assert 'AccessDenied.Unpurchased' in detail
    assert '尚未开通百炼服务' in detail and '实名认证' in detail
    assert '阿里云主账号' in detail and 'RAM' in detail and '北京模型控制台' in detail
    assert 'API Key 的视频模型权限' in detail
    assert '可用余额' not in detail and '鉴权未通过' not in detail
    assert 'private-key-must-not-leak' not in detail
    assert body['request_id'] in detail


def test_unpurchased_submission_saved_without_retry(wan):
    rejected = httpx.Response(403, json={
        'code': 'AccessDenied.Unpurchased', 'message': 'private-key-must-not-leak'})
    with patch.object(v.httpx.AsyncClient, 'post', return_value=rejected) as send:
        with pytest.raises(v.HTTPException) as exc:
            asyncio.run(v.create(v.Create(prompt='product video'), wan))
    assert send.call_count == 1
    job, = v.listing(wan)
    assert job['status'] == 'FAILED' and job['error'] == exc.value.detail
    assert '尚未开通百炼服务' in job['error']
    assert 'private-key-must-not-leak' not in str(job)
    assert v.listing({'id': 2}) == []
