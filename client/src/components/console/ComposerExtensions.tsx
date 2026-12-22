import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronRight, LayoutGrid, Plug, Sparkles } from "lucide-react";
import { useAuth } from "../../App";
import { listOperationSkills, type OperationSkill } from "../../api/operationSkills";
import Pop from "../Pop";
import McpPanel from "./McpPanel";
import "./ComposerExtensions.css";

export function useOperationCatalog(needed: boolean) {
  const { username, role, permissions } = useAuth();
  const allowed = role === "admin" || permissions.includes("skill-hub");
  const [items, setItems] = useState<OperationSkill[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // Keep the cache local to this account's composer, including personal skills.
  useEffect(() => {
    setItems([]);
    setLoaded(false);
    setError(false);
  }, [allowed, username, role]);
  useEffect(() => {
    if (!needed || !allowed || loaded) return;
    let active = true;
    setLoading(true);
    setError(false);
    listOperationSkills().then(data => {
      if (!active) return;
      setItems(data);
      setLoaded(true);
    }).catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [needed, allowed, loaded, username, role, refresh]);

  return { items, allowed, loading, error, retry: () => setRefresh(n => n + 1) };
}

/** The textarea retains focus while a matching skill is selected. */
export function OperationMenu({ anchor, id, items, active, loading, error, showCommandsHint, onRetry, onSelect }: {
  anchor: RefObject<HTMLTextAreaElement>;
  id: string;
  items: OperationSkill[];
  active: number;
  loading: boolean;
  error: boolean;
  showCommandsHint: boolean;
  onRetry: () => void;
  onSelect: (index: number) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const input = anchor.current;
    const popup = panel.current;
    if (!input || !popup) return;
    const composer = input.closest(".cc-composer") || input;
    const viewport = window.visualViewport;
    function place() {
      const rect = composer.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const width = Math.min(430, window.innerWidth - 24, Math.max(rect.width, 300));
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const above = rect.top - top - 20;
      const below = bottom - rect.bottom - 20;
      const up = below < 260 && above > below;
      const height = Math.min(340, Math.max(110, up ? above : below));
      Object.assign(popup!.style, {
        left: left + "px", width: width + "px", maxHeight: height + "px",
        top: up ? "auto" : Math.min(bottom - height - 10, rect.bottom + 8) + "px",
        bottom: up ? window.innerHeight - Math.max(top + height + 10, rect.top - 8) + "px" : "auto",
      });
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(composer);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [anchor]);
  useLayoutEffect(() => {
    const parent = list.current;
    const el = parent?.children[active];
    if (!el || !parent) return;
    const a = el.getBoundingClientRect();
    const b = parent.getBoundingClientRect();
    if (a.top < b.top) parent.scrollTop += a.top - b.top;
    else if (a.bottom > b.bottom) parent.scrollTop += a.bottom - b.bottom;
  }, [active, items]);

  return createPortal(
    <div ref={panel} className="cc-operation-menu" onMouseDown={event => event.preventDefault()}>
      <div className="cc-operation-header">
        <Sparkles size={15} /> 选择 Skill <span>{items.length}</span>
        <small>{showCommandsHint ? "// 更多命令　" : ""}↑ ↓ 选择　回车确认</small>
      </div>
      <div id={id} ref={list} role="listbox" aria-label="选择 Skill" className="cc-operation-list">
        {items.map((skill, index) => (
          <button key={skill.name} id={id + "-" + index} role="option" aria-selected={active === index}
            type="button" tabIndex={-1} onClick={() => onSelect(index)}>
            <span>
              <b>{skill.title}</b>
              <small>{skill.personal ? "我的技能" : skill.category}</small>
            </span>
            {skill.description && <em>{skill.description}</em>}
          </button>
        ))}
      </div>
      {!items.length && <div role="status" className="cc-operation-state">
        {loading ? "正在读取技能…" : error ? <>加载失败，<button type="button" onClick={onRetry}>重试</button></>
          : "没有匹配的技能，换个名称或关键词试试。"}
      </div>}
    </div>, document.body
  );
}

export function ExtensionMenu({ allowSkills, onOpenSkills, selected, onChange }: {
  allowSkills: boolean;
  onOpenSkills: () => void;
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [tools, setTools] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (open) body.current?.querySelector("button")?.focus();
  }, [open, tools]);

  return <>
    <button ref={anchor} type="button" title="扩展功能" aria-label="扩展功能" aria-haspopup="dialog"
      className={"cc-chip cc-extension-button" + (open || selected.length ? " is-open" : "")}
      aria-expanded={open} onClick={() => { setTools(!allowSkills); setOpen(v => !v); }}>
      <LayoutGrid size={16} />
      <span className="cc-chip-label">扩展</span>
      {selected.length > 0 && <strong>{selected.length}</strong>}
    </button>
    <Pop open={open} anchor={anchor} onClose={close} label="扩展功能" title="扩展功能" width={tools ? 326 : 245}>
      <div className="pop-list cc-extension-panel" ref={body}>
        {!tools ? <>
          <button type="button" className="pop-row" onClick={() => { close(); onOpenSkills(); }}>
            <Sparkles size={16} /><span className="pop-tx">选择 Skill</span><kbd>/</kbd>
          </button>
          <button type="button" className="pop-row" onClick={() => setTools(true)}>
            <Plug size={16} /><span className="pop-tx">MCP 工具</span>
            {selected.length > 0 && <small>{selected.length} 个已开启</small>}<ChevronRight size={14} />
          </button>
        </> : <>
          {allowSkills && <button type="button" className="pop-row" onClick={() => setTools(false)}>
            <ArrowLeft size={15} /> MCP 工具
          </button>}
          <McpPanel compact selected={selected} onChange={onChange} />
        </>}
      </div>
    </Pop>
  </>;
}
