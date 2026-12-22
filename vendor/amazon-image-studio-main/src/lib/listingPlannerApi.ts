import type { ApiProfile } from '../types'
import { DEFAULT_CHAT_MODEL, DEFAULT_RESPONSES_MODEL, isOfficialDeepSeekPlannerProfile } from './apiProfiles'
import { formatAmazonAPlusReferenceMaterial, formatAmazonListingReferenceMaterial } from './amazonKnowledge'
import {
  getAmazonMarketplace,
  normalizeAmazonMarketplaceId,
  type AmazonMarketplaceId,
} from './amazonMarketplaces'
import { buildApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from './devProxy'
import { getApiErrorMessage } from './imageApiShared'
import type { AmazonPromptDraft } from './amazonPrompt'
import {
  DEFAULT_LISTING_IMAGE_COUNT,
  getAmazonListingImageSlots,
  getAPlusContentTypeLabel,
  getAPlusModuleGenerationSize,
  getAPlusModuleUploadSize,
  normalizeListingImageCount,
  normalizeAPlusModuleSpecs,
  type APlusContentType,
  type AmazonAPlusModuleSpec,
  type AmazonAPlusPlan,
  type AmazonImagePlan,
  type AmazonPlannerMode,
  type ListingParseResult,
} from './listingPlanner'
import { isEventStreamResponse, looksLikeServerSentEvents, readJsonServerSentEvents, readJsonServerSentEventText } from './serverSentEvents'
import type { SizeTier } from './size'

interface PlannerApiPayload {
  product?: {
    title?: unknown
    category?: unknown
    brand?: unknown
    color?: unknown
    material?: unknown
    audience?: unknown
    packageIncludes?: unknown
  }
  sellingPoints?: unknown
  seriesStyleGuide?: unknown
  imagePlans?: Array<Partial<AmazonImagePlan>>
  aPlusPlans?: Array<Partial<AmazonAPlusPlan>>
}

const DEEPSEEK_TEXT_ONLY_PLANNER_GUARD = 'Because DeepSeek cannot receive or understand reference images in this request, do not infer or describe product facts that are not explicitly present in the listing text or user-provided product facts. Do not invent colors, shapes, structures, accessories, logos, bundle quantity, package contents, materials, printed text, ports, buttons, or product variants. If a visual detail is unknown, keep the prompt neutral and refer to the exact product described by the provided facts.'
const PRODUCT_REFERENCE_FACTS_ONLY_PLANNER_GUIDE = [
  'Product reference image rule:',
  '- Use product reference images only to identify product facts: real appearance, color, shape, structure, included accessories, materials, package contents, and feature evidence.',
  '- Do not use product reference images to choose the final visual style, color palette, background mood, typography style, decorative accents, or overall aesthetic unless the listing text explicitly requests it.',
  '- imagePlans[].prompt and aPlusPlans[].prompt must avoid fixed non-product aesthetics such as coastal resort, warm cream background, botanical accents, luxury editorial, cyberpunk, or magazine fashion unless those are explicit product, brand, or listing requirements.',
  '- seriesStyleGuide should preserve cross-image product consistency, factual visual continuity, copy hierarchy, and product appearance only; it must not lock the final palette, typography, background, lighting mood, or decorative system because the user-selected preset style controls those during image generation.',
].join('\n')

export interface PlannerApiResult {
  mode: AmazonPlannerMode
  marketplaceId: AmazonMarketplaceId
  parsed: ListingParseResult
  seriesStyleGuide: string
  plans: AmazonImagePlan[]
  aPlusPlans: AmazonAPlusPlan[]
  aPlusType?: APlusContentType
  outputTokens?: number
}


const PRODUCT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string' },
    category: { type: 'string' },
    brand: { type: 'string' },
    color: { type: 'string' },
    material: { type: 'string' },
    audience: { type: 'string' },
    packageIncludes: { type: 'string' },
  },
  required: ['title', 'category', 'brand', 'color', 'material', 'audience', 'packageIncludes'],
} as const

const SELLING_POINTS_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 5,
  items: { type: 'string' },
} as const

const CHINESE_LABEL_SCHEMA = {
  type: 'string',
  description: 'Concise Simplified Chinese label for UI display.',
} as const

const PLAN_MARKDOWN_SCHEMA = {
  type: 'string',
  description: 'Detailed Simplified Chinese planning write-up for this slot, similar to a ChatGPT agent response. Markdown is allowed.',
} as const

const NEGATIVE_PROMPT_SCHEMA = {
  type: 'string',
  description: 'English negative prompt for the image model. Never include Chinese characters.',
} as const

function getVisibleCopyLanguageRule(marketplaceId?: AmazonMarketplaceId): string {
  const marketplace = getAmazonMarketplace(marketplaceId)
  return marketplace.allowsCjkVisibleCopy
    ? `Visible customer-facing copy inside the prompt must be natural ${marketplace.onImageCopyLanguage} for ${marketplace.domain}; Japanese characters are allowed for visible copy, but do not include Simplified Chinese UI wording.`
    : `Visible customer-facing copy inside the prompt must be natural ${marketplace.onImageCopyLanguage} for ${marketplace.domain}; never include Chinese or Japanese characters in visible copy.`
}

function createImagePromptSchema(marketplaceId?: AmazonMarketplaceId) {
  return {
    type: 'string',
    description: `Professional English image-generation prompt. ${getVisibleCopyLanguageRule(marketplaceId)} The overall prompt instructions should remain English for image-model stability.`,
  } as const
}

function createAPlusExternalTextSchema(field: 'title' | 'body', marketplaceId?: AmazonMarketplaceId) {
  const marketplace = getAmazonMarketplace(marketplaceId)
  return {
    type: 'string',
    description: `External A+ ${field} text in natural ${marketplace.copyLanguage} for ${marketplace.domain}, or an empty string when not needed.`,
  } as const
}

function createListingPlannerSchema(listingImageCount: number, marketplaceId?: AmazonMarketplaceId) {
  const slots = getAmazonListingImageSlots(listingImageCount)
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      product: PRODUCT_SCHEMA,
      sellingPoints: SELLING_POINTS_SCHEMA,
      seriesStyleGuide: {
        type: 'string',
        description: 'LLM-authored English visual style guide to keep the whole image set coherent.',
      },
      imagePlans: {
        type: 'array',
        minItems: slots.length,
        maxItems: slots.length,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            slot: { type: 'string', enum: slots },
            label: CHINESE_LABEL_SCHEMA,
            planMarkdown: PLAN_MARKDOWN_SCHEMA,
            prompt: createImagePromptSchema(marketplaceId),
            negativePrompt: NEGATIVE_PROMPT_SCHEMA,
          },
          required: ['slot', 'label', 'planMarkdown', 'prompt', 'negativePrompt'],
        },
      },
    },
    required: ['product', 'sellingPoints', 'seriesStyleGuide', 'imagePlans'],
  } as const
}

