import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Globe2, Plug, RefreshCw } from "lucide-react";
import { useAuth } from "../../App";
import { listExtensions, type ConsoleExtension } from "../../api/operationSkills";
import "./McpPanel.css";

type Props = { compact?: boolean; selected?: string[]; onChange?: (ids: string[]) => void };
const field: Record<string,string> = {
  sorftime: "sorftime_key", sif: "sif_key", sellersprite: "sellersprite_key", patent: "ruiguan_token",
};

export default function McpPanel({ compact, selected = [], onChange }: Props) {
  const { role, permissions } = useAuth();
  const canUse = role === "admin" || permissions.includes("console");
  const [rows, setRows] = useState<ConsoleExtension[]>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    listExtensions().then(result => { if (alive) setRows(result); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [retry]);
  if (failed) return <button className="pop-row" type="button" onClick={() => setRetry(x => x + 1)}>
    <RefreshCw size={15}/> 未能读取扩展，点击重试</button>;
  if (!rows) return <p role="status" className="mcp-hint">正在检查连接…</p>;
  if (!rows.length) return <p className="mcp-hint">当前账号尚无可用扩展。</p>;

  return <div className={"mcp-catalog" + (compact ? " mcp-compact" : "")}>
    {!compact && <p className="mcp-hint">在 AI 任务台点击「扩展」选择本次要查询的数据源。连接凭证由当前账号管理。</p>}
    {(["mcp", "web"] as const).map(kind => {
      const tools = rows.filter(t => t.kind === kind);
      if (!tools.length) return null;
      return <section key={kind}>
        {!compact && <h3>{kind === "web" ? "联网搜索" : "MCP 工具"}</h3>}
        <div className="mcp-grid">
          {tools.map(item => {
            const checked = selected.includes(item.id);
            const toggle = () => onChange?.(checked ? selected.filter(x => x !== item.id) : [...selected, item.id]);
            const Icon = kind === "web" ? Globe2 : Plug;
            return <div className="mcp-tool" key={item.id} title={item.description}>
              <span className="mcp-symbol"><Icon size={compact ? 15 : 19}/></span>
              <div className="mcp-copy"><strong>{item.title}</strong>
                {!compact && <p>{item.description}</p>}
              </div>
              {compact && (checked || (item.configured && !item.locked)) ?
                <button type="button" role="switch" aria-label={item.title} aria-checked={checked}
                  className="mcp-switch" onClick={toggle}><span/></button>
                : item.locked ? <small>未授权</small>
                : item.configured ? (canUse ?
                  <Link to={"/console?extension=" + encodeURIComponent(item.id)}>在任务台用 <ArrowUpRight size={14}/></Link>
                  : <small>已配置</small>)
                : field[item.id] ? <Link to={"/connections#" + field[item.id]}>去配置 <ArrowUpRight size={14}/></Link>
                : <small>暂不可用</small>}
            </div>;
          })}
        </div>
      </section>;
    })}
    <p className="mcp-hint">输入 ASIN 或用「」标出关键词，默认美国站。仅本轮查询选中项，可能消耗服务额度。</p>
  </div>;
}
