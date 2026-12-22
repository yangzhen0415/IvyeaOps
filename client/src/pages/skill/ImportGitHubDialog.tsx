import Icon from "../../components/Icon";
import { useState } from "react";
import Modal from "./Modal";
import { importFromGitHub } from "../../api/skill";
import { errText } from "../../lib/errText";

// A pasted directory or SKILL.md link must not silently import the repository root.
function normalizeRepo(input: string) {
  const s = input.trim();
  if (!s) return null;
  const shortRe = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
  if (shortRe.test(s)) return { repo: s.replace(/\.git$/, ""), branch: "", subdir: "" };
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" || u.hostname !== "github.com" || u.username || u.password) return null;
    const [owner, project, type, ref, ...path] = u.pathname.slice(1).replace(/\/$/, "").split("/");
    const repo = owner + "/" + project?.replace(/\.git$/, "");
    if (!project || !shortRe.test(repo)) return null;
    if (type && (!["tree", "blob"].includes(type) || !ref)) return null;
    if (type === "blob" && path.pop()?.toLowerCase() !== "skill.md") return null;
    return { repo, branch: decodeURIComponent(ref || ""), subdir: decodeURIComponent(path.join("/")) };
  } catch {
    return null;
  }
}

export type ImportGitHubDialogProps = {
  onClose: () => void;
  onCreated: (name: string) => void;
};

export default function ImportGitHubDialog({ onClose, onCreated }: ImportGitHubDialogProps) {
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [subdir, setSubdir] = useState("");
  const [targetName, setTargetName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const normalized = normalizeRepo(repo);
  const canSubmit = !!normalized && !submitting;

  const submit = async () => {
    setErr(null);
    if (!normalized) {
      setErr("仓库格式不合法，请填 'owner/repo' 或完整 GitHub URL。");
      return;
    }
    setSubmitting(true);
    try {
      const res = await importFromGitHub({
        repo: normalized.repo,
        branch: branch.trim() || undefined,
        subdir: subdir.trim() || undefined,
        target_name: targetName.trim() || undefined,
      });
      onCreated(res.imported_name);
    } catch (e: any) {
      setErr(errText(e, "导入失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="从 GitHub 导入 Skill"
      onClose={onClose}
      locked={submitting}
      width={520}
      footer={
        <>
          <button className="tbtn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="tbtn primary" onClick={submit} disabled={!canSubmit}>
            {submitting ? "导入中…（可能需几秒）" : "导入"}
          </button>
        </>
      }
    >
      {err && <div className="sks-error rf-warn-line" style={{ marginBottom: 10 }}><Icon name="alert" size={14} />{err}</div>}

      <div className="sks-form-row">
        <label htmlFor="skill-repo">仓库<span className="req">*</span></label>
        <input
          id="skill-repo"
          className="sks-input"
          value={repo}
          onChange={(e) => {
            const value = e.target.value;
            const parsed = normalizeRepo(value);
            setRepo(value);
            setBranch(parsed?.branch || "");
            setSubdir(parsed?.subdir || "");
          }}
          placeholder="owner/repo 或 https://github.com/owner/repo"
          autoFocus
          disabled={submitting}
        />
        <div className="hint">
          {repo && !normalized
            ? <span style={{ color: "var(--red)" }}>格式不合法</span>
            : normalized
              ? <span style={{ color: "var(--acc)" }}>识别为 {normalized.repo}</span>
              : "支持公开仓库、技能目录或 SKILL.md 文件链接。"}
        </div>
      </div>

      <div className="sks-form-row" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <div>
          <label>分支</label>
          <input
            className="sks-input"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder="自动选择默认分支"
            disabled={submitting}
          />
        </div>
        <div>
          <label>目标名（可选）</label>
          <input
            className="sks-input"
            value={targetName}
            onChange={(e) => setTargetName(e.target.value.trim())}
            placeholder="留空自动推导"
            disabled={submitting}
          />
        </div>
      </div>

      <div className="sks-form-row">
        <label>子目录（可选）</label>
        <input
          className="sks-input"
          value={subdir}
          onChange={(e) => setSubdir(e.target.value)}
          placeholder="例如 skills/my-skill，留空=仓库根"
          disabled={submitting}
        />
        <div className="hint">
          一次导入一个技能。填写 SKILL.md 所在目录，文件在仓库根目录时留空。
        </div>
      </div>
    </Modal>
  );
}
