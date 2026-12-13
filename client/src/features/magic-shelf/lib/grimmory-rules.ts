import { FIELD_OPERATORS, type GroupRule, type Rule, type RuleOperator, type StaticRuleField, type StandardRule } from '@bookorbit/types'
import { isRuleComplete, LIST_OPERATORS, NO_VALUE_OPERATORS } from '@/features/book/lib/filter-fields'

export type TranslationIssue = { severity: 'error' | 'note'; message: string }
export type TranslationResult = { filter: GroupRule | null; translated: number; issues: TranslationIssue[] }

const MAX_INPUT_CHARS = 64 * 1024
const MAX_RULES = 200
const MAX_DEPTH = 5

const OPERATOR_MAP: Record<string, RuleOperator> = {
  equals: 'eq',
  not_equals: 'notEq',
  contains: 'contains',
  does_not_contain: 'notContains',
  starts_with: 'startsWith',
  ends_with: 'endsWith',
  greater_than: 'gt',
  greater_than_equal_to: 'gte',
  less_than: 'lt',
  less_than_equal_to: 'lte',
  in_between: 'between',
  is_empty: 'isEmpty',
  is_not_empty: 'isNotEmpty',
  includes_any: 'includesAny',
  includes_all: 'includesAll',
  excludes_all: 'excludesAll',
  within_last: 'withinLast',
  older_than: 'moreThanAgo',
}

const FIELD_MAP: Record<string, StandardRule['field']> = {
  title: 'title',
  authors: 'author',
  narrator: 'narrator',
  categories: 'genre',
  tags: 'tag',
  publisher: 'publisher',
  language: 'language',
  seriesName: 'series',
  seriesNumber: 'seriesIndex',
  pageCount: 'pageCount',
  metadataScore: 'metadataScore',
  publishedDate: 'publishedDate',
  addedOn: 'addedAt',
  dateFinished: 'finishedAt',
  fileType: 'format',
  fileSize: 'fileSize',
  isbn13: 'isbn',
  isbn10: 'isbn',
  description: 'description',
  personalRating: 'rating',
}

const PRESENCE_FIELD_MAP: Record<string, StandardRule['field']> = {
  title: 'title',
  description: 'description',
  publisher: 'publisher',
  publishedDate: 'publishedDate',
  language: 'language',
  pageCount: 'pageCount',
  authors: 'author',
  categories: 'genre',
  tags: 'tag',
  seriesName: 'series',
  seriesNumber: 'seriesIndex',
  isbn13: 'isbn',
  isbn10: 'isbn',
  narrator: 'narrator',
  personalRating: 'rating',
}

const READ_STATUS_MAP: Record<string, string> = {
  UNREAD: 'unread',
  READING: 'reading',
  RE_READING: 'rereading',
  READ: 'read',
  PARTIALLY_READ: 'reading',
  PAUSED: 'on_hold',
  WONT_READ: 'abandoned',
  ABANDONED: 'abandoned',
}

const UNIT_DAYS: Record<string, number> = { days: 1, weeks: 7, months: 30, years: 365 }
const PERIOD_DAYS: Record<string, number> = { week: 7, month: 30, year: 365 }
const DATE_FIELDS: readonly StaticRuleField[] = ['publishedDate', 'addedAt', 'finishedAt']
const NUMBER_FIELDS: readonly StaticRuleField[] = ['seriesIndex', 'pageCount', 'metadataScore', 'fileSize', 'rating']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function asStringList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]
  return items.map((item) => String(item).trim()).filter((item) => item !== '')
}

