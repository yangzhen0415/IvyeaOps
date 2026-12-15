import { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import "./VideoConnection.css";

type State = "loading" | "missing" | "ready" | "error";

export function videoErrorDetail(detail?: string): string {
  if (!detail || !/AccessDenied\.Unpurchased/i.test(detail) || detail.includes("尚未开通百炼服务")) return detail || "";
  // Older jobs retain the provider code and request ID but predate this guidance.
  const guide = "当前阿里云账号尚未开通百炼服务或不具备该模型的使用资格。请由阿里云主账号或具备开通权限的 RAM 账号登录百炼北京模型控制台，完成实名认证并开通服务，再核对当前业务空间和 API Key 的视频模型权限。";
  const legacy = "访问被拒绝，请核对当前业务空间的视频模型权限。";
  return detail.includes(legacy) ? detail.replace(legacy, guide) : detail + "\n" + guide;
}

export async function readVideoReady(signal?: AbortSignal) {
  const { data } = await api.get("/video-studio/config", { signal, params: { t: Date.now() } });
  if (typeof data?.ready !== "boolean") throw new Error("无法确认视频配置");
  return data.ready as boolean;
}

export function videoFailure(e: unknown) {
  const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null;
  if (typeof detail === "string") return detail;
  return "暂时无法确认是否保存成功，请重新检查视频配置。";
}

export function useVideoConfig() {
  const [state, setState] = useState<State>("loading");
  const pending = useRef<AbortController>();
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    try {
      const ready = await readVideoReady(request.signal);
      if (!request.signal.aborted) setState(ready ? "ready" : "missing");
    } catch {
      if (!request.signal.aborted) setState("error");
    }
  }, []);
  useEffect(() => {
    const check = () => { if (!document.hidden) void refresh(); };
    void refresh();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      pending.current?.abort();
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [refresh]);
  return { state, refresh };
}

export function VideoConnection({ state, refresh }: ReturnType<typeof useVideoConfig>) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (!key.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const { data } = await api.patch("/connections", { settings: { video_api_key: key.trim() } });
      if (!data?.configured?.video_api_key) {
        setError("当前账号还未保存视频 Key，请重新填写。");
        return;
      }
      setKey("");
      await refresh();
    } catch (e) {
      setError(videoFailure(e));
    } finally {
      setBusy(false);
    }
  }
  if (state === "loading") return <aside role="status">正在读取视频配置…</aside>;
  if (state === "ready") return <p role="status" className="video-key-ok">当前账号已保存视频 Key</p>;
  return <aside className="video-connection">
    {state === "error" ? <strong>无法读取视频配置，请重试。</strong> : <>
      <label>当前账号还缺少百炼北京地域的视频 Key
        <input type="password" autoComplete="off" placeholder="粘贴 DashScope API Key"
          disabled={busy} value={key} onChange={e => { setKey(e.target.value); setError(""); }} />
      </label>
      <button type="button" disabled={busy || !key.trim()} onClick={() => void save()}>
        {busy ? "正在保存…" : "保存视频 Key"}
      </button>
    </>}
    <button type="button" className="vs-config-check" disabled={busy} onClick={async () => {
      setBusy(true); setError(""); await refresh(); setBusy(false);
    }}>重新检查配置</button>
    <Link to="/connections#video" target="_blank" rel="noopener noreferrer">我的连接 ↗</Link>
    {error && <div role="alert">{error}</div>}
  </aside>;
}