function createAPlusPlannerSchema(specs: AmazonAPlusModuleSpec[], marketplaceId?: AmazonMarketplaceId) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      product: PRODUCT_SCHEMA,
      sellingPoints: SELLING_POINTS_SCHEMA,
      seriesStyleGuide: {
        type: 'string',
        description: 'LLM-authored English visual style guide to keep the whole A+ module set coherent.',
      },
      aPlusPlans: {
        type: 'array',
        minItems: specs.length,
        maxItems: specs.length,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            slot: { type: 'string', enum: specs.map((spec) => spec.slot) },
            label: CHINESE_LABEL_SCHEMA,
            moduleType: { type: 'string', enum: Array.from(new Set(specs.map((spec) => spec.moduleType))) },
            planMarkdown: PLAN_MARKDOWN_SCHEMA,
            textTitle: createAPlusExternalTextSchema('title', marketplaceId),
            textBody: createAPlusExternalTextSchema('body', marketplaceId),
            prompt: createImagePromptSchema(marketplaceId),
            negativePrompt: NEGATIVE_PROMPT_SCHEMA,
          },
          required: ['slot', 'label', 'moduleType', 'planMarkdown', 'textTitle', 'textBody', 'prompt', 'negativePrompt'],
        },
      },
    },
    required: ['product', 'sellingPoints', 'seriesStyleGuide', 'aPlusPlans'],
  } as const
}

function extractResponseText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as Record<string, unknown>
  if (typeof record.output_text === 'string') return record.output_text

  const choices = Array.isArray(record.choices) ? record.choices : []
  const chatChunks: string[] = []
  for (const choice of choices) {
    if (!choice || typeof choice !== 'object') continue
    const choiceRecord = choice as Record<string, unknown>
    const message = choiceRecord.message
    if (message && typeof message === 'object') {
      const messageRecord = message as Record<string, unknown>
      const content = messageRecord.content
      if (typeof content === 'string') chatChunks.push(content)
      else if (Array.isArray(content)) {
        for (const part of content) {
          if (!part || typeof part !== 'object') continue
          const partRecord = part as Record<string, unknown>
          if (typeof partRecord.text === 'string') chatChunks.push(partRecord.text)
        }
      }
    }
    const delta = choiceRecord.delta
    if (delta && typeof delta === 'object') {
      const content = (delta as Record<string, unknown>).content
      if (typeof content === 'string') chatChunks.push(content)
    }
  }
  if (chatChunks.length) return chatChunks.join('\n').trim()

  const output = Array.isArray(record.output) ? record.output : []
  const chunks: string[] = []
  for (const item of output) {
    if (!item || typeof item !== 'object') continue
    const itemRecord = item as Record<string, unknown>
    const content = Array.isArray(itemRecord.content) ? itemRecord.content : []
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const partRecord = part as Record<string, unknown>
      if (typeof partRecord.text === 'string') chunks.push(partRecord.text)
    }
  }
  return chunks.join('\n').trim()
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getStringValue(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value ? value : undefined
}

function parsePlannerPayload(text: string): PlannerApiPayload {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]
  return JSON.parse(fenced ?? trimmed) as PlannerApiPayload
}

function getPlannerPayloadFromEvent(event: Record<string, unknown>): unknown {
  if (isRecordValue(event.response)) return event.response
  if (isRecordValue(event.item)) return { output: [event.item] }
  return null
}

function getPlannerTextFromEvent(event: Record<string, unknown>): string {
  const directText = extractResponseText(event)
  if (directText) return directText

  const payloadText = extractResponseText(getPlannerPayloadFromEvent(event))
  if (payloadText) return payloadText

  const text = getStringValue(event, 'text')
  if (text) return text

  const part = event.part
  if (isRecordValue(part)) {
    const partText = getStringValue(part, 'text')
    if (partText) return partText
  }

  return ''
}

async function readPlannerTextFromSseResponse(response: Response): Promise<string> {
  let completedText = ''
  let outputItemText = ''
  let doneText = ''
  let deltaText = ''

  await readJsonServerSentEvents(response, (event) => {
    const type = getStringValue(event, 'type')
    if (type === 'response.output_text.delta') {
      deltaText += getStringValue(event, 'delta') ?? ''
      return
    }

    const text = getPlannerTextFromEvent(event)
    if (!text) return

    if (type === 'response.completed') completedText = text
    else if (type === 'response.output_item.done') outputItemText = text
    else if (type === 'response.output_text.done' || type === 'response.content_part.done') doneText = text
    else if (!type) deltaText += text
  })

  return completedText.trim() || outputItemText.trim() || doneText.trim() || deltaText.trim()
}

async function readLivePlannerResponse(response: Response, onProgress: (text: string) => void): Promise<{ text: string; outputTokens?: number }> {
  let text = ''
  let done = false
  let stopReason = ''
  let outputTokens: number | undefined
  const append = (delta: unknown) => {
    if (typeof delta !== 'string' || !delta) return
    text += delta
    if (text.length > 32_000) throw new Error('策划输出超过允许长度')
    if (text.trim()) onProgress(text)
  }

  await readJsonServerSentEvents(response, event => {
    // Relay sent a raw (non-SSE) fragment: accumulate it as body text.
    if (event.type === 'raw.text') { append(event.text); return }
    const body = isRecordValue(event.response) ? event.response : event
    const usage = isRecordValue(body.usage) ? body.usage : undefined
    const tokens = usage?.completion_tokens ?? usage?.output_tokens
    if (typeof tokens === 'number' && Number.isFinite(tokens)) outputTokens = tokens
    if (event.type === 'response.output_text.delta') append(event.delta)
    if (event.type === 'response.completed') {
      done = true
      if (!text.trim()) append(extractResponseText(body))
    }
    if (event.type === 'response.incomplete') stopReason = 'incomplete'
    if (Array.isArray(event.choices)) {
      for (const value of event.choices) {
        if (!isRecordValue(value)) continue
        if (isRecordValue(value.delta)) append(value.delta.content)
        if (value.finish_reason === 'stop') done = true
        else if (typeof value.finish_reason === 'string') stopReason = value.finish_reason
      }
    }
  }, () => { done = true })

  if (stopReason === 'length' || stopReason === 'incomplete') throw new Error('策划达到输出上限，方案尚未完整。')
  if (!done || stopReason) throw new Error('策划输出提前中断，方案尚未完整。')
  if (!text.trim()) throw new Error('策划服务未返回文字。')
  return { text, outputTokens }
}

async function readPlannerTextFromSseText(rawText: string): Promise<string> {
  let completedText = ''
  let outputItemText = ''
  let doneText = ''
  let deltaText = ''

  await readJsonServerSentEventText(rawText, (event) => {
    const type = getStringValue(event, 'type')
    if (type === 'response.output_text.delta') {
      deltaText += getStringValue(event, 'delta') ?? ''
      return
    }

    const text = getPlannerTextFromEvent(event)
    if (!text) return

    if (type === 'response.completed') completedText = text
    else if (type === 'response.output_item.done') outputItemText = text
    else if (type === 'response.output_text.done' || type === 'response.content_part.done') doneText = text
    else if (!type) deltaText += text
  })

  return completedText.trim() || outputItemText.trim() || doneText.trim() || deltaText.trim()
}

function isJsonContentType(contentType: string): boolean {
  return contentType.includes('application/json') || contentType.includes('+json')
}

function truncateForError(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= 1200) return trimmed
  return `${trimmed.slice(0, 1200)}...`
}

