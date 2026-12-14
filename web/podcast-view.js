function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value == null) continue
    if (key === 'role' || key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, String(value))
    else node[key] = value
  }
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

const plural = (n, one, many = one + 's') => n.toLocaleString() + ' ' + (n === 1 ? one : many)
const titleOf = (item) => item.title || 'Untitled'

function length(ms) {
  const total = Math.max(0, Math.round((ms || 0) / 1000))
  if (total < 60) return `${total}s`
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

function day(iso) {
  const date = iso ? new Date(iso) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  const options = { month: 'short', day: 'numeric' }
  if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric'
  return date.toLocaleDateString(undefined, options)
}

function say(node, text, action, error = Boolean(action)) {
  node.classList.toggle('is-error', error)
  node.replaceChildren(text)
  if (!action) return
  const button = el('button', { type: 'button', className: 'pc-link', textContent: action[0] })
  button.onclick = action[1]
  node.append(' ', button)
}

function chip(text, props = {}) {
  return el('button', { type: 'button', className: 'pc-chip', textContent: text, ...props })
}

export { el, plural, titleOf, length, day, say, chip }
