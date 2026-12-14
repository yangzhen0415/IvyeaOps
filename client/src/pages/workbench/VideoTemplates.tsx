import {useState} from "react";
import {Link,useSearchParams} from "react-router-dom";
import {ArrowUpRight,Search,Play,Video,SlidersHorizontal,ArrowRight} from "lucide-react";
import {VIDEO_TEMPLATES,VIDEO_CATEGORIES} from "./videoTemplateCatalog";
import "./VideoTemplates.css";
export default function VideoTemplates(){
 const [params,setParams]=useSearchParams();const [search,setSearch]=useState("");const category=params.get("category")||"全部";
 const visible=VIDEO_TEMPLATES.filter(t=>(category==="全部"||t.category===category)&&(t.title+t.description).includes(search.trim()));
 return <main className="vt-page"><header className="vt-heading"><div><span className="vt-eyebrow">MARK VIDEO STUDIO</span><h1>视频制作模板<span>让创意，动起来。</span></h1><p>从一个模板开始，把商品、人物与场景变成你的下一条视频。</p></div><Link className="vt-create" to="/video-studio"><Video size={19}/>自由创作<ArrowUpRight size={18}/></Link></header>
 <div className="vt-toolbar"><nav aria-label="视频模板分类">{VIDEO_CATEGORIES.map(c=><button key={c} aria-pressed={category===c} className={category===c?"selected":""} onClick={()=>setParams(c==="全部"?{}:{category:c})}>{c}</button>)}</nav><label className="vt-search"><Search size={18}/><input aria-label="搜索视频模板" placeholder="搜索模板、场景…" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
 <div className="vt-notice"><span><Video size={18}/>选择模板 → 查看讲解 → 上传素材 → 制作视频</span><Link to="/connections"><SlidersHorizontal size={16}/>模型与连接</Link></div>
 {VIDEO_CATEGORIES.slice(1).filter(c=>category==="全部"||category===c).map(c=>{const items=visible.filter(t=>t.category===c);return items.length>0&&<section className="vt-section" key={c}><div className="vt-section-heading"><h2>{c}</h2><span>{items.length} 个模板</span></div><div className="vt-grid">{items.map(t=><Link className="vt-card" key={t.id} to={t.route||"/video-studio?template="+t.id}><div className="vt-cover"><img src={t.cover} alt={t.title+"场景示意"} loading="lazy" width="640" height="480"/><span className="vt-type">{t.unavailable?"能力说明 · 待接入":t.route?"创作工具":"视频模板"}</span><span className="vt-play"><Play size={23}/></span><span className="vt-image-note">场景示意</span></div><div className="vt-card-copy"><h3>{t.title}<ArrowUpRight size={19}/></h3><p>{t.description}</p><span>查看讲解与制作<ArrowRight size={15}/></span></div></Link>)}</div></section>})}
 {!visible.length&&<div className="vt-no-results"><Search size={32}/><h2>没有找到相关模板</h2><p>试试“商品”“灯具”或切换分类。</p><button onClick={()=>{setSearch("");setParams({});}}>查看全部模板</button></div>}
 <section className="vt-guide"><div><span className="vt-eyebrow">HOW IT WORKS</span><h2>四步，完成一条视频。</h2><p>模板提供创作方向与镜头提示，实际效果取决于素材和模型。</p></div><ol><li><b>01</b><strong>选择方向</strong><p>按商品、人物或空间，找到合适的模板。</p></li><li><b>02</b><strong>准备素材</strong><p>使用清晰完整的图片；口播与动作工具需额外音频或视频。</p></li><li><b>03</b><strong>调整与生成</strong><p>阅读讲解，修改镜头描述，确认画幅和时长后提交。</p></li><li><b>04</b><strong>预览与导出</strong><p>在我的作品查看进度，完成后下载或进入剪辑工具。</p></li></ol></section>
 <footer className="vt-foot">视频生成使用当前账号自己的视频配置，作品与记录仅自己可见。模板预览为场景示意图。</footer></main>;
}
