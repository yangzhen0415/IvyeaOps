import { useState, type FormEvent } from "react";
import axios from "axios";
import ReactMarkdown from "react-markdown";
import { api } from "../../api/client";

type Competitor = {
  asin: string; title?: string; brand?: string; price?: number; rating?: number; review_count?: number;
};
type Evidence = {
  asin: string; market_name: string; market_keyword: string; product: string;
  reviews: string; competitors: Competitor[]; warnings: string[];
};

export default function ProductSelection() {
  const [asin, setAsin] = useState("");
  const [keyword, setKeyword] = useState("");
  const [evidence, setEvidence] = useState<Evidence>();
  const [analysis, setAnalysis] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await action();
    } catch (err) {
      const detail = axios.isAxiosError(err) ? err.response?.data?.detail : undefined;
      setError(typeof detail === "string" ? detail : "请求失败，请稍后重试。");
    } finally {
      setBusy("");
    }
  }

  function lookup(event: FormEvent) {
    event.preventDefault();
    if (!/^[a-z0-9]{10}$/i.test(asin.trim())) {
      setError("请输入 10 位美国站 ASIN。");
      return;
    }
    setEvidence(undefined);
    setAnalysis("");
    void run("正在查询 Sorftime 数据…", async () => {
      const { data } = await api.post<Evidence>("/product-selection/lookup",
        { asin, market_keyword: keyword }, { timeout: 120000 });
      setEvidence(data);
    });
  }

  function diagnose(report: Evidence) {
    void run("正在生成升级诊断…", async () => {
      const { data } = await api.post<{ analysis: string }>("/product-selection/analyze", report, { timeout: 150000 });
      setAnalysis(data.analysis);
    });
  }

  function download(report: Evidence) {
    void run("正在导出…", async () => {
      const { data } = await api.post<Blob>("/product-selection/export", { ...report, analysis }, { responseType: "blob" });
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = "selection-" + report.asin + ".xlsx";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  const evidenceStyle = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 360, overflow: "auto" } as const;
  return (
    <div>
      <h1 className="ptitle">选品与产品升级</h1>
      <form className="card" style={{ padding: 20, display: "grid", gap: 12 }} onSubmit={lookup}>
        <label>美国站 ASIN <input className="market-query-input" required value={asin} maxLength={10}
          onChange={(event) => setAsin(event.target.value)} disabled={!!busy} /></label>
        <label>细分市场关键词（可选） <input className="market-query-input" value={keyword} maxLength={120}
          onChange={(event) => setKeyword(event.target.value)} disabled={!!busy} /></label>
        <div><button className="market-btn market-btn-submit" disabled={!!busy}>查询商品证据</button></div>
      </form>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {evidence && <section className="card" style={{ padding: 20, display: "grid", gap: 16 }}>
        <h2>{evidence.asin} · {evidence.market_name || "细分市场待确认"}</h2>
        {!!evidence.warnings.length && <ul>{evidence.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
        <details><summary>商品资料</summary><pre style={evidenceStyle}>{evidence.product}</pre></details>
        <details><summary>评论证据</summary><pre style={evidenceStyle}>{evidence.reviews || "暂无评论数据"}</pre></details>
        <h3>竞品样本</h3>
        {evidence.competitors.length ? <div style={{ overflowX: "auto" }}><table>
          <thead><tr><th>ASIN</th><th>标题</th><th>价格（USD）</th><th>评分</th><th>评论数</th></tr></thead>
          <tbody>{evidence.competitors.map((row, index) => <tr key={row.asin + index}>
            <td>{row.asin || "—"}</td><td>{row.title || "—"}</td><td>{row.price ?? "—"}</td>
            <td>{row.rating ?? "—"}</td><td>{row.review_count ?? "—"}</td>
          </tr>)}</tbody>
        </table></div> : <p>暂无竞品样本</p>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button className="market-btn market-btn-submit" disabled={!!busy} onClick={() => diagnose(evidence)}>确认市场并生成升级诊断</button>
          <button className="market-btn market-btn-copy" disabled={!!busy} onClick={() => download(evidence)}>导出 Excel</button>
        </div>
        {analysis && <article><ReactMarkdown disallowedElements={["img"]}>{analysis}</ReactMarkdown></article>}
      </section>}
    </div>
  );
}