async function readPlannerResponseText(response: Response): Promise<string> {
  if (isEventStreamResponse(response)) {
    const text = await readPlannerTextFromSseResponse(response)
    if (!text) throw new Error('AI 策划流式接口未返回文本内容')
    return text
  }

  const rawText = await response.text()
  if (!rawText.trim()) throw new Error('AI 策划接口返回空内容')

  if (looksLikeServerSentEvents(rawText)) {
    const text = await readPlannerTextFromSseText(rawText)
    if (!text) throw new Error('AI 策划流式接口未返回文本内容')
    return text
  }

  const contentType = response.headers.get('Content-Type')?.toLowerCase() ?? ''
  if (!isJsonContentType(contentType) && !/^[{\[]/.test(rawText.trimStart())) {
    throw new Error(`AI 策划接口返回了非 JSON 内容：${truncateForError(rawText)}`)
  }

  let payload: unknown
  try {
    payload = JSON.parse(rawText)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(`AI 策划接口返回了无法解析的 JSON：${message}\n\n${truncateForError(rawText)}`)
  }

  const text = extractResponseText(payload)
  if (!text) throw new Error('AI 策划接口未返回文本内容')
  return text
}

function normalizePlan(plan: Partial<AmazonImagePlan>, index: number, slots: string[]): AmazonImagePlan {
  return {
    slot: plan.slot || slots[index] || `PT${String(index).padStart(2, '0')}`,
    label: plan.label || '图片方案',
    ...(plan.kind ? { kind: plan.kind } : {}),
    planMarkdown: plan.planMarkdown || '',
    prompt: plan.prompt || '',
    negativePrompt: plan.negativePrompt || '',
  }
}

function normalizePlannerText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizePackageIncludes(value: unknown): string {
  if (!Array.isArray(value)) return normalizePlannerText(value)
  return value.map(normalizePlannerText).filter(Boolean).join(', ')
}


// ── Deterministic listing extraction ──────────────────────────────────────────
// The model occasionally returns an empty title or drops bullets, which failed the
// whole plan. Parse the pasted text directly and fill any gap the model left.

const TITLE_PREFIX = /^\s*title\s*[:：]\s*/i

/** Pull the title line and every bullet line out of the pasted listing text. */
export function extractListingFacts(listingText: string): { title: string; bullets: string[] } {
  const lines = listingText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  let title = ''
  const bullets: string[] = []
  for (const line of lines) {
    if (TITLE_PREFIX.test(line)) {
      if (!title) title = line.replace(TITLE_PREFIX, '').trim()
      continue
    }
    const bullet = line.match(/^(?:[-*•·]|[\d]+[.)]|\d+\s*[.、])\s*(.+)$/)?.[1]?.trim()
    if (bullet) bullets.push(bullet)
    else if (!title) title = line.replace(/^(?:product\s*)?title\s*[:：]?\s*/i, '').trim()
  }
  // A leading "Title:" line may also carry the whole title when the title wraps.
  return { title: title.trim(), bullets: bullets.filter(Boolean) }
}

/** Merge model output with the parsed facts so a missing title or bullet never fails the plan. */
function mergeListingFacts(
  payload: PlannerApiPayload,
  listingText: string,
): PlannerApiPayload {
  const facts = extractListingFacts(listingText)
  const product = { ...(payload.product ?? {}) }
  if (!normalizePlannerText(product.title) && facts.title) product.title = facts.title
  const modelPoints = Array.isArray(payload.sellingPoints)
    ? payload.sellingPoints.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : []
  const missing = facts.bullets.filter((bullet) => !modelPoints.some((point) => point.includes(bullet) || bullet.includes(point)))
  return {
    ...payload,
    product,
    sellingPoints: missing.length ? [...modelPoints, ...missing] : modelPoints,
  }
}

function normalizeParsedListing(payload: PlannerApiPayload): ListingParseResult {
  const product = payload.product ?? {}
  const sellingPoints = Array.isArray(payload.sellingPoints)
    ? payload.sellingPoints.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, 5)
    : []
  const title = normalizePlannerText(product.title)
  const brand = normalizePlannerText(product.brand)

  if (!title) throw new Error('AI 策划结果缺少商品标题')

  return {
    title,
    bullets: sellingPoints,
    inferred: {
      productTitle: title,
      category: normalizePlannerText(product.category),
      ...(brand ? { brand } : {}),
      color: normalizePlannerText(product.color),
      material: normalizePlannerText(product.material),
      audience: normalizePlannerText(product.audience),
      packageIncludes: normalizePackageIncludes(product.packageIncludes),
      sellingPoints: sellingPoints.join('\n'),
    },
  }
}

function normalizeSeriesStyleGuide(payload: PlannerApiPayload): string {
  return typeof payload.seriesStyleGuide === 'string' ? payload.seriesStyleGuide.trim() : ''
}

function normalizeListingPlannerApiPayload(payload: PlannerApiPayload, listingImageCount: number, marketplaceId: AmazonMarketplaceId): PlannerApiResult {
  const parsed = normalizeParsedListing(payload)
  const seriesStyleGuide = normalizeSeriesStyleGuide(payload)
  const slots = getAmazonListingImageSlots(listingImageCount)
  const count = slots.length
  const plans = Array.isArray(payload.imagePlans)
    ? payload.imagePlans.map((plan, index) => normalizePlan(plan, index, slots)).filter((plan) => plan.prompt.trim() && plan.planMarkdown.trim()).slice(0, count)
    : []

  if (plans.length !== count) throw new Error(`AI 策划结果不是 ${count} 张图`)

  return {
    mode: 'listing',
    marketplaceId,
    parsed,
    seriesStyleGuide,
    plans,
    aPlusPlans: [],
  }
}

function normalizeAPlusPlan(
  plan: Partial<AmazonAPlusPlan> | undefined,
  index: number,
  tier: SizeTier,
  specs: AmazonAPlusModuleSpec[],
): AmazonAPlusPlan {
  const spec = specs[index]
  if (!spec) throw new Error('A+ 模块规格不存在')

  return {
    slot: plan?.slot || spec.slot,
    label: normalizePlannerText(plan?.label) || spec.label,
    moduleType: spec.moduleType,
    uploadSize: getAPlusModuleUploadSize(spec),
    generationSize: getAPlusModuleGenerationSize(spec, tier),
    planMarkdown: plan?.planMarkdown || '',
    textTitle: plan?.textTitle || '',
    textBody: plan?.textBody || '',
    prompt: plan?.prompt || '',
    negativePrompt: plan?.negativePrompt || '',
  }
}

function normalizeAPlusPlannerApiPayload(
  payload: PlannerApiPayload,
  aPlusType: APlusContentType,
  tier: SizeTier,
  specs: AmazonAPlusModuleSpec[],
  marketplaceId: AmazonMarketplaceId,
): PlannerApiResult {
  const parsed = normalizeParsedListing(payload)
  const seriesStyleGuide = normalizeSeriesStyleGuide(payload)
  const rawPlans = Array.isArray(payload.aPlusPlans) ? payload.aPlusPlans : []
  if (rawPlans.length !== specs.length) throw new Error(`AI A+ 策划结果不是 ${specs.length} 个模块`)

  const aPlusPlans = specs.map((spec, index) => {
    const bySlot = rawPlans.find((plan) => plan?.slot === spec.slot)
    return normalizeAPlusPlan(bySlot ?? rawPlans[index], index, tier, specs)
  })

  const emptyPrompt = aPlusPlans.find((plan) => !plan.prompt.trim())
  if (emptyPrompt) throw new Error(`AI A+ 策划结果缺少 ${emptyPrompt.slot} 的提示词`)
  const emptyPlan = aPlusPlans.find((plan) => !plan.planMarkdown.trim())
  if (emptyPlan) throw new Error(`AI A+ 策划结果缺少 ${emptyPlan.slot} 的策划说明`)

  return {
    mode: 'aplus',
    marketplaceId,
    parsed,
    seriesStyleGuide,
    plans: [],
    aPlusPlans,
    aPlusType,
  }
}

function buildMarketplaceInstructionBlock(marketplaceId?: AmazonMarketplaceId) {
  const marketplace = getAmazonMarketplace(marketplaceId)
  return [
    `Target marketplace: ${marketplace.label} (${marketplace.domain}, locale ${marketplace.locale}).`,
    `Customer-facing visible copy must be concise, natural ${marketplace.onImageCopyLanguage}.`,
    ...marketplace.localGuidance,
    'Keep image-generation prompt and negativePrompt fields written in English for image-model stability, but quote any visible customer-facing copy in the target marketplace language.',
  ].join('\n')
}

