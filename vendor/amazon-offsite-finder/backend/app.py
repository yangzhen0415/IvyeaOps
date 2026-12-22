import asyncio
import json
import os
import secrets
import sqlite3
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit
from fastapi import FastAPI, Header, HTTPException, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, model_validator
from backend.core import queries, merge_results, source_queries
from backend.providers import Providers, now
from backend.identity import resolve_product

DATA = Path(os.getenv('OFFSITE_DATA_DIR', str(Path(__file__).resolve().parents[1] / 'data')))
DATA.mkdir(exist_ok=True, parents=True)
token_path = DATA / 'pairing-token.txt'
if not token_path.exists():
    token_path.write_text(secrets.token_urlsafe(32), encoding='utf-8')
TOKEN = token_path.read_text(encoding='utf-8').strip()

SERPER_CONFIG = DATA / 'serper-config.json'
def load_serper_config():
    if SERPER_CONFIG.exists():
        try:
            config = json.loads(SERPER_CONFIG.read_text(encoding='utf-8'))
            os.environ.update(SERPER_API_KEY=config['api_key'], SERPER_FREE_REQUESTS=str(config['limit']), SERPER_FREE_CONFIRMED='1')
        except (ValueError, KeyError, TypeError):
            pass
load_serper_config()

def database():
    db = sqlite3.connect(DATA / 'cache.sqlite3')
    db.execute('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, created REAL, payload TEXT)')
    return db

def get_cache(key):
    with database() as db:
        db.execute('DELETE FROM cache WHERE created < ?', (time.time() - 86400,))
        row = db.execute('SELECT created,payload FROM cache WHERE key=?', (key,)).fetchone()
    if row and time.time() - row[0] < 86400:
        value = json.loads(row[1])
        value['cache_hit'] = True
        return value

def save_cache(key, value):
    if value['status'] not in ('success', 'no_results'):
        return
    with database() as db:
        db.execute('DELETE FROM cache WHERE created < ?', (time.time() - 86400,))
        db.execute('INSERT OR REPLACE INTO cache VALUES (?,?,?)', (key, time.time(), json.dumps(value)))

class Target(BaseModel):
    mode: Literal['product', 'brand'] = 'product'
    asin: str = Field(default='', max_length=10, pattern=r'^$|^[A-Z0-9]{10}$')
    title: str = Field(default='', max_length=500)
    brand: str = Field(default='', max_length=120)
    model: str = Field(default='', max_length=120)
    product_url: str = Field(default='', max_length=1000)
    domain: str = Field(default='', max_length=253, pattern=r'^$|^(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$')
    @model_validator(mode='after')
    def meaningful(self):
        fields = (self.asin, self.title, self.brand, self.model) if self.mode == 'product' else (self.brand, self.domain)
        if not any(x.strip() for x in fields):
            raise ValueError('商品模式需要 ASIN/标题/品牌/型号；品牌模式需要品牌或域名')
        return self

class SearchRequest(BaseModel):
    target: Target
    providers: list[Literal['duckduckgo', 'brave', 'slickdeals','serper']] = Field(default_factory=lambda: ['duckduckgo', 'slickdeals'], min_length=1, max_length=4)
    force_refresh: bool = False
    channels: list[Literal['deals','reddit','youtube','tiktok','media','social']] = Field(default_factory=lambda:list(('deals','reddit','youtube','tiktok','media','social')),max_length=6)
    depth: Literal['standard','deep'] = 'standard'

class ProductRequest(BaseModel):
    asin: str = Field(pattern=r'^[A-Z0-9]{10}$')

async def product_info(asin):
    key='product:'+asin
    cached=get_cache(key)
    if cached:return cached
    result=await resolve_product(providers.client,asin)
    if result['status']=='success':save_cache(key,result)
    return result

tasks = {}
workers = {}
providers = Providers()
TASK_TIMEOUT_SECONDS = 30

@asynccontextmanager
async def lifespan(app):
    yield
    pending = [task for task in workers.values() if not task.done()]
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    await providers.close()

app = FastAPI(title='Amazon Offsite Finder', version='0.3.0', lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origin_regex=r'chrome-extension://[a-p]{32}', allow_methods=['GET', 'POST', 'DELETE'], allow_headers=['Authorization', 'Content-Type'], allow_private_network=True)

async def authorize(request: Request, authorization: str = Header(default='')):
    if request.headers.get('host', '').split(':')[0] not in ('127.0.0.1', 'localhost', 'testserver'):
        raise HTTPException(400, 'Invalid Host')
    origin = request.headers.get('origin')
    if origin and not __import__('re').fullmatch(r'chrome-extension://[a-p]{32}', origin):
        raise HTTPException(403, 'Origin not allowed')
    if not secrets.compare_digest(authorization, 'Bearer ' + TOKEN):
        raise HTTPException(401, '请在插件设置中输入本机配对令牌')

@app.get('/health', dependencies=[Depends(authorize)])
async def health():
    return {'status': 'ok', 'version': '0.3.0', 'release': 'experimental', 'monthly_budget_cny': 100, 'paid_requests_enabled': False, 'providers': [{'name': n, 'support': 'experimental', 'configured': bool(os.getenv('SERPER_API_KEY')) if n=='serper' else n != 'brave' or bool(os.getenv('BRAVE_API_KEY'))} for n in providers.names]}

class SerperConfig(BaseModel):
    api_key: str = Field(min_length=10, max_length=300, pattern=r'^\S+$')
    limit: int = Field(default=100, ge=1, le=2500)

