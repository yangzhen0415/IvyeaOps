"""Owner-scoped Wan video jobs. No credentials are stored with jobs."""
import json, sqlite3, time, uuid, base64, io, shutil, hmac, hashlib, os, re
from typing import Literal
from PIL import Image
from fastapi import File, UploadFile
from fastapi.responses import FileResponse
from urllib.parse import urlsplit
import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from app.core.config import settings
from app.core.security import require_user_info, connection_owner
from app.core.video_config import video_config as config
router=APIRouter()

WAN_PROMPT_LIMIT = 1500


def _video_error(response: httpx.Response, data: dict, stage: str) -> str:
    """Keep the provider code and request UUID, never raw messages or headers."""
    output = data.get('output') if isinstance(data.get('output'), dict) else {}
    code = str(output.get('code') or data.get('code') or '')
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_.]{0,63}', code):
        code = ''
    request_id = str(data.get('request_id') or response.headers.get('x-request-id', ''))
    if not re.fullmatch(r'[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}', request_id):
        request_id = ''
    status = response.status_code
    name = code.lower().replace('_', '')
    if 'inspection' in name or 'inappropriate' in name:
        reason = '内容审核未通过，请检查提示词和素材'
    elif 'arrear' in name or 'balance' in name or status == 402:
        reason = '请在百炼核对付费状态和可用余额'
    elif 'freequota' in name:
        reason = '请检查该模型的免费额度和仅免费额度设置'
    elif 'throttl' in name or 'ratelimit' in name or status == 429:
        reason = '请求受到限流，请检查模型并发及调用配额'
    elif 'invalidapikey' in name or status == 401:
        reason = '鉴权未通过，请核对视频 Key 和北京业务空间是否匹配'
    elif 'modelnotfound' in name or status == 404:
        reason = '找不到模型或接口，请核对业务空间和模型'
    elif name == 'accessdenied.unpurchased':
        reason = ('当前阿里云账号尚未开通百炼服务或不具备该模型的使用资格。'
                  '请由阿里云主账号或具备开通权限的 RAM 账号登录百炼北京模型控制台，'
                  '完成实名认证并开通服务，再核对当前业务空间和 API Key 的视频模型权限')
    elif 'accessdenied' in name or 'forbidden' in name or status == 403:
        reason = '访问被拒绝，请核对当前业务空间的视频模型权限'
    elif 'invalidparameter' in name or status in (400, 413, 422):
        reason = '请求参数未通过校验，请检查素材、描述和视频规格'
    elif status >= 500:
        reason = '百炼服务暂时异常，请先核对云端任务状态'
    elif stage == '提交' and not code:
        reason = '响应中缺少任务号，请先核对云端任务状态'
    else:
        reason = '请在百炼模型日志中查看详情'
    ref = f'HTTP {status}' + (f' · {code}' if code else '')
    if request_id:
        ref += f' · 请求 ID {request_id}'
    return f'百炼{stage}失败（{ref}）。{reason}。'


def _fail_job(c, ident: str, detail: str):
    with c:
        if c.execute("UPDATE jobs SET status='FAILED',result='' WHERE id=?", (ident,)).rowcount:
            c.execute('INSERT OR REPLACE INTO job_errors(job_id,detail) VALUES(?,?)', (ident, detail))


def db():
    root=settings.data_dir/'video-studio'; root.mkdir(exist_ok=True,parents=True)
    c=sqlite3.connect(root/'jobs.sqlite3',timeout=15); c.row_factory=sqlite3.Row
    c.execute('CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, owner TEXT, upstream TEXT, prompt TEXT, status TEXT, result TEXT, created REAL)')
    c.execute('CREATE TABLE IF NOT EXISTS job_modes(job_id TEXT PRIMARY KEY,mode TEXT)')
    c.execute('CREATE TABLE IF NOT EXISTS job_sources(job_id TEXT PRIMARY KEY,image_id TEXT,audio_id TEXT,motion_id TEXT)')
    c.execute('CREATE TABLE IF NOT EXISTS job_errors(job_id TEXT PRIMARY KEY,detail TEXT NOT NULL)')
    c.execute("UPDATE jobs SET status='UNKNOWN' WHERE status IN ('PENDING','RUNNING') AND created<?",(time.time()-86400,))
    c.execute("UPDATE jobs SET status='FAILED' WHERE status='SUBMITTING' AND created<?",(time.time()-180,));c.commit()
    return c
@router.get('/config')
def status(user=Depends(connection_owner)):
    base,key=config(); return {'ready':bool(key),'provider':'阿里云通义万相','model':'wan2.6-t2v','image_model':'wan2.6-i2v'}
