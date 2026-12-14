import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import axios from "axios";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ImagePlus,
  Images,
  Loader2,
  Plus,
  Sparkles,
  WandSparkles,
  Video,
  Scissors,
  X,
} from "lucide-react";
import {
  studioCreate,
  studioGenerate,
  studioJob,
  studioPlan,
  studioProjects,
  studioStatus,
  studioUpdate,
  studioUpload,
  type StudioJob,
  type StudioMode,
  type StudioProject,
  type StudioStatus,
} from "../../api/marketingStudio";
import "./MarketingStudio.css";

const CATEGORIES = [
  "UGC",
  "开箱",
  "新品发布",
  "产品特写",
  "试穿",
  "品牌广告",
  "使用教程",
  "前后对比",
  "卖点展示",
  "痛点与解决",
];
const TOOLS: { mode: StudioMode; title: string; description: string }[] = [
  {
    mode: "marketing",
    title: "营销工作室",
    description: "上传你的产品，选择创作形式，为商品制作完整视觉。",
  },
  {
    mode: "edit",
    title: "AI 图片编辑",
    description: "上传参考图，描述要修改的背景、光线或局部细节。",
  },
  {
    mode: "handheld",
    title: "手持产品图",
    description: "让真实感的人物自然展示产品，保留产品比例和细节。",
  },
  {
    mode: "outfit",
    title: "AI 服装替换",
    description: "上传模特与服装参考图，描述想要的穿搭效果。",
  },
  {
    mode: "pose",
    title: "AI 姿势生成",
    description: "上传人物参考图，描述姿势、视角和画面构图。",
  },
];
const TEMPLATES = [
  {
    title: "自然生活感",
    sub: "真实场景 · 产品体验",
    photo: "photo-1544005313-94ddf0286df2",
    text: "制作自然生活感 UGC 产品展示照片。人物在明亮的居家环境中使用产品，真实肤质，自然光，产品清晰可见。",
  },
  {
    title: "日常好物分享",
    sub: "轻松表达 · 手持展示",
    photo: "photo-1524504388940-b1c1722653e1",
    text: "制作社交平台好物分享风格的商品视觉。人物自然手持产品，简洁居家背景，亲切放松的表情，突出产品的真实使用场景。",
  },
  {
    title: "干净的产品特写",
    sub: "细节质感 · 简洁构图",
    photo: "photo-1608571423902-eed4a5ad8108",
    text: "制作产品特写照片。保留参考产品的外观、颜色和标识，干净背景，柔和侧光，准确展示材质与工艺。",
  },
  {
    title: "品牌生活方式",
    sub: "场景叙事 · 品牌氛围",
    photo: "photo-1490481651871-ab68de25d43d",
    text: "制作有品牌感的生活方式产品照片。简洁柔和的配色，自然环境，精心构图，以真实产品为视觉中心。",
  },
];

type PendingFile = { file: File; role: "product" | "detail"; preview: string };

