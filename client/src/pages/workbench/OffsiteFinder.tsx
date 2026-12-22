import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Search, Square, Download, ExternalLink, RefreshCw, Globe2, Tag, Layers3 } from "lucide-react";
import "./OffsiteFinder.css";
import { cancelOffsiteTask, createOffsiteTask, getOffsiteTask, type OffsiteTask, type OffsiteTarget } from "../../api/offsite";
import { EmptyState } from "../../components/ds";

const CHANNELS = [
  ["deals", "Deal 社区"], ["reddit", "Reddit"], ["youtube", "YouTube"],
  ["tiktok", "TikTok"], ["media", "媒体测评"], ["social", "社交内容"],
] as const;

const STATUS_TEXT: Record<string, string> = {
  queued: "准备检索", running: "正在检索", completed: "检索完成",
  partial: "部分渠道已完成", failed: "自动检索暂不可用", cancelled: "已停止",
  success: "已返回", no_results: "未找到", timeout: "超时",
  rate_limited: "限流", access_failed: "访问受限", not_executed: "未执行",
};

const blank: OffsiteTarget = { mode: "product", asin: "", title: "", brand: "", model: "", domain: "" };

function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadCsv(task: OffsiteTask) {
  const fields = ["title", "snippet", "url", "platform", "relation_scope", "providers", "published_at", "retrieved_at", "level", "reasons"] as const;
  const rows = task.results.map((row) => fields.map((field) => Array.isArray(row[field]) ? (row[field] as string[]).join(" | ") : row[field]));
  const body = "\uFEFF" + [fields, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([body], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `offsite-${task.target.asin || task.target.brand || "brand"}-${new Date().toISOString().slice(0, 10)}.csv`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function OffsiteFinder() {
  const [form, setForm] = useState<OffsiteTarget>(blank);
  const [channels, setChannels] = useState<string[]>([...CHANNELS.map(([key]) => key)]);
  const [depth, setDepth] = useState<"standard" | "deep">("standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [task, setTask] = useState<OffsiteTask | null>(null);
  const [channel, setChannel] = useState<string>("all");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeTask = useRef<string | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  function poll(id: string) {
    timer.current = setTimeout(async () => {
      try {
        const next = await getOffsiteTask(id);
        setTask(next);
        if (next.status === "queued" || next.status === "running") poll(id);
        else { setBusy(false); activeTask.current = null; }
      } catch (err) {
        setBusy(false);
        activeTask.current = null;
        setError((err as Error).message);
      }
    }, 900);
  }

  async function submit(forceRefresh = false) {
    if (!form.asin?.trim() && !(form.title || "").trim() && !(form.brand || "").trim() && !form.domain?.trim()) {
      setError("请填写 ASIN、标题、品牌或域名中的至少一项");
      return;
    }
    setBusy(true); setError(""); setTask(null); setChannel("all");
    try {
      const created = await createOffsiteTask({
        target: { ...form, asin: (form.asin || "").trim().toUpperCase() },
        providers: ["duckduckgo", "slickdeals"], channels, depth, force_refresh: forceRefresh,
      });
      activeTask.current = created.id;
      poll(created.id);
    } catch (err) {
      setBusy(false);
      setError((err as Error).message);
    }
  }

  async function stop() {
    if (!activeTask.current) return;
    try { setTask(await cancelOffsiteTask(activeTask.current)); } catch (err) { setError((err as Error).message); }
    setBusy(false); activeTask.current = null;
    if (timer.current) clearTimeout(timer.current);
  }

  const visible = task?.results.filter((row) => channel === "all" || (row.platform || "").includes(channel)) || [];
  const related = task?.results.filter((row) => row.relation_scope !== "unrelated").length || 0;

  return (
    <div className="offsite-page">
      <header className="offsite-hero">
        <div className="offsite-hero-icon"><Globe2 size={22} aria-hidden="true" /></div>
        <div>
          <h1>站外反查</h1>
          <p>查找 Amazon US 商品或品牌在站外的公开提及、优惠、测评与视频。结果用于寻找线索，不能单独证明竞品已付费推广。</p>
        </div>
      </header>

      <form className="offsite-panel" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
        <div className="offsite-section-title"><Search size={15} />查询对象</div>
        <div className="offsite-fields">
          <label className="offsite-field offsite-field-wide">ASIN<input style={inputStyle} value={form.asin || ""} maxLength={10} placeholder="B0HC7GD2X9" onChange={(event) => setForm({ ...form, asin: event.target.value.toUpperCase() })} /></label>
          <label className="offsite-field offsite-field-wide">商品标题<input style={inputStyle} value={form.title || ""} maxLength={500} placeholder="可选，填写后检索更准确" onChange={(event) => setForm({ ...form, title: event.target.value })} /></label>
          <label className="offsite-field">品牌<input style={inputStyle} value={form.brand || ""} maxLength={120} placeholder="Brand" onChange={(event) => setForm({ ...form, brand: event.target.value })} /></label>
          <label className="offsite-field">型号<input style={inputStyle} value={form.model || ""} maxLength={120} placeholder="可选" onChange={(event) => setForm({ ...form, model: event.target.value })} /></label>
          <label className="offsite-field">品牌域名<input style={inputStyle} value={form.domain || ""} maxLength={253} placeholder="brand.com" onChange={(event) => setForm({ ...form, domain: event.target.value })} /></label>
        </div>
        <fieldset className="offsite-channels">
          <legend><Layers3 size={15} />检索渠道</legend>
          <div className="offsite-chip-row">
            {CHANNELS.map(([key, label]) => (
              <label key={key} className="offsite-chip">
                <input type="checkbox" checked={channels.includes(key)} onChange={(event) => setChannels((current) => event.target.checked ? [...current, key] : current.filter((item) => item !== key))} />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="offsite-actions">
          <label className="offsite-depth">
            检索深度
            <select style={{ ...inputStyle, width: 120 }} value={depth} onChange={(event) => setDepth(event.target.value as "standard" | "deep")}>
              <option value="standard">标准</option>
              <option value="deep">深度</option>
            </select>
          </label>
          <div className="offsite-action-buttons">
            <button type="submit" className="offsite-btn offsite-btn-primary" disabled={busy}>{busy ? "检索中…" : "开始反查"}</button>
            <button type="button" className="offsite-btn" disabled={!busy} onClick={() => void stop()}><Square size={15} />停止</button>
            <button type="button" className="offsite-btn" disabled={busy || !task} onClick={() => void submit(true)}><RefreshCw size={15} />强制刷新</button>
            <button type="button" className="offsite-btn" disabled={!task?.results.length} onClick={() => task && downloadCsv(task)}><Download size={15} />导出 CSV</button>
          </div>
        </div>
        {error && <p role="alert" className="offsite-error">{error}</p>}
      </form>

      {task && (
        <section className="offsite-results" aria-live="polite">
          <div className="offsite-summary">
            <strong><Tag size={15} />{STATUS_TEXT[task.status] || task.status}</strong>
            <span>{task.completed}/{task.total} 个来源 · {task.results.length} 条结果 · {related} 条商品/品牌相关</span>
            {task.identity_message && <small>{task.identity_message}</small>}
          </div>
          <div className="offsite-filters">
            <FilterButton active={channel === "all"} onClick={() => setChannel("all")}>全部渠道</FilterButton>
            {CHANNELS.map(([key, label]) => (
              <FilterButton key={key} active={channel === key} onClick={() => setChannel(key)}>{label}</FilterButton>
            ))}
          </div>
          <div className="offsite-list">
            {visible.map((row) => (
              <article key={row.url || row.title} className="offsite-card">
                <div className="offsite-card-head">
                  <a href={row.url} target="_blank" rel="noopener noreferrer">{row.title || row.url}<ExternalLink size={13} /></a>
                  <span>{row.platform || row.provider} · {STATUS_TEXT[row.level || ""] || row.level}</span>
                </div>
                {row.snippet && <p>{row.snippet}</p>}
                <div className="offsite-tags">
                  {row.relation_scope && <span>关联：{row.relation_scope === "product" ? "商品" : row.relation_scope === "brand" ? "品牌" : "其他候选"}</span>}
                  {row.is_mirror && <span>转载/镜像</span>}
                  {row.published_at && <span>发布：{row.published_at}</span>}
                  {row.reasons?.slice(0, 3).map((reason) => <span key={reason}>{reason}</span>)}
                </div>
              </article>
            ))}
            {!visible.length && (
              <div className="offsite-empty">
                <EmptyState icon="search" title={task.status === "running" || task.status === "queued" ? "正在检索公开网页" : "当前渠道没有结果"} desc="可以切换渠道、补充品牌或标题后重新反查。" />
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function FilterButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return <button type="button" className={`offsite-filter${active ? " active" : ""}`} onClick={onClick} aria-pressed={active}>{children}</button>;
}

const inputStyle: CSSProperties = { padding: "10px 12px", borderRadius: 10, border: "1px solid var(--line, var(--border))", background: "var(--bg)", color: "var(--t)", fontSize: 14, width: "100%" };
