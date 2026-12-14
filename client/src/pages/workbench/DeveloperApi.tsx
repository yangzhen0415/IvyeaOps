import { useEffect, useState } from "react";
import { api } from "../../api/client";

type Overview = { key_prefix: string | null; models: string[]; daily_limit: number };

export default function DeveloperApi() {
  const [overview, setOverview] = useState<Overview>();
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
  const base = window.location.origin + "/v1";

  useEffect(() => {
    api.get<Overview>("/developer")
      .then(({ data }) => setOverview(data))
      .catch(() => setError("无法加载开发者 API。请确认管理员已为此账号开通权限。"));
  }, []);

  async function updateKey(revoke: boolean) {
    if (!overview || busy) return;
    if (overview.key_prefix && !window.confirm(revoke ? "撤销后，此 Key 将无法调用 API。继续？" : "重新生成后，旧 Key 会立即失效。继续？")) return;
    setBusy(true);
    setError("");
    setCopied("");
    try {
      if (revoke) {
        await api.delete("/developer/key");
        setKey("");
        setOverview({ ...overview, key_prefix: null });
      } else {
        const { data } = await api.post<{ key: string; key_prefix: string }>("/developer/key");
        setKey(data.key);
        setOverview({ ...overview, key_prefix: data.key_prefix });
      }
    } catch {
      setError("Key 操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
    } catch {
      setError("无法访问剪贴板，请选中文本后手动复制。");
    }
  }

  const model = overview?.models[0];
  const modelCommand = 'curl "' + base + '/models" -H "Authorization: Bearer YOUR_API_KEY"';
  const requestBody = JSON.stringify({ model, messages: [{ role: "user", content: "你好" }] });
  const chatCommand = "curl " + base + "/chat/completions -H 'Authorization: Bearer YOUR_API_KEY' -H 'Content-Type: application/json' -d '" + requestBody.replace(/'/g, "'\\''") + "'";

  return (
    <div>
      <h1 className="ptitle">开发者 API</h1>
      {error && <p role="alert">{error}</p>}
      {copied && <p role="status">已复制{copied}</p>}
      {!overview && !error && <p role="status">正在加载…</p>}
      {overview && <>
        <section className="card">
          <h2>API Key</h2>
          <p>{overview.key_prefix ? "当前 Key " + overview.key_prefix + "…" : "还没有 API Key"}</p>
          <button className="btn" disabled={busy} onClick={() => void updateKey(false)}>{overview.key_prefix ? "重新生成" : "领取 Key"}</button>
          {overview.key_prefix && <button className="btn" disabled={busy} onClick={() => void updateKey(true)}>撤销 Key</button>}
          {key && <>
            <p>完整 Key 只在生成时显示，请复制并妥善保存。</p>
            <p><code style={{ overflowWrap: "anywhere" }}>{key}</code></p>
            <button className="btn" onClick={() => void copy(key, " Key")}>复制 Key</button>
          </>}
        </section>
        <section className="card">
          <h2>可用模型</h2>
          {overview.models.length ? <ul>{overview.models.map((id) => <li key={id}><code>{id}</code></li>)}</ul> : <p>管理员尚未配置模型服务。</p>}
        </section>
        <section className="card">
          <h2>调用文档</h2>
          <p>Base URL <code>{base}</code> <button className="btn" onClick={() => void copy(base, "地址")}>复制地址</button></p>
          <p>请求头使用 <code>Authorization: Bearer YOUR_API_KEY</code>，将占位符替换成自己领取的 Key。</p>
          <h3>GET /v1/models</h3>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{modelCommand}</pre>
          <button className="btn" onClick={() => void copy(modelCommand, "命令")}>复制命令</button>
          <h3>POST /v1/chat/completions</h3>
          <p>支持非流式文本对话。每个账号每天可提交 {overview.daily_limit} 次调用，按 UTC 日期计算。</p>
          {model && <>
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{chatCommand}</pre>
            <button className="btn" onClick={() => void copy(chatCommand, "命令")}>复制命令</button>
          </>}
        </section>
      </>}
    </div>
  );
}
