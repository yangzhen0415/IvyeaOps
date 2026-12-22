import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowLeft, House, Image, Video, UserRound, Move, Scissors, Layers3, SlidersHorizontal, BookOpen, Menu, X, Images } from "lucide-react";
import { useAuth } from "../../App";
import "./CreativeShell.css";
const groups = [
  {title:"图片工具",items:[
    {to:"/ai-tools?category=AI图片",label:"AI 图片",icon:Image,id:"images"},
  ]},
  {title:"视频制作模板",items:[
    {to:"/video-templates",label:"全部视频模板",icon:Video,id:"templates"},
    {to:"/video-studio",label:"AI 视频",icon:Video,id:"video"},
    {to:"/digital-human",label:"数字人口播",icon:UserRound,id:"avatar"},
    {to:"/motion-transfer",label:"动作迁移",icon:Move,id:"motion"},
    {to:"/video-tools",label:"视频剪辑",icon:Scissors,id:"edit"},
  ]},
  {title:"项目与配置",items:[
    {to:"/product-content",label:"商品内容项目",icon:Layers3,id:"product"},
    {to:"/amazon-image-studio",label:"亚马逊图片工作台",icon:Images,id:"amazon"},
    {to:"/connections",label:"模型与连接",icon:SlidersHorizontal,id:"connections"},
    {to:"/manual",label:"用户手册",icon:BookOpen,id:"manual"},
  ]},
];
export default function CreativeShell({children}:{children:ReactNode}) {
  const {username}=useAuth();const location=useLocation();const [open,setOpen]=useState(false);
  useEffect(()=>setOpen(false),[location.pathname,location.search]);
  const current = location.pathname==="/marketing-studio"?"home":location.pathname==="/digital-human"?"avatar":location.pathname==="/motion-transfer"?"motion":location.pathname==="/video-templates"?"templates":location.pathname==="/video-studio"?"video":location.pathname==="/video-tools"?"edit":location.pathname.startsWith("/amazon-image-studio")?"amazon":location.pathname==="/product-content"?"product":"images";
  const title=current==="home"?"创作首页":groups.flatMap(g=>g.items).find(i=>i.id===current)?.label || "创作工作室";
  return <div className="creative-shell">
    <a className="cs-skip" href="#creative-main">跳至主内容</a>
    <aside className={"cs-sidebar"+(open?" cs-open":"")} aria-label="创作工作室导航">
      <Link className="cs-brand" to="/marketing-studio"><b>M</b><span>Mark跨境说<small>创作工作室</small></span></Link>
      <Link className="cs-return" to="/"><ArrowLeft size={15}/>返回运营工作台</Link>
      <nav><Link className={"cs-item"+(current==="home"?" active":"")} aria-current={current==="home"?"page":undefined} to="/marketing-studio"><House size={18}/>创作首页</Link>
        {groups.map(group=><section key={group.title}><h2>{group.title}</h2>{group.items.map(item=><Link className={"cs-item"+(current===item.id?" active":"")} key={item.id} to={item.to} aria-current={current===item.id?"page":undefined}><item.icon size={18}/><span>{item.label}</span></Link>)}</section>)}
      </nav>
      <div className="cs-account"><span>{username?.slice(0,1).toUpperCase()||"M"}</span><div><strong>{username||"工作台用户"}</strong><small>个人创作空间</small></div><Link to="/" aria-label="返回运营工作台"><ArrowLeft size={16}/></Link></div>
    </aside>
    {open&&<button className="cs-overlay" aria-label="关闭导航" onClick={()=>setOpen(false)}/>}
    <div className="cs-workspace"><header className="cs-topbar"><button className="cs-menu" aria-label={open?"关闭创作导航":"打开创作导航"} aria-expanded={open} onClick={()=>setOpen(!open)}>{open?<X size={21}/>:<Menu size={21}/>}</button><span>创作工作室 <i>/</i><strong>{title}</strong></span><Link to="/connections"><SlidersHorizontal size={15}/>模型与连接</Link></header><div id="creative-main" className="cs-page" tabIndex={-1}>{children}</div></div>
  </div>;
}
