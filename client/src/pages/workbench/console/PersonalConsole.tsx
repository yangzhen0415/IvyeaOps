import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { History, Plus, X } from "lucide-react";
import { api } from "../../../api/client";
import Composer, { type ComposerDoc, type ComposerValue } from "../../../components/console/Composer";
import { errText } from "../../../lib/errText";
import { sceneChips } from "../../../lib/navRegistry";
import { MarkdownReport } from "../../../lib/reportFormat";
import { ConsoleHero } from "./ConsoleViews";
import { useConsoleEntry } from "./useConsoleEntry";
import "./PersonalConsole.css";

type Run = { id: number; prompt: string; status: string; result: string; created: number };
const empty: ComposerValue = { text: "", skill: "", workspace: "个人工作区", approval: "readonly" };
const endpoint = "/personal-ops/console";
const examples: Record<string, string> = {
  "/dashboard": "分析我提供的近 7 天广告数据，找出高花费、低转化的投放并提出调整建议。",
  "/market": "请调研美国站「」的市场规模、竞品与价格带。标出还需要补充的数据。",
  "/playbook": "给「」制定一份美国站推广方案，说明预算分配、节奏和止损条件。",
  "/keywords": "为「」整理美国站关键词策略，按搜索意图分组，给出出价和否词建议。",
  "/listing": "检查以下 Listing 的标题、五点、主图和转化障碍，按优先级列出调整方案。",
  "/tools": "分析「」在美国站的关键词竞争情况，给出可以切入的长尾词。",
};
// These are prompt templates. They grant no access to the boards behind them.
const scenes = sceneChips({ isAdmin: false, permissions: ["listing", "tools"] })
  .map(s => ({ ...s, prompt: examples[s.to] ?? s.prompt }));

