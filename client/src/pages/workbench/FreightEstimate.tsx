import { useRef, useState } from "react";

type Basis = "kg" | "m3" | "shipment";
type Quote = { id: number; name: string; basis: Basis; rate: string; amount: string; fees: string };
const blank = (id: number): Quote => ({ id, name: "", basis: "kg", rate: "", amount: "", fees: "" });

function nonnegative(value: string): number | null {
  const number = Number(value);
  return value.trim() && Number.isFinite(number) && number >= 0 ? number : null;
}

function estimate(quote: Quote, weight: string, volume: string): number | null {
  const rate = nonnegative(quote.rate);
  const fees = nonnegative(quote.fees || "0");
  const quantity = quote.basis === "shipment" ? 1 : nonnegative(
    quote.amount || (quote.basis === "kg" ? weight : volume),
  );
  if (rate === null || fees === null || quantity === null || quantity <= 0) return null;
  const total = rate * quantity + fees;
  return Number.isFinite(total) ? total : null;
}

export default function FreightEstimate() {
  const sequence = useRef(3);
  const [quotes, setQuotes] = useState(() => [blank(1), blank(2)]);
  const [currency, setCurrency] = useState("CNY");
  const [weight, setWeight] = useState("");
  const [volume, setVolume] = useState("");
  const costs = quotes.map(quote => ({ quote, total: estimate(quote, weight, volume) }))
    .filter((row): row is { quote: Quote; total: number } => row.total !== null)
    .sort((a, b) => a.total - b.total);
  const money = new Intl.NumberFormat("zh-CN", { style: "currency", currency });

  function edit(id: number, patch: Partial<Quote>) {
    setQuotes(items => items.map(quote => quote.id === id ? { ...quote, ...patch } : quote));
  }

  return (
    <div style={{ display: "grid", gap: 14, color: "var(--t)" }}>
      <div className="fq-form" style={{ flexWrap: "wrap" }}>
        <label className="fq-field">货物总毛重（kg）
          <input className="fq-input" type="number" min="0" step="any" value={weight}
            onChange={e => setWeight(e.target.value)} />
        </label>
        <label className="fq-field">货物总体积（m³）
          <input className="fq-input" type="number" min="0" step="any" value={volume}
            onChange={e => setVolume(e.target.value)} />
        </label>
        <label className="fq-field">统一币种
          <select className="fq-input" value={currency} onChange={e => setCurrency(e.target.value)}>
            <option>CNY</option><option>USD</option><option>EUR</option><option>GBP</option>
          </select>
        </label>
      </div>
      <p style={{ color: "var(--t3)", fontSize: 12 }}>
        请填同一票货、同一服务范围的报价，先自行统一币种。若货代按材积重或最低计费量结算，填入该渠道的实际计费量。
      </p>
      {quotes.map((quote, index) => (
        <fieldset key={quote.id} style={{ border: "1px solid var(--b)", borderRadius: 8, padding: 12 }}>
          <legend>报价 {index + 1}</legend>
          <div className="fq-form" style={{ flexWrap: "wrap" }}>
            <label className="fq-field">货代或渠道
              <input className="fq-input" value={quote.name} onChange={e => edit(quote.id, { name: e.target.value })} />
            </label>
            <label className="fq-field">计费方式
              <select className="fq-input" value={quote.basis} onChange={e => edit(quote.id, { basis: e.target.value as Basis, amount: "" })}>
                <option value="kg">按公斤</option><option value="m3">按立方</option><option value="shipment">按票</option>
              </select>
            </label>
            <label className="fq-field">报价单价（{currency}）
              <input className="fq-input" type="number" min="0" step="any" value={quote.rate}
                onChange={e => edit(quote.id, { rate: e.target.value })} />
            </label>
            {quote.basis !== "shipment" && <label className="fq-field">实际计费量（{quote.basis === "kg" ? "kg" : "m³"}）
              <input className="fq-input" type="number" min="0" step="any" placeholder="默认使用货物总量" value={quote.amount}
                onChange={e => edit(quote.id, { amount: e.target.value })} />
            </label>}
            <label className="fq-field">附加费合计（{currency}）
              <input className="fq-input" type="number" min="0" step="any" placeholder="0" value={quote.fees}
                onChange={e => edit(quote.id, { fees: e.target.value })} />
            </label>
            <button className="tbtn" disabled={quotes.length <= 1} onClick={() => setQuotes(items => items.filter(item => item.id !== quote.id))}>移除</button>
          </div>
        </fieldset>
      ))}
      <div><button className="tbtn" onClick={() => {
        const quote = blank(sequence.current++);
        setQuotes(items => [...items, quote]);
      }}>＋ 添加报价</button></div>
      <section aria-live="polite">
        <h3>预计总价</h3>
        {costs.length === 0 ? <p>填写有效的单价和计费量后显示结果。</p> : <ol>
          {costs.map(({ quote, total }) => <li key={quote.id}>
            {quote.name.trim() || `报价 ${quotes.indexOf(quote) + 1}`} · <strong>{money.format(total)}</strong>
          </li>)}
        </ol>}
      </section>
    </div>
  );
}