class Create(BaseModel):
    prompt:str=Field(min_length=4,max_length=2000)
    size:str='1280*720'
    duration:int=5
    image_id:str=""
    mode:Literal["video","avatar","motion"]="video"
    audio_id:str=""
    motion_id:str=""
@router.post('/jobs')
async def create(body:Create,user=Depends(connection_owner)):
    if body.mode == 'video':
        body.prompt = body.prompt.strip()
        if not 4 <= len(body.prompt) <= WAN_PROMPT_LIMIT:
            raise HTTPException(422, f'万相 2.6 视频描述需为 4 至 {WAN_PROMPT_LIMIT} 个字符，请修改后提交。')
    if body.size not in ('1280*720','720*1280') or body.duration not in (5,10,15): raise HTTPException(400,'视频参数无效')
    base,key=config()
    if not key: raise HTTPException(400,'请先在我的连接配置通义万相视频 Key')
    c=db(); owner=str(user['id'])
    existing=c.execute('SELECT id FROM jobs WHERE owner=?',(owner,)).fetchall()
    video_folder=settings.data_dir/'video-studio'/'videos'
    stored=sum((video_folder/(r['id']+'.mp4')).stat().st_size for r in existing if (video_folder/(r['id']+'.mp4')).is_file())
    if len(existing)>=20: c.close(); raise HTTPException(413,'最多保留20个视频任务，请先删除已结束任务')
    if stored>300*1024*1024: c.close(); raise HTTPException(413,'视频空间不足，请先删除旧视频（为两个进行中任务预留空间）')
    if shutil.disk_usage(settings.data_dir).free<1024*1024*1024: c.close(); raise HTTPException(503,'服务器存储空间不足，请联系管理员')
    payload={'model':'wan2.6-t2v','input':{'prompt':body.prompt},'parameters':{'size':body.size,'duration':body.duration,'prompt_extend':True}}
    if body.image_id:
        if len(body.image_id)!=32 or any(x not in '0123456789abcdef' for x in body.image_id): raise HTTPException(400,'参考图无效')
        path=settings.data_dir/'video-studio'/'images'/owner/(body.image_id+'.jpg')
        if not path.is_file(): raise HTTPException(404,'参考图不存在')
        payload['model']='wan2.6-i2v';payload['input']['img_url']='data:image/jpeg;base64,'+base64.b64encode(path.read_bytes()).decode()
        payload['parameters'].pop('size');payload['parameters']['resolution']='720P'

    endpoint='/services/aigc/video-generation/video-synthesis'
    if body.mode in ('avatar','motion'):
        if not body.image_id: raise HTTPException(400,'请上传人物图片')
        image_url=signed_source(owner,'image',body.image_id)
        endpoint='/services/aigc/image2video/video-synthesis'
        with Image.open(path) as portrait:
            if body.mode=='avatar' and min(portrait.size)<400: raise HTTPException(400,'数字人人物图宽高至少400像素')
            if body.mode=='motion' and not 1/3<=portrait.width/portrait.height<=3: raise HTTPException(400,'动作人物图宽高比须在1:3与3:1之间')
        if body.mode=='motion' and path.stat().st_size>5*1024*1024: raise HTTPException(400,'动作人物图不得超过5MB')
        if body.mode=='avatar':
            payload={'model':'wan2.2-s2v','input':{'image_url':image_url,'audio_url':signed_source(owner,'audio',body.audio_id)},'parameters':{'resolution':'480P'}}
        else:
            payload={'model':'wan2.2-animate-move','input':{'image_url':image_url,'video_url':signed_source(owner,'motion',body.motion_id)},'parameters':{'mode':'wan-std','check_image':True}}
    with c:
        c.execute('BEGIN IMMEDIATE')
        c.execute("UPDATE jobs SET status='FAILED' WHERE status='SUBMITTING' AND created<?",(time.time()-180,))
        if c.execute("SELECT count(*) FROM jobs WHERE status IN ('PENDING','RUNNING','SUBMITTING')").fetchone()[0]>=8: raise HTTPException(429,'任务繁忙，请稍后再试')
        if c.execute("SELECT count(*) FROM jobs WHERE owner=? AND status IN ('PENDING','RUNNING','SUBMITTING')",(owner,)).fetchone()[0]>=2: raise HTTPException(429,'已有两个视频任务，请等待完成')
        ident=uuid.uuid4().hex
        c.execute('INSERT INTO jobs VALUES(?,?,?,?,?,?,?)',(ident,owner,'',body.prompt,'SUBMITTING','',time.time()))
        c.execute('INSERT INTO job_modes VALUES(?,?)',(ident,body.mode))
        c.execute('INSERT INTO job_sources VALUES(?,?,?,?)',(ident,body.image_id,body.audio_id,body.motion_id))
    try:
        try:
            async with httpx.AsyncClient(timeout=60) as client:
                r=await client.post(base+endpoint,headers={'Authorization':'Bearer '+key,'X-DashScope-Async':'enable'},json=payload)
        except httpx.TimeoutException:
            detail = '提交视频时连接百炼超时，未确认是否受理。请先核对云端任务，避免重复计费。'
        except httpx.RequestError:
            detail = '服务器与百炼的网络连接异常，未确认是否受理。请先核对云端任务，避免重复计费。'
        else:
            try:
                data = r.json()
            except ValueError:
                data = {}
            if not isinstance(data, dict):
                data = {}
            output = data.get('output')
            task = output.get('task_id') if isinstance(output, dict) else None
            if r.is_success and isinstance(task, str) and task.strip() and output.get('task_status') != 'FAILED':
                # Keep local storage failures distinct from provider rejections.
                with c: c.execute('UPDATE jobs SET upstream=?,status=? WHERE id=?',(task,'PENDING',ident))
                return {'id': ident}
            detail = _video_error(r, data, '提交')
        _fail_job(c, ident, detail)
        raise HTTPException(502, detail)
    finally: c.close()