function buildFieldLanguageRules(marketplaceId?: AmazonMarketplaceId, options: { includeAPlusExternalText?: boolean } = {}) {
  const marketplace = getAmazonMarketplace(marketplaceId)
  const externalTextRule = options.includeAPlusExternalText
    ? ` textTitle/textBody must be natural ${marketplace.copyLanguage} for ${marketplace.domain} or empty;`
    : ''
  return `Field language rules: label and planMarkdown must be Simplified Chinese;${externalTextRule} seriesStyleGuide, prompt, and negativePrompt must be English. Visible customer-facing copy described inside prompt must be ${marketplace.onImageCopyLanguage}.`
}

function buildListingPlannerInstructions(baseDraft: AmazonPromptDraft, listingImageCount: number, marketplaceId?: AmazonMarketplaceId) {
  const slots = getAmazonListingImageSlots(listingImageCount)
  return [
    'You are an Amazon image-planning agent. The user provides listing copy and optional product reference images.',
    buildMarketplaceInstructionBlock(marketplaceId),
    `Create a complete visual plan for exactly ${slots.length} Amazon listing image slots: ${slots.join(', ')}.`,
    'The application only fixes the slot count and order. You must decide the strategy, composition, copy approach, visual treatment, prompt content, and negative prompt content.',
    'Use the Amazon reference material below to improve compliance judgment. It is not a fixed slot-by-slot framework, and it must not replace the product facts from the listing and reference images.',
    formatAmazonListingReferenceMaterial(marketplaceId),
    PRODUCT_REFERENCE_FACTS_ONLY_PLANNER_GUIDE,
    'For each slot, write planMarkdown in Simplified Chinese as a detailed agent-style plan similar to a ChatGPT web response, then write a professional English image prompt and English negative prompt.',
    `Each image prompt should fully plan the finished Amazon image: composition, product evidence, on-image ${getAmazonMarketplace(marketplaceId).onImageCopyLanguage} copy when useful, callouts or information areas when useful, visual hierarchy, and rendering style.`,
    'For secondary information images, prefer complete information design with clear hierarchy and useful product evidence; lifestyle or beauty slots should still have purposeful composition and visible product support.',
    'For secondary information images, prefer complete information design with clear hierarchy and useful product evidence; lifestyle or beauty slots should still have purposeful composition and visible product support.',
    'Return one seriesStyleGuide string in English for cross-image product consistency and factual visual continuity. Keep it style-neutral and do not use it to choose the final color palette, typography, background mood, lighting mood, or decorative style.',
    'Do not create, request, or describe separate style reference board images. The application uses built-in preset style reference boards.',
    buildFieldLanguageRules(marketplaceId),
    'Do not generate images. Only return JSON matching the schema.',
    baseDraft.category ? `Known category: ${baseDraft.category}` : '',
  ].filter(Boolean).join('\n')
}

function getAPlusPlannerTypeName(aPlusType: APlusContentType) {
  switch (aPlusType) {
    case 'premium':
      return 'Premium A+ Content'
    case 'mobile':
      return 'Mobile A+ Content'
    case 'standard-large':
      return 'Regular A+ Content large-image template'
    default:
      return 'Standard A+ Content'
  }
}

export function buildAPlusPlannerInstructions(baseDraft: AmazonPromptDraft, aPlusType: APlusContentType, specs: AmazonAPlusModuleSpec[], marketplaceId?: AmazonMarketplaceId) {
  const typeLabel = getAPlusPlannerTypeName(aPlusType)
  const marketplace = getAmazonMarketplace(marketplaceId)
  const mobileGuidance = aPlusType === 'mobile'
    ? `Design for compact mobile screens with one clear message, large product evidence, brief ${marketplace.onImageCopyLanguage} copy, and no dense columns.`
    : ''
  return [
    'You are an Amazon A+ Content image-planning agent. The user provides listing copy, optional brand notes, and optional product reference images.',
    buildMarketplaceInstructionBlock(marketplaceId),
    `Create a ${typeLabel} image module plan. Do not generate images. Only return JSON matching the schema.`,
    `Return exactly ${specs.length} modules in this order: ${specs.map((spec) => `${spec.slot} ${spec.label}`).join('; ')}. The application applies the selected dimensions; omit pixel dimensions from the generated text.`,
    'The application only fixes the module order, module type, upload size, and generation size. You must decide the strategy, composition, copy approach, visual treatment, prompt content, and negative prompt content.',
    'Use the Amazon A+ reference material below to improve compliance judgment. It is not a fixed module creative framework, and it must not replace the product facts from the listing and reference images.',
    formatAmazonAPlusReferenceMaterial(marketplaceId),
    PRODUCT_REFERENCE_FACTS_ONLY_PLANNER_GUIDE,
    'For each module, write planMarkdown in Simplified Chinese as a detailed agent-style plan similar to a ChatGPT web response, then write a professional English image prompt and English negative prompt.',
    `Each module prompt should fully plan the finished Amazon image: composition, product evidence, on-image ${marketplace.onImageCopyLanguage} copy when useful, callouts or information areas when useful, visual hierarchy, and rendering style.`,
    'For A+ information modules, prefer complete information design with clear hierarchy and useful product evidence; lifestyle or brand modules should still have purposeful composition and visible product support.',
    'For A+ information modules, prefer complete information design with clear hierarchy and useful product evidence; lifestyle or brand modules should still have purposeful composition and visible product support.',
    mobileGuidance,
    baseDraft.brand
      ? `Known brand/model: ${baseDraft.brand}. For header-banner and hero-banner modules, naturally include this real brand/model as a small brand line, headline prefix, or subline when it improves the composition. For brand-story modules, use this brand/model to frame the brand tone or promise only when supported by the provided listing or brand notes.`
      : 'If no real brand/model is provided, do not invent a brand name, logo, trademark, brand history, brand promise, authorization claim, website, contact detail, or external link.',
    'Use brand names as text only unless the user provides a real logo reference image. Do not invent logo artwork, standalone trademark/copyright symbols, brand history, authorization claims, websites, contact details, or external links.',
    'Return one seriesStyleGuide string in English for cross-module product consistency and factual visual continuity. Keep it style-neutral and do not use it to choose the final color palette, typography, background mood, lighting mood, or decorative style.',
    'Do not create, request, or describe separate style reference board images. The application uses built-in preset style reference boards.',
    `For modules that need external A+ text outside the image, write textTitle and textBody in natural ${marketplace.copyLanguage}. Otherwise return empty strings.`,
    buildFieldLanguageRules(marketplaceId, { includeAPlusExternalText: true }),
    baseDraft.category ? `Known category: ${baseDraft.category}` : '',
  ].filter(Boolean).join('\n')
}

function buildPlannerInstructions(
  baseDraft: AmazonPromptDraft,
  mode: AmazonPlannerMode,
  aPlusType: APlusContentType,
  options: { textOnlyReferenceGuard?: boolean; listingImageCount?: number; aPlusModuleSpecs?: AmazonAPlusModuleSpec[]; marketplaceId?: AmazonMarketplaceId } = {},
) {
  const listingImageCount = normalizeListingImageCount(options.listingImageCount)
  const aPlusModuleSpecs = normalizeAPlusModuleSpecs(aPlusType, options.aPlusModuleSpecs)
  return [
    mode === 'aplus'
    ? buildAPlusPlannerInstructions(baseDraft, aPlusType, aPlusModuleSpecs, options.marketplaceId)
    : buildListingPlannerInstructions(baseDraft, listingImageCount, options.marketplaceId),
    options.textOnlyReferenceGuard ? DEEPSEEK_TEXT_ONLY_PLANNER_GUARD : '',
  ].filter(Boolean).join('\n')
}

