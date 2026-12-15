import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import { ArrowRight, ImagePlus, Mic, Move, Video, Loader2, Download, Trash2, Upload } from "lucide-react";
import "./VideoStudio.css";
import "./CharacterStudio.css";
import { useVideoConfig, VideoConnection, videoErrorDetail } from "./VideoConnection";

type Mode="avatar"|"motion";
type Job={id:string;prompt:string;status:string;result:string;created:number;mode?:string;error?:string};
const ACTIVE=["PENDING","RUNNING","SUBMITTING"];
const STATUS:Record<string,string>={PENDING:"排队中",RUNNING:"生成中",SUBMITTING:"提交中",SUCCEEDED:"已完成",FAILED:"生成失败",UNKNOWN:"任务已过期",CANCELED:"已取消"};
function message(error:unknown,fallback:string){return videoErrorDetail(axios.isAxiosError(error)&&typeof error.response?.data?.detail==="string"?error.response.data.detail:fallback);}
export default function CharacterStudio({mode}:{mode:Mode}){
 const [tab,setTab]=useState<"guide"|"works">("guide");
 const avatar=mode==="avatar";
 const title=avatar?"数字人口播":"动作迁移";
 const [image,setImage]=useState({id:"",preview:""}),[source,setSource]=useState({id:"",preview:"",name:"",duration:0});
 const [jobs,setJobs]=useState<Job[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(""),[error,setError]=useState("");
 const videoConfig=useVideoConfig();
 const ready=videoConfig.state==="ready";
 const imageInput=useRef<HTMLInputElement>(null),sourceInput=useRef<HTMLInputElement>(null),urls=useRef<string[]>([]);
 const load=async()=>{const r=await axios.get<Job[]>("/api/video-studio/jobs");setJobs(r.data);};
 useEffect(()=>{let live=true;axios.get<Job[]>("/api/video-studio/jobs").then(j=>{if(live)setJobs(j.data);}).catch(()=>{if(live)setError("读取作品记录失败，请刷新页面重试");}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;urls.current.forEach(url=>URL.revokeObjectURL(url));};},[]);
 useEffect(()=>{if(!jobs.some(j=>ACTIVE.includes(j.status)))return;let live=true,running=false;const timer=window.setInterval(async()=>{if(running)return;running=true;try{await Promise.allSettled(jobs.filter(j=>["PENDING","RUNNING"].includes(j.status)).map(j=>axios.get("/api/video-studio/jobs/"+j.id)));if(live)await load();}catch{if(live)setError("查询进度暂时失败，稍后自动重试，请勿重复提交");}finally{running=false;}},15000);return()=>{live=false;window.clearInterval(timer);};},[jobs]);
 async function upload(file:File,kind:"image"|"source"){
  if(busy)return;
  const limit=kind==="image"?10:avatar?14:50;
  if(file.size>limit*1024*1024){setError("文件不能超过"+limit+"MB");return;}
  setBusy(kind==="image"?"上传人物图":"上传驱动素材");setError("");
  try{const data=new FormData();data.append("file",file);const r=await axios.post("/api/video-studio/"+(kind==="image"?"images":avatar?"audio":"motion"),data,{timeout:120000});const preview=URL.createObjectURL(file);urls.current.push(preview);
   if(kind==="image"){if(image.id)await axios.delete("/api/video-studio/images/"+image.id).catch(()=>{});setImage({id:r.data.id,preview});}
   else{if(source.id)await axios.delete("/api/video-studio/sources/"+(avatar?"audio":"motion")+"/"+source.id).catch(()=>{});setSource({id:r.data.id,preview,name:file.name,duration:r.data.duration});}
  }catch(e){setError(message(e,"素材上传失败，请检查格式、大小和时长"));}finally{setBusy("");}
 }
 async function clear(kind:"image"|"source"){
  setBusy("移除素材");setError("");try{if(kind==="image"){await axios.delete("/api/video-studio/images/"+image.id);URL.revokeObjectURL(image.preview);setImage({id:"",preview:""});}else{await axios.delete("/api/video-studio/sources/"+(avatar?"audio":"motion")+"/"+source.id);URL.revokeObjectURL(source.preview);setSource({id:"",preview:"",name:"",duration:0});}}catch(e){setError(message(e,"移除素材失败"));}finally{setBusy("");}
 }
 async function generate(){if(busy)return;setBusy("正在提交");setError("");try{await axios.post("/api/video-studio/jobs",{mode,image_id:image.id,audio_id:avatar?source.id:"",motion_id:avatar?"":source.id,prompt:title+" · "+source.name.slice(0,120),duration:5,size:"1280*720"},{timeout:90000});await load();setTab("works");}catch(e){setError(message(e,"提交未确认，请先刷新作品记录，避免重复提交产生费用"));await load().catch(()=>{});}finally{setBusy("");}}
 async function remove(id:string){if(!window.confirm("删除这条视频和记录？此操作无法恢复。"))return;try{await axios.delete("/api/video-studio/jobs/"+id);await load();}catch(e){setError(message(e,"删除失败"));}}
 const ownJobs=jobs.filter(j=>j.mode===mode);
 return <div className="vs character-studio"><main><Link className="vs-back" to="/video-templates">← 返回视频制作模板</Link><p className="vs-eyebrow">{avatar?"TALKING AVATAR":"MOTION TRANSFER"}</p><h1>{avatar?<>让你的形象，<span>开口表达。</span></>:<>把参考动作，<span>交给你的角色。</span></>}</h1><p>{avatar?"上传人物照片与一段清晰人声，生成对口型的讲解短片。":"上传人物照片与参考视频，让静态角色演绎相同动作。"}</p>
 <div className="cs-process"><span><b>01</b>上传人物</span><ArrowRight size={14}/><span><b>02</b>{avatar?"添加人声":"添加参考动作"}</span><ArrowRight size={14}/><span><b>03</b>生成视频</span></div>
 <div className="vs-layout"><section className="vs-composer"><div className="vs-section-title"><h2>{title}</h2><span>{avatar?"WAN S2V":"WAN ANIMATE"}</span></div>
 <label>人物参考图 <span className="character-required">必填</span></label><input ref={imageInput} type="file" hidden accept="image/jpeg,image/png,image/webp" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void upload(f,"image");}}/>
 <div className="vs-upload">{image.id?<><img src={image.preview} alt="已上传的人物参考图"/><div><strong>人物图已就绪</strong><p>建议单人、面部清晰、姿势完整。</p><button className="vs-quiet" disabled={!!busy} onClick={()=>void clear("image")}>移除 / 更换</button></div></>:<button className="vs-upload-button" disabled={!!busy} onClick={()=>imageInput.current?.click()}><ImagePlus size={26}/><strong>上传人物照片</strong><span>JPG / PNG / WebP · 10MB 内{avatar?" · 宽高至少400px":""}</span></button>}</div>
 <label>{avatar?"人声音频":"参考动作视频"} <span className="character-required">必填</span></label><input ref={sourceInput} type="file" hidden accept={avatar?"audio/mpeg,audio/wav,.mp3,.wav":"video/mp4,video/quicktime,.mp4,.mov,.avi"} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void upload(f,"source");}}/>
 <div className="character-source">{source.id?<><strong>{source.name}</strong><span>{source.duration.toFixed(1)} 秒</span>{avatar?<audio controls src={source.preview}/>:<video controls preload="metadata" src={source.preview}/>}<button className="vs-quiet" disabled={!!busy} onClick={()=>void clear("source")}>移除 / 更换素材</button></>:<button className="vs-upload-button" disabled={!!busy} onClick={()=>sourceInput.current?.click()}>{avatar?<Mic size={26}/>:<Move size={26}/>}<strong>{avatar?"上传一段人声":"上传参考动作"}</strong><span>{avatar?"MP3 / WAV · 小于20秒 · 14MB 内":"MP4 / MOV / AVI · 2–30秒 · 50MB 内"}</span></button>}</div>
 <div className="character-guidance"><h3>让效果更自然</h3><p>{avatar?"使用清晰、响亮的人声，去掉背景音乐。正面或近正面的人像更适合口播，成片时长随音频。":"参考视频尽量保持单人、全身可见、镜头稳定。人物图与视频的姿势、画幅越接近，动作越自然。"}</p></div>
 <VideoConnection {...videoConfig} />
 <p className="vs-cost">仅使用有权使用的人像和音视频。素材将发送至你配置的模型服务处理，生成消耗自己的接口额度。{avatar?"当前为480P口播生成。":"当前为标准模式动作迁移。"}</p>
 <button className="vs-generate" disabled={loading||!ready||!!busy||!image.id||!source.id||jobs.filter(j=>ACTIVE.includes(j.status)).length>=2} onClick={()=>void generate()}>{busy?<Loader2 className="vs-spin" size={17}/>:<Video size={17}/>} {busy||"生成"+title}<ArrowRight size={16}/></button>{error&&<aside className="vs-error" role="alert">{error}</aside>}
 </section><section className="vs-history"><div className="vs-work-tabs" role="tablist" aria-label="模板说明与作品"><button role="tab" aria-selected={tab==="guide"} onClick={()=>setTab("guide")}>制作讲解</button><button role="tab" aria-selected={tab==="works"} onClick={()=>setTab("works")}>我的作品 <span>{ownJobs.length}</span></button></div>
 {tab==="guide"&&<div className="vs-example"><h2>{title}，从两份素材开始。</h2><p>{avatar?"将一张人物照片与一段人声音频组合，驱动人物开口讲述。适合商品介绍、知识讲解与品牌口播。":"以人物照片作为角色形象，以动作视频作为驱动参考，生成角色演绎动作的短片。"}</p><div className="vs-tip-grid"><div><strong>01 · 人物照片</strong><p>{avatar?"单人、面部清晰、接近正面；宽高至少400像素，避免手或头发遮住嘴部。":"尽量使用全身单人照，四肢完整可见，人物与背景分离清楚。"}</p></div><div><strong>02 · 驱动素材</strong><p>{avatar?"MP3或WAV清晰人声，小于20秒、14MB以内。去掉背景音乐与长时间静音。":"2–30秒动作视频，50MB以内。保持单人、稳定机位，避免频繁切镜。"}</p></div><div><strong>03 · 生成与预览</strong><p>{avatar?"成片时长随音频，当前使用480P生成。":"当前使用标准动作模式，优先选择幅度适中、姿态清晰的动作。"}提交后可在我的作品查看进度。</p></div><div><strong>04 · 适用边界</strong><p>素材需有使用权。遮挡、多人、过快运动会影响效果，请先用短素材验证。</p></div></div><p className="vs-note">需要当前账号配置视频 Key 并具备对应模型权限。上传不会自动开始收费生成；确认素材后点击生成。</p><button className="vs-quiet" onClick={()=>setTab("works")}>查看我的作品 <ArrowRight size={16}/></button></div>}
 {tab==="works"&&<><div className="vs-section-title"><h2>我的{title}<span>{ownJobs.length}</span></h2><button className="vs-quiet" onClick={()=>void load().catch(()=>setError("刷新失败"))}>刷新</button></div>{!ownJobs.length&&<div className="vs-empty"><div className="vs-empty-art">{avatar?<Mic size={42} strokeWidth={1.2}/>:<Move size={42} strokeWidth={1.2}/>}</div><h3>{avatar?"你的第一位数字讲解员":"让角色，开始行动"}</h3><p>上传左侧两份素材，开始第一次创作。</p><span>只有你能查看和下载自己的作品。</span></div>}{ownJobs.map(j=><article key={j.id}><div className="vs-job-heading"><span className={"vs-status "+j.status}>{ACTIVE.includes(j.status)&&<Loader2 className="vs-spin" size={12}/>} {STATUS[j.status]||j.status}</span><button className="vs-icon-button" aria-label="删除作品" disabled={ACTIVE.includes(j.status)} onClick={()=>void remove(j.id)}><Trash2 size={15}/></button></div><p>{j.prompt}</p><small>{new Date(j.created*1000).toLocaleString("zh-CN")}</small>{j.status==="FAILED"&&<p className="vs-job-note">{videoErrorDetail(j.error) || "这条记录没有具体失败信息。请先在百炼确认任务状态，避免重复提交。"}</p>}{j.result&&<><video controls preload="metadata" src={j.result}/><a className="vs-download" href={j.result} download><Download size={14}/>保存视频</a></>}</article>)}</>}</section></div>
 <footer className="vs-footer"><Upload size={14}/>素材准备好后再提交，不会因上传自动开始收费生成。</footer></main></div>;
}
