"""Local FFmpeg tools: no upstream APIs or uploaded URL fetching."""
import asyncio,json,shutil,sqlite3,time,uuid
from pathlib import Path
from fastapi import APIRouter,Depends,HTTPException,UploadFile,File,Form
from fastapi.responses import FileResponse
from app.core.config import settings
from app.core.security import require_user_info
router=APIRouter()
TASKS=set()
LOCK=asyncio.Semaphore(1)
INITIALIZED=False
def root():
    p=settings.data_dir/'video-tools';p.mkdir(parents=True,exist_ok=True);return p
def db():
    global INITIALIZED
    c=sqlite3.connect(root()/'jobs.sqlite3',timeout=15);c.row_factory=sqlite3.Row
    c.execute('CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,owner TEXT,status TEXT,error TEXT,created REAL)')
    if not INITIALIZED:
        c.execute("UPDATE jobs SET status='failed',error='服务已重启，请重新提交' WHERE status IN ('queued','processing')")
        c.commit(); INITIALIZED=True
    return c
def update(ident,status,error=''):
    with db() as c:c.execute('UPDATE jobs SET status=?,error=? WHERE id=?',(status,error,ident))
def owned(ident,user):
    with db() as c:r=c.execute('SELECT * FROM jobs WHERE id=? AND owner=?',(ident,str(user['id']))).fetchone()
    if not r:raise HTTPException(404,'任务不存在')
    return dict(r)
def process_limits():
    import resource,os
    resource.setrlimit(resource.RLIMIT_AS,(768*1024*1024,768*1024*1024))
    resource.setrlimit(resource.RLIMIT_CPU,(180,180))
    os.nice(10)
async def execute(args,timeout):
    import sys
    p=await asyncio.create_subprocess_exec(*args,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL,preexec_fn=process_limits if sys.platform.startswith("linux") else None)
    try:
        out,_=await asyncio.wait_for(p.communicate(),timeout)
        if p.returncode:raise ValueError('media processing failed')
        return out
    except BaseException:
        if p.returncode is None:p.kill();await p.wait()
        raise
async def worker(ident,start,length,shape,mute):
    folder=root()/ident
    try:
        async with LOCK:
            update(ident,'processing')
            raw=await execute([shutil.which('ffprobe'),'-v','error','-max_alloc','67108864','-format_whitelist','mov,matroska,avi','-protocol_whitelist','file,pipe','-show_entries','format=duration:stream=codec_type,width,height','-of','json',str(folder/'input')],20)
            info=json.loads(raw);duration=float(info['format']['duration'])
            streams=[s for s in info['streams'] if s.get('codec_type')=='video']
            if not streams or duration>180 or duration<=0 or start>=duration:raise ValueError('invalid duration')
            if streams[0].get('width',0)*streams[0].get('height',0)>3840*2160:raise ValueError('resolution too high')
            dims={'portrait':(404,720),'landscape':(720,404),'square':(720,720)};w,h=dims[shape]
            args=[shutil.which('ffmpeg'),'-nostdin','-v','error','-threads','1','-filter_threads','1','-max_alloc','67108864','-format_whitelist','mov,matroska,avi','-protocol_whitelist','file,pipe','-ss',str(start),'-i',str(folder/'input'),'-t',str(min(length,duration-start)),'-map','0:v:0','-map','0:a:0?','-vf',f'scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1','-c:v','libx264','-preset','veryfast','-crf','24','-pix_fmt','yuv420p','-threads','1']
            args+=['-an'] if mute else ['-c:a','aac','-b:a','96k']
            await execute(args+['-movflags','+faststart','-fs','104857600','-y',str(folder/'output.mp4')],240)
            update(ident,'completed')
    except asyncio.CancelledError:update(ident,'failed','服务停止，请重新提交');raise
    except Exception:update(ident,'failed','处理失败：请上传有效视频，时长不超过180秒、分辨率不超过4K，并检查截取时间')
    finally:(folder/'input').unlink(missing_ok=True)
@router.get('/config')
def config(user=Depends(require_user_info)):
    return {'ready':bool(shutil.which('ffmpeg') and shutil.which('ffprobe')),'max_mb':100,'max_seconds':180}
