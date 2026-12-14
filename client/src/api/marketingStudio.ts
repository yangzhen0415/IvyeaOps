import { api } from "./client";
export type StudioMode = "marketing" | "edit" | "handheld" | "outfit" | "pose";
export type StudioAsset = {
  id: string;
  role: "product" | "detail";
  url: string;
};
export type StudioJob = {
  id: string;
  project: string;
  status: "processing" | "completed" | "failed";
  images: string[];
  error?: string;
  warning?: string;
};
export type StudioPlan = {
  source: "ai" | "rule-based";
  summary: string;
  shots: { title: string; prompt: string }[];
};
export type StudioStatus = {
  image_ready: boolean;
  text_ready: boolean;
  image_model: string;
  max_assets: number;
  max_upload_bytes: number;
};
export type StudioProject = {
  id: string;
  title: string;
  prompt: string;
  mode: StudioMode;
  size: string;
  plan: StudioPlan | null;
  assets: StudioAsset[];
  jobs: StudioJob[];
  created: number;
  updated: number;
};
export type StudioInput = {
  title: string;
  prompt: string;
  mode: StudioMode;
  size: string;
};
const root = "/marketing-studio";
export const studioStatus = async () =>
  (await api.get<StudioStatus>(root + "/config")).data;
export const studioProjects = async () =>
  (await api.get<{ projects: StudioProject[] }>(root + "/projects")).data
    .projects;
export async function studioUpload(
  id: string,
  file: File,
  role: "product" | "detail",
): Promise<StudioProject> {
  const data = new FormData();
  data.append("file", file);
  data.append("role", role);
  return (
    await api.post<StudioProject>(root + "/projects/" + id + "/assets", data)
  ).data;
}
export const studioCreate = async (data: StudioInput) =>
  (await api.post<StudioProject>(root + "/projects", data)).data;
export const studioUpdate = async (id: string, data: StudioInput) =>
  (await api.patch<StudioProject>(root + "/projects/" + id, data)).data;
export const studioPlan = async (id: string) =>
  (
    await api.post<StudioProject>(
      root + "/projects/" + id + "/plan",
      {},
      { timeout: 150000 },
    )
  ).data;
export const studioGenerate = async (
  id: string,
  prompt: string,
  size: string,
) =>
  (
    await api.post<StudioJob>(
      root + "/projects/" + id + "/generate",
      { prompt, size },
      { timeout: 150000 },
    )
  ).data;
export const studioProject = async (id: string) =>
  (await api.get<StudioProject>(root + "/projects/" + id)).data;
export const studioJob = async (id: string) =>
  (await api.get<StudioJob>(root + "/jobs/" + id)).data;
