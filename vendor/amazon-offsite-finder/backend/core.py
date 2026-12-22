import re
from difflib import SequenceMatcher
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode

INTENTS = {'deal': '优惠', 'coupon': '优惠', 'discount': '优惠', 'promo': '优惠', 'free shipping': '优惠', 'review': '测评', 'hands-on': '测评', 'best': '榜单', 'guide': '指南', 'affiliate': '联盟', 'sponsored': '合作'}
MIRRORS = ('tiendamia', 'ubuy', 'desertcart', 'merchantwords', 'camelcamelcamel', 'keepa', 'device.report', 'pricehistory.app','ebay.com','walmart.com','aliexpress.com','temu.com')
SYNONYMS = {'mattress': ['bed', 'bedding'], 'headphones': ['headset', 'earbuds'], 'vacuum': ['cleaner', 'robot vacuum']}
CATEGORIES = {'mattress': ('mattress', 'mattresses'), 'audio': ('headphones', 'headset', 'earbuds', 'airpods'), 'vacuum': ('vacuum', 'vacuums'), 'storage': ('ssd', 'hard drive'), 'kitchen': ('cooker', 'blender', 'air fryer'), 'mouse': ('mouse', 'mice'), 'ereader': ('kindle', 'ereader'), 'lighting': ('chandelier', 'pendant', 'rattan', 'wicker', 'ceiling light'), 'entertainment': ('bluray', 'blu-ray', 'dvd', 'steam', 'digital download')}
TITLE_NOISE = {'with','the','and','for','inch','inches','night','trial','warranty','year','years','style','new','premium','luxury','large','size','black','white','blue','free','certified','medium','firm','support','best','box','hotel','of','in','on','to','from','your','our','by'}

def canonical(url):
    try:
        p = urlsplit(url)
        if p.scheme not in ('http', 'https') or not p.hostname:
            return ''
        # Preserve affiliate/product identity parameters; strip only known tracking keys.
        q = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not k.lower().startswith('utm_') and k.lower() not in ('fbclid', 'gclid')]
        return urlunsplit((p.scheme.lower(), p.netloc.lower(), p.path.rstrip('/') or '/', urlencode(sorted(q)), ''))
    except ValueError:
        return ''

CHANNELS = {
    'deals': ('Deal 社区', 'site:slickdeals.net OR site:dealnews.com OR site:hotukdeals.com'),
    'reddit': ('Reddit', 'site:reddit.com'),
    'youtube': ('YouTube', 'site:youtube.com'),
    'tiktok': ('TikTok', 'site:tiktok.com'),
    'media': ('媒体测评', 'review OR best -site:amazon.com -site:slickdeals.net'),
    'social': ('社交内容', 'site:facebook.com OR site:instagram.com OR site:pinterest.com'),
}

def queries(target, channels=None, depth='standard'):
    asin, brand, model, title = [target.get(k, '').strip() for k in ('asin', 'brand', 'model', 'title')]
    brand_words = set(re.findall(r'[a-z][a-z0-9-]*',brand.lower()))
    tokens = list(dict.fromkeys(w for w in re.findall(r'[a-z][a-z0-9-]*',title.lower()) if w not in TITLE_NOISE and w not in brand_words))
    anchors = {'mattress','headphones','earbuds','vacuum','chandelier','rattan','wicker','halloween','string','lights','c9','ssd','cooker','mouse'}
    core_tokens = [w for w in tokens if w in anchors][:4]
    core_tokens += [w for w in tokens if w not in core_tokens][:max(0,5-len(core_tokens))]
    core = ' '.join(core_tokens)
    base = (' '.join(x for x in (brand, model) if x) if model else ' '.join(x for x in (brand, core) if x)) or asin or target.get('domain', '')
    q = []
    if target['mode'] == 'product' and asin:
        q.append(f'"{asin}"')
        if not any((brand,model,title,target.get('domain',''))):
            return q
    if base and base != asin:
        q.append(f'"{brand}" {core}' if brand and core and not model else f'"{base}"')
    if target.get('domain'):
        q.append(f'"{target["domain"]}" review')
    q += [f'{base} {intent}' for intent in ('deal coupon', 'review', 'best guide')]
    for word, variants in SYNONYMS.items():
        if re.search(r'\b' + word + r'\b', base, re.I):
            q.append(f'{base} {variants[0]} deal')
    q += [f'{base} site:slickdeals.net', f'{base} site:reddit.com', f'{base} affiliate sponsored']
    return list(dict.fromkeys(q))[:8]

