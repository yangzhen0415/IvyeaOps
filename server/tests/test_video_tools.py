"""Run with the normal backend test environment; no real APIs."""
import asyncio
from pathlib import Path
from unittest.mock import AsyncMock,patch
import pytest
from fastapi import HTTPException,UploadFile
from io import BytesIO
from app.routers import video_tools as vt
@pytest.fixture
def store(tmp_path,monkeypatch):
    monkeypatch.setattr(vt,'root',lambda:tmp_path)
    return tmp_path

def test_owner_gate(store):
    with vt.db() as c:c.execute('INSERT INTO jobs VALUES(?,?,?,?,?)',('abc','1','completed','',1))
    assert vt.owned('abc',{'id':1})['status']=='completed'
    with pytest.raises(HTTPException) as e:vt.download('abc',{'id':2})
    assert e.value.status_code==404

def test_ready_without_ffmpeg():
    with patch.object(vt.shutil,'which',return_value=None):assert vt.config({'id':1})['ready'] is False

def test_bad_parameters(store):
    async def check():
        with patch.object(vt.shutil,'which',return_value='/usr/bin/ffmpeg'):
            with pytest.raises(HTTPException) as e:await vt.create(UploadFile(filename='x.mp4',file=BytesIO(b'x')),start=-1,length=5,shape='landscape',mute=False,user={'id':1})
            assert e.value.status_code==422
    asyncio.run(check())

def test_worker_uses_local_protocol_and_mute(store):
    import json
    folder=store/'abc';folder.mkdir();(folder/'input').write_bytes(b'x')
    with vt.db() as c:c.execute('INSERT INTO jobs VALUES(?,?,?,?,?)',('abc','1','queued','',1))
    probe=json.dumps({'format':{'duration':'10'},'streams':[{'codec_type':'video','width':1280,'height':720}]}).encode()
    mock=AsyncMock(side_effect=[probe,b''])
    with patch.object(vt,'execute',mock),patch.object(vt.shutil,'which',side_effect=lambda s:'/usr/bin/'+s):asyncio.run(vt.worker('abc',0,5,'portrait',True))
    args=mock.call_args_list[1].args[0]
    assert '-an' in args and 'file,pipe' in args and '404:720' in args[args.index('-vf')+1]
    assert vt.owned('abc',{'id':1})['status']=='completed'
    assert not (folder/'input').exists()

def test_reject_long_media(store):
    import json
    folder=store/'abc';folder.mkdir();(folder/'input').write_bytes(b'x')
    with vt.db() as c:c.execute('INSERT INTO jobs VALUES(?,?,?,?,?)',('abc','1','queued','',1))
    probe=json.dumps({'format':{'duration':'181'},'streams':[{'codec_type':'video','width':1280,'height':720}]}).encode()
    mock=AsyncMock(return_value=probe)
    with patch.object(vt,'execute',mock),patch.object(vt.shutil,'which',return_value='/usr/bin/ffprobe'):asyncio.run(vt.worker('abc',0,5,'portrait',False))
    assert mock.call_count==1 and vt.owned('abc',{'id':1})['status']=='failed'

def test_delete_owner_and_running(store):
    with vt.db() as c:
        c.execute('INSERT INTO jobs VALUES(?,?,?,?,?)',('done','1','completed','',1))
        c.execute('INSERT INTO jobs VALUES(?,?,?,?,?)',('busy','1','processing','',1))
    (store/'done').mkdir();(store/'done'/'output.mp4').write_bytes(b'x')
    with pytest.raises(HTTPException) as e:vt.delete('done',{'id':2})
    assert e.value.status_code==404
    with pytest.raises(HTTPException) as e:vt.delete('busy',{'id':1})
    assert e.value.status_code==409
    assert vt.delete('done',{'id':1})['ok'] and not (store/'done').exists()

def test_malformed_uploaded_playlist(store):
    async def check():
        with patch.object(vt.shutil,'which',return_value='/usr/bin/ffmpeg'):
            f=UploadFile(filename='video.mp4',file=BytesIO(b'#EXTM3U\nfile:///etc/passwd'))
            with pytest.raises(HTTPException) as e:await vt.create(f,start=0,length=5,shape='landscape',mute=False,user={'id':1})
            assert e.value.status_code==422
    asyncio.run(check())