function translateRule(node: Record<string, unknown>, issues: TranslationIssue[]): Rule | null {
  const field = typeof node.field === 'string' ? node.field : ''
  const op = typeof node.operator === 'string' ? node.operator : ''
  const label = field ? `"${field}${op ? ` ${op.replaceAll('_', ' ')}` : ''}"` : 'an incomplete rule'
  const fail = (why: string): null => {
    issues.push({ severity: 'error', message: `Skipped ${label}: ${why}.` })
    return null
  }
  const note = (what: string): void => {
    issues.push({ severity: 'note', message: `${label}: ${what}.` })
  }
  const finish = (rule: Rule): Rule | null => {
    if (!FIELD_OPERATORS[rule.field as StaticRuleField]?.includes(rule.operator)) {
      return fail('this comparison has no equivalent for that field here')
    }
    return isRuleComplete(rule) ? rule : fail('it is missing a usable value')
  }
  if (!field || !op) return fail('field and operator are required')

  if (field === 'library' || field === 'shelf') return fail('it references an external library or shelf ID')

  if (field === 'readStatus') {
    if (op === 'is_empty' || op === 'is_not_empty')
      return finish({ type: 'rule', field: 'readStatus', operator: op === 'is_empty' ? 'isEmpty' : 'isNotEmpty' })
    const include = op === 'equals' || op === 'contains' || op === 'includes_any' || op === 'includes_all'
    if (!include && op !== 'not_equals' && op !== 'does_not_contain' && op !== 'excludes_all') {
      return fail('read status only supports matching or excluding statuses here')
    }
    const statuses = asStringList(node.value).map((status) => READ_STATUS_MAP[status.toUpperCase()])
    if (statuses.length === 0 || !statuses.every((status): status is string => typeof status === 'string'))
      return fail('a read status value has no equivalent here')
    return finish({ type: 'rule', field: 'readStatus', operator: include ? 'includesAny' : 'excludesAll', value: statuses })
  }

  if (field === 'readingProgress') {
    const amount = asNumber(node.value)
    if (op === 'equals' && amount === 0) return finish({ type: 'rule', field: 'readProgress', operator: 'isUnread' })
    if ((op === 'equals' || op === 'greater_than_equal_to') && amount === 100) {
      return finish({ type: 'rule', field: 'readProgress', operator: 'isFinished' })
    }
    if (op === 'greater_than' && amount === 0) {
      note('translated as "in progress", which excludes finished books')
      return finish({ type: 'rule', field: 'readProgress', operator: 'isInProgress' })
    }
    return fail('only unread (0), in progress (above 0) and finished (100) translate')
  }

  if (field === 'seriesGaps') {
    if (op === 'equals' && node.value === 'any_gap') return finish({ type: 'rule', field: 'seriesStatus', operator: 'hasGaps' })
    return fail('only "has any gap" translates')
  }

  if (field === 'seriesPosition') {
    if (op === 'equals' && node.value === 'next_unread') return finish({ type: 'rule', field: 'seriesStatus', operator: 'isUpNext' })
    return fail('only "next unread" translates')
  }

  if (field === 'metadataPresence') {
    const has = op === 'equals'
    if (!has && op !== 'not_equals') return fail('metadata presence only supports has or has not')
    const target = String(node.value ?? '')
    if (target === 'thumbnailUrl') return finish({ type: 'rule', field: 'cover', operator: has ? 'isPresent' : 'isMissing' })
    const native = Object.hasOwn(PRESENCE_FIELD_MAP, target) ? PRESENCE_FIELD_MAP[target] : undefined
    if (!native) return fail(`"${target}" has no equivalent field here`)
    return finish({ type: 'rule', field: native, operator: has ? 'isNotEmpty' : 'isEmpty' })
  }

  const native = Object.hasOwn(FIELD_MAP, field) ? FIELD_MAP[field] : undefined
  if (!native) return fail('it has no equivalent field in this library')
  let operator = OPERATOR_MAP[op] ?? (op === 'this_period' ? 'withinLast' : undefined)
  if (!operator) return fail('the operator has no equivalent here')

  const isDate = DATE_FIELDS.includes(native)
  if (isDate && !['withinLast', 'moreThanAgo', 'between', 'isEmpty', 'isNotEmpty'].includes(operator) && op !== 'this_period') {
    if (operator === 'gt' || operator === 'gte') operator = 'after'
    else if (operator === 'lt' || operator === 'lte') operator = 'before'
    else if (operator === 'eq') operator = 'between'
    else return fail('dates only support before, after, between and relative comparisons here')
  }

  const rule: Rule = { type: 'rule', field: native, operator }
  const toValue = (raw: unknown): string | number | null => {
    if (raw === null || raw === undefined || String(raw).trim() === '') return null
    if (!NUMBER_FIELDS.includes(native)) return String(raw)
    let num = asNumber(raw)
    if (num === null) return null
    if (native === 'fileSize') num *= 1024
    if (native === 'rating') num = Math.min(5, Math.max(0.5, Math.round(num) / 2))
    return num
  }

  if (op === 'within_last' || op === 'older_than' || op === 'this_period') {
    const unit = op === 'this_period' ? String(node.value ?? '') : typeof node.valueEnd === 'string' ? node.valueEnd : 'days'
    const perDay = op === 'this_period' ? PERIOD_DAYS[unit] : UNIT_DAYS[unit]
    const amount = op === 'this_period' ? 1 : asNumber(node.value)
    if (!perDay || amount === null || amount <= 0) return fail('the relative date amount or unit is not usable')
    rule.value = amount * perDay
    if (op === 'this_period') note(`"this ${unit}" approximated as the last ${perDay} days`)
    else if (unit === 'months' || unit === 'years') note(`${unit} approximated as ${perDay} days each`)
  } else if (operator === 'between') {
    const from = toValue(op === 'equals' ? node.value : node.valueStart)
    const to = toValue(op === 'equals' ? node.value : node.valueEnd)
    if (from === null || to === null) return fail('both bounds of the range are required')
    rule.value = from
    rule.valueTo = to
  } else if (LIST_OPERATORS.includes(operator)) {
    const values = asStringList(node.value)
    rule.value = native === 'format' || native === 'language' ? values.map((item) => item.toLowerCase()) : values
  } else if (!NO_VALUE_OPERATORS.includes(operator)) {
    const value = toValue(node.value)
    if (value === null) return fail('the value is missing or not usable')
    rule.value = value
  }
  if (native === 'fileSize' && rule.value !== undefined) note('file size converted from KB to bytes')
  if (native === 'rating' && rule.value !== undefined) note('personal rating rescaled from 0-10 to 0-5 half stars')
  return finish(rule)
}