def expanded_queries(target, channels, depth='standard'):
    base_plan=queries(target)
    if target['mode']=='product' and target.get('asin') and not any(target.get(k) for k in ('brand','model','title','domain')):
        return base_plan
    brand,model=target.get('brand',''),target.get('model','')
    words=list(dict.fromkeys(w.lower() for w in re.findall(r'\b[a-zA-Z][a-zA-Z0-9-]*\b',target.get('title','')) if w.lower() not in TITLE_NOISE and w.lower() not in brand.lower().split()))
    preferred=[w for w in words if w in ('halloween','string','lights','c9','mattress','headphones','vacuum','chandelier','rattan','ssd','cooker')]
    core=' '.join((preferred+[w for w in words if w not in preferred])[:4])
    identity=' '.join(x for x in (f'"{brand}"' if brand else '',model or core) if x) or target.get('domain','')
    plan=base_plan[:2]
    plan += [f'{identity} {CHANNELS[c][1]}' for c in channels if c in CHANNELS]
    if depth=='deep':
        plan += base_plan[2:]
        if brand and core:plan += [f'"{brand}" {word} deal review' for word in preferred[:3]]
    return list(dict.fromkeys(plan))[:18 if depth=='deep' else 8]

def source_queries(provider, target, channels=None, depth='standard'):
    if provider != 'slickdeals':
        plan=expanded_queries(target,channels,depth) if channels is not None else queries(target)
        return plan[:8] if provider in ('brave','serper') else plan
    # Community search is not a web search engine: never send site: or review/coupon expansions.
    direct = target.get('asin', '') if target['mode'] == 'product' else ''
    identity = ' '.join(x for x in (target.get('brand', ''), target.get('model', '')) if x)
    core = ' '.join(w for w in re.findall(r'[A-Za-z0-9-]+', target.get('title', '')) if w.lower() not in TITLE_NOISE)[:100]
    return list(dict.fromkeys(x for x in (direct, identity if target.get('model') or target['mode']=='brand' else '', core or (target.get('brand','') if not direct else '')) if x))[:3]

def platform_for(url):
    host = (urlsplit(url).hostname or '').lower()
    def at(domain): return host == domain or host.endswith('.' + domain)
    if at('reddit.com'): return 'Reddit'
    if at('youtube.com') or at('youtu.be'): return 'YouTube'
    if at('tiktok.com'): return 'TikTok'
    if any(at(d) for d in ('slickdeals.net','hotukdeals.com','dealabs.com','chollometro.com','mydealz.de','dealnews.com','hip2save.com')): return 'Deal 社区'
    if at('facebook.com') or at('instagram.com') or at('pinterest.com') or at('x.com'): return '社交内容'
    return '媒体与其他'

def contains(text, value):
    return bool(value and re.search(r'(?<!\w)' + re.escape(value.lower()) + r'(?!\w)', text.lower()))

def model_matches(text, value):
    if not value:
        return False
    pieces = re.findall(r'[a-z]+|\d+', value.lower())
    if not pieces:
        return False
    return bool(re.search(r'(?<!\w)' + r'[-\s]*'.join(map(re.escape,pieces)) + r'(?!\w)', text.lower()))

