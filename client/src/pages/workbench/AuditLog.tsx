import { FormEvent, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Download, RefreshCw, ShieldCheck, Search, Users, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../../api/client";
import "./AccountOps.css";

const modules: Record<string,string> = {
  auth:"登录与账号", users:"用户授权", audit:"日志访问", access:"接口操作", settings:"连接配置",
  console:"AI 任务台", automation:"自动化", lingxing:"领星", git:"版本管理", terminal:"终端", autofix:"自动修复",
  dashboard:"市场看板", store:"我的店铺", bi:"经营分析", inbox:"收件箱与买家来信", mail:"旧版邮件 API",
  "skill-hub":"Skill 中心","developer-api":"开发者 API", tools:"分析工具", listing:"Listing 工作台",
  "product-selection":"选品与产品升级","image-translate":"一键图片翻译",
};
const actions: Record<string,string> = {
  login:"登录", logout:"退出登录", register:"注册", change_password:"修改主账号密码",
  permissions:"调整授权", status_active:"启用账号", status_suspended:"停用账号", status_pending:"待审批",
  reset_password:"重置密码", delete:"删除账号", save:"保存配置", video_save_failed:"视频配置未保存",
  view:"查看审计日志",export:"导出审计日志",start:"提交任务",scheduled:"定时执行",finish:"任务结束",skipped:"任务未启动",
};
type Row = { id:number; ts:number; actor_id:string; actor_name:string; target_name?:string; module:string; action:string;
  outcome:string; target:string; request_id:string; changes?:{added:string[];removed:string[]} };
type Page = { total:number; failed:number; rows:Row[]; next:number|null; modules:string[] };
const initial = { actor:"",module:"",outcome:"",since:0 };
const labels = (keys:string[]) => keys.map(k=>modules[k] || k).join("、");

export default function AuditLog() {
  const [filters,setFilters] = useState(initial);
  const [query,setQuery] = useState(initial);
  const [pages,setPages] = useState([0]);
  const [data,setData] = useState<Page>();
  const [busy,setBusy] = useState(true);
  const [error,setError] = useState("");
  const [days,setDays] = useState(0);
  useEffect(()=>{
    const cancel = new AbortController();
    setBusy(true); setError("");
    api.get<Page>("/audit",{params:{...query,cursor:pages[pages.length-1],limit:30},signal:cancel.signal})
      .then(r=>{ if(!cancel.signal.aborted)setData(r.data); })
      .catch(()=>{ if(!cancel.signal.aborted){setData(undefined);setError("读取审计日志失败，请稍后刷新。");} })
      .finally(()=>{if(!cancel.signal.aborted)setBusy(false);});
    return ()=>cancel.abort();
  },[query,pages]);
  function search(e?:FormEvent) {
    e?.preventDefault();setPages([0]);
    setQuery({...filters,actor:filters.actor.trim(),since:days ? Math.floor(Date.now()/1000)-days*86400 : 0});
  }
  const download = new URLSearchParams({...query,since:String(query.since),fmt:"csv",limit:"2000"});
  return <section className="account-ops">
    <header><div><h1><ShieldCheck/>审计日志</h1><p>仅主账号可见 · 记录登录、授权、连接修改和重要操作</p></div>
      <div className="ao-actions"><Link to="/users"><Users/>用户管理</Link>
        <button onClick={()=>search()} disabled={busy}><RefreshCw/>刷新</button>
        <a className="ao-primary" href={"/api/audit?"+download} title="导出当前筛选结果中最新的 2,000 条记录"><Download/>导出 CSV</a></div>
    </header>
    <div className="ao-box">
      <form className="ao-filters" onSubmit={search}>
        <input aria-label="查找账号" placeholder="操作人、目标邮箱或账号 ID" value={filters.actor} onChange={e=>setFilters({...filters,actor:e.target.value})}/>
        <select aria-label="操作模块" value={filters.module} onChange={e=>setFilters({...filters,module:e.target.value})}>
          <option value="">全部模块</option>{data?.modules.map(m=><option key={m} value={m}>{modules[m]||m}</option>)}
        </select>
        <select aria-label="操作结果" value={filters.outcome} onChange={e=>setFilters({...filters,outcome:e.target.value})}>
          <option value="">全部结果</option><option value="ok">成功</option><option value="failed">失败或拒绝</option>
        </select>
        <select aria-label="时间范围" value={days} onChange={e=>setDays(Number(e.target.value))}>
          <option value={0}>全部时间</option><option value={1}>最近 24 小时</option><option value={7}>最近 7 天</option><option value={30}>最近 30 天</option>
        </select>
        <button className="ao-primary" disabled={busy}><Search/>查询</button>
        <button type="button" onClick={()=>{setFilters(initial); setQuery(initial);setDays(0);setPages([0]);}}>重置</button>
      </form>
      <div className="ao-summary" aria-live="polite">{busy ? "正在读取日志…" : error || <>共 <b>{data?.total}</b> 条记录　<span className={data?.failed ? "ao-bad":""}>{data?.failed} 条失败或拒绝</span></>}</div>
      <div className="ao-grid" aria-busy={busy}>
        <table><thead><tr>{["时间","操作人","模块","操作与对象","结果"].map(t=><th key={t}>{t}</th>)}</tr></thead>
        <tbody>{data?.rows.map(r=><tr key={r.id}>
          <td>{new Date(r.ts*1000).toLocaleString("zh-CN",{hour12:false})}</td>
          <td>{r.actor_name==="system"?"系统":r.actor_name}{r.actor_id && <small>ID {r.actor_id}</small>}</td>
          <td>{modules[r.module]||r.module}</td>
          <td>{r.module==="access"?"HTTP "+r.action:actions[r.action]||r.action}
            {r.target&&<small>{r.module==="users"?(r.target_name||"账号")+" · ID "+r.target : r.module==="auth"?"来源 IP "+r.target:r.target}</small>}
            {!!r.changes?.added.length&&<small className="ao-ok">开通 {labels(r.changes.added)}</small>}
            {!!r.changes?.removed.length&&<small className="ao-bad">收回 {labels(r.changes.removed)}</small>}
            {r.request_id&&<details><summary>请求 ID</summary>{r.request_id}</details>}
          </td>
          <td><span className={"ao-pill "+(r.outcome==="ok"?"ao-ok":"ao-bad")}>{r.outcome==="ok"?"成功":r.outcome==="denied"?"已拒绝":"失败"}</span></td>
        </tr>)}</tbody></table>
        {!busy&&!error&&!data?.rows.length&&<p className="ao-empty">没有符合条件的记录</p>}
      </div>
      <footer><span>CSV 最多导出最新 2,000 条</span><div className="ao-actions">
        <button disabled={busy||pages.length===1} onClick={()=>setPages(pages.slice(0,-1))}><ChevronLeft/>上一页</button>
        {pages.length}<button disabled={busy||!data?.next} onClick={()=>data?.next&&setPages([...pages,data.next])}>下一页<ChevronRight/></button>
      </div></footer>
    </div>
  </section>;
}
