const baseUrl = document.getElementById("baseUrl");
const token = document.getElementById("token");
const connection = document.getElementById("connection");
const message = document.getElementById("message");
const progress = document.getElementById("progress");
const collectButton = document.getElementById("collect");
const stopButton = document.getElementById("stop");

void (async () => {
  const saved = await chrome.storage.local.get(["markBaseUrl", "markToken"]);
  baseUrl.value = saved.markBaseUrl || baseUrl.value;
  token.value = saved.markToken || "";
  await verify();
  setInterval(async () => {
    const job = await chrome.runtime.sendMessage({ type: "job" });
    progress.textContent = job.message || "";
    collectButton.disabled = !!job.running;
    stopButton.disabled = !job.running;
  }, 1000);
})();

async function verify() {
  connection.textContent = "未连接";
  connection.classList.remove("online");
  if (!token.value.trim()) return;
  try {
    const response = await fetch(`${baseUrl.value.replace(/\/$/, "")}/api/browser-companion/me`, { headers: { Authorization: `Bearer ${token.value.trim()}` } });
    if (!response.ok) throw new Error(`连接失败（${response.status}）`);
    connection.textContent = "已连接";
    connection.classList.add("online");
  } catch (error) { message.textContent = error.message; }
}

document.getElementById("save").addEventListener("click", async () => {
  await chrome.storage.local.set({ markBaseUrl: baseUrl.value.replace(/\/$/, ""), markToken: token.value.trim() });
  message.textContent = "已保存";
  await verify();
});
collectButton.addEventListener("click", () => void chrome.runtime.sendMessage({ type: "collect:start" }));
stopButton.addEventListener("click", () => void chrome.runtime.sendMessage({ type: "collect:stop" }));