export default function PersonalConsole() {
  const [value, setValue] = useState<ComposerValue>(empty);
  const [docs, setDocs] = useState<ComposerDoc[]>([]);
  const [model, setModel] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  const [thread, setThread] = useState<number[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [pendingFiles, setPendingFiles] = useState(0);
  const history = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const uploads = useRef(0);
  const epoch = useRef(0);
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const id = Number(params.get("run"));
  const active = runs.find(row => row.id === id);
  const running = runs.some(row => row.status === "running");
  const scroll = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    const current = ++request.current;
    try {
      const { data } = await api.get<{runs: Run[]}>(endpoint);
      if (current === request.current) setRuns(data.runs);
    } catch (e) { setError(errText(e, "未能加载任务记录")); }
  }, []);
  useEffect(() => {
    void load();
    api.get("/connections").then(({ data }) => {
      if (data.configured.assistant_api_key && data.settings.assistant_provider)
        setModel(data.settings.assistant_model || "");
    }).catch(() => setError("无法读取模型连接，请刷新页面重试"));
  }, [load]);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 2400);
    return () => window.clearInterval(timer);
  }, [running, load]);
  useEffect(() => {
    scroll.current?.querySelector('[data-last="true"]')?.scrollIntoView({ block: "start" });
  }, [active?.id]);
  const clear = useCallback(() => {
    epoch.current++;
    setThread([]); setError(""); setValue(empty); setDocs([]);
  }, []);
  useConsoleEntry({ embedded: false, embedSession: "", resetSignal: 0, location, navigate,
    resetSession: clear, setComposer: setValue });
  const open = (run?: Run) => {
    history.current?.close();
    clear();
    setParams(run ? {run: String(run.id)} : {});
  };
  const attach = async (file: File) => {
    if (file.size > 4 * 1024 * 1024 || !file.size) return setError("请添加不超过 4 MB 的非空文件。");
    if (uploads.current + docs.length >= 4) return setError("每次最多添加 4 份资料。");
    const revision = epoch.current;
    setPendingFiles(++uploads.current);
    setError("");
    try {
      const body = new FormData();
      body.append("file", file);
      const {data} = await api.post(endpoint + "/document", body);
      if (revision === epoch.current) setDocs(old => [...old, {...data, name:file.name, url:"", file}]);
    } catch (e) { if (revision === epoch.current) setError(errText(e, "文件读取失败")); }
    finally { setPendingFiles(--uploads.current); }
  };
  async function submit() {
    if (sending || uploads.current || active?.status === "running") return;
    const prompt = value.text.trim();
    if (prompt.length < 2 || prompt.length > 12000) return setError("请填写 2 至 12000 个字符的任务描述。");
    setSending(true); setError("");
    try {
      const {data} = await api.post<{ id: number }>(endpoint, {
        prompt, operation_skill: value.operationSkill, extensions: value.extensions, goal: value.goal,
        documents: docs.map(d => "【" + d.name + (d.truncated ? "（节选）" : "") + "】\n" + d.text).join("\n\n"),
        previous_id: active?.status === "ok" ? active.id : undefined,
      });
      setThread(old => [...(active ? old.includes(active.id) ? old : [active.id] : []), data.id]);
      setValue(empty); setDocs([]);
      setRuns(old => [{id:data.id, prompt, result:"", status:"running", created:Date.now()/1000}, ...old]);
      setParams({run:String(data.id)}, {replace:true});
      await load();
    } catch (e) { setError(errText(e, "任务提交失败，请检查个人文字模型。")); }
    finally { setSending(false); }
  }
  const editor = <>
    {error && <div role="alert" className="pc-error">{error}</div>}
    <Composer personal personalConfigured={!!model} personalModel={model}
      value={value} onChange={patch => setValue(now => ({...now, ...patch}))}
      onSubmit={submit} busy={sending || active?.status === "running"}
      onNewTask={() => open()} docs={docs} onDocsChange={setDocs} onAttach={attach}
      attaching={!!pendingFiles} scenes={scenes} compact={!!active} autoFocus={!active}
      onStop={active?.status === "running" ? async () => {
        try { await api.post(endpoint + "/" + active.id + "/stop"); await load(); }
        catch (e) { setError(errText(e, "无法停止这个任务")); }
      } : undefined} />
  </>;
  return <div className="cc-page pc-page"><div className="cc-main">
    <div className="pc-actions">
      {(active || value.text) && <button onClick={() => open()} disabled={sending}><Plus size={15}/>新任务</button>}
      <button onClick={() => history.current?.showModal()} disabled={sending}>
        <History size={15}/>历史记录{running && <span className="spin"/>}
      </button>
    </div>
    {!active ? <ConsoleHero embedded={false} composer={editor} scenes={scenes}
      onScene={text => setValue(now => ({...now, text}))}/> : <>
      <div ref={scroll} className="cc-thread scroll-thin">
        <div className="cc-thread-inner">
          {(thread.includes(active.id) ? thread.slice(0,thread.indexOf(active.id)+1) : [active.id]).map(key => {
            const row = runs.find(r => r.id === key);
            return row && <article key={key} className="pc-round" data-last={key === active.id}>
              <div className="cc-user"><div className="cc-user-col"><div className="cc-bubble">{row.prompt}</div></div></div>
              {row.status === "running" ? <div role="status" className="cc-thinking"><span className="spin"/> 正在分析…</div>
                : row.status === "ok" ? <MarkdownReport text={row.result}/> :
                <div className="pc-error">{row.result} <button onClick={() => setValue(v => ({...v, text:row.prompt}))}>重新编辑</button></div>}
            </article>;
          })}
        </div>
      </div>
      <div className="cc-dock">{editor}</div>
    </>}
    <dialog className="pc-history" aria-label="历史记录" ref={history}>
      <header><strong>历史记录</strong><button aria-label="关闭" onClick={() => history.current?.close()}><X size={18}/></button></header>
      {!runs.length && <p>还没有任务记录。</p>}
      {runs.map(run => <button className="pc-run" key={run.id} onClick={() => open(run)}>
        <span>{run.prompt}</span>
        <small>{new Date(run.created*1000).toLocaleString("zh-CN")} · {run.status === "ok" ? "已完成" : run.status === "running" ? "运行中" : run.status === "stopped" ? "已停止" : "失败"}</small>
      </button>)}
    </dialog>
  </div></div>;
}
