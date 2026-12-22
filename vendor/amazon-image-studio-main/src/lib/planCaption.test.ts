import { describe, expect, it } from 'vitest'
import { getPlanCaption, getPlanSummary } from '../components/AmazonPlanner'

describe('plan caption', () => {
  it('skips generic section labels and uses the specific selling point', () => {
    expect(getPlanSummary('模块目标\n展示竹制罐盖与玻璃罐身的一体成型设计\n画面：暖光厨房')).toBe('展示竹制罐盖与玻璃罐身的一体成型设计')
  })

  it('unwraps a labelled target line', () => {
    expect(getPlanSummary('模块目标：突出密封罐的防潮与可视收纳\n画面：桌面特写')).toBe('突出密封罐的防潮与可视收纳')
  })

  it('prefers the module title when present', () => {
    expect(getPlanCaption({ textTitle: '一罐多用，收纳更省心', planMarkdown: '模块目标\n说明文字' })).toBe('一罐多用，收纳更省心')
    expect(getPlanCaption({ planMarkdown: '模块目标\n展示竹盖与玻璃的搭配' })).toBe('展示竹盖与玻璃的搭配')
  })
})