@app.post('/settings/serper', dependencies=[Depends(authorize)])
async def configure_serper(request: SerperConfig):
    # Never return the credential or place it in extension storage.
    temporary = SERPER_CONFIG.with_suffix('.tmp')
    temporary.write_text(json.dumps({'api_key': request.api_key, 'limit': request.limit}), encoding='utf-8')
    temporary.replace(SERPER_CONFIG)
    load_serper_config()
    return {'configured': True, 'limit': request.limit}

@app.post('/settings/serper/test', dependencies=[Depends(authorize)])
async def test_serper():
    result = await providers.search('serper', 'Amazon')
    return {'status': result['status'], 'message': result.get('error_message'), 'count': len(result['results'])}

@app.post('/products/resolve',dependencies=[Depends(authorize)])
async def resolve_endpoint(request:ProductRequest):
    return await product_info(request.asin)

async def execute(task_id, request):
    state = tasks[task_id]
    target = request.target.model_dump()
    state['status']='running'
    state['identity_status']='provided'
    if target['mode']=='product' and target.get('asin') and not target.get('title'):
        state['identity_status']='resolving'
        identity=await product_info(target['asin'])
        if identity['status']=='success':
            for field in ('title','brand','model','product_url'):
                if not target.get(field):target[field]=identity['product'].get(field,'')
            state['target']=target
            state['identity_status']='resolved'
            state['identity_source']=identity.get('source','amazon_page')
        else:
            state['identity_status']='provided' if any(target.get(k) for k in ('brand','model','domain')) else 'insufficient'
            state['identity_message']=identity['message']
    plan = queries(target)
    state['queries'] = plan
    schedule = [(p, q) for p in dict.fromkeys(request.providers) for q in source_queries(p,target,request.channels,request.depth)]
    state['queries'] = list(dict.fromkeys(q for _,q in schedule))
    state['provider_runs'] = [{'provider': p, 'query': q, 'status': 'not_executed', 'error_message': '等待调度'} for p, q in schedule]
    state['total'] = len(schedule)
    state['status'] = 'running'
    raw = []
    async def run_one(index, provider, query):
        state['provider_runs'][index]['status'] = 'running'
        key = json.dumps([provider, query, 'en-US', 'v2'])
        result = None if request.force_refresh else get_cache(key)
        if result is None:
            result = await providers.search(provider, query)
            save_cache(key, result)
        state['provider_runs'][index] = result
        raw.extend(result['results'])
        state['results'] = merge_results(raw, target)
        state['completed'] += 1
    children = []
    async def staged():
        first_keys = {(p,q) for p in request.providers for q in source_queries(p,target,request.channels,request.depth)[:2]}
        first = [(i,p,q) for i,(p,q) in enumerate(schedule) if (p,q) in first_keys]
        children.extend(asyncio.create_task(run_one(i,p,q)) for i,p,q in first)
        await asyncio.gather(*children)
        if len([r for r in state['results'] if r['level'] == 'high' and not r['is_mirror']]) >= 5:
            for run in state['provider_runs']:
                if run['status'] == 'not_executed':
                    run['error_message'] = '已取得至少 5 条高相关线索，跳过扩展查询'
            return
        extra = [asyncio.create_task(run_one(i,p,q)) for i,(p,q) in enumerate(schedule) if (p,q) not in first_keys]
        children.extend(extra)
        await asyncio.gather(*extra)
    try:
        await asyncio.wait_for(staged(),timeout=60 if request.depth=='deep' else TASK_TIMEOUT_SECONDS)
        statuses = [r['status'] for r in state['provider_runs']]
        state['status'] = 'completed' if all(s in ('success', 'no_results') for s in statuses) else 'partial' if any(s in ('success', 'no_results') for s in statuses) else 'failed'
    except asyncio.TimeoutError:
        state['status'] = 'partial' if state['results'] else 'failed'
        for run in state['provider_runs']:
            if run['status'] == 'running':
                run.update(status='timeout', error_message='任务达到本次时间上限（标准30秒/深度60秒）')
    except asyncio.CancelledError:
        for child in children:
            child.cancel()
        await asyncio.gather(*children, return_exceptions=True)
        state['status'] = 'cancelled'
        for run in state['provider_runs']:
            if run['status'] in ('running', 'not_executed'):
                run.update(status='not_executed', error_message='任务已取消')
    except Exception:
        state['status'] = 'failed'
        state['error'] = '任务内部错误，请查看本机服务日志'
        for child in children:
            child.cancel()
        await asyncio.gather(*children, return_exceptions=True)
    finally:
        state['finished_at'] = now()

@app.post('/tasks', status_code=202, dependencies=[Depends(authorize)])
async def create_task(request: SearchRequest):
    if sum(not w.done() for w in workers.values()) >= 2:
        raise HTTPException(429, '本机最多并行两个查询任务')
    # Bound in-memory history without removing active tasks.
    for old in list(tasks):
        if len(tasks) < 100:
            break
        if workers[old].done():
            del tasks[old]
            del workers[old]
    task_id = secrets.token_hex(12)
    tasks[task_id] = {'id': task_id, 'status': 'queued', 'target': request.target.model_dump(), 'created_at': now(), 'completed': 0, 'total': 0, 'queries': [], 'provider_runs': [], 'results': []}
    workers[task_id] = asyncio.create_task(execute(task_id, request))
    return {'id': task_id}

@app.get('/tasks/{task_id}', dependencies=[Depends(authorize)])
async def get_task(task_id: str):
    if task_id not in tasks:
        raise HTTPException(404, '任务不存在，服务重启后需重新查询')
    return tasks[task_id]

@app.delete('/tasks/{task_id}', dependencies=[Depends(authorize)])
async def cancel_task(task_id: str):
    if task_id not in workers:
        raise HTTPException(404, '任务不存在')
    worker = workers[task_id]
    if not worker.done():
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        tasks[task_id]['status'] = 'cancelled'
    return tasks[task_id]
