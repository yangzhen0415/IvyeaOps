import { it, expect, vi } from 'vitest'
vi.hoisted(() => { Object.defineProperty(globalThis, 'location', {value:{origin:'http://localhost'},configurable:true}) })
import { DEFAULT_PARAMS } from '../types'
import { DEFAULT_SETTINGS } from './apiProfiles'
import { callImageApi } from './api'

it('passes final exact output size independently of normalized model size', async () => {
  const fetchMock = vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({data:[{b64_json:'aW1hZ2U='}]}),{status:200,headers:{'Content-Type':'application/json'}}))
  try {
    await callImageApi({settings:{...DEFAULT_SETTINGS,apiKey:'test-key',baseUrl:'https://api.example.com/v1'},prompt:'test',params:{...DEFAULT_PARAMS,size:'944x704',exact_output_size:'600x450'},inputImageDataUrls:[]})
    const headers = new Headers(fetchMock.mock.calls[0][1]?.headers)
    expect(headers.get('X-Mark-Output-Size')).toBe('600x450')
  } finally { vi.restoreAllMocks() }
})
import { normalizeParamsForSettings } from './paramCompatibility'
it('keeps custom output size before provider normalization', () => { const p = normalizeParamsForSettings({...DEFAULT_PARAMS,size:'2000x2000'},DEFAULT_SETTINGS); expect(p.exact_output_size).toBe('2000x2000') })
