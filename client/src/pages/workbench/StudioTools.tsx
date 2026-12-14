import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { Link, Navigate, useLocation, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Clock3,
  Download,
  ImagePlus,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import axios from "axios";
import { useAuth } from "../../App";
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
  type StudioProject,
  type StudioStatus,
} from "../../api/marketingStudio";
import { STUDIO_TOOLS, type StudioTool } from "./studioToolCatalog";
import "./StudioTools.css";
export { STUDIO_TOOL_SLUGS } from "./studioToolCatalog";



function Reference({ tool }: { tool: StudioTool }) {
  if (tool.slug === "account-generation") return <div className="st-model-placeholder"><Sparkles size={42} /><strong>Mark跨境说</strong><span>输入提示词，创建你的商品视觉</span></div>;
  return (
    <img
      src={"/studio-tools/" + tool.slug + ".webp"}
      alt={tool.title + "示意参考"}
      loading="lazy"
      onError={(event) => {
        const image = event.currentTarget;
        if (!image.dataset.fallback) {
          image.dataset.fallback = "1";
          image.src =
            "https://images.unsplash.com/photo-1608571423902-eed4a5ad8108?auto=format&fit=crop&w=900&q=80";
        }
      }}
    />
  );
}

export function Catalog() {
  return <main className="st-catalog">
    <header className="st-catalog-heading"><h1>把想法，变成好图片。</h1><p>图片编辑、商品套图、A+、服装与产品摄影。全部图片工具都在这里。</p></header>
    <section aria-label="AI 图片"><div className="st-card-grid">{STUDIO_TOOLS.filter(tool=>["AI图片","AI电商"].includes(tool.category)).map(tool=><Link className="st-tool-card" key={tool.slug} to={"/creative-tools/"+tool.slug}><h2>{tool.title}</h2><p>{tool.description}</p><Reference tool={tool}/></Link>)}</div></section>
  </main>;
}

