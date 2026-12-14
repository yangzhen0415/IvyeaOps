import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, Check, Download, ImagePlus, Layers3, Loader2, Plus, Sparkles, X } from "lucide-react";
import axios from "axios";
import JSZip from "jszip";
import { useAuth } from "../../App";
import { studioJob, studioStatus, type StudioJob, type StudioStatus } from "../../api/marketingStudio";
import { contentCreate, contentGenerate, contentGet, contentPlan, contentProjects, contentSavePlan, contentUpdate, contentUpload, type ContentPlan, type ContentProject, type ContentShot, type ProductBrief } from "../../api/productContent";
import "./ProductContent.css";

const TYPES = [
  ["hero", "白底主图", "干净白底，准确展示商品"], ["benefits", "卖点信息图", "呈现已确认的产品优势"],
  ["lifestyle", "使用场景图", "真实场景与目标用户"], ["detail", "细节特写", "材质、工艺与局部细节"],
  ["dimensions", "尺寸说明图", "使用你提供的真实尺寸"], ["inbox", "包装清单图", "套装物件、配件及数量"],
  ["comparison", "功能对比图", "根据已确认的数据做对比"], ["aplus-brand", "A+ 品牌横幅", "品牌故事与第一印象"],
  ["aplus-feature", "A+ 核心优势", "集中展示产品卖点"], ["aplus-use", "A+ 场景模块", "连接人群与使用场景"],
];
const INITIAL: ProductBrief = { name: "", brand: "", sku: "", facts: "", audience: "", scenes: "", dimensions: "", package: "", keywords: "", brand_story: "", language: "en", marketplace: "US", style: "干净棚拍", outputs: ["hero", "benefits", "lifestyle", "detail", "aplus-brand", "aplus-feature", "aplus-use"] };
type Pending = { file: File; url: string };
function message(err: unknown) { return axios.isAxiosError(err) && typeof err.response?.data?.detail === "string" ? err.response.data.detail : "操作失败，请检查连接后重试。"; }
function download(blob: Blob, filename: string) { const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 3000); }
function latest(project: ContentProject | undefined, shot: string) { return project?.studio.jobs.find(job => job.id === project.jobs[shot]?.[0]); }
function listingText(plan: ContentPlan) {
  const copy = plan.listing;
  return [`# ${copy.title}`, ...copy.bullets.map((line) => "- " + line), "\n## 商品描述", copy.description, "\n## 搜索词", copy.search_terms, "\n## A+ 文案", ...copy.aplus.map((m) => `### ${m.heading}\n${m.body}`)].join("\n\n");
}
async function exportImage(url: string, aplus: boolean) {
  // Letterbox instead of cropping away product details. This is an export canvas, not native model resolution.
  const response = await fetch(url, { credentials: url.startsWith("/api/") ? "same-origin" : "omit" });
  if (!response.ok) throw new Error("图片下载失败");
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement("canvas"); canvas.width = aplus ? 970 : 1600; canvas.height = aplus ? 600 : 1600;
  const context = canvas.getContext("2d"); if (!context) { bitmap.close(); throw new Error("浏览器不支持画布导出"); }
  context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
  context.drawImage(bitmap, (canvas.width - bitmap.width * scale) / 2, (canvas.height - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale); bitmap.close();
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("导出失败")), "image/jpeg", 0.95));
}

