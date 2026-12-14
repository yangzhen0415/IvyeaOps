import asyncio, io, time
from types import SimpleNamespace
import pytest
from fastapi import HTTPException, UploadFile
from PIL import Image
from app.routers import video_studio as v
@pytest.fixture
def store(tmp_path,monkeypatch):
    monkeypatch.setattr(v,'settings',SimpleNamespace(data_dir=tmp_path))
    monkeypatch.setattr(v,'config',lambda:('https://dashscope.aliyuncs.com/api/v1','test-key'))
    return tmp_path
def test_owner_content_and_history(store):
    c=v.db()
    with c:c.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)',('a','1','up','test','SUCCEEDED','',time.time()))
    folder=store/'video-studio'/'videos';folder.mkdir();(folder/'a.mp4').write_bytes(b'video')
    assert len(v.listing({'id':1}))==1
    assert v.listing({'id':2})==[]
    assert v.content('a',{'id':1}).media_type=='video/mp4'
    with pytest.raises(HTTPException) as e:v.content('a',{'id':2})
    assert e.value.status_code==404
def test_image_validation_and_isolation(store):
    with pytest.raises(HTTPException):asyncio.run(v.upload_image(UploadFile(filename='bad.png',file=io.BytesIO(b'not an image')),{'id':1}))
    image=io.BytesIO();Image.new('RGB',(512,512)).save(image,format='PNG');image.seek(0)
    result=asyncio.run(v.upload_image(UploadFile(filename='good.png',file=image),{'id':1}))
    assert (store/'video-studio'/'images'/'1'/(result['id']+'.jpg')).exists()
    with pytest.raises(HTTPException) as e:asyncio.run(v.create(v.Create(prompt='product video',image_id=result['id']),{'id':2}))
    assert e.value.status_code==404
def test_cap_no_upstream(store):
    c=v.db()
    with c:
        for n in range(2):c.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)',(str(n),'1','up','test','RUNNING','',time.time()))
    with pytest.raises(HTTPException) as e:asyncio.run(v.create(v.Create(prompt='product video'),{'id':1}))
    assert e.value.status_code==429
def test_invalid_image_path(store):
    with pytest.raises(HTTPException) as e:asyncio.run(v.create(v.Create(prompt='product video',image_id='../secret'),{'id':1}))
    assert e.value.status_code==400