@router.get('/jobs')
def listing(user=Depends(require_user_info)):
    c=db()
    try: return [dict(r) for r in c.execute('''SELECT j.id,j.prompt,j.status,j.result,j.created,
        COALESCE(m.mode,'video') AS mode,COALESCE(e.detail,'') AS error
        FROM jobs j LEFT JOIN job_modes m ON m.job_id=j.id LEFT JOIN job_errors e ON e.job_id=j.id
        WHERE j.owner=? ORDER BY j.created DESC LIMIT 100''',(str(user['id']),))]
    finally: c.close()
@router.get('/jobs/{ident}')
async def poll(ident:str,user=Depends(connection_owner)):
    c=db()
    try:
        row=c.execute("""SELECT j.*,COALESCE(e.detail,'') AS error FROM jobs j
            LEFT JOIN job_errors e ON e.job_id=j.id WHERE j.id=? AND j.owner=?""",(ident,str(user['id']))).fetchone()
        if not row: raise HTTPException(404,'任务不存在')
        item=dict(row)
        if item['status'] in ('PENDING','RUNNING'):
            base,key=config()
            try:
                async with httpx.AsyncClient(timeout=30) as client:
                    r=await client.get(base+'/tasks/'+item['upstream'],headers={'Authorization':'Bearer '+key}); r.raise_for_status()
                    data = r.json()
                    out = data['output']
                state=out.get('task_status','RUNNING'); result=out.get('video_url','')
                if result:
                    u=urlsplit(result)
                    if u.scheme!='https' or not u.hostname or not u.hostname.endswith('.aliyuncs.com') or u.username or u.password or u.port not in (None,443): raise ValueError('Invalid media host')
                if state=='SUCCEEDED' and not result: raise ValueError('Missing video result')
                if state=='SUCCEEDED' and result:
                    folder=settings.data_dir/'video-studio'/'videos';folder.mkdir(parents=True,exist_ok=True)
                    target=folder/(ident+'.mp4')
                    if not target.is_file():
                        temp=folder/(ident+'.'+uuid.uuid4().hex+'.tmp')
                        try:
                            async with httpx.AsyncClient(timeout=180,follow_redirects=False) as mc:
                                async with mc.stream('GET',result) as media:
                                    media.raise_for_status();total=0
                                    with temp.open('wb') as f:
                                        async for chunk in media.aiter_bytes():
                                            total+=len(chunk)
                                            if total>100*1024*1024: raise ValueError('Video too large')
                                            f.write(chunk)
                            if not total: raise ValueError('Empty video result')
                            temp.chmod(0o600);temp.replace(target)
                        finally: temp.unlink(missing_ok=True)
                    result='/api/video-studio/jobs/'+ident+'/content'
                if state != 'SUCCEEDED': result=''
                if state == 'FAILED':
                    item['error'] = _video_error(r, data, '生成')
                    _fail_job(c, ident, item['error'])
                else:
                    with c: c.execute('UPDATE jobs SET status=?,result=? WHERE id=?',(state,result,ident))
                item.update(status=state,result=result)
            except Exception: raise HTTPException(502,'暂时无法查询视频任务，请稍后刷新')
        return {k:v for k,v in item.items() if k not in ('owner','upstream')}
    finally: c.close()