def score(item, target):
    text = ' '.join([item.get('title', ''), item.get('snippet', ''), item.get('url', ''), *item.get('outbound_links', [])])
    reasons, points, strong = [], 0, 0
    for key, weight, label in [('asin', 45, 'ASIN 精确命中'), ('model', 25, '型号命中'), ('brand', 15, '品牌命中')]:
        if target.get('mode') == 'brand' and key == 'asin':
            continue
        if (model_matches(text,target.get(key,'')) if key == 'model' else contains(text, target.get(key, ''))):
            points += weight
            strong += key in ('asin', 'model')
            reasons.append(label)
    asin = target.get('asin', '')
    if target['mode'] == 'product' and asin and re.search(r'amazon\.com/(?:[^\s]*?/)?(?:dp|gp/product)/' + re.escape(asin), text, re.I):
        points += 25
        strong += 1
        reasons.append('目标商品链接命中')
    words = set(re.findall(r'[a-z]{3,}', target.get('title', '').lower())) - TITLE_NOISE
    hits = [w for w in words if contains(text, w)]
    if hits:
        points += min(20, len(hits) * 4)
        reasons.append('标题关键词：' + ', '.join(sorted(hits)[:5]))
    candidate_words = set(re.findall(r'[a-z]{5,}', text.lower()))
    fuzzy = [w for w in words - set(hits) if len(w) >= 6 and any(SequenceMatcher(None, w, c).ratio() >= .86 for c in candidate_words)]
    if fuzzy:
        points += min(8, len(fuzzy) * 3)
        reasons.append('模糊词匹配：' + ', '.join(sorted(fuzzy)[:3]))
    if target.get('domain') and contains(text, target['domain']):
        points += 25
        strong += 1
        reasons.append('品牌官网域名命中')
    for word, variants in SYNONYMS.items():
        if word in words and not contains(text, word) and any(contains(text, v) for v in variants):
            points += 5
            reasons.append('同义词命中：' + word)
    # Explicitly contradictory dimensions reduce confidence without deleting evidence.
    target_sizes = set(re.findall(r'\b(twin|full|queen|king)\b', target.get('title', '').lower()))
    found_sizes = set(re.findall(r'\b(twin|full|queen|king)\b', item.get('title', '').lower()))
    conflict = bool(target_sizes and found_sizes and not target_sizes & found_sizes)
    if conflict:
        points -= 30
        reasons.append('尺寸冲突')
    target_categories = {category for category, terms in CATEGORIES.items() if any(contains(target.get('title', ''), term) for term in terms)}
    found_categories = {category for category, terms in CATEGORIES.items() if any(contains(item.get('title', ''), term) for term in terms)}
    if target_categories and found_categories and not target_categories & found_categories:
        conflict = True
        points -= 40
        reasons.append('品类冲突')
    wanted_inches = set(re.findall(r'\b(\d{1,2})[ -]?(?:inch|inches)\b', target.get('title', '').lower()))
    actual_inches = set(re.findall(r'\b(\d{1,2})[ -]?(?:inch|inches)\b', item.get('title', '').lower()))
    if wanted_inches and actual_inches and not wanted_inches & actual_inches:
        conflict = True
        points -= 20
        reasons.append('厚度/尺寸规格冲突')
    wanted_lights = set(re.findall(r'\b(\d{1,2})[-\s]*(?:light|lights)\b',target.get('title','').lower()))
    actual_lights = set(re.findall(r'\b(\d{1,2})[-\s]*(?:light|lights)\b',item.get('title','').lower()))
    if wanted_lights and actual_lights and not wanted_lights & actual_lights:
        conflict = True
        points -= 20
        reasons.append('光源数量冲突')
    types = list(dict.fromkeys(v for k, v in INTENTS.items() if contains(text, k)))
    if types:
        points += 5
        reasons.append('内容语境：' + '、'.join(types))
    host = (urlsplit(item['url']).hostname or '').lower()
    mirror = any(d in host.split('.') if '.' not in d else host == d or host.endswith('.' + d) for d in MIRRORS) or host == 'amazon.com' or host.endswith('.amazon.com')
    direct = target['mode'] == 'product' and contains(text, asin)
    model_hit = model_matches(text,target.get('model',''))
    specific_model = model_hit and contains(text, target.get('brand', '')) and len(hits) >= 2 and points >= 65
    high = direct or specific_model or (target['mode'] == 'brand' and contains(text, target.get('brand', '')) and points >= 30)
    brand_hit = contains(text, target.get('brand','')) or (bool(target.get('domain')) and contains(text,target['domain']))
    title_identity = len(hits) >= 3 and len(hits) / max(1,len(words)) >= .45
    material_required = any(contains(target.get('title',''),v) for v in ('rattan','wicker'))
    material_evidence = not material_required or any(contains(text,v) for v in ('rattan','wicker'))
    product_identity = direct or (model_hit and brand_hit) if target.get('model') else direct or (material_evidence and ((brand_hit and len(hits)>=2) or title_identity))
    scope = ('brand' if brand_hit else 'unrelated') if target['mode']=='brand' else 'product' if product_identity and not conflict else 'brand' if brand_hit and not conflict else 'unrelated'
    if target['mode']=='product' and target.get('brand') and not brand_hit and not direct and not model_hit:
        scope='unrelated'
        high=False
        reasons.append('未匹配目标品牌，仅泛品类词相似')
    other_asins=set(re.findall(r'\bB0[A-Z0-9]{8}\b',text.upper()))-{asin.upper()}
    if target['mode']=='product' and asin and other_asins and not direct:
        scope='brand' if brand_hit else 'unrelated'
        high=False
        reasons.append('仅发现其他ASIN，按品牌线索保留')
    if scope == 'unrelated':
        high = False
        reasons.append('缺少目标身份依据' if not conflict else '与目标存在冲突')
    level = 'high' if high and not conflict else 'possible' if points >= 15 and scope != 'unrelated' else 'low'
    return {**item, 'score': max(0, min(100, points)), 'level': level, 'relation_scope': scope, 'platform': platform_for(item['url']), 'reasons': reasons or ['缺少明确商品证据'], 'content_types': types or ['普通提及'], 'is_mirror': mirror, 'evidence_scope': 'rss_excerpt' if item.get('provider') == 'slickdeals' else 'search_snippet', 'page_status': '待核验'}

def merge_results(items, target):
    merged = {}
    for item in items:
        key = canonical(item.get('url', ''))
        if not key:
            continue
        if key in merged:
            previous = merged[key]
            candidate = score({**item, 'canonical_url': key}, target)
            chosen = candidate if candidate['score'] > previous['score'] else previous
            merged[key] = {**chosen, 'providers': sorted(set(previous['providers'] + [item['provider']])), 'queries': sorted(set(previous['queries'] + [item['query']]))}
        else:
            merged[key] = score({**item, 'canonical_url': key, 'providers': [item['provider']], 'queries': [item['query']]}, target)
    return sorted(merged.values(), key=lambda x: (-x['score'], x['canonical_url']))
