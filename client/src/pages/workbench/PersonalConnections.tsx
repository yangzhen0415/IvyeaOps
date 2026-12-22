import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import { readVideoReady, videoFailure } from "./VideoConnection";
import "./PersonalConnections.css";

type View = { settings: Record<string, string>; configured: Record<string, boolean>; scope: string };
type Group = { title: string; detail: string; test?: string; fields: [string, string, string?][] };
const GROUPS: Group[] = [
  { title: "领星 OpenAPI", detail: "填写个人店铺的只读凭证，供已授权的店铺和经营分析使用。更换 App ID 时请同时更换密钥。", fields: [
    ["lingxing_openapi_appid", "App ID"], ["lingxing_openapi_secret", "App Secret", "secret"],
  ] },
  { title: "买家来信邮箱", detail: "支持 QQ、163、Gmail 等常用邮箱。开启 IMAP/SMTP 后填写邮箱授权码，再到收件箱同步。", fields: [
    ["mail_address", "邮箱地址"], ["mail_password", "授权码或应用密码", "secret"],
  ] },
  { title: "文字模型", detail: "用于 AI 问答、市场报告和内容策划。填写服务商、模型名和自己的 Key。", test: "text", fields: [
    ["assistant_provider", "接口类型", "provider"], ["assistant_model", "模型名称"],
    ["assistant_base_url", "Base URL", "https://api.openai.com/v1"], ["assistant_api_key", "API Key", "secret"],
  ] },
  { title: "图片模型", detail: "用于 AI 生图、营销工作室和商品图片。填写兼容图片接口的地址及模型。", test: "image", fields: [
    ["image_model", "模型名称", "gpt-image-2"], ["image_base_url", "Base URL", "https://api.apimart.ai/v1"], ["image_api_key", "API Key", "secret"],
  ] },
  { title: "视频模型 · 通义万相", detail: "AI 视频、数字人口播和动作迁移共用此 Key。请使用百炼北京地域的 API Key，并开通所需模型权限。", fields: [
    ["video_api_key", "DashScope API Key", "secret"],
  ] },
  { title: "Sorftime MCP", detail: "用于市场调研与分析工具的数据采集。连接地址由平台维护，填入自己的 Key 即可。", test: "sorftime", fields: [["sorftime_key", "Sorftime Key", "secret"]] },
  { title: "SIF MCP", detail: "保存个人 SIF 凭证并验证 MCP 握手，具体数据权限由服务商提供。", test: "sif", fields: [["sif_key", "SIF Key", "secret"]] },
  { title: "其他凭证", detail: "卖家精灵和睿观可在任务台的扩展菜单中选择。保存凭证后仍需具备相应服务权限。", fields: [
    ["ruiguan_token", "睿观 Token", "secret"], ["sellersprite_key", "卖家精灵 Key", "secret"],
    ["deepseek_api_key", "DeepSeek 备用 Key", "secret"], ["openai_api_key", "OpenAI 视觉 Key", "secret"],
    ["apimart_key", "Apimart 备用图片 Key", "secret"],
  ] },
];

