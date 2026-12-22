import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The module graph reads window.location at import time; node has none. vi.hoisted runs first.
vi.hoisted(() => {
  ;(globalThis as unknown as { location: Location }).location = { origin: 'http://localhost', href: 'http://localhost/', protocol: 'http:', host: 'localhost', hostname: 'localhost', pathname: '/', search: '', hash: '' } as Location
  ;(globalThis as unknown as { __PLANNER_TIMEOUT_MS?: number }).__PLANNER_TIMEOUT_MS = 300
})
import { callAmazonPlannerApi } from './listingPlannerApi'
import type { AmazonPromptDraft } from './amazonPrompt'

const draft: AmazonPromptDraft = {
  productTitle: 'Test Product', category: '', brand: '', color: '', material: '', audience: '',
  packageIncludes: '', sellingPoints: '', forbidden: '', scene: '',
} as unknown as AmazonPromptDraft

const profile = {
  id: 'p', name: 'relay', provider: 'openai', baseUrl: 'https://relay.test/v1', apiKey: 'k', model: 'm',
  timeout: 180, apiMode: 'chat', codexCli: false, apiProxy: false,
}

const moduleJson = (slot: string) => JSON.stringify({
  slot, label: slot, moduleType: 'image', planMarkdown: 'plan', textTitle: '', textBody: '',
  prompt: 'a prompt', negativePrompt: 'none',
})

describe('parallel planner retry', () => {
  it('does not retry a request the relay answered successfully', async () => {
    // Regression: AbortSignal.any([parent, AbortSignal.timeout()]) re-fired on answered
    // requests (server logged 200 in 6-8s, browser showed every module as ↻ retrying).
    const calls = new Map<string, number>()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string) as { messages: Array<{ content: string }> }
      const user = body.messages[1].content as string
      if (!user.includes('Write ONLY module')) {
        return new Response(JSON.stringify({ product: { title: 'Test Product' }, sellingPoints: ['a'], seriesStyleGuide: '' }), { status: 200 })
      }
      const slot = /Write ONLY module \d+ of \d+: (\S+)/.exec(user)?.[1] ?? 'x'
      calls.set(slot, (calls.get(slot) ?? 0) + 1)
      return new Response(moduleJson(slot), { status: 200 })
    }))

    const retryEvents: string[] = []
    const result = await callAmazonPlannerApi({
      listingText: 'Test Product\n\n- point one\n- point two',
      baseDraft: draft, profile, mode: 'aplus', aPlusType: 'premium', apiMode: 'chat',
      aPlusModuleSpecs: ['M0', 'M1', 'M2'].map((slot) => ({ slot, label: slot, moduleType: 'image' as const })),
      onProgress: (text: string) => { const p = JSON.parse(text) as { modules: { retrying?: boolean }[] }; if (p.modules.some((m) => m.retrying)) retryEvents.push(text) },
    } as never)

    // Premium normalizes to seven modules regardless of the specs passed in.
    expect(result.aPlusPlans).toHaveLength(7)
    expect([...calls.values()]).toEqual(new Array(7).fill(1))
    expect(retryEvents).toEqual([])
  })

  it('re-sends a stalled module instead of holding the whole plan', async () => {
    const attempts = new Map<string, number>()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(init?.body as string) as { messages: Array<{ content: string }> }
      const user = body.messages[1].content as string
      const isBrief = !user.includes('Write ONLY module')
      if (isBrief) return new Response(JSON.stringify({ product: { title: 'Test Product' }, sellingPoints: ['a'], seriesStyleGuide: '' }), { status: 200 })
      const slot = /Write ONLY module \d+ of \d+: (\S+)/.exec(user)?.[1] ?? 'x'
      const n = (attempts.get(slot) ?? 0) + 1
      attempts.set(slot, n)
      // Module specs are normalized to A+P01..A+P07 regardless of the labels passed in.
      if (['A+P05', 'A+P06'].includes(slot) && n === 1) {
        // First attempt hangs like a queued relay request, and honours the abort signal the
        // way the real fetch does: it rejects when the signal fires.
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      }
      return new Response(moduleJson(slot), { status: 200 })
    }))

    const progress: number[] = []
    const promise = callAmazonPlannerApi({
      listingText: 'Test Product\n\n- point one\n- point two',
      baseDraft: draft, profile, mode: 'aplus', aPlusType: 'premium', apiMode: 'chat',
      aPlusModuleSpecs: ['M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6'].map((slot) => ({ slot, label: slot, moduleType: 'image' as const })),
      onProgress: (text: string) => { const p = JSON.parse(text) as { done: number }; progress.push(p.done) },
    } as never)
    // Let every fast request settle, then cross the per-module deadline so the stalled ones retry.
    const result = await promise
    expect(result.aPlusPlans).toHaveLength(7)
    expect(result.aPlusPlans.every((p) => p.prompt === 'a prompt')).toBe(true)
    expect(attempts.get('A+P05')).toBe(2)
    expect(attempts.get('A+P06')).toBe(2)
    expect(attempts.get('A+P01')).toBe(1)
    expect(progress[progress.length - 1]).toBe(7)
  })
})
