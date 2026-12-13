import { describe, expect, it } from 'vitest'
import { FIELD_OPERATORS, isSortField, type GroupRule, type Rule, type StaticRuleField } from '@bookorbit/types'
import { isRuleComplete } from '@/features/book/lib/filter-fields'
import { MAGIC_SHELF_PRESETS } from '../presets'

function flatten(group: GroupRule): Rule[] {
  return group.rules.flatMap((rule) => (rule.type === 'group' ? flatten(rule) : [rule]))
}

describe('MAGIC_SHELF_PRESETS', () => {
  it('only uses rules the native filter model accepts, complete and ready to query', () => {
    for (const preset of MAGIC_SHELF_PRESETS) {
      for (const rule of flatten(preset.filter)) {
        expect(FIELD_OPERATORS[rule.field as StaticRuleField]).toContain(rule.operator)
        expect(isRuleComplete(rule)).toBe(true)
      }
    }
  })

  it('only sorts by known fields and carries a name, description and icon', () => {
    for (const preset of MAGIC_SHELF_PRESETS) {
      expect(preset.name.trim()).not.toBe('')
      expect(preset.description.trim()).not.toBe('')
      expect(preset.icon.trim()).not.toBe('')
      expect(preset.defaultSort.length).toBeGreaterThan(0)
      for (const spec of preset.defaultSort) expect(isSortField(spec.field)).toBe(true)
    }
  })
})