export function translateGrimmoryFilter(input: unknown): TranslationResult {
  const issues: TranslationIssue[] = []
  let total = 0
  let translated = 0
  let overflowed = false

  function walkGroup(node: unknown, depth: number): GroupRule | null {
    if (!isRecord(node) || node.type !== 'group' || !Array.isArray(node.rules)) {
      issues.push({ severity: 'error', message: 'Expected a group shaped like { "type": "group", "join": "and", "rules": [...] }.' })
      return null
    }
    if (typeof node.join !== 'string' || !['and', 'or'].includes(node.join.toLowerCase())) {
      issues.push({ severity: 'error', message: 'Select AND or OR for each group.' })
      return null
    }
    if (depth > MAX_DEPTH) {
      issues.push({ severity: 'error', message: `Skipped a group nested deeper than ${MAX_DEPTH} levels.` })
      return null
    }
    const rules: (Rule | GroupRule)[] = []
    for (const child of node.rules) {
      if (total >= MAX_RULES) {
        if (!overflowed) issues.push({ severity: 'error', message: `Stopped after ${MAX_RULES} rules.` })
        overflowed = true
        break
      }
      if (!isRecord(child)) {
        issues.push({ severity: 'error', message: 'A rule is missing or malformed.' })
        continue
      }
      if (child.type === 'group') {
        const group = walkGroup(child, depth + 1)
        if (group) rules.push(group)
      } else {
        total += 1
        const rule = translateRule(child, issues)
        if (rule) {
          translated += 1
          rules.push(rule)
        }
      }
    }
    return rules.length > 0 ? { type: 'group', join: String(node.join).toUpperCase() === 'OR' ? 'OR' : 'AND', rules } : null
  }

  const filter = walkGroup(input, 1)
  if (filter === null && translated === 0 && !issues.some(({ severity }) => severity === 'error')) {
    issues.push({ severity: 'error', message: 'No rules could be translated.' })
  }
  return { filter, translated, issues }
}

/** Accepts a filter group, a shelf export carrying `filterJson`, or a save payload carrying `group`. */
export function parseGrimmoryShelfJson(text: string): TranslationResult {
  const error = (message: string): TranslationResult => ({ filter: null, translated: 0, issues: [{ severity: 'error', message }] })
  if (text.length > MAX_INPUT_CHARS) return error(`The pasted text is larger than ${MAX_INPUT_CHARS / 1024} KB.`)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return error('The pasted text is not valid JSON.')
  }
  if (isRecord(parsed) && typeof parsed.filterJson === 'string') {
    try {
      parsed = JSON.parse(parsed.filterJson)
    } catch {
      return error('The shelf export carries a filterJson field that is not valid JSON.')
    }
  } else if (isRecord(parsed) && isRecord(parsed.group)) {
    parsed = parsed.group
  }
  const result = translateGrimmoryFilter(parsed)
  return result.issues.some((issue) => issue.severity === 'error') ? { ...result, filter: null } : result
}