@router.post('/images')
async def upload_image(file:UploadFile=File(...),user=Depends(require_user_info)):
    raw=await file.read(10*1024*1024+1)
    await file.close()
    if len(raw)>10*1024*1024: raise HTTPException(413,'图片不得超过10MB')
    try:
        with Image.open(io.BytesIO(raw)) as image:
            if image.width*image.height>24000000: raise ValueError()
            image.load();image=image.convert('RGB');image.thumbnail((1920,1920))
            if min(image.size)<360: raise ValueError()
            output=io.BytesIO();image.save(output,format='JPEG',quality=92)
    except Exception: raise HTTPException(400,'请上传有效图片，缩放后宽高均需至少360像素')
    folder=settings.data_dir/'video-studio'/'images'/str(user['id']);folder.mkdir(parents=True,exist_ok=True)
    images=list(folder.glob('*.jpg'))
    if len(images)>=20 or sum(p.stat().st_size for p in images)+len(output.getvalue())>100*1024*1024: raise HTTPException(413,'参考图空间不足，请先移除旧图')
    if shutil.disk_usage(settings.data_dir).free<1024*1024*1024: raise HTTPException(503,'服务器存储空间不足')
    ident=uuid.uuid4().hex;(folder/(ident+'.jpg')).write_bytes(output.getvalue())
    return {'id':ident}
@router.get('/jobs/{ident}/content')
def content(ident:str,user=Depends(require_user_info)):
    c=db()
    try: row=c.execute("SELECT id FROM jobs WHERE id=? AND owner=? AND status='SUCCEEDED'",(ident,str(user['id']))).fetchone()
    finally: c.close()
    if not row: raise HTTPException(404,'视频不存在')
    p=settings.data_dir/'video-studio'/'videos'/(ident+'.mp4')
    if not p.is_file(): raise HTTPException(404,'视频尚未保存，请刷新任务')
    return FileResponse(p,media_type='video/mp4',filename='Mark-'+ident[:8]+'.mp4')

@router.delete('/images/{ident}')
def delete_image(ident:str,user=Depends(require_user_info)):
    if len(ident)!=32 or any(x not in '0123456789abcdef' for x in ident): raise HTTPException(404,'图片不存在')
    assert_source_unused(str(user['id']),'image',ident)
    path=settings.data_dir/'video-studio'/'images'/str(user['id'])/(ident+'.jpg')
    path.unlink(missing_ok=True)
    return {'ok':True}
@router.delete('/jobs/{ident}')
def delete_job(ident:str,user=Depends(require_user_info)):
    c=db()
    try:
        row=c.execute('SELECT status FROM jobs WHERE id=? AND owner=?',(ident,str(user['id']))).fetchone()
        if not row: raise HTTPException(404,'任务不存在')
        if row['status'] in ('PENDING','RUNNING','SUBMITTING'):raise HTTPException(409,'请等待任务完成')
        if len(ident)!=32 or any(x not in '0123456789abcdef' for x in ident): raise HTTPException(400,'任务编号无效')
        with c:
            c.execute('DELETE FROM jobs WHERE id=? AND owner=?',(ident,str(user['id'])))
            c.execute('DELETE FROM job_modes WHERE job_id=?',(ident,))
            c.execute('DELETE FROM job_sources WHERE job_id=?',(ident,))
            c.execute('DELETE FROM job_errors WHERE job_id=?',(ident,))
        (settings.data_dir/'video-studio'/'videos'/(ident+'.mp4')).unlink(missing_ok=True)
        return {'ok':True}
    finally:c.close()


def source_path(owner,kind,ident):
    if owner!='admin' and not str(owner).isdigit(): raise HTTPException(404,'素材不存在')
    if len(ident)!=32 or any(x not in '0123456789abcdef' for x in ident): raise HTTPException(404,'素材不存在')
    if kind=='image':return settings.data_dir/'video-studio'/'images'/str(owner)/(ident+'.jpg')
    if kind not in ('audio','motion'):raise HTTPException(404,'素材不存在')
    return settings.data_dir/'video-studio'/'sources'/str(owner)/kind/ident

def source_signature(owner,kind,ident,expires):
    return hmac.new(settings.secret_key.encode(),f'{owner}:{kind}:{ident}:{expires}'.encode(),hashlib.sha256).hexdigest()

def signed_source(owner,kind,ident):
    p=source_path(owner,kind,ident)
    if not p.is_file():raise HTTPException(404,'素材不存在或不属于当前账号')
    expires=int(time.time())+86400
    origin=os.getenv('IVYEA_OPS_PUBLIC_URL','https://markkjs.dpdns.org').rstrip('/')
    u=urlsplit(origin)
    if u.scheme!='https' or not u.hostname or u.username or u.password or u.query or u.fragment or u.path:raise HTTPException(500,'公网地址配置错误')
    return f'{origin}/api/video-studio/source/{owner}/{kind}/{ident}?expires={expires}&signature={source_signature(owner,kind,ident,expires)}'

