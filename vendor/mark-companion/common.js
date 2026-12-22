export const ASIN = /^[A-Z0-9]{10}$/;
export const newId = () => crypto.randomUUID().replaceAll("-", "");
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function pageFetch(tabId, path, method, body) {
  const allowed = (method === "POST" && path === "/v3/api/product-research")
    || (method === "GET" && /^\/v2\/keepa\/subTrend\/[a-z]{2}\/[A-Z0-9]{5,32}\?parentModule=ARA$/.test(path));
  if (!allowed) throw new Error("不允许的页面请求");
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [path, method, body],
    func: async (requestPath, requestMethod, requestBody) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        const response = await fetch(requestPath, {
          method: requestMethod, credentials: "include", signal: controller.signal,
          ...(requestBody ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(requestBody) } : {}),
        });
        return { ok: response.ok, status: response.status, text: await response.text() };
      } finally { clearTimeout(timer); }
    },
  });
  const result = injection?.result || {};
  if (!result.text) throw Object.assign(new Error("页面没有返回数据"), { code: "request_failed" });
  return { ...result, data: JSON.parse(result.text) };
}

export function normalizeProducts(payload, marketplace) {
  const rows = [];
  const visit = (node, depth) => {
    if (!node || depth > 7) return;
    if (Array.isArray(node)) { node.slice(0, 400).forEach((item) => visit(item, depth + 1)); return; }
    if (typeof node !== "object") return;
    const fields = {};
    const flatten = (value, prefix = "") => {
      for (const [key, item] of Object.entries(value || {})) {
        const name = `${prefix}${key}`.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (item && typeof item === "object" && !Array.isArray(item)) flatten(item, `${name}.`);
        else if (fields[name] === undefined) fields[name] = item;
      }
    };
    flatten(node);
    const pick = (aliases) => aliases.map((key) => fields[key]).find((value) => value !== undefined && value !== null && value !== "");
    const number = (value) => {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value !== "string" || !/\d/.test(value)) return null;
      return Number(value.replace(/[^\d.-]/g, ""));
    };
    const text = (value) => typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : null;
    const asin = text(pick(["asin", "productasin", "childasin", "amzasin"]));
    if (asin && ASIN.test(asin.toUpperCase())) {
      rows.push({
        asin: asin.toUpperCase(),
        parent_asin: text(pick(["parentasin", "parent"])),
        title: text(pick(["title", "producttitle", "name"])),
        brand: text(pick(["brand", "brandname"])),
        image_url: text(pick(["bigimageurl", "imageurl", "mainimage", "img"])),
        product_url: text(pick(["asinurl", "producturl", "amazonurl"])) || `https://www.amazon.com/dp/${asin.toUpperCase()}`,
        category: text(pick(["categoryname", "category"])),
        currency_code: "USD",
        price: number(pick(["price", "currentprice", "amzprice"])),
        monthly_sales: number(pick(["totalunits", "monthlysales"])),
        monthly_revenue: number(pick(["monthlyrevenue", "salesamount"])),
        rating: number(pick(["rating", "star"])),
        review_count: number(pick(["reviewcount", "reviews", "ratings"])),
        bsr: number(pick(["bsr", "salesrank"])),
        product_data: node,
      });
      return;
    }
    Object.values(node).slice(0, 60).forEach((item) => visit(item, depth + 1));
  };
  visit(payload, 0);
  return [...new Map(rows.map((row) => [row.asin, row])).values()];
}

export function normalizeTrend(payload) {
  const chart = payload?.data?.keepa;
  if (!chart || !Array.isArray(chart.times) || !chart.keepa) return [];
  return ["bsr", "sales", "price", "rating", "reviewCount"].flatMap((field) => {
    const values = chart.keepa[field];
    if (!Array.isArray(values)) return [];
    const points = chart.times.map((time, index) => ({ time, value: values[index] })).filter((point) => Number.isFinite(point.value));
    return points.length ? [{ metric: field, points: points.slice(-1000) }] : [];
  });
}