function formatDraftFact(label: string, value: string) {
  const trimmed = value.trim()
  return trimmed ? `- ${label}: ${trimmed}` : ''
}

function buildUserProductFactsText(baseDraft: AmazonPromptDraft) {
  const facts = [
    formatDraftFact('Product title', baseDraft.productTitle),
    formatDraftFact('Category', baseDraft.category),
    formatDraftFact('Brand or model', baseDraft.brand),
    formatDraftFact('Color', baseDraft.color),
    formatDraftFact('Material / finish', baseDraft.material),
    formatDraftFact('Target customer', baseDraft.audience),
    formatDraftFact('Package includes', baseDraft.packageIncludes),
    formatDraftFact('Key selling points', baseDraft.sellingPoints),
    formatDraftFact('Do not show / avoid', baseDraft.forbidden),
  ].filter(Boolean)

  return facts.length
    ? ['User-provided product facts. Treat these as authoritative and do not contradict them:', ...facts].join('\n')
    : ''
}

function buildPlannerInputText(
  listingText: string,
  mode: AmazonPlannerMode,
  aPlusType: APlusContentType,
  options: { includeReferenceImageInstruction?: boolean; userProductFacts?: string; listingImageCount?: number; aPlusModuleSpecs?: AmazonAPlusModuleSpec[]; marketplaceId?: AmazonMarketplaceId } = {},
) {
  const referenceImageInstruction = options.includeReferenceImageInstruction
    ? 'If reference images are attached, use them to understand the actual product appearance and included items.'
    : ''
  const userProductFacts = options.userProductFacts?.trim()
  const marketplace = getAmazonMarketplace(options.marketplaceId)
  if (mode === 'aplus') {
    const specs = normalizeAPlusModuleSpecs(aPlusType, options.aPlusModuleSpecs)
    return [
      `Parse this ${marketplace.domain} listing copy and produce the ${getAPlusContentTypeLabel(aPlusType)} module plan for ${marketplace.label}.`,
      'Use the title and bullet points from the pasted text. If a field is uncertain, infer conservatively from the listing.',
      `Target marketplace language for visible customer-facing copy: ${marketplace.copyLanguage}.`,
      `Use these A+ modules exactly: ${specs.map((spec) => spec.slot).join(', ')}.`,
      referenceImageInstruction,
      userProductFacts,
      '',
      listingText,
    ].filter((item) => item !== '').join('\n')
  }

  const listingImageCount = normalizeListingImageCount(options.listingImageCount)
  return [
    `Parse this ${marketplace.domain} listing copy and produce the ${listingImageCount}-image visual plan for ${marketplace.label}.`,
    'Use the title and bullet points from the pasted text. If a field is uncertain, infer conservatively from the listing.',
    `Target marketplace language for visible customer-facing copy: ${marketplace.copyLanguage}.`,
    referenceImageInstruction,
    userProductFacts,
    '',
    listingText,
  ].filter((item) => item !== '').join('\n')
}

function buildChatPlannerUserContent(text: string, referenceImageDataUrls: string[]) {
  if (!referenceImageDataUrls.length) return text
  return [
    { type: 'text', text },
    ...referenceImageDataUrls.map((url) => ({
      type: 'image_url',
      image_url: { url },
    })),
  ]
}

function buildResponsesPlannerInput(text: string, referenceImageDataUrls: string[]) {
  return [
    {
      role: 'user',
      content: [
        {
          type: 'input_text',
          text,
        },
        ...referenceImageDataUrls.map((url) => ({
          type: 'input_image',
          image_url: url,
        })),
      ],
    },
  ]
}

function buildChatPlannerSchemaGuide(
  mode: AmazonPlannerMode,
  aPlusType: APlusContentType,
  options: { listingImageCount?: number; aPlusModuleSpecs?: AmazonAPlusModuleSpec[]; marketplaceId?: AmazonMarketplaceId } = {},
) {
  const productFields = 'product { title, category, color, material, audience, packageIncludes }'
  const styleFields = 'seriesStyleGuide string'
  const marketplace = getAmazonMarketplace(options.marketplaceId)
  if (mode === 'aplus') {
    const specs = normalizeAPlusModuleSpecs(aPlusType, options.aPlusModuleSpecs)
    return [
      `Return JSON with: ${productFields}, sellingPoints string[], ${styleFields}, aPlusPlans array.`,
      `aPlusPlans must contain exactly ${specs.length} items in this order: ${specs.map((spec) => spec.slot).join(', ')}.`,
      'Each aPlusPlans item must include: slot, label, moduleType, planMarkdown, textTitle, textBody, prompt, negativePrompt.',
      `textTitle/textBody and visible on-image copy must use natural ${marketplace.copyLanguage} for ${marketplace.domain}; prompt and negativePrompt should remain English.`,
    ].join('\n')
  }

  const slots = getAmazonListingImageSlots(options.listingImageCount ?? DEFAULT_LISTING_IMAGE_COUNT)
  return [
    `Return JSON with: ${productFields}, sellingPoints string[], ${styleFields}, imagePlans array.`,
    `imagePlans must contain exactly ${slots.length} items in this order: ${slots.join(', ')}.`,
    'Each imagePlans item must include: slot, label, planMarkdown, prompt, negativePrompt.',
    `Visible on-image copy inside prompt must use natural ${marketplace.copyLanguage} for ${marketplace.domain}; prompt and negativePrompt should remain English.`,
  ].join('\n')
}

function buildChatPlannerSystemPrompt(
  baseDraft: AmazonPromptDraft,
  mode: AmazonPlannerMode,
  aPlusType: APlusContentType,
  options: { textOnlyReferenceGuard?: boolean; listingImageCount?: number; aPlusModuleSpecs?: AmazonAPlusModuleSpec[]; marketplaceId?: AmazonMarketplaceId } = {},
) {
  return [
    buildPlannerInstructions(baseDraft, mode, aPlusType, options),
    'Return a valid JSON object only. Do not output Markdown fences, comments, or any text outside the JSON object.',
    buildChatPlannerSchemaGuide(mode, aPlusType, {
      listingImageCount: normalizeListingImageCount(options.listingImageCount),
      aPlusModuleSpecs: options.aPlusModuleSpecs,
      marketplaceId: options.marketplaceId,
    }),
  ].join('\n\n')
}


// ── Parallel module planning ──────────────────────────────────────────────────
// One request for all modules makes the model emit ~9k tokens serially, which took
// 3-4 minutes. Planning a short brief once and then every module at the same time
// keeps the output detailed but finishes in roughly one module's time.



const BRIEF_SYSTEM = [
  'You are an Amazon A+ Content planning assistant.',
  'Return ONLY a JSON object with keys: product {title, category, brand, color, material, audience, packageIncludes}, sellingPoints string[], seriesStyleGuide string.',
  // title and sellingPoints are validated downstream; an empty title used to fail the whole plan.
  'product.title is REQUIRED and must copy the product title from the listing text verbatim.',
  'sellingPoints is REQUIRED: copy every bullet point from the listing text, one string per bullet, in the original order. Do not summarise or drop any.',
  'If the listing provides no value for category, brand, color, material, audience or packageIncludes, use an empty string.',
  'seriesStyleGuide is one English sentence for cross-module product consistency; keep it style-neutral.',
  'Do not output anything outside the JSON object.',
].join('\n')

