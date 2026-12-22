import Icon from "../../components/Icon";
import { Button, EmptyState, Notice, Segmented } from "../../components/ds";
import { useEffect, useMemo, useState, Suspense } from "react";
import { useAuth } from "../../App";
import { lazyRetry } from "../../lib/lazyRetry";
import { useSearchParams } from "react-router-dom";
import { listSkillIndex, SkillMeta } from "../../api/skill";
import SkillPager, { PAGE_SIZE } from "./SkillPager";
import ImportGitHubDialog from "./ImportGitHubDialog";
import ImportLocalDialog from "./ImportLocalDialog";
import NewSkillDialog from "./NewSkillDialog";
import SheetSelect from "../../components/SheetSelect";
// SkillBrowse owns the sks-* styles. Import them here (not only in SkillStudio) so
// the component is styled wherever it's mounted — e.g. embedded in the Skill 中心
// (/skill-hub → SkillManage), where SkillStudio never mounts. Without this the
// 管理 tab rendered completely unstyled ("没 UI"). CSS imports dedupe, so this is
// safe even when SkillStudio also imports the same file.
import "../../styles/skill-studio.css";
import { errText } from "../../lib/errText";

// SkillEditor brings in CodeMirror (~240KB gzip) — keep it off the list page.
const SkillEditor = lazyRetry(() => import("./SkillEditor"));

function fmtDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString("zh-CN", {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
  } catch { return iso; }
}

