export type DossierProduct = {
  asin: string; marketplace: string; title?: string; brand?: string; image_url?: string;
  product_url?: string; category?: string; currency_code?: string; price?: number;
  monthly_sales?: number; monthly_revenue?: number; rating?: number; review_count?: number;
  bsr?: number; fetched_at?: string; source?: string; has_trend?: boolean;
  sourcing?: { currency?: string; items?: Array<{ offer_id?: string; title?: string; link?: string; price?: string; company_name?: string; location?: string }> };
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/browser-companion${path}`, { ...init, credentials: "include" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body.detail === "string" ? body.detail : `请求失败（${response.status}）`);
  return body as T;
}

export const listProducts = (query: string, status: string) =>
  request<{ items: DossierProduct[]; total: number }>(`/products?q=${encodeURIComponent(query)}&status=${encodeURIComponent(status)}`);
export const listDevices = () => request<{ items: Array<{ device_id: string; device_name: string; created_at: number; last_seen: number }> }>("/devices");
export const createDevice = (deviceName: string) =>
  request<{ device_id: string; token: string; expires_in: number }>("/session", { method: "POST", body: JSON.stringify({ device_name: deviceName }) });
export const revokeDevice = (deviceId: string) => request<{ ok: boolean }>(`/devices/${encodeURIComponent(deviceId)}`, { method: "DELETE" });
export const importArchive = async (file: File) => {
  const body = new FormData();
  body.append("file", file);
  return request<{ products_added: number; trends_added: number }>("/archive.json", { method: "POST", body });
};