class PlannerResponseError extends Error {}

function parseLooseJson(text: string): unknown {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]
  const body = (fenced ?? trimmed).trim()
  try { return JSON.parse(body) } catch { /* fall through */ }
  // Extract a complete JSON object without treating braces inside quoted prompts as
  // structure. Do not "repair" incomplete output by silently discarding module content.
  const start = body.search(/[\[{]/)
  if (start >= 0) {
    const stack: string[] = []
    let quoted = false
    let escaped = false
    for (let index = start; index < body.length; index += 1) {
      const char = body[index]
      if (quoted) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') quoted = false
        continue
      }
      if (char === '"') quoted = true
      else if (char === '{' || char === '[') stack.push(char)
      else if (char === '}' || char === ']') {
        if (stack.pop() !== (char === '}' ? '{' : '[')) break
        if (!stack.length) {
          try { return JSON.parse(body.slice(start, index + 1)) } catch { break }
        }
      }
    }
  }
  throw new PlannerResponseError('策划结果不是完整有效的 JSON，请检查服务返回内容。')
}

async function postJson(url: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { ...init, signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await getApiErrorMessage(response)}`)
  const raw = await response.text()
  if (isEventStreamResponse(response) || looksLikeServerSentEvents(raw)) {
    return parseLooseJson(await readPlannerTextFromSseText(raw))
  }
  const payload = parseLooseJson(raw)
  if (!isRecordValue(payload)) throw new PlannerResponseError('策划接口返回的内容不是 JSON 对象')
  if (payload.error || payload.status === 'failed' || payload.status === 'incomplete') {
    throw new PlannerResponseError('策划服务返回失败或未完成结果，请查看服务端错误详情。')
  }
  if (Array.isArray(payload.choices) && payload.choices.some(choice =>
    isRecordValue(choice) && ['length', 'content_filter'].includes(String(choice.finish_reason)))) {
    throw new PlannerResponseError('策划结果被截断或拦截，内容尚未完整。')
  }
  const content = extractResponseText(payload)
  if (content) return parseLooseJson(content)
  if (Array.isArray(payload.choices) || Array.isArray(payload.output) || 'output_text' in payload) {
    throw new PlannerResponseError('策划服务未返回可用文字内容。')
  }
  return payload
}

function readSingleModule(payload: unknown, field: 'aPlusPlans' | 'imagePlans', slot: string): Record<string, unknown> {
  let plan = payload
  if (isRecordValue(payload) && Array.isArray(payload[field])) {
    const plans = payload[field] as unknown[]
    plan = plans.find(item => isRecordValue(item) && item.slot === slot)
      ?? (plans.length === 1 ? plans[0] : undefined)
  }
  if (!isRecordValue(plan) || !normalizePlannerText(plan.prompt) || !normalizePlannerText(plan.planMarkdown)) {
    throw new PlannerResponseError(`${slot} 策划结果缺少提示词或策划说明，该模块尚未完成。`)
  }
  return {
    ...plan, slot,
    prompt: normalizePlannerText(plan.prompt),
    planMarkdown: normalizePlannerText(plan.planMarkdown),
    label: normalizePlannerText(plan.label),
    negativePrompt: normalizePlannerText(plan.negativePrompt),
    textTitle: normalizePlannerText(plan.textTitle),
    textBody: normalizePlannerText(plan.textBody),
  }
}

function createParallelPlannerTransport(profile: ApiProfile, model: string, referenceImageDataUrls: string[]) {
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig, profile.baseUrl)
  const useResponses = profile.apiMode === 'responses'
  return {
    url: buildApiUrl(profile.baseUrl, useResponses ? 'responses' : 'chat/completions', proxyConfig, useApiProxy, { prefixV1: false }),
    requestBody: (system: string, user: string) => useResponses
      ? { model, instructions: system, input: buildResponsesPlannerInput(user, referenceImageDataUrls), text: { format: { type: 'json_object' } }, stream: false }
      : { model, messages: [{ role: 'system', content: system }, { role: 'user', content: buildChatPlannerUserContent(user, referenceImageDataUrls) }], response_format: { type: 'json_object' }, stream: false },
  }
}

// The relay queues some of the parallel module requests (observed: 5 of 8 answered in 10-14s,
// the other 3 took 81-133s). Waiting for the slowest one left the progress stuck at 2/7.
// Each module now gets its own deadline and a retry, so a queued request is re-sent instead
// of holding the whole plan.
// Overridable so the retry path can be exercised in tests without waiting a minute.
export const MODULE_REQUEST_TIMEOUT_MS = Number((globalThis as unknown as { __PLANNER_TIMEOUT_MS?: number }).__PLANNER_TIMEOUT_MS) || 55_000
const MODULE_REQUEST_RETRIES = 2

/** Run `task` for every item, at most `limit` at a time, in input order. */
async function runWithConcurrency<T>(items: T[], limit: number, task: (item: T, index: number) => Promise<void>): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      await task(items[index], index)
    }
  })
  await Promise.all(workers)
}

async function postJsonWithRetry(
  url: string,
  init: RequestInit,
  signal: AbortSignal | undefined,
  onRetry: (attempt: number, reason: string) => void,
): Promise<unknown> {
  let lastError: unknown
  for (let attempt = 0; attempt <= MODULE_REQUEST_RETRIES; attempt += 1) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    // AbortSignal.any([parent, AbortSignal.timeout()]) was re-firing on requests that the
    // relay had already answered (server showed 200 in 6-8s, browser showed ↻). A single
    // controller with an explicit timer is what every Chromium build handles correctly.
    const controller = new AbortController()
    const onParentAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', onParentAbort, { once: true })
    const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), MODULE_REQUEST_TIMEOUT_MS)
    try {
      return await postJson(url, init, controller.signal)
    } catch (error) {
      lastError = error
      if (signal?.aborted) throw error
      if (error instanceof PlannerResponseError) throw error
      const timedOut = controller.signal.aborted && !signal?.aborted
      const status = /HTTP (\d+)/.exec(String((error as Error)?.message ?? error))?.[1]
      // 4xx other than 429 will fail again on retry; give up immediately with the real message.
      if (!timedOut && status && status !== '429' && status.startsWith('4')) throw error
      if (attempt < MODULE_REQUEST_RETRIES) {
        onRetry(attempt + 1, timedOut ? 'timeout' : `HTTP ${status ?? 'error'}`)
        await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)))
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onParentAbort)
    }
  }
  throw lastError
}


/** Plan a brief plus every module concurrently; onProgress receives a merged preview. */
async function planAPlusInParallel(options: {
  listingText: string
  baseDraft: AmazonPromptDraft
  aPlusType: APlusContentType
  profile: ApiProfile
  model: string
  aPlusModuleSpecs: AmazonAPlusModuleSpec[]
  marketplaceId: AmazonMarketplaceId
  referenceImageDataUrls: string[]
  signal?: AbortSignal
  onProgress?: (text: string) => void
}): Promise<PlannerApiResult> {
  const { profile, model, aPlusModuleSpecs: specs, marketplaceId, referenceImageDataUrls } = options
  const { url, requestBody } = createParallelPlannerTransport(profile, model, referenceImageDataUrls)
  const headers = { Authorization: `Bearer ${profile.apiKey}`, 'Content-Type': 'application/json' }

  const inputText = buildPlannerInputText(options.listingText, 'aplus', options.aPlusType, {
    includeReferenceImageInstruction: referenceImageDataUrls.length > 0,
    listingImageCount: DEFAULT_LISTING_IMAGE_COUNT,
    aPlusModuleSpecs: specs,
    marketplaceId,
  })

  // Title and bullets come straight from the pasted text, so the model only has to add
  // the style guide and inferred attributes. Falling back keeps this working when the
  // relay is slow or returns a partial object.
  const facts = extractListingFacts(options.listingText)
  let briefPayload: PlannerApiPayload
  try {
    // The brief only supplies the style guide; a stalled request must not hold the plan at 0/7,
    // so it gets the same deadline and falls back to the listing facts on timeout.
    briefPayload = await postJsonWithRetry(url, {
      method: 'POST', headers,
      body: JSON.stringify(requestBody(BRIEF_SYSTEM, inputText)),
    }, options.signal, () => {}) as PlannerApiPayload
  } catch (error) {
    if (options.signal?.aborted || !facts.title) throw error
    briefPayload = { product: { title: facts.title }, sellingPoints: facts.bullets, seriesStyleGuide: '' }
  }
  briefPayload = mergeListingFacts(briefPayload, options.listingText)

  // Report per-module state only. Prompt bodies are delivered in the final result, so the
  // draft panel shows "x/7 done" plus a tick per module instead of streaming raw text.
  const emit = (plans: Array<Partial<AmazonAPlusPlan> | undefined>) => {
    if (!options.onProgress) return
    options.onProgress(JSON.stringify({
      type: 'aplus.progress',
      done: plans.filter(Boolean).length,
      total: specs.length,
      modules: specs.map((spec, index) => ({
        slot: spec.slot,
        label: spec.label,
        done: Boolean(plans[index]),
        retrying: Boolean(retrying[index]),
      })),
    }))
  }
  const modules: Array<Partial<AmazonAPlusPlan> | undefined> = new Array(specs.length).fill(undefined)
  const retrying: boolean[] = new Array(specs.length).fill(false)
  emit(modules)

  // Preserve seven parallel module requests.
  await runWithConcurrency(specs, 7, async (spec, index) => {
    // Reuse the project's original planner instructions verbatim so the prompt style,
    // main-image rules and composition guidance stay exactly as designed.
    const system = buildAPlusPlannerInstructions(options.baseDraft, options.aPlusType, specs, marketplaceId)
      + '\n\nReturn ONLY a JSON object for this single module with keys: slot, label, moduleType, planMarkdown, textTitle, textBody, prompt, negativePrompt.'
      + '\nDo not output Markdown fences, comments, or any text outside the JSON object.'
    const user = [
      `Write ONLY module ${index + 1} of ${specs.length}: ${spec.slot} (${spec.label}, moduleType ${spec.moduleType}).`,
      `Series style guide: ${briefPayload.seriesStyleGuide ?? ''}`,
      `Product: ${JSON.stringify(briefPayload.product ?? {})}`,
      `Selling points: ${Array.isArray(briefPayload.sellingPoints) ? briefPayload.sellingPoints.join(' / ') : ''}`,
      `Use the listing below for product facts:\n${options.listingText}`,
    ].join('\n')
    const payload = await postJsonWithRetry(url, {
      method: 'POST', headers,
      body: JSON.stringify(requestBody(system, user)),
    }, options.signal, (attempt, reason) => {
      retrying[index] = true
      emit(modules)
      console.warn(`[planner] module ${spec.slot} retry ${attempt} (${reason})`)
    })
    modules[index] = readSingleModule(payload, 'aPlusPlans', spec.slot) as Partial<AmazonAPlusPlan>
    retrying[index] = false
    emit(modules)
  })

  return normalizeAPlusPlannerApiPayload(
    { ...mergeListingFacts(briefPayload, options.listingText), aPlusPlans: modules as AmazonAPlusPlan[] },
    options.aPlusType,
    '2K', specs, marketplaceId,
  )
}


// ── Listing slots in parallel ─────────────────────────────────────────────────
// Same shape as A+: one brief plus one request per slot, so the progress panel can show
// x/N ticks instead of streaming the raw prompt text.

const LISTING_SLOT_SYSTEM = [
  'You are an Amazon listing image-planning agent.',
  'Return ONLY a JSON object for this single image slot with keys:',
  'slot, label, planMarkdown, prompt, negativePrompt.',
  'Keep the product identity exactly as given in the supplied product object and selling points.',
  'Write planMarkdown in Simplified Chinese as a detailed agent-style plan (4-6 sentences): composition, product evidence and purpose.',
  'prompt must be a complete professional English image-generation prompt with composition, product evidence, visible copy, visual hierarchy and rendering style.',
  'negativePrompt is an English negative prompt.',
  'Do not output Markdown fences, comments, or any text outside the JSON object.',
].join('\n')

async function planListingInParallel(options: {
  listingText: string
  baseDraft: AmazonPromptDraft
  profile: ApiProfile
  model: string
  listingImageCount: number
  marketplaceId: AmazonMarketplaceId
  referenceImageDataUrls: string[]
  signal?: AbortSignal
  onProgress?: (text: string) => void
}): Promise<PlannerApiResult> {
  const { profile, model, marketplaceId, referenceImageDataUrls } = options
  const slots = getAmazonListingImageSlots(options.listingImageCount)
  const { url, requestBody } = createParallelPlannerTransport(profile, model, referenceImageDataUrls)
  const headers = { Authorization: `Bearer ${profile.apiKey}`, 'Content-Type': 'application/json' }

  const inputText = buildPlannerInputText(options.listingText, 'listing', 'standard', {
    includeReferenceImageInstruction: referenceImageDataUrls.length > 0,
    listingImageCount: options.listingImageCount,
    marketplaceId,
  })
  const facts = extractListingFacts(options.listingText)
  let brief: PlannerApiPayload
  try {
    brief = await postJsonWithRetry(url, { method: 'POST', headers, body: JSON.stringify(requestBody(BRIEF_SYSTEM, inputText)) }, options.signal, () => {}) as PlannerApiPayload
  } catch (error) {
    if (options.signal?.aborted || !facts.title) throw error
    brief = { product: { title: facts.title }, sellingPoints: facts.bullets, seriesStyleGuide: '' }
  }
  brief = mergeListingFacts(brief, options.listingText)

  const emit = (plans: Array<Partial<AmazonImagePlan> | undefined>) => {
    if (!options.onProgress) return
    options.onProgress(JSON.stringify({
      type: 'listing.progress',
      done: plans.filter(Boolean).length,
      total: slots.length,
      modules: slots.map((slot, i) => ({ slot, label: `图片 ${i + 1}`, done: Boolean(plans[i]), retrying: Boolean(retrying[i]) })),
    }))
  }
  const plans: Array<Partial<AmazonImagePlan> | undefined> = new Array(slots.length).fill(undefined)
  const retrying: boolean[] = new Array(slots.length).fill(false)
  emit(plans)
  await runWithConcurrency(slots, 7, async (slot, index) => {
    const system = buildListingPlannerInstructions(options.baseDraft, slots.length, marketplaceId)
      + '\n\nReturn ONLY a JSON object for this single image slot with keys: slot, label, planMarkdown, prompt, negativePrompt.'
      + '\nDo not output Markdown fences, comments, or any text outside the JSON object.'
    const user = [
      `Write ONLY image slot ${index + 1} of ${slots.length}: ${slot}.`,
      `Series style guide: ${brief.seriesStyleGuide ?? ''}`,
      `Product: ${JSON.stringify(brief.product ?? {})}`,
      `Selling points: ${Array.isArray(brief.sellingPoints) ? brief.sellingPoints.join(' / ') : ''}`,
      `Use the listing below for product facts:\n${options.listingText}`,
    ].join('\n')
    const payload = await postJsonWithRetry(url, {
      method: 'POST', headers,
      body: JSON.stringify(requestBody(system, user)),
    }, options.signal, (attempt, reason) => {
      retrying[index] = true
      emit(plans)
      console.warn(`[planner] slot ${slot} retry ${attempt} (${reason})`)
    })
    plans[index] = readSingleModule(payload, 'imagePlans', slot) as Partial<AmazonImagePlan>
    retrying[index] = false
    emit(plans)
  })

  return normalizeListingPlannerApiPayload({ ...brief, imagePlans: plans as AmazonImagePlan[] }, slots.length, marketplaceId)
}

export async function callAmazonPlannerApi(options: {
  listingText: string
  baseDraft: AmazonPromptDraft
  profile: ApiProfile
  referenceImageDataUrls?: string[]
  model?: string
  mode?: AmazonPlannerMode
  marketplaceId?: AmazonMarketplaceId
  listingImageCount?: number
  aPlusType?: APlusContentType
  aPlusModuleSpecs?: Array<Partial<AmazonAPlusModuleSpec>>
  aPlusGenerationTier?: SizeTier
  signal?: AbortSignal
  onProgress?: (text: string) => void
}): Promise<PlannerApiResult> {
  const model = options.model?.trim() || options.profile.model.trim() || (options.profile.apiMode === 'chat' ? DEFAULT_CHAT_MODEL : DEFAULT_RESPONSES_MODEL)
  const mode = options.mode ?? 'listing'
  // A+ planning is split into a brief plus one request per module so the modules are
  // produced concurrently instead of one long serial generation.
  if (mode === 'listing' && (options.profile.apiMode === 'chat' || options.profile.apiMode === 'responses')) {
    return planListingInParallel({
      listingText: options.listingText,
      baseDraft: options.baseDraft,
      profile: options.profile,
      model,
      listingImageCount: normalizeListingImageCount(options.listingImageCount),
      marketplaceId: normalizeAmazonMarketplaceId(options.marketplaceId),
      referenceImageDataUrls: isOfficialDeepSeekPlannerProfile(options.profile) ? [] : options.referenceImageDataUrls ?? [],
      signal: options.signal,
      onProgress: options.onProgress,
    })
  }
  if (mode === 'aplus' && (options.profile.apiMode === 'chat' || options.profile.apiMode === 'responses')) {
    const specs = normalizeAPlusModuleSpecs(options.aPlusType ?? 'premium', options.aPlusModuleSpecs)
    return planAPlusInParallel({
      listingText: options.listingText,
      baseDraft: options.baseDraft,
      aPlusType: options.aPlusType ?? 'premium',
      profile: options.profile,
      model,
      aPlusModuleSpecs: specs,
      marketplaceId: normalizeAmazonMarketplaceId(options.marketplaceId),
      referenceImageDataUrls: isOfficialDeepSeekPlannerProfile(options.profile) ? [] : options.referenceImageDataUrls ?? [],
      signal: options.signal,
      onProgress: options.onProgress ?? undefined,
    })
  }
  const marketplaceId = normalizeAmazonMarketplaceId(options.marketplaceId)
  const aPlusType = options.aPlusType ?? 'standard-large'
  const listingImageCount = normalizeListingImageCount(options.listingImageCount)
  const aPlusModuleSpecs = normalizeAPlusModuleSpecs(aPlusType, options.aPlusModuleSpecs)
  const aPlusGenerationTier = options.aPlusGenerationTier ?? '2K'
  const schema = mode === 'aplus' ? createAPlusPlannerSchema(aPlusModuleSpecs, marketplaceId) : createListingPlannerSchema(listingImageCount, marketplaceId)
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = shouldUseApiProxy(options.profile.apiProxy, proxyConfig, options.profile.baseUrl)
  const useChatCompletions = options.profile.apiMode === 'chat'
  const isDeepSeekPlannerProfile = isOfficialDeepSeekPlannerProfile(options.profile)
  const inputText = buildPlannerInputText(options.listingText, mode, aPlusType, {
    includeReferenceImageInstruction: !isDeepSeekPlannerProfile,
    userProductFacts: isDeepSeekPlannerProfile ? buildUserProductFactsText(options.baseDraft) : '',
    listingImageCount,
    aPlusModuleSpecs,
    marketplaceId,
  })
  const referenceImageDataUrls = isDeepSeekPlannerProfile
    ? []
    : options.referenceImageDataUrls ?? []
  const response = await fetch(
    useChatCompletions
      ? buildApiUrl(options.profile.baseUrl, 'chat/completions', proxyConfig, useApiProxy, { prefixV1: false })
      : buildApiUrl(options.profile.baseUrl, 'responses', proxyConfig, useApiProxy),
    {
    method: 'POST',
    signal: options.signal,
    headers: {
      Authorization: `Bearer ${options.profile.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(options.profile.baseUrl.includes('/api/amazon-image-studio/proxy/text') ? { 'X-Mark-Image-Plan': '1' } : {}),
    },
    cache: 'no-store',
    body: JSON.stringify(useChatCompletions
      ? {
          model,
          messages: [
            {
              role: 'system',
              content: buildChatPlannerSystemPrompt(options.baseDraft, mode, aPlusType, {
                textOnlyReferenceGuard: isDeepSeekPlannerProfile,
                listingImageCount,
                aPlusModuleSpecs,
                marketplaceId,
              }),
            },
            {
              role: 'user',
              content: buildChatPlannerUserContent(inputText, referenceImageDataUrls),
            },
          ],
          response_format: { type: 'json_object' },
          stream: true,
          stream_options: { include_usage: true },
        }
      : {
          model,
          instructions: buildPlannerInstructions(options.baseDraft, mode, aPlusType, {
            textOnlyReferenceGuard: isDeepSeekPlannerProfile,
            listingImageCount,
            aPlusModuleSpecs,
            marketplaceId,
          }),
          input: buildResponsesPlannerInput(inputText, referenceImageDataUrls),
          text: {
            format: {
              type: 'json_schema',
              name: mode === 'aplus' ? 'amazon_aplus_image_plan' : 'amazon_listing_image_plan',
              strict: true,
              schema,
            },
          },
          stream: true,
        },
    ),
    },
  )

  if (!response.ok) {
    const message = await getApiErrorMessage(response)
    throw new Error(`HTTP ${response.status}: ${message}`)
  }
  // Some relays stream SSE but label the response application/json. Decide by what the
  // body actually looks like, otherwise the whole SSE text gets parsed as JSON and fails
  // with "Unexpected non-whitespace character after JSON at position 9".
  const progress = options.onProgress
  const isStreaming = Boolean(progress) && (isEventStreamResponse(response) || response.headers.get('Transfer-Encoding') === 'chunked')
  const { text, outputTokens } = isStreaming && progress
    ? await readLivePlannerResponse(response, progress)
    : { text: await readPlannerResponseText(response), outputTokens: undefined }
  const payload = mode === 'aplus'
    ? mergeListingFacts(parsePlannerPayload(text), options.listingText)
    : parsePlannerPayload(text)
  const plan = mode === 'aplus'
    ? normalizeAPlusPlannerApiPayload(payload, aPlusType, aPlusGenerationTier, aPlusModuleSpecs, marketplaceId)
    : normalizeListingPlannerApiPayload(payload, listingImageCount, marketplaceId)
  return outputTokens === undefined ? plan : { ...plan, outputTokens }
}
