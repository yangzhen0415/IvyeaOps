import { useState } from "react";
import { Button, Notice } from "../../components/ds";
import { importLocalSkill } from "../../api/skill";
import { errText } from "../../lib/errText";
import Modal from "./Modal";

export default function ImportLocalDialog({ onClose, onCreated }: {
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const [file, setFile] = useState<File>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (!file || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await importLocalSkill(file, name.trim());
      onCreated(result.imported_name);
    } catch (e) {
      setError(errText(e, "导入失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="从本地导入 Skill" onClose={onClose} locked={busy} footer={
      <>
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button kind="primary" disabled={busy || !file} onClick={submit}>{busy ? "导入中…" : "导入"}</Button>
      </>
    }>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="sks-form-row">
        <label htmlFor="skill-local-file">技能文件</label>
        <input id="skill-local-file" type="file" accept=".md" disabled={busy}
          onChange={(event) => { setFile(event.target.files?.[0]); setError(""); }} />
        <div className="hint">请选择单个 SKILL.md 文件。如需一并导入附件，请从 GitHub 导入。</div>
      </div>
      <div className="sks-form-row">
        <label htmlFor="skill-local-name">目标名（可选）</label>
        <input id="skill-local-name" className="sks-input" value={name} disabled={busy}
          onChange={(event) => setName(event.target.value)} placeholder="留空使用文件头部的 name" />
        <div className="hint">名称以小写字母开头，可包含数字、短横线和下划线，如 my-skill。</div>
      </div>
    </Modal>
  );
}