@router.get('/source/{owner}/{kind}/{ident}')
def source(owner:str,kind:str,ident:str,expires:int,signature:str):
    if len(signature)!=64 or any(x not in '0123456789abcdef' for x in signature) or expires<int(time.time()) or expires>time.time()+86460 or not hmac.compare_digest(signature,source_signature(owner,kind,ident,expires)):raise HTTPException(403,'素材链接已失效')
    p=source_path(owner,kind,ident)
    if not p.is_file():raise HTTPException(404,'素材不存在')
    with p.open('rb') as f: magic=f.read(16)
    mime='image/jpeg' if kind=='image' else (('video/x-msvideo' if magic[:4]==b'RIFF' else 'video/mp4') if kind=='motion' else ('audio/wav' if magic[:4]==b'RIFF' else 'audio/mpeg'))
    return FileResponse(p,media_type=mime,headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'})

async def upload_source(file,user,kind):
    from app.routers.video_tools import execute
    limit=(14 if kind=='audio' else 50)*1024*1024
    folder=settings.data_dir/'video-studio'/'sources'/str(user['id'])/kind
    folder.mkdir(parents=True,exist_ok=True)
    for old in folder.iterdir():
        if old.is_file() and old.stat().st_mtime<time.time()-172800: old.unlink(missing_ok=True)
    if len(list(folder.iterdir()))>=10:raise HTTPException(413,'最多保留10份素材，请先清理旧素材')
    if shutil.disk_usage(settings.data_dir).free<1024*1024*1024:raise HTTPException(503,'存储空间不足')
    ident=uuid.uuid4().hex;p=folder/ident
    try:
        total=0
        with p.open('wb') as out:
            while chunk:=await file.read(1024*1024):
                total+=len(chunk)
                if total>limit:raise HTTPException(413,'素材文件过大')
                out.write(chunk)
        formats='mp3,wav' if kind=='audio' else 'mov,avi'
        raw=await execute([shutil.which('ffprobe') or 'ffprobe','-v','error','-max_alloc','67108864','-protocol_whitelist','file,pipe','-format_whitelist',formats,'-show_entries','format=duration:stream=codec_type,width,height','-of','json',str(p)],20)
        info=json.loads(raw);duration=float(info['format']['duration'])
        if kind=='audio' and not 0.1<=duration<20: raise ValueError()
        if kind=='motion' and not 2<=duration<=30: raise ValueError()
        streams=info.get('streams',[])
        if kind=='audio' and not any(x.get('codec_type')=='audio' for x in streams):raise ValueError()
        if kind=='motion':
            video=next(x for x in streams if x.get('codec_type')=='video')
            if not all(200<=video.get(k,0)<=2048 for k in ('width','height')) or not 1/3<=video['width']/video['height']<=3:raise ValueError()
        p.chmod(0o600)
    except HTTPException:p.unlink(missing_ok=True);raise
    except Exception:p.unlink(missing_ok=True);raise HTTPException(400,'素材格式无效：音频需MP3/WAV且小于20秒；动作视频需MP4/MOV/AVI、2至30秒、宽高200至2048')
    finally:await file.close()
    return {'id':ident,'duration':duration}

@router.post('/audio')
async def upload_audio(file:UploadFile=File(...),user=Depends(require_user_info)):return await upload_source(file,user,'audio')

@router.post('/motion')
async def upload_motion(file:UploadFile=File(...),user=Depends(require_user_info)):return await upload_source(file,user,'motion')

@router.delete('/sources/{kind}/{ident}')
def delete_source(kind:str,ident:str,user=Depends(require_user_info)):
    assert_source_unused(str(user['id']),kind,ident)
    source_path(str(user['id']),kind,ident).unlink(missing_ok=True)
    return {'ok':True}


def assert_source_unused(owner,kind,ident):
    column={'image':'image_id','audio':'audio_id','motion':'motion_id'}.get(kind)
    if not column: raise HTTPException(404,'素材不存在')
    c=db()
    try:
        row=c.execute(f"SELECT 1 FROM job_sources s JOIN jobs j ON j.id=s.job_id WHERE j.owner=? AND s.{column}=? AND j.status IN ('SUBMITTING','PENDING','RUNNING')",(str(owner),ident)).fetchone()
        if row: raise HTTPException(409,'素材正在用于视频生成，请完成后再移除')
    finally: c.close()
