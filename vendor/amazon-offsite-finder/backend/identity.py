import re
from bs4 import BeautifulSoup
from urllib.parse import urlsplit

def parse_product(body,asin):
    soup=BeautifulSoup(body,'html.parser')
    lowered=body.lower()
    if any(marker in lowered for marker in ('validatecaptcha','enter the characters you see below','cf-chl-')):
        return None
    title_node=soup.select_one('span#productTitle') or soup.select_one('h1#title')
    title=title_node.get_text(' ',strip=True) if title_node else ''
    if not title:
        return None
    actual=soup.select_one('input#ASIN') or soup.select_one('input#asin')
    declared=actual.get('value','').upper() if actual else ''
    if declared and declared!=asin:
        return None
    if not declared and not soup.select_one(f'[data-csa-c-asin="{asin}"]'):
        return None
    byline=soup.select_one('#bylineInfo')
    brand=byline.get_text(' ',strip=True) if byline else ''
    brand=re.sub(r'^Visit the (.*?) Store$',r'\1',brand,flags=re.I)
    brand=re.sub(r'^Brand:\s*','',brand,flags=re.I)
    return {'asin':asin,'title':title[:500],'brand':brand[:120],'model':'','product_url':f'https://www.amazon.com/dp/{asin}'}

async def resolve_product(client,asin):
    try:
        response=await client.get(f'https://www.amazon.com/dp/{asin}',timeout=8)
        if response.status_code!=200 or urlsplit(str(response.url)).hostname not in ('amazon.com','www.amazon.com'):
            return {'status':'unavailable','message':'Amazon 商品页暂不可读，请在商品页点击“读取当前商品”。'}
        product=parse_product(response.text,asin)
        if product:
            return {'status':'success','product':product,'source':'amazon_page','source_url':f'https://www.amazon.com/dp/{asin}'}
    except Exception:
        pass
    return {'status':'unavailable','message':'商品信息未能自动取得，请补充品牌/标题或从 Amazon 商品页读取。'}
