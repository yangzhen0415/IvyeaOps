import { ASIN, newId, normalizeProducts, normalizeTrend, pageFetch, sleep } from "./common.js";

const KEY = "markCompanionJob";
let running = false;
const stopRequested = () => !running;

async function session() {
  return chrome.storage.local.get(["markBaseUrl", "markToken"]);
}

async function api(path, init = {}) {
  const current = await session();
  if (!current.markToken) throw new Error("请先在插件中保存配对令牌");
  const response = await fetch(`${current.markBaseUrl}${path}`, {
    ...init, signal: AbortSignal.timeout(25000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${current.markToken}` },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : `网站请求失败（${response.status}）`);
  return data;
}

const report = async (message) => chrome.storage.local.set({ [KEY]: { running, message, updatedAt: new Date().toISOString() } });

async function sourceImagePage(tabId, image) {
  const source = new URL(image);
  if (source.protocol !== "https:" || source.search || source.hash
    || !(source.hostname === "m.media-amazon.com" || source.hostname.endsWith(".ssl-images-amazon.com") || source.hostname.endsWith(".alicdn.com"))) {
    throw Object.assign(new Error("商品图片地址不支持图搜"), { code: "schema_unrecognized" });
  }
  const url = new URL("https://aibuy.1688.com/landingpage/new-home/find-products.html");
  url.search = new URLSearchParams({ bizType: "selectionTool", lang: "zh", currency: "CNY", customerId: "cbu", outImageAddress: image });
  const tab = await chrome.tabs.create({ url: "about:blank", active: false });
  try {
    const loaded = new Promise((resolve) => chrome.tabs.onUpdated.addListener(function listener(updated, change) {
      if (updated === tab.id && change.status === "complete") { chrome.tabs.onUpdated.removeListener(listener); resolve(); }
    }));
    await chrome.tabs.update(tab.id, { url: url.href });
    await loaded;
    await sleep(5000);
    const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: () => {
      const offers = [...document.querySelectorAll('a[href*="detail.1688.com/offer/"]')].slice(0, 3).map((link) => {
        const card = link.closest("li, article, div");
        return {
          offerId: (link.href.match(/offer\/(\d+)\.html/) || [])[1] || "",
          title: (card?.innerText || link.innerText || "").trim().slice(0, 200),
          link: link.href,
          imageUrl: card?.querySelector("img")?.currentSrc || "",
          price: card?.innerText?.match(/¥\s*[\d.]+/)?.[0]?.replace(/[^\d.]/g, "") || "",
          companyName: "",
        };
      }).filter((offer) => /^\d{5,25}$/.test(offer.offerId));
      return { api: "mtop.com.alibaba.cbu.crossborder.lp.imagesearch", ret: ["SUCCESS::调用成功"], data: { retCode: "S0000", result: { currentPage: "1", data: offers } } };
    } });
    return result?.result;
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function collect(tab) {
  const filters = Object.fromEntries(new URL(tab.url).searchParams);
  const marketplace = String(filters.market || "US").toUpperCase();
  const run = await api("/api/browser-companion/runs", { method: "POST", body: JSON.stringify({ marketplace, effective_filters: { ...filters, page_url: tab.url }, page_url: tab.url }) });
  let batch = await api(`/api/browser-companion/runs/${run.id}/collection-batch`);
  if (!batch.list_received) {
    const body = { market: marketplace, page: 1, size: 100, symbolFlag: false, monthName: "bsr_sales_nearly", selectType: "2",
      filterSub: false, weightUnit: "g", order: { field: "amz_unit", desc: true }, productTags: [], nodeIdPaths: [],
      sellerTypes: [], eligibility: [], pkgDimensionTypeList: [], sellerNationList: [], lowPrice: "N" };
    const response = await pageFetch(tab.id, "/v3/api/product-research", "POST", body);
    const items = normalizeProducts(response.data, marketplace);
    if (!items.length) throw Object.assign(new Error("卖家精灵没有返回可识别的商品"), { code: "schema_unrecognized" });
    await api(`/api/browser-companion/runs/${run.id}/deliver`, { method: "POST", body: JSON.stringify({
      delivery_id: newId(), source: "sellersprite_browser", fetched_at: new Date().toISOString(),
      request_summary: { endpoint: "/v3/api/product-research", page: 1, size: 100 }, items,
    }) });
    batch = await api(`/api/browser-companion/runs/${run.id}/collection-batch`);
  }
  for (const item of batch.items.filter((row) => ["pending", "failed"].includes(row.status))) {
    if (stopRequested()) throw new Error("已停止，已完成的数据已保存。");
    await report(`正在补齐 ${item.asin} 的趋势与货源…`);
    try {
      await api(`/api/browser-companion/trend-requests/${item.request_id}/claim`, { method: "POST" });
      const response = await pageFetch(tab.id, `/v2/keepa/subTrend/${marketplace.toLowerCase()}/${item.asin}?parentModule=ARA`, "GET");
      const series = normalizeTrend(response.data);
      if (!series.length) throw Object.assign(new Error("趋势数据为空"), { code: "schema_unrecognized" });
      await api(`/api/browser-companion/trend-requests/${item.request_id}/deliver`, { method: "POST", body: JSON.stringify({
        delivery_id: newId(), series, raw_payload: response.data, granularity: "platform", range_start: "", range_end: "",
      }) });
    } catch (error) {
      await api(`/api/browser-companion/trend-requests/${item.request_id}/fail`, { method: "POST", body: JSON.stringify({ message: String(error.message || error).slice(0, 400) }) }).catch(() => {});
      if (!["schema_unrecognized"].includes(error.code)) throw error;
    }
    await sleep(1500);
  }
  batch = await api(`/api/browser-companion/runs/${run.id}/collection-batch`);
  const sourcing = await api(`/api/browser-companion/runs/${run.id}/sourcing/prepare`, { method: "POST" });
  for (const item of sourcing.items.filter((row) => ["pending", "failed"].includes(row.status))) {
    if (stopRequested()) throw new Error("已停止，已完成的数据已保存。");
    await report(`正在读取 1688 图搜：${item.asin}…`);
    await sleep(2000);
    try {
      const response = await sourceImagePage(tab.id, item.source_image);
      await api(`/api/browser-companion/runs/${run.id}/sourcing/${item.candidate_id}/deliver`, { method: "POST", body: JSON.stringify({
        source_image: item.source_image, currency: "CNY", response_json: JSON.stringify(response),
      }) });
    } catch (error) {
      await api(`/api/browser-companion/runs/${run.id}/sourcing/${item.candidate_id}/fail`, { method: "POST", body: JSON.stringify({ error_code: error.code || "request_failed" }) }).catch(() => {});
      if (error.code !== "schema_unrecognized") throw error;
    }
  }
  await report("采集完成，可回到网站查看选品档案。");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "collect:start" && !running) {
    running = true;
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.url || !/^https:\/\/(?:www\.)?sellersprite\.com\/v3\/product-research/.test(tab.url)) throw new Error("请先打开卖家精灵商品研究页");
        await collect(tab);
      } catch (error) { await report(`采集暂停：${String(error.message || error).slice(0, 300)}`); }
      finally { running = false; await report("已停止"); }
    })();
    sendResponse({ started: true });
  } else if (message.type === "collect:stop") {
    running = false;
    sendResponse({ stopped: true });
  } else if (message.type === "job") {
    chrome.storage.local.get(KEY).then((data) => sendResponse(data[KEY] || { running: false, message: "" }));
    return true;
  }
  return true;
});
