import { Suspense, useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import {
  ArrowLeft, ArrowUpRight, ChartNoAxesCombined, ChevronDown, CirclePlus,
  FileUp, Github, KeyRound, MessageSquareText, Megaphone, Search, Settings2,
  ShieldCheck, Sparkles, Trash2, type LucideIcon,
} from "lucide-react";
import { useAuth } from "../../App";
import { listOperationSkills, type OperationSkill } from "../../api/operationSkills";
import McpPanel from "../../components/console/McpPanel";
import { Button, EmptyState, Notice, PageHeader, Segmented, useDismiss } from "../../components/ds";
import { errText } from "../../lib/errText";
import { lazyRetry } from "../../lib/lazyRetry";
import ImportGitHubDialog from "../skill/ImportGitHubDialog";
import ImportLocalDialog from "../skill/ImportLocalDialog";
import NewSkillDialog from "../skill/NewSkillDialog";
import SkillPager, { PAGE_SIZE } from "../skill/SkillPager";
import TrashList from "../skill/TrashList";
import "../skill/OperationSkills.css";

const SkillEditor = lazyRetry(() => import("../skill/SkillEditor"));
const groups: Record<string, LucideIcon> = {
  "选品与市场": ChartNoAxesCombined, "广告与推广": Megaphone,
  "关键词与流量": KeyRound, "评论与需求": MessageSquareText, "Listing 与合规": ShieldCheck,
};

type Dialog = "new" | "github" | "local";

function ManageSkills({ admin, open }: { admin: boolean; open: (d: Dialog) => void }) {
  const [expanded, setExpanded] = useState(false);
  const menu = useDismiss(expanded, () => setExpanded(false));
  return (
    <div className="dsx-pop-wrap" ref={menu}>
      <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        管理技能 <ChevronDown size={14} />
      </Button>
      {expanded && <div className="osh-menu" onClick={() => setExpanded(false)}>
        <button onClick={() => open("new")}><CirclePlus />新建技能</button>
        <button onClick={() => open("github")}><Github />从 GitHub 导入</button>
        <button onClick={() => open("local")}><FileUp />本地导入</button>
        <Link to="/skill-hub?sub=trash"><Trash2 />我的回收站</Link>
        {admin && <Link to="/capabilities?tab=skills&seg=manage&advanced=1"><Settings2 />高级管理</Link>}
      </div>}
    </div>
  );
}

function SkillDetail({ name, close }: { name: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog className="osh-dialog sks-browse" ref={dialog} aria-label="技能详情"
      onCancel={(e) => {
        e.preventDefault();
        if (!dialog.current?.querySelector(".sks-modal-backdrop")) close();
      }}>
      <Suspense fallback={<div className="sks-loading">正在打开技能…</div>}>
        <SkillEditor key={name} name={name} onClose={close} />
      </Suspense>
    </dialog>
  );
}

function SkillLibrary({ canRun }: { canRun: boolean }) {
  const [params, setParams] = useSearchParams();
  const mine = params.get("scope") === "mine";
  const selected = params.get("name");
  const query = params.get("q") ?? "";
  const category = params.get("category") ?? "";
  const [rows, setRows] = useState<OperationSkill[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    listOperationSkills().then((data) => { if (active) setRows(data); })
      .catch((e) => { if (active) setError(errText(e, "技能加载失败")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refresh]);

  const scope = rows.filter((s) => s.personal === mine);
  const categories = [...new Set(scope.map((s) => s.category).filter(Boolean))];
  const term = query.trim().toLowerCase();
  const matches = scope.filter((s) => (!category || s.category === category) &&
    (!term || [s.title, s.description, s.name, s.category].some((x) => x.toLowerCase().includes(term))));
  const page = Math.max(0, Math.min(Math.floor(Number(params.get("page")) || 0), Math.ceil(matches.length / PAGE_SIZE) - 1));

  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (key !== "name") next.delete("page");
    next.delete("file");
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  return (
    <section className="osh-library" aria-label="技能库">
      <div className="osh-toolbar">
        <Segmented value={mine ? "mine" : "amazon"}
          onChange={(v) => setParams(v === "mine" ? { scope: "mine" } : {}, { replace: true })}
          options={[
            { value: "amazon", label: "亚马逊运营", count: loading ? undefined : rows.filter((s) => !s.personal).length },
            { value: "mine", label: "我的技能", count: loading ? undefined : rows.filter((s) => s.personal).length },
          ]} />
        <label className="osh-search">
          <Search size={16} />
          <input type="search" aria-label="搜索技能名称或用途" placeholder="搜索技能名称或用途" value={query} onChange={(e) => update("q", e.target.value)} />
        </label>
      </div>
      <div className="osh-filters" role="group" aria-label="业务分类">
        {categories.length > 0 && ["", ...categories].map((c) => (
          <button key={c} aria-pressed={c === category} onClick={() => update("category", c)}>{c || "全部"}</button>
        ))}
        {canRun && <span>在 AI 任务台输入 <kbd>/</kbd> 调用技能</span>}
      </div>
      {error ? <Notice tone="bad">{error} <Button onClick={() => setRefresh((v) => v + 1)}>重试</Button></Notice>
        : loading && !rows.length ? <p role="status">正在加载技能…</p>
        : matches.length === 0 ? (mine && !scope.length
          ? <EmptyState icon="skill" title="还没有个人技能" desc="点击「管理技能」新建或导入，只有当前账号可以查看和使用。" />
          : <EmptyState icon="search" title="没有匹配的技能" desc="试试其他关键词，或选择全部分类。" />)
        : <div className="osh-grid">
          {matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((s) => {
            const Symbol = !s.personal && Object.hasOwn(groups, s.category) ? groups[s.category] : Sparkles;
            return (
              <article className="osh-card" key={s.name}>
                <h2>
                  <span className="osh-symbol"><Symbol size={18} strokeWidth={1.9} /></span>
                  <button className="osh-title" title={s.title} onClick={() => update("name", s.name)}>{s.title}</button>
                </h2>
                <p>{s.description}</p>
                <div className="osh-foot">
                  <span>{s.category}</span>
                  {canRun ? <Link className="osh-use" to={"/console?operationSkill=" + encodeURIComponent(s.name)}>
                    在任务台用 <ArrowUpRight size={14} />
                  </Link> : <span className="osh-read">查看详情 <ArrowUpRight size={14} /></span>}
                </div>
              </article>
            );
          })}
        </div>}
      <SkillPager count={matches.length} page={page} onChange={(n) => update("page", String(n))} />
      {selected && <SkillDetail name={selected} close={() => { update("name", ""); setRefresh((v) => v + 1); }} />}
    </section>
  );
}

export default function SkillHub() {
  const { role, permissions } = useAuth();
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const tool = params.get("tool");
  const admin = role === "admin";
  if (tool) {
    const path = admin || permissions.includes("tools") ? "/skill-tools?tool=" : "/skill-hub?name=";
    return <Navigate to={path + encodeURIComponent(tool)} replace />;
  }
  const mcp = params.get("tab") === "mcp";
  const trash = params.get("sub") === "trash";
  const props = {
    onClose: () => setDialog(null),
    onCreated: (name: string) => {
      setDialog(null);
      setParams({ scope: "mine", name }, { replace: true });
    },
  };
  return (
    <div className="osh-page">
      <PageHeader title="扩展功能" tab={mcp ? "mcp" : "skills"}
        tabs={[{ key: "skills", label: "Skill 技能" }, { key: "mcp", label: "MCP 工具" }]}
        actions={!mcp && <ManageSkills admin={admin} open={setDialog} />}
        onTab={(key) => setParams(key === "mcp" ? { tab: "mcp" } : {}, { replace: true })} />
      {mcp ? <McpPanel /> : trash ? <>
        <Link className="osh-back" to="/skill-hub?scope=mine"><ArrowLeft size={15} />返回我的技能</Link>
        <TrashList />
      </> : <SkillLibrary canRun={admin || permissions.includes("console")} />}
      {dialog === "new" && <NewSkillDialog {...props} />}
      {dialog === "github" && <ImportGitHubDialog {...props} />}
      {dialog === "local" && <ImportLocalDialog {...props} />}
    </div>
  );
}
