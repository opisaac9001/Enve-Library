const fields = new Map([
  ['aut', 'authors'], ['edt', 'editors'], ['trl', 'translators'], ['ill', 'illustrators'],
  ['cov', 'coverArtists'], ['nrt', 'narrator'],
])

export function roleIndex() {
  const roles = new Map()
  return {
    add(target, value) {
      if (!target?.startsWith('#') || !value?.trim()) return
      const id = target.slice(1)
      if (!roles.has(id)) roles.set(id, new Set())
      const list = roles.get(id)
      if (list.size < 8) list.add(value.trim().toLowerCase())
    },
    get(id, role) {
      const list = new Set(roles.get(id))
      if (role?.trim()) list.add(role.trim().toLowerCase())
      return list
    },
  }
}

export function opfCredits(people, limit = 50) {
  const groups = new Map()
  for (const { name, creator, roles } of people) {
    if (!name) continue
    for (const role of creator && !roles.size ? ['aut'] : roles) {
      const key = fields.get(role)
      if (!key || name.length > (key === 'authors' ? 500 : 120)) continue
      if (!groups.has(key)) groups.set(key, new Map())
      const names = groups.get(key)
      const folded = name.normalize('NFC').toLowerCase()
      if (names.size < limit && !names.has(folded)) names.set(folded, name)
    }
  }
  return Object.fromEntries([...groups].map(([key, names]) => [key, [...names.values()]]))
}