@router.get('/jobs')
def listing(user=Depends(require_user_info)):
    with db() as c:return [dict(r) for r in c.execute('SELECT * FROM jobs WHERE owner=? ORDER BY created DESC LIMIT 50',(str(user['id']),))]
@router.post('/jobs')
async def create(file:UploadFile=File(...),start:float=Form(0),length:float=Form(15),shape:str=Form('landscape'),mute:bool=Form(False),user=Depends(require_user_info)):
    if not config(user)['ready']:raise HTTPException(503,'服务器尚未安装 FFmpeg')
    if shape not in {'landscape','portrait','square'} or not 0<=start<=180 or not 0<length<=180:raise HTTPException(422,'视频参数无效')
    ext=Path(file.filename or '').suffix.lower()
    if ext not in {'.mp4','.mov','.webm','.mkv','.avi'}:raise HTTPException(422,'仅支持 MP4、MOV、WebM、MKV、AVI 视频')
    if shutil.disk_usage(root()).free<1024**3:raise HTTPException(507,'服务器存储空间不足，请清理旧视频')
    ident=uuid.uuid4().hex
    with db() as c:
        c.execute('BEGIN IMMEDIATE')
        if c.execute("SELECT COUNT(*) FROM jobs WHERE status IN ('queued','processing')").fetchone()[0]>=3:raise HTTPException(429,'视频处理队列已满，请稍后重试')
        if c.execute("SELECT COUNT(*) FROM jobs WHERE owner=? AND status IN ('queued','processing')",(str(user['id']),)).fetchone()[0]:raise HTTPException(429,'请等待当前视频处理完成')
        rows=c.execute('SELECT id,status FROM jobs WHERE owner=?',(str(user['id']),)).fetchall()
        usage=sum(p.stat().st_size for row in rows for p in (root()/row['id']).glob('*') if p.is_file())
        if usage>400*1024*1024 or len(rows)>=20:raise HTTPException(429,'视频存储额度已满（最多20条、500MB），请删除旧任务')
        c.execute('INSERT INTO jobs VALUES(?,?,?,?,?)' ,(ident,str(user['id']),'queued','',time.time()))
    folder=root()/ident;folder.mkdir(mode=0o700)
    try:
        count=0
        with (folder/'input').open('wb') as out:
            while chunk:=await file.read(1024*1024):
                count+=len(chunk)
                if count>100*1024*1024:raise HTTPException(413,'视频不能超过100MB')
                out.write(chunk)
        if not count:raise HTTPException(422,'视频为空')
        with (folder/'input').open('rb') as media:header=media.read(16)
        valid=(ext in {'.mp4','.mov'} and header[4:8]==b'ftyp') or (ext in {'.webm','.mkv'} and header[:4]==bytes.fromhex('1a45dfa3')) or (ext=='.avi' and header[:4]==b'RIFF' and header[8:12]==b'AVI ')
        if not valid:raise HTTPException(422,'视频文件格式不匹配或已损坏')
    except BaseException:
        update(ident,'failed','上传失败');shutil.rmtree(folder);raise
    finally:await file.close()
    task=asyncio.create_task(worker(ident,start,length,shape,mute));TASKS.add(task);task.add_done_callback(TASKS.discard)
    return {'id':ident,'status':'queued'}
@router.get('/jobs/{ident}')
def status(ident:str,user=Depends(require_user_info)):return owned(ident,user)
@router.get('/jobs/{ident}/download')
def download(ident:str,user=Depends(require_user_info)):
    item=owned(ident,user)
    if item['status']!='completed':raise HTTPException(409,'视频尚未完成')
    return FileResponse(root()/ident/'output.mp4',media_type='video/mp4',filename='Mark-video.mp4')

@router.delete('/jobs/{ident}')
def delete(ident:str,user=Depends(require_user_info)):
    item=owned(ident,user)
    if item['status'] in {'queued','processing'}:raise HTTPException(409,'请等待当前任务完成再删除')
    shutil.rmtree(root()/ident,ignore_errors=True)
    with db() as c:c.execute('DELETE FROM jobs WHERE id=? AND owner=?',(ident,str(user['id'])))
    return {'ok':True}
