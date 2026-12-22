import asyncio
import os
import sqlite3
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import urlsplit, parse_qs, unquote
from pathlib import Path
import httpx
from bs4 import BeautifulSoup

def now():
    return datetime.now(timezone.utc).isoformat()

class ProviderError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message

class Providers:
    names = ('duckduckgo', 'brave', 'slickdeals', 'serper')
    def __init__(self):
        self.client = httpx.AsyncClient(timeout=10, follow_redirects=True, headers={'User-Agent': 'AmazonOffsiteFinder/0.1 (local research prototype)'})
        self.locks = {n: asyncio.Lock() for n in self.names}

    async def close(self):
        await self.client.aclose()

    @staticmethod
    def reserve_free_request(provider="brave"):
        try:
            limit = int(os.getenv('SERPER_FREE_REQUESTS' if provider=='serper' else 'BRAVE_MONTHLY_FREE_REQUESTS', '0'))
        except ValueError:
            limit = 0
        if limit <= 0:
            raise ProviderError('not_executed', '需设置对应来源的 MONTHLY_FREE_REQUESTS 为已核验额度上限')
        directory = Path(os.getenv('OFFSITE_DATA_DIR', str(Path(__file__).resolve().parents[1] / 'data')))
        directory.mkdir(parents=True, exist_ok=True)
        month = 'serper:trial' if provider=='serper' else datetime.now(timezone.utc).strftime('%Y-%m')
        with sqlite3.connect(directory / 'quota.sqlite3', timeout=5) as db:
            db.execute('CREATE TABLE IF NOT EXISTS quota (month TEXT PRIMARY KEY, used INTEGER)')
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT used FROM quota WHERE month=?', (month,)).fetchone()
            used = row[0] if row else 0
            if used >= limit:
                raise ProviderError('not_executed', '本地设置的累计试用请求上限已用完' if provider=='serper' else '本地设置的本月免费请求上限已用完')
            db.execute('INSERT OR REPLACE INTO quota VALUES (?,?)', (month, used + 1))

    async def search(self, provider, query):
        start = time.monotonic()
        envelope = {'provider': provider, 'query': query, 'retrieved_at': now(), 'results': [], 'error_type': None, 'error_message': None, 'cache_hit': False}
        try:
            async with self.locks[provider]:
                if provider == 'brave' and not os.getenv('BRAVE_API_KEY'):
                    raise ProviderError('not_executed', '未配置 BRAVE_API_KEY，未请求搜索 API')
                if provider == 'brave' and os.getenv('BRAVE_FREE_ONLY', '1') != '1':
                    raise ProviderError('not_executed', '原型仅允许自行确认的免费额度；付费计费接入尚未开放')
                if provider == 'brave' and os.getenv('BRAVE_FREE_CONFIRMED') != '1':
                    raise ProviderError('not_executed', '需确认账户免费额度后设置 BRAVE_FREE_CONFIRMED=1')
                if provider == 'serper':
                    if not os.getenv('SERPER_API_KEY') or os.getenv('SERPER_FREE_CONFIRMED')!='1':
                        raise ProviderError('not_executed', 'Serper 未配置密钥或未确认试用额度，未请求')
                    self.reserve_free_request('serper')
                    response=await self.client.post('https://google.serper.dev/search',json={'q':query,'num':10,'gl':'us','hl':'en'},headers={'X-API-KEY':os.environ['SERPER_API_KEY']})
                elif provider == 'duckduckgo':
                    response = await self.client.get('https://html.duckduckgo.com/html/', params={'q': query})
                elif provider == 'brave':
                    self.reserve_free_request()
                    response = await self.client.get('https://api.search.brave.com/res/v1/web/search', params={'q': query, 'count': 10, 'country': 'US', 'search_lang': 'en'}, headers={'X-Subscription-Token': os.environ['BRAVE_API_KEY']})
                else:
                    response = await self.client.get('https://slickdeals.net/newsearch.php', params={'q': query, 'searcharea': 'deals', 'searchin': 'first', 'rss': '1'})
                if response.status_code == 429:
                    raise ProviderError('rate_limited', '来源限流（HTTP 429）')
                if response.status_code in (401, 402, 403):
                    raise ProviderError('access_failed', f'访问或配额受限（HTTP {response.status_code}）')
                response.raise_for_status()
                lowered = response.text.lower()
                if any(x in lowered for x in ('anomaly.js', 'verify you are human', 'cf-chl-', 'captcha', 'just a moment...')):
                    raise ProviderError('access_failed', '返回验证或拦截页，未解析为结果')
                if provider == 'duckduckgo':
                    results = self.parse_ddg(response.text)
                elif provider == 'serper':
                    results = [{'title': x.get('title', ''), 'snippet': x.get('snippet', ''), 'url': x.get('link', ''), 'published_at': None} for x in response.json().get('organic', [])]
                elif provider == 'brave':
                    results = [{'title': x.get('title', ''), 'snippet': x.get('description', ''), 'url': x.get('url', ''), 'published_at': None} for x in response.json().get('web', {}).get('results', [])]
                else:
                    results = self.parse_rss(response.text)
                envelope['results'] = [{**x, 'provider': provider, 'query': query, 'retrieved_at': envelope['retrieved_at']} for x in results[:10]]
                envelope['status'] = 'success' if results else 'no_results'
                await asyncio.sleep(1.1)
        except ProviderError as error:
            envelope.update(status=error.status, error_type=error.status, error_message=error.message)
        except httpx.TimeoutException:
            envelope.update(status='timeout', error_type='timeout', error_message='来源请求超时（10 秒）')
        except (httpx.HTTPError, ValueError, ET.ParseError) as error:
            envelope.update(status='access_failed', error_type=type(error).__name__, error_message='来源访问失败或响应格式变化')
        envelope['duration_ms'] = round((time.monotonic() - start) * 1000)
        return envelope

    @staticmethod
    def parse_ddg(body):
        soup = BeautifulSoup(body, 'html.parser')
        results = []
        for node in soup.select('.result'):
            a = node.select_one('.result__a')
            if not a:
                continue
            url = a.get('href', '')
            if url.startswith('//'):
                url = 'https:' + url
            if 'duckduckgo.com/l/' in url:
                url = parse_qs(urlsplit(url).query).get('uddg', [''])[0]
            snippet = node.select_one('.result__snippet')
            results.append({'title': a.get_text(' ', strip=True), 'snippet': snippet.get_text(' ', strip=True) if snippet else '', 'url': url, 'published_at': None})
        if not results and not soup.select('.no-results') and 'no results' not in body.lower():
            raise ProviderError('access_failed', '搜索页面结构无法识别，未视为无结果')
        return results

    @staticmethod
    def parse_rss(body):
        root = ET.fromstring(body)
        if root.tag not in ('rss', '{http://www.w3.org/2005/Atom}feed'):
            raise ProviderError('access_failed', '来源未返回 RSS/Atom')
        results = []
        for item in root.findall('.//item'):
            description = item.findtext('description', '')
            soup = BeautifulSoup(description, 'html.parser') if '<' in description else None
            results.append({'title': item.findtext('title', ''), 'snippet': (soup.get_text(' ', strip=True) if soup else description)[:1500], 'outbound_links': [a.get('href') for a in soup.select('a[href]') if a.get('href', '').startswith(('https://', 'http://'))][:20] if soup else [], 'url': item.findtext('link', ''), 'published_at': item.findtext('pubDate')})
        return results
