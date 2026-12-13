import { normalizeSearch } from '@/features/book/components/sort-filter/field-listbox'

export function matchingTag(names: string[], query: string): string | undefined {
  const term = normalizeSearch(query.trim().replace(/\s+/g, ' '))
  if (!term) return
  let partial: string | undefined
  for (const name of names) {
    const value = normalizeSearch(name)
    if (value === term) return name
    if (!partial && value.includes(term)) partial = name
  }
  return partial
}