export default function ProductContent() {
  const { role } = useAuth(); const [params, setParams] = useSearchParams();
  const [project, setProject] = useState<ContentProject>(); const [projects, setProjects] = useState<ContentProject[]>([]);
  const [brief, setBrief] = useState<ProductBrief>({ ...INITIAL }); const [plan, setPlan] = useState<ContentPlan | null>(null);
  const [files, setFiles] = useState<Pending[]>([]); const [dirty, setDirty] = useState(false); const [planDirty, setPlanDirty] = useState(false);
  const [tab, setTab] = useState("brief"); const [busy, setBusy] = useState(""); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [status, setStatus] = useState<StudioStatus>(); const input = useRef<HTMLInputElement>(null); const stop = useRef(false); const mounted = useRef(true);
  const filesRef = useRef(files); filesRef.current = files;
  const running = project?.studio.jobs.some(job => job.status === "processing") || false;
  const locked = !!busy || running; const id = params.get("project");
  useEffect(() => {
    mounted.current = true;
    studioStatus().then(setStatus).catch(err => setError(message(err)));
    contentProjects().then(setProjects).catch(err => setError(message(err)));
    return () => { mounted.current = false; stop.current = true; filesRef.current.forEach(item => URL.revokeObjectURL(item.url)); };
  }, []);
  useEffect(() => {
    if (!id || project?.id === id) return;
    let active = true;
    contentGet(id).then(value => { if (active) { adopt(value); setTab(value.plan ? "images" : "brief"); } }).catch(err => active && setError(message(err)));
    return () => { active = false; };
  }, [id]);
  useEffect(() => {
    if (!project || !running || busy) return;
    const pid = project.id; let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        await Promise.all(project.studio.jobs.filter(job => job.status === "processing").map(job => studioJob(job.id)));
        const value = await contentGet(pid); if (!cancelled) setProject(value);
      } catch (err) { if (!cancelled) setError(message(err)); }
    }, 4000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [project?.id, running, busy]);
  function adopt(value: ContentProject) { setProject(value); setBrief(value.brief); setPlan(value.plan); setDirty(false); setPlanDirty(false); }
  function field(key: keyof ProductBrief, value: string) { setBrief(current => ({ ...current, [key]: value })); setDirty(true); }
  async function open(value: ContentProject) {
    if (locked) return; setBusy("打开项目"); setError(""); setNotice("");
    try { const saved = await contentGet(value.id); files.forEach(item => URL.revokeObjectURL(item.url)); setFiles([]); adopt(saved); setParams({ project: saved.id }); setTab(saved.plan ? "images" : "brief"); }
    catch (err) { showError(err); } finally { setBusy(""); }
  }
  function fresh() { if (locked) return; files.forEach(item => URL.revokeObjectURL(item.url)); setFiles([]); setProject(undefined); setPlan(null); setBrief({ ...INITIAL }); setDirty(false); setPlanDirty(false); setParams({}); setTab("brief"); setError(""); setNotice(""); }
  function add(incoming: File[]) {
    if (locked) return;
    if (incoming.length + files.length + (project?.studio.assets.length || 0) > 3) { setError("最多上传3张商品与细节参考图。"); return; }
    if (incoming.some(file => !["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)) { setError("请上传10MB以内的PNG、JPG或WebP图片。"); return; }
    setFiles(current => [...current, ...incoming.map(file => ({ file, url: URL.createObjectURL(file) }))]); setError("");
  }
  async function saveBrief() {
    if (!brief.name.trim()) throw new Error("请填写商品名称。");
    if (!brief.outputs.length) throw new Error("请至少选择一种输出内容。");
    let value = project ? dirty ? await contentUpdate(project.id, project.version, brief) : project : await contentCreate(brief);
    setProject(value); setParams({ project: value.id }, { replace: true }); setDirty(false);
    for (const pending of [...files]) {
      value = await contentUpload(value.id, pending.file); setProject(value);
      URL.revokeObjectURL(pending.url); setFiles(current => current.filter(item => item !== pending));
    }
    setPlan(value.plan); setPlanDirty(false); return value;
  }
  function showError(err: unknown) { setError(axios.isAxiosError(err) ? message(err) : err instanceof Error ? err.message : "操作失败"); }
  async function prepare() {
    if (locked) return; setBusy("策划中"); setError(""); setNotice("");
    try { const saved = await saveBrief(); const value = await contentPlan(saved.id, saved.version); adopt(value); setProjects(await contentProjects()); setTab("images"); setNotice("策划已保存，可以逐张调整提示词或编辑 Listing 文案。"); }
    catch (err) { showError(err); } finally { setBusy(""); }
  }
  async function saveEdits() {
    if (!project || !plan) throw new Error("请先完成商品策划。");
    if (dirty || files.length) throw new Error("商品资料有变更，请先重新生成策划。");
    const value = planDirty ? await contentSavePlan(project.id, project.version, plan) : project;
    setProject(value); setPlan(value.plan); setPlanDirty(false); return value;
  }
  async function save() {
    if (locked) return; setBusy("保存中"); setError("");
    try { if (tab === "brief") await saveBrief(); else await saveEdits(); setProjects(await contentProjects()); setNotice("已保存到项目。"); }
    catch (err) { showError(err); } finally { setBusy(""); }
  }
  async function generate(selected?: ContentShot) {
    if (locked || !plan) return;
    if (!status?.image_ready) { setError("请先配置图片模型接口与 Key。"); return; }
    setBusy(selected ? "生成图片" : "批量生成"); stop.current = false; setError(""); setNotice("");
    try {
      let value = await saveEdits();
      const shots = selected ? [selected] : plan.shots.filter(shot => latest(value, shot.id)?.status !== "completed");
      for (let index = 0; index < shots.length; index += 2) {
        if (stop.current || !mounted.current) break;
        const batch = shots.slice(index, index + 2);
        setNotice("正在生成：" + batch.map(shot => shot.title).join("、") + "（最多两张并行）");
        const results = await Promise.allSettled(batch.map(async shot => {
          try {
            let job = await contentGenerate(value.id, shot.id, value.version);
            const started = Date.now();
            while (job.status === "processing" && mounted.current) {
              if (Date.now() - started > 12 * 60 * 1000) throw new Error("任务仍在处理中，已暂停后续提交，请稍后查看项目。");
              await new Promise(resolve => window.setTimeout(resolve, 3500));
              if (!mounted.current) return;
              job = await studioJob(job.id);
            }
            if (job.status === "failed") throw new Error(job.error || "图片生成失败，已暂停后续提交。");
          } catch (error) { stop.current = true; throw error; }
        }));
        if (!mounted.current) break;
        value = await contentGet(value.id); setProject(value);
        const failed = results.find(result => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
      }
      if (mounted.current) { setNotice(stop.current ? "已停止后续提交，已生成图片保留在项目中。" : "本次图片任务已完成。"); setProjects(await contentProjects()); }
    } catch (err) { if (mounted.current) showError(err); } finally { if (mounted.current) setBusy(""); }
  }
  async function exportAll() {
    if (!plan || !project) return; setBusy("导出中"); setError("");
    try {
      const zip = new JSZip(); const missing: string[] = [];
      zip.file("listing.md", listingText(plan)); zip.file("project.json", JSON.stringify({ brief, plan }, null, 2));
      for (const shot of plan.shots) {
        const job = latest(project, shot.id); const image = job?.images[0];
        if (!image || job.status !== "completed") continue;
        try { zip.file(shot.id + ".jpg", await exportImage(image, shot.id.startsWith("aplus-"))); } catch { missing.push(shot.title); }
      }
      zip.file("README.txt", "Mark跨境说 商品内容导出\nListing：1600×1600；A+：970×600。等比放入白色画布，非模型原生分辨率。\n发布前请核对商品事实、文字、尺寸和对应类目规则。此工具不直接发布到卖家后台。\n" + (missing.length ? "以下图片未成功下载，请从项目中手动下载：" + missing.join("、") : ""));
      download(await zip.generateAsync({ type: "blob" }), "Mark-" + (brief.sku || "product") .replace(/[^\w-]/g, "_") + ".zip");
      setNotice(missing.length ? "已导出；部分图片下载失败，详情见压缩包 README。" : "已导出文案、策划和可用图片。");
    } catch (err) { showError(err); } finally { setBusy(""); }
  }
  function changeShot(index: number, prompt: string) { if (!plan) return; setPlan({ ...plan, shots: plan.shots.map((shot, i) => i === index ? { ...shot, prompt } : shot) }); setPlanDirty(true); }
  const done = plan?.shots.filter(shot => latest(project, shot.id)?.status === "completed").length || 0;
  return <div id="product-content">
    <header className="pc-header"><Link to="/" className="pc-brand"><b>M</b>Mark跨境说</Link><span>商品内容工作室</span><Link to="/ai-tools">AI 工具大全 <ArrowRight size={15} /></Link></header>
    <aside className="pc-sidebar"><Link className="pc-return" to="/"><ArrowLeft size={15} />返回运营工作台</Link><button className="pc-new" disabled={locked} onClick={fresh}><Plus size={17} />新建商品项目</button><p className="pc-eyebrow">我的商品项目</p><div className="pc-projects">{projects.length ? projects.map(item => <button key={item.id} disabled={locked} className={project?.id === item.id ? "active" : ""} onClick={() => open(item)}><Layers3 size={17} /><span><strong>{item.brief.name}</strong><small>{item.brief.sku || item.brief.marketplace} · {new Date(item.updated * 1000).toLocaleDateString("zh-CN")}</small></span></button>) : <p>上传第一件商品，建立你的内容项目。</p>}</div><div className="pc-sidebar-foot"><Link to="/marketing-studio">营销工作室</Link><Link to="/ai-tools">独立图片工具</Link><small>一个 SKU · 一套完整内容</small></div></aside>
    <main className="pc-main"><div className="pc-heading"><div><div className="pc-eyebrow">PRODUCT CONTENT STUDIO</div><h1>一张产品图，一套商品内容<span>。</span></h1><p>把商品资料、Listing 套图、A+ 模块和文案放在同一个项目里。</p></div><Sparkles className="pc-heading-spark" size={48} /></div>
      <nav className="pc-steps">{[["brief", "01", "商品资料"], ["images", "02", "套图与 A+"], ["copy", "03", "Listing 文案"]].map(([key, n, label]) => <button key={key} className={tab === key ? "active" : ""} disabled={!!busy || (key !== "brief" && !plan)} onClick={() => setTab(key)}><span>{n}</span>{label}{key === "brief" && project && <Check size={14} />}</button>)}<div className="pc-step-actions">{project && <button disabled={locked} onClick={() => void save()}>保存{dirty || planDirty ? " *" : ""}</button>}{plan && <button disabled={locked} onClick={() => void exportAll()}><Download size={15} />导出内容包</button>}</div></nav>
      {error && <div className="pc-error" role="alert">{error}</div>}{notice && <div className="pc-notice" role="status">{busy && <Loader2 className="pc-spin" size={15} />}{notice}</div>}
      {tab === "brief" ? <div className="pc-brief-layout"><section className="pc-panel"><div className="pc-section-title"><span>01</span><h2>上传真实商品图</h2></div><p className="pc-muted">主体清晰、配件完整。支持 PNG / JPG / WebP，最多 3 张，每张 10MB。</p><button className="pc-upload" disabled={locked} onClick={() => input.current?.click()} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); add(Array.from(event.dataTransfer.files)); }}><ImagePlus size={32} /><strong>拖入商品图，或点击上传</strong><span>主视图 / 细节图 / 包装参考图</span></button><input ref={input} type="file" hidden multiple accept="image/png,image/jpeg,image/webp" onChange={(event: ChangeEvent<HTMLInputElement>) => { add(Array.from(event.target.files || [])); event.target.value = ""; }} /><div className="pc-references">{project?.studio.assets.map(asset => <img key={asset.id} src={asset.url} alt="已保存商品图" />)}{files.map(item => <div key={item.url}><img src={item.url} alt={item.file.name} /><button disabled={locked} aria-label="移除待上传图片" onClick={() => { URL.revokeObjectURL(item.url); setFiles(current => current.filter(value => value !== item)); }}><X size={14} /></button></div>)}</div><p className="pc-muted">已保存的参考图保留在项目中。需要完全更换商品时，请新建项目。</p><div className="pc-tip"><Sparkles size={18} /><p>让每张图说同一种品牌语言。先补全商品事实，再选择需要的画面；缺失的规格不会被当作事实填入。</p></div></section>
      <section className="pc-panel pc-brief-form"><div className="pc-section-title"><span>02</span><h2>告诉我们，这是什么商品</h2></div><fieldset disabled={locked}><div className="pc-fields"><label>商品名称 *<input value={brief.name} maxLength={120} placeholder="例如：便携不锈钢保温杯" onChange={event => field("name", event.target.value)} /></label><label>品牌<input value={brief.brand} maxLength={80} placeholder="你的品牌名称" onChange={event => field("brand", event.target.value)} /></label><label>SKU<input value={brief.sku} maxLength={80} placeholder="用于识别和导出" onChange={event => field("sku", event.target.value)} /></label><label>目标站点<select value={brief.marketplace} onChange={event => field("marketplace", event.target.value)}>{["US", "UK", "DE", "JP", "FR", "ES", "IT", "CA", "AU"].map(value => <option key={value}>{value}</option>)}</select></label><label>输出语言<select value={brief.language} onChange={event => field("language", event.target.value)}>{[["en", "English"], ["zh", "简体中文"], ["de", "Deutsch"], ["ja", "日本語"], ["fr", "Français"], ["es", "Español"], ["it", "Italiano"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>视觉风格<select value={brief.style} onChange={event => field("style", event.target.value)}>{["干净棚拍", "自然生活方式", "高级极简", "明亮活力"].map(value => <option key={value}>{value}</option>)}</select></label></div><label>真实卖点与产品资料<textarea value={brief.facts} maxLength={1600} rows={4} placeholder="逐行填写材质、功能、差异点；只填写已确认的内容。" onChange={event => field("facts", event.target.value)} /></label><div className="pc-fields"><label>目标人群<input value={brief.audience} maxLength={400} placeholder="谁会使用它？" onChange={event => field("audience", event.target.value)} /></label><label>使用场景<input value={brief.scenes} maxLength={600} placeholder="在哪里、如何使用？" onChange={event => field("scenes", event.target.value)} /></label></div><details><summary>补充尺寸、包装与品牌资料</summary>{([ ["dimensions", "真实尺寸与单位", 400], ["package", "包装包含物与数量", 600], ["keywords", "关键词", 400], ["brand_story", "品牌故事", 600] ] as const).map(([key, label, max]) => <label key={key}>{label}<textarea rows={2} maxLength={max} value={brief[key]} onChange={event => field(key, event.target.value)} /></label>)}</details><h3>选择本次输出 <small>{brief.outputs.length} 张</small></h3><div className="pc-output-options">{TYPES.map(([key, title, desc]) => <label key={key} className={brief.outputs.includes(key) ? "selected" : ""}><input type="checkbox" checked={brief.outputs.includes(key)} onChange={event => { setBrief(current => ({ ...current, outputs: TYPES.map(([id]) => id).filter(id => id === key ? event.target.checked : current.outputs.includes(id)) })); setDirty(true); }} /><span><strong>{title}</strong><small>{desc}</small></span></label>)}</div></fieldset><button className="pc-primary pc-full" disabled={locked || !brief.name.trim() || !brief.outputs.length} onClick={() => void prepare()}>{busy ? <Loader2 size={18} className="pc-spin" /> : <Sparkles size={18} />}生成内容策划<ArrowRight size={16} /></button><p className="pc-muted">先生成策划，不消耗图片调用。接入文本模型后可自动润色及翻译文案。</p></section></div>
      : plan && <><div className="pc-plan-summary"><div><strong>{brief.brand ? brief.brand + " · " : ""}{brief.name}</strong><p>{plan.summary}</p><span>{plan.source === "ai" ? "AI 策划" : plan.source === "edited" ? "已人工编辑" : "规则草稿 · 尚未自动翻译"} · {brief.marketplace} · {brief.language.toUpperCase()} · {plan.shots.length} 张画面</span></div>{tab === "images" && <div className="pc-generate-actions"><button className="pc-primary" disabled={locked || !status?.image_ready || dirty || !!files.length || !project?.studio.assets.length} onClick={() => void generate()}><Sparkles size={17} />生成未完成图片 ({done}/{plan.shots.length})</button>{busy === "批量生成" && <button onClick={() => { stop.current = true; setNotice("当前图片完成后将停止后续提交。"); }}>停止后续提交</button>}</div>}</div>{!status?.image_ready && <p className="pc-model-note">图片模型尚未配置，暂可编辑策划和导出文案。{role === "admin" && <Link to="/hub-settings">配置图片模型</Link>}</p>}{(dirty || files.length > 0) && <p className="pc-model-note">商品资料有未应用的变更，请返回商品资料重新生成策划。</p>}{!project?.studio.assets.length && <p className="pc-model-note">出图前请先在商品资料中上传至少一张真实商品图。</p>}
      {tab === "images" ? <><p className="pc-muted pc-export-note">Listing 导出画布 1600×1600，A+ 导出画布 970×600；等比放置并补白。请人工检查文字、商品细节和平台要求后发布。</p><div className="pc-canvas">{plan.shots.map((shot, index) => { const job = latest(project, shot.id); return <article className="pc-shot" key={shot.id}><div className="pc-shot-heading"><span>{String(index + 1).padStart(2, "0")}</span><h3>{shot.title}</h3><small>{shot.id.startsWith("aplus-") ? "A+ 模块" : "Listing 图"}</small></div><div className={"pc-shot-preview" + (shot.id.startsWith("aplus-") ? " wide" : "")}>{job?.images[0] ? <img src={job.images[0]} alt={shot.title + "生成结果"} /> : <div><Layers3 size={35} /><strong>{shot.title}</strong><span>{job?.status === "processing" ? "正在生成，可稍后回来查看" : "确认提示词后生成"}</span></div>}</div>{job?.status === "failed" && <p className="pc-error">{job.error || "生成失败，可重试"}</p>}{job?.warning && <p className="pc-muted">{job.warning}</p>}<details><summary>编辑本张画面提示词{planDirty ? " *" : ""}</summary><textarea disabled={locked} rows={7} maxLength={9500} value={shot.prompt} onChange={event => changeShot(index, event.target.value)} /></details><footer><button disabled={locked || !status?.image_ready || dirty || !!files.length || !project?.studio.assets.length} onClick={() => void generate(shot)}>{job?.status === "completed" ? "重新生成" : "生成这一张"}</button>{job?.status === "completed" && job.images[0] && <a href={job.images[0]} target="_blank" rel="noreferrer">查看原图 ↗</a>}</footer></article>; })}</div></>
      : <section className="pc-panel pc-copy"><fieldset disabled={locked}><label>商品标题<input maxLength={1000} value={plan.listing.title} onChange={event => { setPlan({ ...plan, listing: { ...plan.listing, title: event.target.value } }); setPlanDirty(true); }} /></label><h3>五点描述</h3>{Array.from({ length: 5 }, (_, index) => <label key={index}>卖点 {index + 1}<textarea rows={2} maxLength={2000} value={plan.listing.bullets[index] || ""} onChange={event => { const bullets = Array.from({ length: 5 }, (_, i) => i === index ? event.target.value : plan.listing.bullets[i] || ""); setPlan({ ...plan, listing: { ...plan.listing, bullets } }); setPlanDirty(true); }} /></label>)}{([ ["description", "商品描述", 6000], ["search_terms", "后台搜索词（请自行检查字节限制）", 1000] ] as const).map(([key, label, max]) => <label key={key}>{label}<textarea rows={key === "description" ? 5 : 2} maxLength={max} value={plan.listing[key]} onChange={event => { setPlan({ ...plan, listing: { ...plan.listing, [key]: event.target.value } }); setPlanDirty(true); }} /></label>)}<h3>A+ 模块文案</h3>{plan.listing.aplus.map((module, index) => <div key={index} className="pc-copy-module"><label>模块标题<input value={module.heading} maxLength={250} onChange={event => { setPlan({ ...plan, listing: { ...plan.listing, aplus: plan.listing.aplus.map((value, i) => i === index ? { ...value, heading: event.target.value } : value) } }); setPlanDirty(true); }} /></label><label>模块正文<textarea rows={3} maxLength={2500} value={module.body} onChange={event => { setPlan({ ...plan, listing: { ...plan.listing, aplus: plan.listing.aplus.map((value, i) => i === index ? { ...value, body: event.target.value } : value) } }); setPlanDirty(true); }} /></label></div>)}</fieldset><div className="pc-copy-actions"><button className="pc-primary" disabled={locked} onClick={() => void save()}>保存文案</button><button disabled={locked} onClick={() => download(new Blob([listingText(plan)], { type: "text/markdown;charset=utf-8" }), "listing.md")}><Download size={16} />下载 Markdown</button></div></section>}</>}
      {busy && <div className="pc-busy" role="status"><Loader2 className="pc-spin" size={16} />{busy}…</div>}
    </main>
  </div>;
}
