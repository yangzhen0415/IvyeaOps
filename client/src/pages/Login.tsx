import { type FormEvent, useState } from "react";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import { login, register } from "../api/client";
import "./Login.css";

type Mode = "login" | "register";

export default function Login() {
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [visible, setVisible] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const navigate = useNavigate();
  const isRegister = mode === "register";

  function changeMode(next: Mode) {
    setMode(next);
    setPassword("");
    setConfirmation("");
    setVisible(false);
    setError("");
    setNotice("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setError("");
    setNotice("");
    if (isRegister && password !== confirmation) {
      setError("两次输入的密码不一致，请重新确认。");
      return;
    }
    setLoading(true);
    try {
      if (isRegister) {
        const result = await register(username.trim(), password);
        changeMode("login");
        setNotice(result.message || "注册申请已提交，管理员审批后即可登录。");
      } else {
        await login(username.trim(), password, remember);
        navigate("/", { replace: true });
      }
    } catch (err) {
      const detail = axios.isAxiosError(err) ? err.response?.data?.detail : undefined;
      setError(typeof detail === "string" ? detail : "暂时无法连接，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-shell">
        <section className="auth-card" aria-labelledby="auth-title">
          <div className="auth-brand" id="auth-title">
            <span className="auth-symbol" aria-hidden="true">M</span>
            <span>Mark跨境说</span>
          </div>
          {isRegister && <p className="auth-register-note">创建账号，管理员审批后即可使用。</p>}
          <form onSubmit={submit} aria-busy={loading}>
            <label htmlFor="auth-account">{isRegister ? "邮箱地址" : "用户名"}</label>
            <input id="auth-account" name="username" type={isRegister ? "email" : "text"}
              autoComplete={isRegister ? "email" : "username"} required autoFocus
              placeholder={isRegister ? "请输入邮箱地址" : "用户名、Email"}
              value={username} disabled={loading} onChange={(event) => setUsername(event.target.value)} />
            <label htmlFor="auth-password">密码</label>
            <div className="auth-password">
              <input id="auth-password" name="password" type={visible ? "text" : "password"}
                autoComplete={isRegister ? "new-password" : "current-password"} required
                minLength={isRegister ? 8 : undefined}
                placeholder={isRegister ? "设置至少 8 位密码" : "请输入密码"}
                value={password} disabled={loading} onChange={(event) => setPassword(event.target.value)} />
              <button type="button" aria-label={visible ? "隐藏密码" : "显示密码"}
                aria-pressed={visible} onClick={() => setVisible(!visible)}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z" />
                  <circle cx="12" cy="12" r="3" />
                  {visible && <path d="M3 3l18 18" />}
                </svg></button>
            </div>
            {isRegister && <>
              <label htmlFor="auth-confirmation">确认密码</label>
              <input id="auth-confirmation" name="password-confirmation" type={visible ? "text" : "password"}
                autoComplete="new-password" required minLength={8} placeholder="再次输入密码"
                value={confirmation} disabled={loading} onChange={(event) => setConfirmation(event.target.value)} />
            </>}
            {!isRegister && <div className="auth-options">
              <label className="auth-remember"><input type="checkbox" checked={remember} disabled={loading}
                onChange={(event) => setRemember(event.target.checked)} />下次自动登录</label>
              <button type="button" disabled={loading} onClick={() => {
                setError("");
                setNotice("忘记密码请联系工作台管理员，由管理员在用户管理中重置密码。");
              }}>忘记密码？</button>
            </div>}
            {error && <div className="auth-message auth-error" role="alert">{error}</div>}
            {notice && <div className="auth-message auth-success" role="status">{notice}</div>}
            <button className="auth-submit" type="submit" disabled={loading}>
              {loading ? (isRegister ? "正在提交…" : "正在登录…") : (isRegister ? "创建账号" : "登录")}
            </button>
          </form>
          <footer>
            {isRegister ? "已有账号？" : "还没有账号？"}
            <button type="button" disabled={loading} onClick={() => changeMode(isRegister ? "login" : "register")}>
              {isRegister ? "立即登录" : "立即注册"}
            </button>
          </footer>
        </section>

      </div>
    </main>
  );
}
