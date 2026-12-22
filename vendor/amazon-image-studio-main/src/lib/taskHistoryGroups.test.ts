import { describe, expect, it } from 'vitest'
import { getTaskHistoryCategory } from './taskHistory'
import type { TaskRecord } from '../types'

function task(overrides: Partial<TaskRecord>['category'] & { prompt?: string } = {}): TaskRecord {
  const { prompt, ...category } = overrides
  return {
    id: 't1', prompt: prompt ?? '', params: { size: '1464x600' } as TaskRecord['params'],
    outputImages: [], inputImageIds: [], status: 'done', error: null,
    createdAt: 0, finishedAt: 0, elapsed: 0, category,
  } as TaskRecord
}

describe('history plan groups', () => {
  it('keeps premium, mobile and standard A+ separate from listing images', () => {
    expect(getTaskHistoryCategory(task({ workflow: 'amazon-aplus', aPlusType: 'premium', amazonSlot: 'A+P01' })).aPlusType).toBe('premium')
    expect(getTaskHistoryCategory(task({ workflow: 'amazon-aplus', aPlusType: 'mobile', amazonSlot: 'A+M01' })).aPlusType).toBe('mobile')
    expect(getTaskHistoryCategory(task({ workflow: 'amazon-aplus', aPlusType: 'standard', amazonSlot: 'A+S01' })).aPlusType).toBe('standard')
    expect(getTaskHistoryCategory(task({ workflow: 'amazon-listing', amazonSlot: 'MAIN' })).workflow).toBe('amazon-listing')
  })

  it('infers A+ for older tasks that have no category', () => {
    const legacy = task({ prompt: 'A+ module requirements: A+P01 hero banner. Seller Central recommended upload size.' })
    expect(getTaskHistoryCategory(legacy).workflow).toBe('amazon-aplus')
  })
})