export default function SkillBrowse() {
  const personal = useAuth().role !== "admin";
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const category = params.get("category") ?? "";
  const selected = params.get("name") ?? "";
  const mine = personal && params.get("scope") === "mine";
  const [dialog, setDialog] = useState<"github" | "local" | "new" | null>(null);

  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Bumped whenever a mutation (delete, create) should refetch the list.
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr(null);
    listSkillIndex()
      .then((rows) => { if (alive) setSkills(rows); })
      .catch((e) => { if (alive) setErr(errText(e, "加载失败")); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [refreshKey]);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    skills.forEach((s) => s.category && seen.add(s.category));
    return Array.from(seen).sort();
  }, [skills]);

  // Search the complete catalog before paging. Sorting by category first keeps
  // groups together and puts uncategorized skills last.
  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return skills.filter((s) =>
      (!mine || s.editable) && (!category || s.category === category) &&
      (!query || [s.name, s.description_zh, s.description, s.category].some((x) => x?.toLowerCase().includes(query)))
    ).sort((a, b) => (a.category || "\uffff").localeCompare(b.category || "\uffff") || a.name.localeCompare(b.name));
  }, [skills, q, mine, category]);
  const index = selected ? filtered.findIndex((s) => s.name === selected) : -1;
  const requestedPage = Math.floor(Number(params.get("page")) || 0);
  const page = index >= 0 ? Math.floor(index / PAGE_SIZE)
    : Math.max(0, Math.min(requestedPage, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  const grouped = useMemo(() => {
    const map = new Map<string, SkillMeta[]>();
    for (const s of filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const key = s.category || "未分类";
      const arr = map.get(key);
      if (arr) arr.push(s);
      else map.set(key, [s]);
    }
    return Array.from(map.entries());
  }, [filtered, page]);

  // Collapsed categories (persisted nowhere — session-local is fine).
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggleCat = (cat: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.has(cat) ? next.delete(cat) : next.add(cat);
      return next;
    });

  const change = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    next.delete("file");
    next.delete("name");
    next.delete("page");
    if (key === "name" && page) next.set("page", String(page));
    if (value) next.set(key, value);
    if (key === "scope") { next.delete("category"); next.delete("q"); }
    setParams(next, { replace: true });
  };

  const onCreated = (name: string) => {
    setDialog(null);
    setCollapsed(new Set());
    setRefreshKey((k) => k + 1);
    const next = new URLSearchParams(personal ? { scope: "mine" } : { tab: "skills", seg: "manage" });
    next.set("name", name);
    setParams(next, { replace: true });
  };
  const onClose = () => setDialog(null);

  return (
    <div className="sks-browse">
      <div className="cap-manage-bar">
        {personal && (
          <Segmented value={mine ? "mine" : "all"} size="sm" onChange={(v) => change("scope", v)}
            options={[{value:"all", label:"全部技能"}, {value:"mine", label:"我的技能"}]} />
        )}
        <div className="cap-manage-actions">
          <Button icon="plus" onClick={() => setDialog("new")}>新建</Button>
          <Button onClick={() => setDialog("github")}>从 GitHub 导入</Button>
          <Button onClick={() => setDialog("local")}>本地导入</Button>
        </div>
      </div>
      {personal && <span className="sks-scope-note">内置技能可查看和复制。新建或导入的技能仅当前账号可见。</span>}
      {dialog === "github" && <ImportGitHubDialog onCreated={onCreated} onClose={onClose} />}
      {dialog === "local" && <ImportLocalDialog onCreated={onCreated} onClose={onClose} />}
      {dialog === "new" && <NewSkillDialog onCreated={onCreated} onClose={onClose} />}
      {/* Toolbar */}
      <div className="sks-list-toolbar">
        <span className="dsx-search sksx-search">
          <Icon name="search" size={14} />
          <input
            className="dsx-input"
            placeholder="搜技能名或说明"
            value={q}
            onChange={(e) => change("q", e.target.value)}
          />
        </span>
        <SheetSelect
          className="sks-input"
          style={{ flex: "0 0 auto", minWidth: 140 }}
          value={category}
          title="选择分类"
          onChange={(v) => change("category", v)}
          options={[
            { value: "", label: "全部分类" },
            ...categories.map((c) => ({ value: c, label: c || "(顶层)" })),
          ]}
        />
        <span className="sksx-count">{loading ? "加载中…" : <>共 <b className="dsx-num">{filtered.length}</b> 个</>}</span>
        <SkillPager count={filtered.length} page={page} onChange={(v) => change("page", String(v))} />
      </div>

      {err && <Notice tone="bad">{err}</Notice>}

      {/* Two-column layout: list + detail */}
      <div className={"sks-browse-split" + (selected ? " has-sel" : "")}>
        <div className="sks-list sks-list--grouped" key={page}>
          {!loading && !err && filtered.length === 0 ? (
            <EmptyState compact icon="skill" title="没有符合条件的技能" desc="换个关键词，或者清掉分类筛选。" />
          ) : (
            grouped.map(([cat, items]) => {
              const isCollapsed = collapsed.has(cat);
              return (
                <section key={cat} className="sks-cat-group">
                  <button
                    type="button"
                    className="sks-cat-head"
                    onClick={() => toggleCat(cat)}
                    aria-expanded={!isCollapsed}
                  >
                    <span className={"sks-cat-caret" + (isCollapsed ? " collapsed" : "")}><Icon name="chev-down" size={13} /></span>
                    <span className="sks-cat-name">{cat}</span>
                    <span className="sks-cat-count">{items.length}</span>
                  </button>
                  {!isCollapsed && items.map((s) => (
                    <div
                      key={s.name}
                      className={"sks-list-row" + (s.name === selected ? " active" : "")}
                      onClick={() => change("name", s.name)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); change("name", s.name); }
                      }}
                    >
                      <div>
                        <div className="title">
                          {s.name}
                          {personal && s.editable && <span className="dsx-pill brand">我的</span>}
                          {s.pinned && <span className="dsx-pill brand">已固定</span>}
                        </div>
                        {(s.description_zh || s.description) && (
                          <div className="desc">{s.description_zh || s.description}</div>
                        )}
                      </div>
                      <div className="date">{fmtDate(s.updated_at)}</div>
                    </div>
                  ))}
                </section>
              );
            })
          )}
        </div>

        {selected && (
          <Suspense fallback={<aside className="sks-detail"><div className="sks-loading">编辑器加载中…</div></aside>}>
            <SkillEditor
              key={selected + ":" + refreshKey}
              name={selected}
              onClose={() => change("name", "")}
              onDeleted={() => setRefreshKey((k) => k + 1)}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