type Pending = { file: File; url: string };
function errorText(error: unknown) {
  if (
    axios.isAxiosError(error) &&
    typeof error.response?.data?.detail === "string"
  )
    return error.response.data.detail;
  return "连接失败，请稍后重试。";
}
function exportText(filename: string, value: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], {
      type: "application/json;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ToolWorkspace({ tool }: { tool: StudioTool }) {
  const { role } = useAuth();
  const [status, setStatus] = useState<StudioStatus>();
  const [brief, setBrief] = useState("");
  const [direction, setDirection] = useState("");
  const [style, setStyle] = useState("自然写实");
  const [size, setSize] = useState("1024x1024");
  const [files, setFiles] = useState<Pending[]>([]);
  const [project, setProject] = useState<StudioProject>();
  const [job, setJob] = useState<StudioJob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<StudioProject[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileRef = useRef(files);
  fileRef.current = files;
  const video = tool.category === "AI视频";
  const prompt = [
    tool.instruction,
    "风格：" + style,
    direction && tool.fields[0].label + "：" + direction,
    brief,
  ]
    .filter(Boolean)
    .join("\n");
  useEffect(() => {
    let active = true;
    studioStatus()
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch((err) => {
        if (active) setError(errorText(err));
      });
    try {
      const saved = JSON.parse(
        localStorage.getItem("mark-studio-draft-" + tool.slug) || "null",
      );
      if (saved) {
        setBrief(saved.brief || "");
        setDirection(saved.direction || "");
        setStyle(saved.style || "自然写实");
        setSize(saved.size || "1024x1024");
      }
    } catch {}
    return () => {
      active = false;
      fileRef.current.forEach((file) => URL.revokeObjectURL(file.url));
    };
  }, [tool.slug]);
  useEffect(() => {
    if (job?.status !== "processing") return;
    let stopped = false;
    const timer = window.setInterval(() => {
      studioJob(job.id)
        .then((next) => {
          if (!stopped) setJob(next);
        })
        .catch((err) => {
          if (!stopped) setError(errorText(err));
        });
    }, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [job?.id, job?.status]);

  function add(incoming: File[]) {
    if (incoming.length + files.length + (project?.assets.length || 0) > 3) {
      setError("每个项目最多三张参考图。");
      return;
    }
    if (
      incoming.some(
        (file) =>
          !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
          file.size > 10 * 1024 * 1024,
      )
    ) {
      setError("请上传10MB以内的PNG、JPG或WebP图片。");
      return;
    }
    setFiles((previous) => [
      ...previous,
      ...incoming.map((file) => ({ file, url: URL.createObjectURL(file) })),
    ]);
    setError("");
  }
  function changeFiles(event: ChangeEvent<HTMLInputElement>) {
    add(Array.from(event.target.files || []));
    event.target.value = "";
  }
  function drop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    add(Array.from(event.dataTransfer.files));
  }
  function newProject() {
    files.forEach((file) => URL.revokeObjectURL(file.url));
    setFiles([]);
    setProject(undefined);
    setJob(undefined);
    setError("");
    setNotice("");
  }
  async function submit(planOnly: boolean) {
    if (busy || job?.status === "processing") return;
    setError("");
    setNotice("");
    if (!brief.trim() && !direction.trim()) {
      setError("请填写产品事实和创作要求。");
      return;
    }
    if (!planOnly && !status?.image_ready) {
      setError("图片模型尚未配置，请联系管理员配置。");
      return;
    }
    if (
      !video &&
      files.length + (project?.assets.length || 0) < tool.minImages
    ) {
      setError("此工具至少需要" + tool.minImages + "张参考图。");
      return;
    }
    setBusy(true);
    try {
      const input = {
        title: tool.title + " · " + (brief || direction).slice(0, 28),
        mode: tool.mode,
        prompt,
        size,
      };
      let current = project
        ? await studioUpdate(project.id, input)
        : await studioCreate(input);
      setProject(current);
      for (const item of files) {
        current = await studioUpload(current.id, item.file, "product");
        setProject(current);
        URL.revokeObjectURL(item.url);
        setFiles((items) => items.filter((file) => file !== item));
      }
      if (planOnly) {
        current = await studioPlan(current.id);
        setProject(current);
        setNotice("策划已保存到项目。");
      } else setJob(await studioGenerate(current.id, prompt, size));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  function saveDraft() {
    try {
      localStorage.setItem(
        "mark-studio-draft-" + tool.slug,
        JSON.stringify({ brief, direction, style, size }),
      );
      setNotice("草稿已保存到当前浏览器；参考图需要重新选择。");
    } catch {
      setError("无法保存草稿，请导出提示词。");
    }
  }
  async function showHistory() {
    setHistoryOpen(true);
    try {
      setHistory(
        (await studioProjects()).filter((item) =>
          item.title.startsWith(tool.title + " · "),
        ),
      );
    } catch (err) {
      setError(errorText(err));
    }
  }
  const disabled = busy || job?.status === "processing";
  return (
    <div className="st-workspace">
      <section className="st-settings" aria-label={tool.title + "参数"}>
        <div className="st-tool-title">
          <h1>{tool.title}</h1>
          <button aria-label="查看历史项目" onClick={() => void showHistory()}>
            <Clock3 size={16} />
          </button>
        </div>
        <label>图片模型</label>
        <div className="st-model-value">
          {status?.image_model || "正在检查配置…"}
        </div>
        <label>
          参考图片
          {tool.minImages > 0 ? "（至少" + tool.minImages + "张）" : "（可选）"}
        </label>
        <button
          className="st-dropzone"
          disabled={disabled}
          onDragOver={(event) => event.preventDefault()}
          onDrop={drop}
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlus size={23} />
          <span>拖入或上传图片</span>
          <small>最多3张，每张10MB</small>
        </button>
        <input
          ref={fileInput}
          hidden
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          onChange={changeFiles}
        />
        <div className="st-reference-list">
          {project?.assets.map((asset) => (
            <img key={asset.id} src={asset.url} alt="已保存参考图" />
          ))}
          {files.map((item, index) => (
            <div key={item.url}>
              <img src={item.url} alt={"参考图" + (index + 1)} />
              <button
                aria-label="移除参考图"
                onClick={() => {
                  URL.revokeObjectURL(item.url);
                  setFiles((items) => items.filter((file) => file !== item));
                }}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        {tool.minImages === 2 && (
          <p className="st-hint">第一张上传人物，第二张上传服装。</p>
        )}
        <label>风格</label>
        <div className="st-style-options">
          {["自然写实", "棚拍商品", "生活方式", "自定义"].map((value) => (
            <button
              className={style === value ? "active" : ""}
              key={value}
              onClick={() => setStyle(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <label htmlFor="st-direction">{tool.fields[0].label}</label>
        <input
          id="st-direction"
          value={direction}
          onChange={(event) => setDirection(event.target.value)}
          maxLength={1200}
          placeholder={tool.fields[0].placeholder}
        />
        <label htmlFor="st-brief">产品事实 / 提示词</label>
        <textarea
          id="st-brief"
          value={brief}
          onChange={(event) => setBrief(event.target.value)}
          maxLength={5000}
          placeholder="描述需要的画面、人物与产品互动、真实卖点和已确认的产品细节。"
        />
        <div className="st-draft-actions">
          <button onClick={saveDraft}>保存草稿</button>
          <button
            onClick={() =>
              exportText(tool.slug + ".json", {
                tool: tool.title,
                style,
                size,
                prompt,
              })
            }
          >
            导出提示词 / 参数
          </button>
          <small>{brief.length}/5000</small>
        </div>

        <label htmlFor="st-size">画幅 / 请求尺寸</label>
        <select
          id="st-size"
          value={size}
          onChange={(event) => setSize(event.target.value)}
        >
          <option value="1024x1024">1:1 · 1024 × 1024</option>
          <option value="1024x1536">2:3 · 1024 × 1536</option>
          <option value="1536x1024">3:2 · 1536 × 1024</option>
        </select>
        {video && (
          <p className="st-hint">
            视频模型尚未接入，此页可生成镜头策划并导出提示词。
          </p>
        )}
        {error && (
          <p className="st-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="st-notice" role="status">
            {notice}
          </p>
        )}
        <button
          className="st-primary"
          disabled={disabled || (!video && !status?.image_ready)}
          onClick={() => void submit(video)}
        >
          {busy ? "正在处理…" : video ? "生成镜头策划" : "生成图片"}
        </button>
        {!video && (
          <button
            className="st-secondary"
            disabled={disabled}
            onClick={() => void submit(true)}
          >
            先生成策划
          </button>
        )}
        {!status?.image_ready && !video && (
          <p className="st-hint">
            图片模型待配置。
            {role === "admin" && <Link to="/hub-settings">配置模型</Link>}
          </p>
        )}
        {project && (
          <button
            className="st-secondary"
            disabled={disabled}
            onClick={newProject}
          >
            新建项目 / 更换参考图
          </button>
        )}
      </section>
      <main className="st-output">
        <header>
          <h2>{tool.title}</h2>
          <p>{tool.description}</p>
        </header>
        {job?.status === "processing" && (
          <p role="status" className="st-notice">
            图片生成中，可稍后在项目历史中查看。
          </p>
        )}
        {job?.status === "failed" && (
          <p role="alert" className="st-error">
            {job.error}
          </p>
        )}
        {job?.warning && <p className="st-hint">{job.warning}</p>}
        {job?.images.length ? (
          <div className="st-output-grid">
            {job.images.map((url, index) => (
              <a
                key={url}
                href={url}
                download={
                  url.startsWith("/api/")
                    ? tool.slug + "-" + index + ".png"
                    : undefined
                }
                target="_blank"
                rel="noreferrer"
              >
                <img src={url} alt={tool.title + "生成结果"} />
                <span>
                  <Download size={15} />
                  下载 / 查看原图
                </span>
              </a>
            ))}
          </div>
        ) : (
          <figure className="st-example">
            <Reference tool={tool} />
            <figcaption>参考效果示意，不代表本次生成结果。</figcaption>
          </figure>
        )}
        {project?.plan && (
          <section className="st-plan">
            <h3>已保存的创作策划</h3>
            <p>{project.plan.summary}</p>
            {project.plan.source === "rule-based" && (
              <p className="st-hint">当前使用规则策划，请核对后使用。</p>
            )}
            {project.plan.shots.map((shot, index) => (
              <details key={index} open>
                <summary>{shot.title}</summary>
                <pre>{shot.prompt}</pre>
                <button
                  onClick={() =>
                    exportText(tool.slug + "-" + index + ".json", shot)
                  }
                >
                  导出这张画面提示词
                </button>
              </details>
            ))}
          </section>
        )}
      </main>
      {historyOpen && (
        <div className="st-dialog-backdrop">
          <section
            role="dialog"
            aria-modal="true"
            aria-label="项目历史"
            className="st-history"
          >
            <header>
              <h2>项目历史</h2>
              <button
                aria-label="关闭项目历史"
                onClick={() => setHistoryOpen(false)}
              >
                <X size={20} />
              </button>
            </header>
            {history.length ? (
              history.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    newProject();
                    setProject(item);
                    setSize(item.size);
                    setDirection("");
                    const storedStyle =
                      item.prompt.match(/(?:^|\n)风格：([^\n]+)/)?.[1];
                    setStyle(storedStyle || "自然写实");
                    setBrief(
                      item.prompt
                        .replace(tool.instruction + "\n", "")
                        .replace(/^风格：[^\n]*\n?/, ""),
                    );
                    setJob(item.jobs[0]);
                    setHistoryOpen(false);
                    setNotice("已打开保存的项目，可继续创作。");
                  }}
                >
                  <strong>{item.title}</strong>
                  <span>
                    {new Date(item.updated * 1000).toLocaleString("zh-CN")}
                  </span>
                </button>
              ))
            ) : (
              <p>暂无已保存项目。</p>
            )}
            <Link to="/marketing-studio">前往营销工作室查看项目</Link>
          </section>
        </div>
      )}
    </div>
  );
}

export default function StudioTools() {
  const { toolSlug } = useParams();
  const location = useLocation();
  const slug = toolSlug || location.pathname.split("/").filter(Boolean).pop();
  const tool = STUDIO_TOOLS.find((item) => item.slug === slug);
  if (tool?.category === "AI视频") return <Navigate replace to={tool.slug === "ai-video-enhancer" ? "/video-tools" : "/video-studio"} />;
  return (
    <div id="studio-tools">
      <div className="st-content">
        {tool ? <ToolWorkspace key={tool.slug} tool={tool} /> : <Catalog />}
      </div>
    </div>
  );
}

