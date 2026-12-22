import type { CallApiResult } from './imageApiShared'

export interface ManagedImage {
  url: string
  thumbnail_url: string
  width: number
  height: number
  revised_prompt?: string
}

export interface ManagedJob {
  id: string
  owner: string
  startedAt: number
  onAccepted: (id: string) => void | Promise<void>
}

const ACTIVE_WAIT_MS = 180_000
const BACKGROUND_WAIT_MS = 300_000
const ROOT = '/api/amazon-image-studio'

export function managedImageOwner(): string | undefined {
  const namespace = (globalThis as typeof globalThis & {
    __MARK_STUDIO_CONFIG__?: { namespace?: string }
  }).__MARK_STUDIO_CONFIG__?.namespace
  return namespace && /^[a-f0-9]{32}$/.test(namespace) ? namespace : undefined
}

export function newManagedImageJobId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

function resultFromJob(items: unknown, owner: string): CallApiResult {
  const valid = new RegExp(`^${ROOT}/media/${owner}/[a-f0-9]{64}\\.(?:jpg|png|webp)$`)
  if (!Array.isArray(items) || !items.length) throw new Error('任务没有返回图片')
  const images = items.map((item): ManagedImage => {
    if (!item || typeof item.url !== 'string' || !valid.test(item.url) || item.thumbnail_url !== `${item.url}/thumbnail`
      || !Number.isInteger(item.width) || item.width <= 0 || !Number.isInteger(item.height) || item.height <= 0) {
      throw new Error('任务返回了无效的图片地址')
    }
    return item
  })
  return {
    images: images.map(image => image.url),
    managedImages: images,
    actualParamsList: images.map(image => ({ size: `${image.width}x${image.height}` })),
    revisedPrompts: images.map(image => image.revised_prompt),
  }
}

async function fetchJob(job: ManagedJob): Promise<CallApiResult | null> {
  let response: Response
  try {
    response = await fetch(`${ROOT}/tasks/${job.owner}/${job.id}`, {
      cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(8_000),
    })
  } catch {
    return null
  }
  if (response.status === 401 || response.status === 403) throw new Error('登录状态已变化，请重新打开图片工作台')
  if (!response.ok) return null
  const state = await response.json()
  if (state.status === 'done') return resultFromJob(state.result?.data, job.owner)
  if (state.status === 'failed' || state.status === 'unknown') throw new Error(state.error || '上游任务已结束')
  return null
}

export async function pollManagedImageJob(job: ManagedJob, once = false): Promise<CallApiResult | null> {
  const deadline = job.startedAt + ACTIVE_WAIT_MS + BACKGROUND_WAIT_MS
  while (true) {
    const result = await fetchJob(job)
    const remaining = deadline - Date.now()
    if (result || once || remaining <= 0) return result
    const interval = Date.now() - job.startedAt >= ACTIVE_WAIT_MS ? 10_000 : 3_000
    await new Promise(resolve => setTimeout(resolve, Math.min(remaining, interval)))
  }
}

export async function submitManagedImageJob(url: string, init: RequestInit, job: ManagedJob): Promise<CallApiResult> {
  const headers = new Headers(init.headers)
  headers.set('X-Mark-Image-Task', job.id)
  await job.onAccepted(job.id)
  let response: Response | undefined
  try {
    response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(45_000) })
  } catch {
    // A dropped POST response doesn't establish whether the server queued it. Query the same ID only.
  }
  if (response?.status === 202) {
    const { task_id: id } = await response.json()
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new Error('任务返回了无效的 ID')
    job = { ...job, id }
    await job.onAccepted(id)
  } else if (response && response.status < 500) {
    const { detail } = await response.json().catch(() => ({}))
    throw new Error(typeof detail === 'string' ? detail : `图片任务提交失败（HTTP ${response.status}）`)
  }
  return (await pollManagedImageJob(job)) ?? { images: [], managedAwaitingStatus: true }
}
