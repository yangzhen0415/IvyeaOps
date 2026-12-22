export type OffsiteResult = {
  title: string; snippet: string; url: string; canonical_url?: string;
  provider?: string; providers?: string[]; query?: string; queries?: string[];
  retrieved_at?: string; published_at?: string; score?: number;
  level?: "high" | "possible" | "low"; reasons?: string[];
  content_types?: string[]; is_mirror?: boolean; relation_scope?: string; platform?: string;
};

export type OffsiteTask = {
  id: string;
  status: "queued" | "running" | "completed" | "partial" | "failed" | "cancelled";
  target: Record<string, string>;
  queries: string[];
  provider_runs: Array<{ provider: string; query: string; status: string; error_message?: string; duration_ms?: number }>;
  results: OffsiteResult[];
  completed: number; total: number;
  identity_status?: string; identity_message?: string; error?: string;
};

export type OffsiteTarget = {
  mode: "product" | "brand";
  asin?: string; title?: string; brand?: string; model?: string; domain?: string;
};

export type OffsiteRequest = {
  target: OffsiteTarget;
  providers: Array<"duckduckgo" | "slickdeals">;
  channels: string[];
  depth: "standard" | "deep";
  force_refresh?: boolean;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/offsite-finder${path}`, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body.detail === "string" ? body.detail : `请求失败（${response.status}）`);
  return body as T;
}

export const createOffsiteTask = (payload: OffsiteRequest) =>
  request<{ id: string }>("/tasks", { method: "POST", body: JSON.stringify(payload) });
export const getOffsiteTask = (id: string) => request<OffsiteTask>(`/tasks/${encodeURIComponent(id)}`);
export const cancelOffsiteTask = (id: string) =>
  request<OffsiteTask>(`/tasks/${encodeURIComponent(id)}`, { method: "DELETE" });
