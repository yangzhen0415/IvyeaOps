import 'core-js/actual/array/at'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import 'streamdown/styles.css'
import './index.css'
import { installMobileViewportGuards } from './lib/viewport'

installMobileViewportGuards()

async function boot() {
  const root = document.getElementById('root')!
  root.innerHTML = '<div class="studio-skeleton" role="status" aria-label="正在加载图片工作台"><div class="studio-skeleton__bar" style="width:34%"></div><div class="studio-skeleton__row"><div class="studio-skeleton__block"></div><div class="studio-skeleton__block studio-skeleton__block--wide"></div></div><div class="studio-skeleton__grid">' + '<div class="studio-skeleton__card"></div>'.repeat(6) + '</div></div>'
  const response = await fetch('/api/amazon-image-studio/bootstrap', {credentials:'same-origin', cache:'no-store'})
  if (!response.ok) {
    let detail = ''
    try {
      const payload = await response.json()
      detail = typeof payload?.detail === 'string'
        ? payload.detail
        : typeof payload?.error?.message === 'string' ? payload.error.message : ''
    } catch { /* response was not JSON */ }
    if (response.status === 401) throw new Error('登录状态已失效，请刷新页面重新登录 Mark跨境说')
    if (response.status === 403) throw new Error(detail || '当前账户无权访问图片工作台')
    throw new Error(detail ? `图片工作台加载失败：${detail}` : `图片工作台加载失败（HTTP ${response.status}），请稍后重试`)
  }
  const config = await response.json()
  if (!/^[a-f0-9]{32}$/.test(config.namespace)) throw new Error('账户空间校验失败')
  ;(window as unknown as {__MARK_STUDIO_CONFIG__:unknown}).__MARK_STUDIO_CONFIG__=config
  const prefix = `mark-amazon:${config.namespace}:`
  const nativeRemove = Storage.prototype.removeItem
  for (const method of ['getItem','setItem','removeItem'] as const) {
    const original = Storage.prototype[method]
    Object.defineProperty(Storage.prototype, method, {value:function(key:string, ...args:string[]) {
      return (original as Function).call(this, prefix + key, ...args)
    }})
  }
  const rawKey = Storage.prototype.key
  const rawLength = Object.getOwnPropertyDescriptor(Storage.prototype, 'length')!.get!
  const rawRemove = nativeRemove
  const scopedKeys = (storage:Storage) => {
    const keys:string[]=[]
    for(let i=0;i<rawLength.call(storage);i++){const key=rawKey.call(storage,i);if(key?.startsWith(prefix))keys.push(key.slice(prefix.length))}
    return keys
  }
  Object.defineProperty(Storage.prototype,'key',{value:function(index:number){return scopedKeys(this)[index]??null}})
  Object.defineProperty(Storage.prototype,'length',{get:function(){return scopedKeys(this).length}})
  Object.defineProperty(Storage.prototype,'clear',{value:function(){for(const key of scopedKeys(this))rawRemove.call(this,prefix+key)}})
  const removeDatabase=indexedDB.deleteDatabase.bind(indexedDB)
  indexedDB.deleteDatabase=(name:string)=>removeDatabase(prefix+name)
  const open = indexedDB.open.bind(indexedDB)
  indexedDB.open = (name:string, version?:number) => open(prefix + name, version)
  history.replaceState(null, '', location.pathname)
  const originalFetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const match = url.pathname.match(/\/(images\/generations|images\/edits|chat\/completions|responses)$/)
      if (!match) throw new Error('仅支持网站配置的模型连接')
      const kind = match[1] === 'chat/completions' || url.pathname.includes('/proxy/text/') ? 'text' : 'image'
      const headers = new Headers(request.headers)
      headers.delete('Authorization'); headers.delete('x-api-key'); headers.set('X-Mark-Account', config.namespace)
      return originalFetch(`/api/amazon-image-studio/proxy/${kind}/${match[1]}`, {method:request.method,headers,body:await request.blob(),credentials:'same-origin',signal:request.signal})
    }
    return originalFetch(input, init)
  }
  let checking=false
  const checkAccount=async()=>{
    if(checking)return;checking=true
    try{
      const r=await originalFetch('/api/amazon-image-studio/bootstrap',{credentials:'same-origin',cache:'no-store'})
      if(r.status===401 || r.status===403) location.reload()
      else if(r.ok && (await r.json()).namespace!==config.namespace) location.reload()
    }catch{/* The current page remains usable during a temporary network failure. */}
    finally{checking=false}
  }
  window.addEventListener('focus',()=>void checkAccount())
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkAccount()})
  window.setInterval(()=>{if(!document.hidden)void checkAccount()},15000)
  const {default:App} = await import('./App')
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
}
boot().catch(error => { document.getElementById('root')!.textContent = String(error.message) })