export default function PersonalConnections() {
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [clear, setClear] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<Record<string, string>>({});
  const [videoError, setVideoError] = useState("");
  useEffect(() => {
    if (view && window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [!!view]);
  const accept = (data: View) => { setView(data); setDraft(data.settings); setClear([]); };
  useEffect(() => { api.get("/connections").then(r => accept(r.data)).catch(() => setMessage({ load: "加载失败，请刷新重试" })); }, []);
  async function save(group: Group) {
    const video = group.fields[0][0] === "video_api_key";
    const clearing = clear.includes("video_api_key");
    if (video) {
      setVideoError("");
      setMessage(old => ({ ...old, [group.title]: "" }));
      if (!clearing && !draft.video_api_key?.trim() && !view?.configured.video_api_key) {
        setVideoError("请先填写百炼 API Key。");
        return;
      }
    }
    setBusy(group.title);
    try {
      const keys = group.fields.map(f => f[0]);
      if (video && !clearing && draft.video_base_url !== view?.settings.video_base_url) keys.push("video_base_url");
      const settings = Object.fromEntries(keys.filter(k => draft[k] !== undefined).map(k => [k, draft[k]]));
      const { data } = await api.patch("/connections", { settings, clear: clear.filter(k => keys.includes(k)) });
      if (video && (data.configured?.video_api_key !== !clearing || await readVideoReady() !== !clearing)) {
        setVideoError("视频页读取的配置与本次保存不一致，请重新保存。");
        return;
      }
      setView(data);
      setDraft(old => { const next = { ...old }; for (const k of keys) { if (k in data.configured) delete next[k]; else next[k] = data.settings[k] ?? ""; } return next; });
      setClear(old => old.filter(k => !keys.includes(k)));
      setMessage(old => ({ ...old, [group.title]: video
        ? (clearing ? "已清除当前账号的视频 Key。" : "已保存到当前账号，视频页已读到 Key。模型权限需在生成时确认。")
        : group.test ? "已保存。测试连接可进一步验证接口。" : "已保存到当前账号。" }));
    } catch (e: any) {
      if (video) setVideoError(videoFailure(e));
      else setMessage(old => ({ ...old, [group.title]: typeof e.response?.data?.detail === "string" ? e.response.data.detail : "保存失败，请重试" }));
    }
    finally { setBusy(""); }
  }
  async function test(group: Group) {
    setBusy(group.title);
    try { const { data } = await api.post(`/connections/test/${group.test}`); setMessage(old => ({ ...old, [group.title]: data.detail })); }
    catch (e: any) { setMessage(old => ({ ...old, [group.title]: e.response?.data?.detail || "测试失败，请重试" })); }
    finally { setBusy(""); }
  }
  return <main className="personal-connections">
    <header><h1>我的连接</h1><p>管理你自己的 AI 和数据源。凭证保存在服务器，保存后不回显完整内容。文字和图片支持自定义公网 HTTPS 接口，无需管理员逐个添加域名。请使用服务商提供的完整 API Base URL（通常以 /v1 结尾）。</p>
      {view?.scope === "admin" ? <p>当前为管理员配置。<Link to="/users">用户管理与授权</Link> · <Link to="/hub-settings">高级系统配置</Link></p> : <p>此处配置仅供你的账号使用。配置连接不会改变模块授权。</p>}
    </header>
    {!view && <p role="status">{message.load || "正在加载…"}</p>}
    {view && GROUPS.filter(g => g.fields[0][0] in view.settings || g.fields[0][0] in view.configured).map(group => {
      const video = group.fields[0][0] === "video_api_key";
      const edited = video && (!!draft.video_api_key || clear.includes("video_api_key") || draft.video_base_url !== view.settings.video_base_url);
      return <section key={group.title} id={video ? "video" : group.fields[0][0]}><h2>{group.title}</h2><p>{group.detail}</p>
      {video && <>
        <p><strong>{edited ? "有未保存的更改" : view.configured.video_api_key ? "当前账号已保存视频 Key" : "当前账号还未保存视频 Key"}</strong> · <a href="https://help.aliyun.com/zh/model-studio/get-api-key" target="_blank" rel="noreferrer">如何获取 Key</a></p>
        <details><summary>接口地址（可选，默认使用百炼北京）</summary>
          <label>业务空间 DashScope 地址
            <input type="url" disabled={!!busy || clear.includes("video_api_key")} value={draft.video_base_url || ""}
              placeholder="https://dashscope.aliyuncs.com/api/v1" onChange={e => {
                setDraft(old => ({ ...old, video_base_url: e.target.value }));
                setVideoError("");
              }} />
          </label>
          <p>留空恢复默认地址。仅支持北京地域的百炼官方接口。</p>
        </details>
      </>}
      <div className="connection-fields">{group.fields.map(([key, label, hint]) => <label key={key} id={group.fields[0][0] === key ? undefined : key}><span>{label}</span>
        {hint === "provider" ? <select value={draft[key] || ""} onChange={e => setDraft(old => ({ ...old, [key]: e.target.value }))}>
          <option value="">请选择</option>{["openai", "anthropic", "deepseek", "openrouter", "custom"].map(p => <option key={p}>{p}</option>)}
        </select> : <input disabled={busy === group.title} type={hint === "secret" ? "password" : "text"} autoComplete="off" value={draft[key] || ""}
          placeholder={hint === "secret" ? (clear.includes(key) ? "保存后清除" : view.configured[key] ? "已保存；留空保留原凭证" : "填写你的 Key") : hint || "请输入"}
          onChange={e => { if (video) setVideoError(""); setDraft(old => ({ ...old, [key]: e.target.value })); setClear(old => old.filter(k => k !== key)); }} />}
        {hint === "secret" && view.configured[key] && <button className="connection-clear" onClick={() => { setClear(old => old.includes(key) ? old.filter(k => k !== key) : [...old, key]); setDraft(old => ({ ...old, [key]: "" })); }}>{clear.includes(key) ? "取消清除" : "清除已保存凭证"}</button>}
      </label>)}</div>
      <footer><button disabled={!!busy} onClick={() => save(group)}>{video ? (clear.includes("video_api_key") ? "确认清除视频 Key" : "保存视频配置") : "保存"}</button>
        {group.test && <button disabled={!!busy} onClick={() => test(group)}>测试已保存连接</button>}
        {video && <Link to="/video-studio">打开 AI 视频</Link>}
        {video && videoError ? <span role="alert">{videoError}</span> : <span role="status">{busy === group.title ? "处理中…" : !edited && message[group.title]}</span>}
      </footer>
    </section>})}
  </main>;
}
