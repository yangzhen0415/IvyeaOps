import { afterEach, describe, expect, it, vi } from 'vitest'
import { pollManagedImageJob, submitManagedImageJob, type ManagedJob } from './managedImageJob'

const owner = 'a'.repeat(32)
const id = 'b'.repeat(32)
const url = `/api/amazon-image-studio/media/${owner}/${'c'.repeat(64)}.jpg`
const image = { url, thumbnail_url: `${url}/thumbnail`, width: 1200, height: 900 }

function job(): ManagedJob {
  return { owner, id, startedAt: Date.now(), onAccepted: vi.fn() }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('managed studio jobs', () => {
  it('queries the same task after a lost submit acknowledgement', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error('connection dropped'))
      .mockResolvedValueOnce(Response.json({ status: 'done', result: { data: [image] } }))
    vi.stubGlobal('fetch', fetch)
    const result = await submitManagedImageJob('/submit', { method: 'POST' }, job())
    expect(fetch.mock.calls).toHaveLength(2)
    expect(fetch.mock.calls[0][1].method).toBe('POST')
    expect(fetch.mock.calls[1][0]).toBe(`/api/amazon-image-studio/tasks/${owner}/${id}`)
    expect(result.images).toEqual([url])
    expect(result.managedImages).toEqual([image])
  })

  it('continues checking after 180 seconds and stops after 5 further minutes', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ status: 'running' })))
    vi.stubGlobal('fetch', fetch)
    const tracking = job()
    const result = pollManagedImageJob(tracking)
    await vi.advanceTimersByTimeAsync(180_000)
    const count = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(9_999)
    expect(fetch.mock.calls).toHaveLength(count)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetch.mock.calls).toHaveLength(count + 1)
    await vi.advanceTimersByTimeAsync(290_000)
    await expect(result).resolves.toBeNull()
    const finalCount = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(20_000)
    expect(fetch.mock.calls).toHaveLength(finalCount)
  })

  it('displays a result completed during low-frequency polling', async () => {
    vi.useFakeTimers()
    const tracking = job()
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json(Date.now() - tracking.startedAt < 210_000
      ? { status: 'running' } : { status: 'done', result: { data: [image] } })))
    vi.stubGlobal('fetch', fetch)
    const result = pollManagedImageJob(tracking)
    await vi.advanceTimersByTimeAsync(210_000)
    expect((await result)?.images).toEqual([url])
  })
})
