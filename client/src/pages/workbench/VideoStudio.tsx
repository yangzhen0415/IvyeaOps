import { useEffect, useRef, useState } from "react";
import { useVideoConfig, VideoConnection, videoErrorDetail } from "./VideoConnection";
import { Link, useSearchParams } from "react-router-dom";
import { VIDEO_TEMPLATES } from "./videoTemplateCatalog";
import { ArrowLeft, ArrowRight, Video, ImagePlus, Loader2, SlidersHorizontal, Trash2, Download, Sparkles } from "lucide-react";
import axios from "axios";
import "./VideoStudio.css";

type Job = { id: string; prompt: string; status: string; result: string; created: number; error?: string };
const PROMPT_LIMIT = 1500;
const ACTIVE = ["PENDING", "RUNNING", "SUBMITTING"];
const STATUS: Record<string,string> = { PENDING:"排队中", RUNNING:"生成中", SUCCEEDED:"已完成", FAILED:"生成失败", SUBMITTING:"提交中", CANCELED:"已取消", UNKNOWN:"任务已过期" };
const IDEAS = [
  {title:"产品特写", text:"以参考商品为主体，保留外观和颜色。柔和侧光下，镜头缓慢推进，展示材质和细节，背景简洁。"},
  {title:"生活方式", text:"在明亮、自然的生活场景中展示商品。镜头缓慢横移，柔和日光，产品完整清晰，保留真实外观，不添加文字。"},
  {title:"品牌短片", text:"制作简洁的商品品牌短片。干净背景，流畅运镜，先展示商品全貌，再转向细节。保留产品原貌，不编造功效。"},
];
function errorMessage(e: unknown, fallback: string) {
  return videoErrorDetail(axios.isAxiosError(e) && typeof e.response?.data?.detail === "string" ? e.response.data.detail : fallback);
}
export default function VideoStudio() {
  const [query]=useSearchParams();
  const template=VIDEO_TEMPLATES.find(t=>t.id===query.get("template"));
  const [tab,setTab]=useState<"guide"|"works">("guide");
  useEffect(()=>{if(template){setPrompt(template.prompt);setTab("guide");}},[template?.id]);
  const [jobs,setJobs] = useState<Job[]>([]);
  const [prompt,setPrompt] = useState("");
  const promptLength = Array.from(prompt.trim()).length;
  const overLimit = promptLength > PROMPT_LIMIT;
  const [size,setSize] = useState("1280*720");
  const [duration,setDuration] = useState(5);
  const videoConfig = useVideoConfig();
  const ready = videoConfig.state === "ready";
  const [busy,setBusy] = useState(false);
  const [uploading,setUploading] = useState(false);
  const [error,setError] = useState("");
  const [imageId,setImageId] = useState("");
  const [preview,setPreview] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const previewRef = useRef("");
  const load = async () => { const r=await axios.get<Job[]>("/api/video-studio/jobs"); setJobs(r.data); };
  useEffect(() => {
    let live=true;
    axios.get<Job[]>("/api/video-studio/jobs").then(r=>{if(live)setJobs(r.data);}).catch(()=>{if(live)setError("无法读取历史记录");});
    return ()=>{live=false;URL.revokeObjectURL(previewRef.current);};
  },[]);
  useEffect(() => {
    if(!jobs.some(j=>ACTIVE.includes(j.status)))return;
    let running=false, live=true;
    const timer=window.setInterval(async()=>{
      if(running)return;running=true;
      try {
        const outcomes=await Promise.allSettled(jobs.filter(j=>["PENDING","RUNNING"].includes(j.status)).map(j=>axios.get("/api/video-studio/jobs/"+j.id)));
        if(live){await load();if(outcomes.some(o=>o.status==="rejected"))setError("部分任务查询暂时失败，稍后自动重试。请勿重复提交。");}
      } catch {if(live)setError("任务查询暂时失败，稍后自动重试");}
      finally {running=false;}
    },15000);
    return ()=>{live=false;window.clearInterval(timer);};
  },[jobs]);
  async function upload(file: File) {
    if(file.size>10*1024*1024 || !["image/png","image/jpeg","image/webp"].includes(file.type)){setError("请选择10MB以内的JPG、PNG或WebP图片");return;}
    setUploading(true);setError("");
    try {
      const form=new FormData();form.append("file",file);
      const r=await axios.post("/api/video-studio/images",form);
      if(imageId)await axios.delete("/api/video-studio/images/"+imageId).catch(()=>{});
      URL.revokeObjectURL(previewRef.current);const next=URL.createObjectURL(file);previewRef.current=next;setPreview(next);setImageId(r.data.id);
    } catch(e){setError(errorMessage(e,"参考图上传失败，请检查格式和大小"));}
    finally{setUploading(false);}
  }
  async function removeImage(){
    try{await axios.delete("/api/video-studio/images/"+imageId);setImageId("");URL.revokeObjectURL(previewRef.current);previewRef.current="";setPreview("");}
    catch(e){setError(errorMessage(e,"移除参考图失败，请重试"));}
  }
  async function submit(){
    if(busy || overLimit)return;setBusy(true);setError("");
    try{await axios.post("/api/video-studio/jobs",{prompt:prompt.trim(),size,duration,image_id:imageId},{timeout:90000});await load();setTab("works");}
    catch(e){setError(errorMessage(e,"提交未确认，请先刷新作品记录，避免重复提交产生费用"));await load().catch(()=>{});}
    finally{setBusy(false);}
  }
  async function removeJob(id:string){try{await axios.delete("/api/video-studio/jobs/"+id);await load();}catch(e){setError(errorMessage(e,"删除失败，请重试"));}}
  return <div className="vs">
    <header><Link to="/marketing-studio"><ArrowLeft size={15}/>营销工作室</Link><strong>Mark跨境说 <span>/ 视频创作</span></strong><Link to="/connections"><SlidersHorizontal size={15}/>我的连接</Link></header>
    <main>
      <Link className="vs-back" to="/video-templates"><ArrowLeft size={17}/>返回视频制作模板</Link>
      <div className="vs-page-heading"><div><p className="vs-eyebrow">MARK VIDEO STUDIO</p><h1>{template?.title||"自由视频创作"}</h1><p>{template?.description||"一个创意，一张产品图。把商品的故事，变成下一条短片。"}</p></div><span className="vs-provider">通义万相 · WAN 2.6</span></div>
      <div className="vs-layout">
        <section className="vs-composer">
          <div className="vs-instruction"><span>制作讲解</span><h2>{template?"如何制作这条视频？":"从画面描述开始"}</h2><p>{template?.guide||"输入画面、主体动作和镜头方向。也可以上传一张商品图，固定主体的外观与构图。先从简单、平稳的镜头开始，再逐步调整。"}</p><ol><li>上传清晰参考图，保留主体完整边缘。</li><li>描述一个主要动作，说明镜头如何移动。</li><li>确认参数后生成，在右侧查看进度与下载作品。</li></ol></div>
          <div className="vs-section-title"><h2>{imageId?"图生视频":"文生视频"}</h2><span>WAN 2.6</span></div>
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)void upload(file);}}/>
          <div className="vs-upload">
            {preview?<><img src={preview} alt="你的商品参考图"/><div><strong>商品参考图已上传</strong><p>保持商品外观，比例跟随原图。</p><button type="button" className="vs-quiet" disabled={busy||uploading} onClick={()=>void removeImage()}>移除图片</button></div></>:<button className="vs-upload-button" disabled={busy||uploading} onClick={()=>fileInput.current?.click()}>{uploading?<Loader2 className="vs-spin" size={25}/>:<ImagePlus size={25}/>}<strong>{uploading?"正在上传…":(template?.requirement||"添加商品参考图")}</strong><span>可选 · JPG / PNG / WebP · 10MB 内 · 宽高至少360px</span></button>}
          </div>
          <label>画面与镜头描述<textarea value={prompt} aria-invalid={overLimit} aria-describedby="video-prompt-help" onChange={e=>setPrompt(e.target.value)} placeholder="描述场景、产品细节和镜头运动。例如，镜头在自然光下缓慢推进，展示商品的材质与设计。" disabled={busy}/></label>
          <div className="vs-prompt-foot"><span>选一个方向开始</span><span>{promptLength}/{PROMPT_LIMIT}</span></div>
          <div id="video-prompt-help" aria-live="polite">{overLimit && <aside className="vs-error">万相 2.6 最多支持 {PROMPT_LIMIT} 个字符。请精简 {promptLength-PROMPT_LIMIT} 个字符后再生成，原文已保留。</aside>}</div>
          <div className="vs-ideas">{IDEAS.map(i=><button key={i.title} disabled={busy} onClick={()=>setPrompt(i.text)}><Sparkles size={11}/>{i.title}</button>)}</div>
          <div className="vs-fields"><label>{imageId?"画幅 · 跟随参考图":"视频画幅"}<select disabled={!!imageId||busy} value={size} onChange={e=>setSize(e.target.value)}><option value="1280*720">横屏 16:9</option><option value="720*1280">竖屏 9:16</option></select></label><label>视频时长<select value={duration} disabled={busy} onChange={e=>setDuration(Number(e.target.value))}>{[5,10,15].map(n=><option key={n} value={n}>{n} 秒</option>)}</select></label></div>
          {template?.unavailable&&<aside role="status">此模板的专用能力尚未接入，当前可查看制作说明。<Link to="/video-studio">使用自由视频创作</Link></aside>}
          <VideoConnection {...videoConfig} />
          <p className="vs-cost">每次提交会使用你自己的云端模型额度，按服务商计费。生成通常需要数分钟，关闭电脑后云端仍会继续。</p>
          <button className="vs-generate" disabled={template?.unavailable||!ready||busy||uploading||overLimit||promptLength<4||jobs.filter(j=>ACTIVE.includes(j.status)).length>=2} onClick={()=>void submit()}>{busy?<Loader2 className="vs-spin" size={17}/>:<Video size={17}/>} {busy?"正在提交…":"生成视频"}<ArrowRight size={16}/></button>
          {error&&<aside className="vs-error" role="alert">{error}</aside>}
        </section>
        <section className="vs-history"><div className="vs-work-tabs" role="tablist" aria-label="示例与作品"><button role="tab" aria-selected={tab==="guide"} onClick={()=>setTab("guide")}>模板讲解</button><button role="tab" aria-selected={tab==="works"} onClick={()=>setTab("works")}>我的作品 <span>{jobs.length}</span></button></div>
          {tab==="guide"&&<div className="vs-example"><div className="vs-example-image"><img src={template?.cover||"/studio-tools/ai-unboxing-video-generator.webp"} alt="模板场景示意，非生成视频"/><span>场景示意 · 非视频成片</span></div><h2>{template?.title||"把想法变成动态画面"}</h2><p>{template?.description||"支持文字生成视频，或使用一张参考图引导画面。"}</p><div className="vs-tip-grid"><div><strong>参考素材</strong><p>JPG / PNG / WebP，10MB 以内，宽高至少 360px。</p></div><div><strong>镜头建议</strong><p>推进、横移或轻微环绕，选择一个清晰的运镜方向。</p></div><div><strong>生成说明</strong><p>5、10 或 15 秒；图生视频的比例跟随参考图。</p></div><div><strong>素材与费用</strong><p>使用本人拥有使用权的素材；提交后按当前视频服务商计费。</p></div></div><p className="vs-note">模板提供提示词和制作方向，不承诺精确复现示意图。生成通常需要数分钟，作品与记录仅当前账号可见。</p><button className="vs-quiet" onClick={()=>setTab("works")}>查看我的作品与任务进度 <ArrowRight size={16}/></button></div>}
          {tab==="works"&&<><div className="vs-section-title"><h2>我的视频 <span>{jobs.length}</span></h2><button className="vs-quiet" onClick={()=>void load().catch(()=>setError("刷新失败"))}>刷新</button></div>
          {!jobs.length&&<div className="vs-empty"><div className="vs-empty-art"><Video size={45} strokeWidth={1.1}/></div><h3>你的下一条商品短片</h3><p>从左侧描述开始，让创意成为作品。</p><span>作品与生成记录仅自己可见</span></div>}
          {jobs.map(j=><article key={j.id}><div className="vs-job-heading"><span className={"vs-status "+j.status}>{ACTIVE.includes(j.status)&&<Loader2 className="vs-spin" size={12}/>} {STATUS[j.status]||j.status}</span><button className="vs-icon-button" title="删除视频与记录" aria-label="删除视频与记录" disabled={ACTIVE.includes(j.status)} onClick={()=>void removeJob(j.id)}><Trash2 size={15}/></button></div><p>{j.prompt}</p><small>{new Date(j.created*1000).toLocaleString("zh-CN")}</small>{j.status==="FAILED"&&<p className="vs-job-note">{videoErrorDetail(j.error) || "这条记录没有具体失败信息。请先在百炼确认任务状态，避免重复提交。"}</p>}{j.result&&<><video controls preload="metadata" src={j.result}/><a className="vs-download" href={j.result} download><Download size={14}/>保存视频</a></>}</article>)}
          </>}
        </section>
      </div><footer className="vs-footer">需要剪短、换画幅或静音？<Link to="/video-tools">打开视频工具 <ArrowRight size={13}/></Link></footer>
    </main>
  </div>;
}
