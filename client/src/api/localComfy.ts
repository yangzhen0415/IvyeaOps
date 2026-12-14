const BASE = "http://127.0.0.1:8188";

async function comfy(path: string, init?: RequestInit) {
  try {
    return await fetch(BASE + path, {
      ...init,
      credentials: "omit",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error("无法连接本机 ComfyUI。请在这台电脑启动 ComfyUI，并允许浏览器访问本地网络。");
  }
}

export async function submitLocalImage(text: string, size: string, count: number): Promise<string> {
  const [width, height] = size.split("x").map(Number);
  if (count !== 1 || ![width, height].every(n => Number.isInteger(n) && n >= 256 && n <= 1024 && n % 8 === 0)) {
    throw new Error("本地 SDXL 每次生成 1 张，宽高须为 256–1024 之间的 8 的倍数。");
  }
  const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
  const prompt = {
    1: node("CheckpointLoaderSimple", { ckpt_name: "sd_xl_base_1.0.safetensors" }),
    2: node("CLIPTextEncode", { clip: ["1", 1], text }),
    3: node("CLIPTextEncode", { clip: ["1", 1], text: "" }),
    4: node("EmptyLatentImage", { width, height, batch_size: 1 }),
    5: node("KSampler", {
      model: ["1", 0], positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0],
      seed: crypto.getRandomValues(new Uint32Array(1))[0], steps: 20, cfg: 6,
      sampler_name: "euler", scheduler: "normal", denoise: 1,
    }),
    6: node("VAEDecode", { samples: ["5", 0], vae: ["1", 2] }),
    7: node("SaveImage", { images: ["6", 0], filename_prefix: "ivyea_sdxl" }),
  };
  const response = await comfy("/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  const result = await response.json();
  if (!response.ok || !result.prompt_id) {
    throw new Error(result.error?.message || "ComfyUI 拒绝了工作流，请检查 SDXL 模型是否已加载。");
  }
  return result.prompt_id;
}

export async function localImageStatus(id: string): Promise<{ status: string; images: string[]; progress?: number; error?: string }> {
  const response = await comfy("/history/" + encodeURIComponent(id));
  if (!response.ok) throw new Error("无法查询本机出图状态。");
  const history = (await response.json())[id];
  if (!history) return { status: "running", images: [] };
  const results = history.outputs?.["7"]?.images as Array<{ filename: string; subfolder: string; type: string }> | undefined;
  if (history.status?.status_str !== "success" || !results?.length) {
    const error = history.status?.messages?.find(([kind]: [string]) => kind === "execution_error")?.[1];
    return { status: "failed", images: [], error: error?.exception_message || "本地工作流未生成图片。" };
  }
  return {
    status: "completed",
    images: results.map(({ filename, subfolder, type }) =>
      BASE + "/view?" + new URLSearchParams({ filename, subfolder, type })),
  };
}
