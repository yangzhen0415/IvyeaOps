import { api } from "./client";
import type { StudioProject, StudioJob } from "./marketingStudio";

export type ProductBrief = {
  name: string; brand: string; sku: string; facts: string; audience: string;
  scenes: string; dimensions: string; package: string; keywords: string;
  brand_story: string; language: string; marketplace: string; style: string; outputs: string[];
};
export type ContentShot = { id: string; title: string; prompt: string; size: string };
export type ContentPlan = {
  summary: string; source: "ai" | "rule-based" | "edited";
  shots: ContentShot[];
  listing: { title: string; bullets: string[]; description: string; search_terms: string; aplus: { heading: string; body: string }[] };
};
export type ContentProject = {
  id: string; brief: ProductBrief; plan: ContentPlan | null; version: number;
  jobs: Record<string, string[]>; studio: StudioProject; created: number; updated: number;
};
const root = "/product-content/projects";
export const contentProjects = async () => (await api.get<{ projects: ContentProject[] }>(root)).data.projects;
export const contentGet = async (id: string) => (await api.get<ContentProject>(root + "/" + id)).data;
export const contentCreate = async (body: ProductBrief) => (await api.post<ContentProject>(root, body)).data;
export const contentUpdate = async (id: string, version: number, body: ProductBrief) => (await api.put<ContentProject>(root + "/" + id, body, { params: { version } })).data;
export const contentUpload = async (id: string, file: File) => {
  const data = new FormData(); data.append("file", file);
  return (await api.post<ContentProject>(root + "/" + id + "/assets", data)).data;
};
export const contentPlan = async (id: string, version: number) => (await api.post<ContentProject>(root + "/" + id + "/plan", { version }, { timeout: 110000 })).data;
export const contentSavePlan = async (id: string, version: number, plan: ContentPlan) => (await api.put<ContentProject>(root + "/" + id + "/plan", { version, plan })).data;
export const contentGenerate = async (id: string, shot: string, version: number) => (await api.post<StudioJob>(root + "/" + id + "/generate/" + shot, { version })).data;
