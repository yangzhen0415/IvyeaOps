import { useEffect, useRef, useState } from "react";
import { Download, Link2, Search, Trash2, Upload } from "lucide-react";
import { createDevice, importArchive, listDevices, listProducts, revokeDevice, type DossierProduct } from "../../api/companion";
import { EmptyState } from "../../components/ds";
import "./ProductDossier.css";

const money = (value?: number, currency?: string) => value == null ? "—" : new Intl.NumberFormat("zh-CN", { style: "currency", currency: currency || "USD", maximumFractionDigits: 2 }).format(value);

export default function ProductDossier() {
  const [items, setItems] = useState<DossierProduct[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof listDevices>>["items"]>([]);
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);

  async function load() {
    const current = ++sequence.current;
    setLoading(true);
    try {
      const result = await listProducts(query.trim(), status);
      if (current !== sequence.current) return;
      setItems(result.items);
      setTotal(result.total);
      setError("");
    } catch (err) {
      if (current === sequence.current) setError((err as Error).message);
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [query, status]);
  useEffect(() => { listDevices().then((result) => setDevices(result.items)).catch(() => {}); }, []);

  async function pair() {
    setError(""); setMessage("");
    try {
      const issued = await createDevice("我的 Chrome");
      setToken(issued.token);
      setMessage("配对令牌已生成，请粘贴到插件。令牌只显示一次。");
      setDevices((current) => [...current, { device_id: issued.device_id, device_name: "我的 Chrome", created_at: Math.floor(Date.now() / 1000), last_seen: 0 }]);
    } catch (err) { setError((err as Error).message); }
  }

  async function upload(file?: File) {
    if (!file) return;
    setError(""); setMessage("");
    try {
      const result = await importArchive(file);
      setMessage(`已导入 ${result.products_added} 个商品、${result.trends_added} 条趋势。`);
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="dossier-page">
      <header className="dossier-header">
        <div><h1>选品档案</h1><p>保存商品、Keepa 趋势和 1688 参考货源，可导入或导出 JSON。</p></div>
        <div className="dossier-actions">
          <button type="button" onClick={() => fileRef.current?.click()}><Upload size={15} />导入 JSON</button>
          <a href="/api/browser-companion/archive.json"><Download size={15} />导出压缩 JSON</a>
          <input ref={fileRef} type="file" accept=".json,.gz,application/json,application/gzip" hidden onChange={(event) => void upload(event.target.files?.[0])} />
        </div>
      </header>

      <section className="dossier-panel">
        <div className="dossier-section-title"><Link2 size={15} />浏览器助手</div>
        <p>安装配套插件后，在卖家精灵商品研究页点击「采集」。插件使用独立配对令牌，只能回传数据。</p>
        <div className="dossier-pair">
          <button type="button" className="dossier-primary" onClick={() => void pair()}>生成配对令牌</button>
          {token && <code>{token}</code>}
          {!!devices.length && <ul>{devices.map((device) => <li key={device.device_id}>
            <span>{device.device_name}</span>
            <button type="button" aria-label="撤销设备" onClick={() => revokeDevice(device.device_id).then(() => setDevices((current) => current.filter((row) => row.device_id !== device.device_id))).catch((err) => setError(err.message))}><Trash2 size={14} /></button>
          </li>)}</ul>}
        </div>
        {message && <p role="status">{message}</p>}
        {error && <p role="alert" className="dossier-error">{error}</p>}
      </section>

      <section className="dossier-panel">
        <div className="dossier-toolbar">
          <label className="dossier-search"><Search size={15} /><input value={query} placeholder="搜索 ASIN、标题或品牌" onChange={(event) => setQuery(event.target.value)} /></label>
          <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="采集状态">
            <option value="all">全部状态</option><option value="complete">已有趋势</option><option value="collecting">待补趋势</option>
          </select>
          <span>{loading ? "加载中…" : `${total} 个商品`}</span>
        </div>
        {!items.length && !loading
          ? <EmptyState icon="search" title="还没有选品档案" desc="用插件采集商品，或导入本站导出的 JSON 文件。" />
          : <div className="dossier-grid">{items.map((item) => (
            <article key={`${item.marketplace}-${item.asin}`} className="dossier-card">
              {item.image_url && <img src={item.image_url} alt="" loading="lazy" referrerPolicy="no-referrer" />}
              <div className="dossier-card-body">
                <h2>{item.title || item.asin}</h2>
                <dl>
                  <div><dt>ASIN</dt><dd>{item.asin}</dd></div>
                  <div><dt>站点</dt><dd>{item.marketplace}</dd></div>
                  <div><dt>平台价</dt><dd>{money(item.price, item.currency_code)}</dd></div>
                  <div><dt>月销量</dt><dd>{item.monthly_sales ?? "—"}</dd></div>
                  <div><dt>评论数</dt><dd>{item.review_count ?? "—"}</dd></div>
                  <div><dt>BSR</dt><dd>{item.bsr ?? "—"}</dd></div>
                </dl>
                <div className="dossier-tags">
                  <span>{item.has_trend ? "已有趋势" : "待补趋势"}</span>
                  {item.sourcing?.items?.length ? <span>{item.sourcing.items.length} 个参考货源</span> : null}
                </div>
                {!!item.sourcing?.items?.length && <ol className="dossier-sources">
                  {item.sourcing.items.map((source) => <li key={source.offer_id}>
                    <a href={source.link} target="_blank" rel="noopener noreferrer">{source.title}</a>
                    <span>{source.price ? `¥${source.price}` : "价格待确认"}{source.company_name ? ` · ${source.company_name}` : ""}</span>
                  </li>)}
                </ol>}
              </div>
            </article>
          ))}</div>}
      </section>
    </div>
  );
}
