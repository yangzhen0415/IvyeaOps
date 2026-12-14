import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { ArrowRight, CalendarClock, Clock, Pause, Play, Send, Sparkles, Store, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import { useAuth } from "../../App";
import ProfitBoard from "./home/ProfitBoard";
import InventoryBoard from "./home/InventoryBoard";
import "./AccountOps.css";

const shortcuts = [
  ["console","AI 任务台","提交分析和写作任务"],["store","我的店铺","查看利润和库存"],
  ["bi","经营分析","比较销售、流量和广告数据"],["automation","自动化","管理定时任务"],
  ["inbox","收件箱与买家来信","查看待处理的买家消息"],["market","市场调研","分析商品和关键词"],
  ["marketing-studio","营销工作室","制作商品图片与视频"],["connections","我的连接","配置个人模型和数据源"],
];
const ideas = [
  ["广告诊断","分析以下广告数据，列出浪费预算的关键词、判断依据和建议调整幅度。\n"],
  ["Listing 优化","根据以下商品资料，优化英文标题和五点描述，保留原始规格，不编造功效。\n"],
  ["关键词分组","按搜索意图整理以下关键词，输出分组、投放建议和需要排除的词。\n"],
];
type Run = {id:number;prompt:string;status:string;result:string;created:number};
type Schedule = {id:number;prompt:string;at:string;enabled:number};
type Jobs = {runs:Run[];items?:Schedule[]};

export default function PersonalOps({module}:{module:string}) {
  const { permissions } = useAuth();
  if (module==="store") return <PersonalStore/>;
  if (module==="home") return <section className="account-ops"><header><div>
    <h1>运营工作台</h1><p>选择工具开始工作，个人连接与任务记录按账号保存。</p></div></header>
    <div className="ao-shortcuts">{shortcuts.filter(([path])=>permissions.includes(path)||["market","marketing-studio","connections"].includes(path))
      .map(([path,name,about])=><Link key={path} to={"/"+path} className="ao-box"><strong>{name} <ArrowRight/></strong><p>{about}</p></Link>)}</div>
  </section>;
  return <PersonalTasks auto={module==="automation"}/>;
}

function PersonalStore() {
  const [params,setParams]=useSearchParams();
  const stock = params.get("tab")==="inventory";
  const [ready,setReady] = useState<boolean>();
  const [error,setError] = useState(false);
  useEffect(()=>{api.get("/connections").then(r=>setReady(!!r.data.configured.lingxing_openapi_secret)).catch(()=>setError(true));},[]);
  if(params.get("panel")==="config")return <Navigate replace to="/connections#lingxing_openapi_appid"/>;
  return <section className="account-ops"><header><div><h1><Store/>我的店铺</h1>
    <p>使用当前账号的领星连接，只读查看经营数据。</p></div>
    <div className="ao-actions"><Link to="/connections#lingxing_openapi_appid">配置领星 <ArrowRight/></Link></div></header>
    {ready ? <>
      <div className="ao-actions" style={{marginBottom:16}}>
        <button className={!stock?"ao-primary":""} onClick={()=>setParams({tab:"profit"})}>利润</button>
        <button className={stock?"ao-primary":""} onClick={()=>setParams({tab:"inventory"})}>库存</button>
      </div>
      {stock?<InventoryBoard/>:<ProfitBoard personal/>}
    </>:<div className="ao-box ao-empty">{error?"读取连接失败，请刷新重试":ready===false?"请先配置个人领星 App ID 和 App Secret，再查看利润和库存。":"正在读取连接…"}</div>}
  </section>;
}

function PersonalTasks({auto}:{auto:boolean}) {
  const endpoint = auto?"/personal-ops/automation":"/personal-ops/console";
  const [data,setData] = useState<Jobs>({runs:[]});
  const [prompt,setPrompt] = useState("");
  const [at,setAt] = useState("09:00");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [loading,setLoading] = useState(true);
  const load = useCallback(async()=>{
    try {setData((await api.get<Jobs>(endpoint)).data);}
    catch {setError("读取任务失败，请刷新并检查授权。");}
    finally {setLoading(false);}
  },[endpoint]);
  const active = data.runs.some(r=>r.status==="running");
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{
    if (!active&&!auto)return;
    const timer=window.setInterval(()=>{if(!document.hidden)void load();},active?4000:30000);
    return ()=>window.clearInterval(timer);
  },[active,auto,load]);
  async function change(path="",method="post",body?:object) {
    if(busy)return;
    setBusy(true);setError("");
    try {
      await api.request({url:endpoint+path,method,data:body});
      if(!path)setPrompt("");
      await load();
    } catch(e:any) {
      const detail=e.response?.data?.detail;
      setError(typeof detail==="string"?detail:"操作未确认，请刷新后核对记录。");
    } finally {setBusy(false);}
  }
  return <section className="account-ops">
    <header><div><h1>{auto?<CalendarClock/>:<Sparkles/>}{auto?"自动化":"AI 任务台"}</h1>
      <p>{auto?"每天按北京时间执行，结果保存在本页。":"提交文字任务，分析你提供的商品资料、关键词或广告数据。"}</p></div>
      <div className="ao-actions"><Link to="/connections#assistant_provider">配置文字模型 <ArrowRight/></Link></div>
    </header>
    <div className="ao-box ao-editor">
      <label htmlFor="ao-prompt">{auto?"定时任务内容":"任务描述与资料"}</label>
      <textarea id="ao-prompt" disabled={busy} value={prompt} maxLength={12000} rows={6}
        onChange={e=>setPrompt(e.target.value)} placeholder={auto?"例如，每天为以下产品拟定三条不同角度的推广文案。请在这里附上产品资料。":"输入任务要求并粘贴相关资料，或从下方选一个模板。"}/>
      <div className="ao-actions">{auto?<label>每天 <input type="time" value={at} onChange={e=>setAt(e.target.value)}/></label>:
        ideas.map(([name,text])=><button key={name} disabled={busy} onClick={()=>setPrompt(text+prompt)}>{name}</button>)}
        <button className="ao-primary" style={{marginLeft:"auto"}} disabled={busy||prompt.trim().length<2||(auto&&!at)}
          onClick={()=>change("","post",auto?{prompt,at}:{prompt})}><Send/>{auto?"创建并启用":"提交任务"}</button></div>
      <p>仅使用个人文字模型和填写的资料。执行会消耗模型额度，不会操作店铺或服务器。</p>
    </div>
    {error&&<p role="alert" className="ao-bad">{error}</p>}
    {auto&&<><h2>定时任务</h2>{data.items?.map(t=><div key={t.id} className="ao-box ao-record">
      <strong><Clock/> 每天 {t.at} · {t.enabled?"已启用":"已暂停"}</strong><p>{t.prompt}</p>
      <div className="ao-actions"><button disabled={busy} onClick={()=>change("/"+t.id,"patch",{enabled:!t.enabled})}>{t.enabled?<Pause/>:<Play/>}{t.enabled?"暂停":"启用"}</button>
        <button disabled={busy} onClick={()=>change("/"+t.id+"/run")}>执行一次</button>
        <button disabled={busy} onClick={()=>{if(window.confirm("删除这条定时任务？已生成的记录会保留。"))void change("/"+t.id,"delete");}}><Trash2/>删除</button>
      </div></div>)}{!loading&&!data.items?.length&&<p>还没有定时任务。</p>}</>}
    <h2>运行记录</h2>
    {data.runs.map(r=><article className="ao-box ao-record" key={r.id}>
      <strong className={r.status==="failed"?"ao-bad":r.status==="ok"?"ao-ok":""}>{r.status==="ok"?"已完成":r.status==="running"?"运行中":"失败"}</strong>
      <small>　{new Date(r.created*1000).toLocaleString("zh-CN")}</small>
      <details><summary>{r.prompt.slice(0,60)}</summary><p>{r.prompt}</p></details>
      <p>{r.result}</p></article>)}
    {!data.runs.length&&<div className="ao-box ao-empty">{loading?"加载中…":"任务运行后，结果会显示在这里。"}</div>}
  </section>;
}