export default function MarketingStudio() {
  const location = useLocation();
  const [mode, setMode] = useState<StudioMode>("marketing");
  const [category, setCategory] = useState("UGC");
  const [kind, setKind] = useState("产品");
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState("1024x1024");
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [active, setActive] = useState<StudioProject>();
  const [config, setConfig] = useState<StudioStatus>();
  const [tab, setTab] = useState<"explore" | "history">("explore");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [planOpen, setPlanOpen] = useState(false);
  const [selectedShot, setSelectedShot] = useState(0);
  const [shotPrompt, setShotPrompt] = useState("");
  const [job, setJob] = useState<StudioJob>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const productInput = useRef<HTMLInputElement>(null);
  const detailInput = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const currentTool = TOOLS.find((tool) => tool.mode === mode)!;
  useEffect(()=>{setTab(new URLSearchParams(location.search).get("view")==="history" ? "history":"explore");},[location.search]);

  useEffect(() => {
    let mounted = true;
    Promise.all([studioStatus(), studioProjects()])
      .then(([status, history]) => {
        if (mounted) {
          setConfig(status);
          setProjects(history);
        }
      })
      .catch((err) => {
        if (mounted) setError(message(err));
      });
    return () => {
      mounted = false;
    };
  }, []);
  useEffect(
    () => () =>
      filesRef.current.forEach((item) => URL.revokeObjectURL(item.preview)),
    [],
  );
  useEffect(() => {
    if (!job || job.status !== "processing") return;
    let stopped = false;
    const timer = window.setInterval(() => {
      studioJob(job.id)
        .then(async (next) => {
          if (stopped) return;
          setJob(next);
          if (next.status !== "processing") {
            window.clearInterval(timer);
            const refreshed = await studioProjects();
            if (!stopped) setProjects(refreshed);
          }
        })
        .catch((err) => {
          if (!stopped) setError(message(err));
        });
    }, 3500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [job?.id, job?.status]);
  useEffect(() => {
    if (!planOpen) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setPlanOpen(false);
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [planOpen, busy]);

  function message(err: unknown) {
    const detail = axios.isAxiosError(err)
      ? err.response?.data?.detail
      : undefined;
    return typeof detail === "string" ? detail : "连接暂时失败，请稍后重试。";
  }
  async function run(label: string, action: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(label);
    try {
      await action();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy("");
    }
  }
  function reset(nextMode = mode) {
    files.forEach((item) => URL.revokeObjectURL(item.preview));
    setFiles([]);
    setActive(undefined);
    setJob(undefined);
    setPrompt("");
    setError("");
    setMode(nextMode);
    setTab("explore");
    setPlanOpen(false);
  }
  function addFile(
    event: ChangeEvent<HTMLInputElement>,
    fileRole: "product" | "detail",
  ) {
    const incoming = Array.from(event.target.files || []);
    event.target.value = "";
    const limit = config?.max_assets || 3;
    if (incoming.length + files.length + (active?.assets.length || 0) > limit) {
      setError("每个项目最多上传 " + limit + " 张产品与细节参考图。");
      return;
    }
    if (
      incoming.some(
        (file) =>
          !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
          file.size > 10 * 1024 * 1024,
      )
    ) {
      setError("请上传 10MB 以内的 JPG、PNG 或 WebP 图片。");
      return;
    }
    setError("");
    setFiles([
      ...files,
      ...incoming.map((file) => ({
        file,
        role: fileRole,
        preview: URL.createObjectURL(file),
      })),
    ]);
  }
  async function prepare() {
    if (!prompt.trim()) {
      setError("请先描述产品、卖点和你想制作的画面。");
      return;
    }
    await run("正在生成策划…", async () => {
      const input = {
        title: prompt.trim().slice(0, 40),
        mode,
        prompt:
          (mode === "marketing"
            ? "创作形式：" + kind + "；风格：" + category + "。\n"
            : "") + prompt.trim(),
        size,
      };
      let project = active
        ? await studioUpdate(active.id, input)
        : await studioCreate(input);
      setActive(project);
      for (const item of files) {
        project = await studioUpload(project.id, item.file, item.role);
        setActive(project);
        URL.revokeObjectURL(item.preview);
        setFiles((pending) => pending.filter((entry) => entry !== item));
      }
      project = await studioPlan(project.id);
      setActive(project);
      setSelectedShot(0);
      setShotPrompt(project.plan?.shots[0]?.prompt || "");
      setPlanOpen(true);
      setProjects(await studioProjects());
    });
  }
  async function generate() {
    if (!active || !shotPrompt.trim()) return;
    await run("正在提交生成…", async () => {
      const result = await studioGenerate(active.id, shotPrompt, size);
      setJob(result);
      setPlanOpen(false);
      setTab("history");
      setProjects(await studioProjects());
    });
  }
  function openProject(project: StudioProject) {
    files.forEach((item) => URL.revokeObjectURL(item.preview));
    setFiles([]);
    setActive(project);
    setPrompt(
      project.prompt.replace(/^创作形式：[^；]+；风格：[^。]+。\n/, ""),
    );
    setMode(project.mode);
    setSize(project.size);
    setJob(project.jobs[0]);
    setError("");
    if (project.plan) {
      setSelectedShot(0);
      setShotPrompt(project.plan.shots[0]?.prompt || "");
    }
  }
  const assets: { url: string; role: string; id: string }[] = [
    ...(active?.assets || []),
    ...files.map((file, index) => ({
      url: file.preview,
      role: file.role,
      id: "pending-" + index,
    })),
  ];
  const disabled = !!busy || job?.status === "processing";
  return (
    <div id="mark-studio">
      <main className="ms-main">
        <div className="ms-content">
          <header className="ms-hero">
            <span className="ms-eyebrow"><span /> MARK CREATIVE STUDIO</span>
            <h1>{mode === "marketing" ? <>好商品，<span>值得好内容。</span></> : currentTool.title}</h1>
            <p>{mode === "marketing" ? "商品视觉、品牌短片与电商内容，在一个空间完成。" : currentTool.description}</p>
            <div className="ms-create-switch"><button className="active"><Images size={16} />图片创作</button><Link to="/video-studio"><Video size={16} />视频创作 <span>NEW</span></Link></div>
          </header>
          <section className="ms-composer" aria-label="商品视觉创作">
            <div className="ms-composer-label"><strong>今天，想为你的商品创作什么？</strong><span>{prompt.length} / 5800</span></div>
            <div className="ms-compose-top">
              <div className="ms-upload-actions">
                <button
                  title="上传产品参考图"
                  disabled={disabled}
                  onClick={() => productInput.current?.click()}
                >
                  <Plus size={22} />
                  <span>产品</span>
                </button>
                <button
                  title="上传细节或模特参考图"
                  disabled={disabled}
                  onClick={() => detailInput.current?.click()}
                >
                  <ImagePlus size={21} />
                  <span>细节</span>
                </button>
              </div>
              <div className="ms-input-area">
                {mode === "marketing" && (
                  <div className="ms-kind">
                    {["产品", "UGC"].map((value) => (
                      <button
                        key={value}
                        aria-pressed={kind === value}
                        disabled={disabled}
                        onClick={() => setKind(value)}
                      >
                        {value === "产品" && <Images size={13} />}
                        {value}
                      </button>
                    ))}
                  </div>
                )}
                <textarea
                  aria-label="产品描述和创作要求"
                  placeholder={
                    mode === "marketing"
                      ? "描述你的产品、已确认卖点和使用场景。例如：为这盏台灯制作亚马逊套图，保持产品外观一致。"
                      : currentTool.description
                  }
                  value={prompt}
                  maxLength={5800}
                  disabled={disabled}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </div>
            </div>
            {!!assets.length && (
              <div className="ms-assets">
                {assets.map((asset) => (
                  <div key={asset.id}>
                    <img
                      src={asset.url}
                      alt={
                        asset.role === "product" ? "产品参考图" : "细节参考图"
                      }
                    />
                    <span>{asset.role === "product" ? "产品" : "细节"}</span>
                    {asset.id.startsWith("pending-") && (
                      <button
                        aria-label="移除此参考图"
                        onClick={() => {
                          const item = files[Number(asset.id.slice(8))];
                          URL.revokeObjectURL(item.preview);
                          setFiles(files.filter((entry) => entry !== item));
                        }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="ms-compose-bottom">
              <span>
                <Sparkles size={16} />
                {mode === "marketing"
                  ? "商品套图 · 电商视觉策划"
                  : currentTool.title}
              </span>
              <div>
                <select
                  aria-label="图片比例"
                  value={size}
                  disabled={disabled}
                  onChange={(event) => setSize(event.target.value)}
                >
                  <option value="1024x1024">1:1 · 1K</option>
                  <option value="1024x1536">2:3 · 竖图</option>
                  <option value="1536x1024">3:2 · 横图</option>
                </select>
                <button
                  className="ms-primary"
                  disabled={disabled || !prompt.trim()}
                  onClick={() => void prepare()}
                >
                  {busy ? (
                    <Loader2 className="ms-spin" size={17} />
                  ) : (
                    <Sparkles size={17} />
                  )}
                  <span>{busy || "开始策划"}</span>
                  <ArrowRight size={16} />
                </button>
              </div>
            </div>
            <input
              ref={productInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              onChange={(event) => addFile(event, "product")}
            />
            <input
              ref={detailInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              onChange={(event) => addFile(event, "detail")}
            />
          </section>
          <p className="ms-under-composer"><button className="ms-status-button" onClick={()=>setSettingsOpen(true)}><span className={config?.image_ready ? "ms-dot ready" : "ms-dot"} />{config?.image_ready ? "图片模型已连接" : "图片模型待配置"}</button><span>先策划，再确认生成 · 作品仅自己可见</span></p>
          <section className="ms-entry-section" aria-label="创作入口">
            <div className="ms-section-head"><div><span className="ms-eyebrow">CREATE SOMETHING GREAT</span><h2>灵感就位，开始创作</h2></div><Link to="/ai-tools">全部图片工具 <ArrowRight size={15} /></Link></div>
            <div className="ms-entry-grid">
              <Link to="/video-studio" className="ms-entry ms-entry-video"><div className="ms-video-art" aria-hidden="true"><div className="ms-film-frame frame-one" /><div className="ms-film-frame frame-two" /><div className="ms-play"><Video size={34} strokeWidth={1.3} /></div><span>YOUR NEXT<br/>BRAND FILM.</span></div><div className="ms-entry-copy"><small>AI VIDEO · 视频制作</small><h3>让商品，动起来。</h3><p>从文字或产品图，制作你的下一条商品短片。</p><span>开始视频创作 <ArrowRight size={17} /></span></div></Link>
              <Link to="/product-content" className="ms-entry ms-entry-photo"><img src="/studio-tools/ai-product-listing-image-set-generator.webp" alt="商品套图风格示例" loading="lazy"/><div className="ms-entry-copy"><small>PRODUCT CONTENT</small><h3>一件商品，一整套内容。</h3><p>套图、A+ 与 Listing 文案，放进同一个项目。</p><span>创建商品项目 <ArrowRight size={16} /></span></div></Link>
              <Link to="/video-tools" className="ms-entry ms-entry-edit"><div className="ms-edit-art" aria-hidden="true"><Scissors size={32}/><div className="ms-timeline"><i/><i/><i/><i/></div><span>00:00 <b>──────────</b> 00:15</span></div><div className="ms-entry-copy"><small>VIDEO TOOLKIT</small><h3>为每个平台，剪好一版。</h3><p>片段裁剪、横竖画幅与静音处理。</p><span>打开视频工具 <ArrowRight size={16} /></span></div></Link>
            </div>
          </section>
          {error && (
            <div role="alert" className="ms-error">
              {error}
              <button aria-label="关闭错误提示" onClick={() => setError("")}>
                <X size={16} />
              </button>
            </div>
          )}
          {job?.status === "processing" && (
            <div className="ms-progress" role="status">
              <Loader2 className="ms-spin" size={18} />
              <div>
                <strong>正在制作你的商品视觉</strong>
                <p>可以切换查看历史记录，结果会保存到项目中。</p>
              </div>
            </div>
          )}
          {job?.status === "failed" && (
            <div role="alert" className="ms-error">
              {job.error || "图片生成失败，请检查模型配置后重新生成。"}
            </div>
          )}
          {job?.warning && (
            <p className="ms-plan-note" role="status">
              {job.warning}
            </p>
          )}
          {!!job?.images?.length && (
            <div className="ms-results">
              {job.images.map((url, index) => (
                <a key={url} href={url} target="_blank" rel="noreferrer"
                  download={url.startsWith("/api/marketing-studio/assets/") ? "Mark跨境说-" + (index + 1) + ".png" : undefined}>
                  <img src={url} alt={"商品视觉生成结果 " + (index + 1)} />
                  <span>
                    {url.startsWith("/api/marketing-studio/assets/") ? "下载原图" : "查看原图"} <ArrowRight size={14} />
                  </span>
                </a>
              ))}
            </div>
          )}
          <section className="ms-library">
            {active?.plan && (
              <button
                className="ms-view-plan"
                onClick={() => setPlanOpen(true)}
              >
                查看已保存的策划 <ArrowRight size={14} />
              </button>
            )}
            <div className="ms-tabs">
              <button
                className={tab === "explore" ? "active" : ""}
                onClick={() => setTab("explore")}
              >
                图片创作灵感
              </button>
              <button
                className={tab === "history" ? "active" : ""}
                onClick={() => setTab("history")}
              >
                我的图片作品
              </button>
              {active && (
                <button className="ms-new" onClick={() => reset()}>
                  <Plus size={15} />
                  新建项目
                </button>
              )}
            </div>
            {tab === "explore" ? (
              <>
                <div className="ms-categories">
                  {CATEGORIES.map((value) => (
                    <button
                      key={value}
                      className={value === category ? "active" : ""}
                      onClick={() => setCategory(value)}
                    >
                      {value}
                    </button>
                  ))}
                </div>
                <div className="ms-section-head"><h2>{category} · 创作方向</h2><span>示例用于选风格，生成时使用你的产品</span></div>
                <div className="ms-template-grid">
                  {TEMPLATES.map((template) => (
                    <button
                      className="ms-template"
                      key={template.title}
                      onClick={() => {
                        setKind(category === "UGC" ? "UGC" : "产品");
                        setPrompt(
                          "创作类型：" + category + "。" + template.text,
                        );
                      }}
                    >
                      <img
                        loading="lazy"
                        src={
                          "/studio-tools/" + ["product-in-hand", "ai-food-photography", "ai-flat-lay-generator", "ai-relight"][TEMPLATES.indexOf(template)] + ".webp"
                        }
                        alt={template.title + "风格参考"}
                      />
                      <span className="ms-template-type">{category}</span>
                      <div>
                        <h3>{template.title}</h3>
                        <p>{template.sub}</p>
                        <span>
                          使用此创作方向 <ArrowRight size={14} />
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <div className="ms-history">
                {projects.length ? (
                  projects.map((project) => (
                    <button
                      className={
                        "ms-history-card " +
                        (active?.id === project.id ? "chosen" : "")
                      }
                      key={project.id}
                      onClick={() => openProject(project)}
                    >
                      {project.jobs.flatMap((item) => item.images)[0] ||
                      project.assets[0]?.url ? (
                        <img
                          src={
                            project.jobs.flatMap((item) => item.images)[0] ||
                            project.assets[0]?.url
                          }
                          alt="项目预览"
                        />
                      ) : (
                        <div className="ms-project-placeholder">
                          <Images size={26} />
                        </div>
                      )}
                      <div>
                        <h3>{project.title}</h3>
                        <p>
                          {new Date(project.updated * 1000).toLocaleString(
                            "zh-CN",
                          )}
                        </p>
                        <span>
                          {project.jobs[0]?.status === "completed"
                            ? "已完成"
                            : project.jobs[0]?.status === "processing"
                              ? "生成中"
                              : project.jobs[0]?.status === "failed"
                                ? "生成失败"
                                : project.plan
                                  ? "策划已保存"
                                  : "草稿"}
                        </span>
                      </div>
                      <ChevronDown size={17} />
                    </button>
                  ))
                ) : (
                  <div className="ms-empty">
                    <Images size={32} />
                    <h3>开始你的第一个创作</h3>
                    <p>上传产品并填写要求，策划和生成结果会保存在这里。</p>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </main>
      {planOpen && active?.plan && (
        <div className="ms-modal-backdrop">
          <section
            className="ms-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ms-plan-title"
          >
            <div className="ms-modal-head">
              <div>
                <span>确认创作</span>
                <h2 id="ms-plan-title">商品视觉策划</h2>
              </div>
              <button
                aria-label="关闭策划"
                disabled={!!busy}
                onClick={() => setPlanOpen(false)}
              >
                <X size={21} />
              </button>
            </div>
            <p className="ms-plan-summary">{active.plan.summary}</p>
            {active.plan.source === "rule-based" && (
              <p className="ms-plan-note">
                当前使用规则策划，可在下方编辑具体提示词。
              </p>
            )}
            <div className="ms-shot-list">
              {active.plan.shots.map((shot, index) => (
                <button
                  className={selectedShot === index ? "active" : ""}
                  key={index}
                  onClick={() => {
                    setSelectedShot(index);
                    setShotPrompt(shot.prompt);
                  }}
                >
                  <span>
                    {selectedShot === index ? <Check size={16} /> : index + 1}
                  </span>
                  {shot.title}
                </button>
              ))}
            </div>
            <label htmlFor="ms-shot-prompt">画面要求</label>
            <textarea
              id="ms-shot-prompt"
              value={shotPrompt}
              maxLength={10000}
              onChange={(event) => setShotPrompt(event.target.value)}
            />
            <div className="ms-modal-actions">
              <span>每次生成一张 · {size}</span>
              <button
                className="ms-primary"
                disabled={!!busy || !shotPrompt.trim() || !config?.image_ready}
                onClick={() => void generate()}
              >
                {busy ? (
                  <Loader2 className="ms-spin" size={16} />
                ) : (
                  <WandSparkles size={16} />
                )}
                {busy || "确认并生成"}
              </button>
            </div>
            {!config?.image_ready && (
              <p className="ms-plan-note">
                图片模型尚未配置。
                <Link to="/connections">前往我的连接</Link>
              </p>
            )}
            {error && (
              <div role="alert" className="ms-error">
                {error}
              </div>
            )}
          </section>
        </div>
      )}
      {settingsOpen && (
        <div className="ms-modal-backdrop">
          <section
            className="ms-modal ms-config"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ms-config-title"
          >
            <div className="ms-modal-head">
              <h2 id="ms-config-title">AI 模型</h2>
              <button
                aria-label="关闭模型配置"
                onClick={() => setSettingsOpen(false)}
              >
                <X size={21} />
              </button>
            </div>
            <div className="ms-config-row">
              <span>图片模型</span>
              <strong>{config?.image_model || "未配置"}</strong>
            </div>
            <div className="ms-config-row">
              <span>图片生成</span>
              <strong>{config?.image_ready ? "已就绪" : "待配置"}</strong>
            </div>
            <div className="ms-config-row">
              <span>文本策划</span>
              <strong>{config?.text_ready ? "已配置" : "使用规则策划"}</strong>
            </div>
            <p>
              在「我的连接」配置自己的模型凭据。上传图片最多三张，每张不超过 10MB。
            </p>
            <button
              className="ms-view-plan"
              disabled={!!busy}
              onClick={() =>
                void run("正在检查模型…", async () => {
                  setConfig(await studioStatus());
                })
              }
            >
              重新检查配置
            </button>
            <Link className="ms-primary" to="/connections">配置我的模型 <ArrowRight size={16} /></Link>
          </section>
        </div>
      )}
    </div>
  );
}

