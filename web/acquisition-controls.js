export function control(label, action, kind = 'primary') {
  const button = document.createElement('button')
  button.className = 'btn btn-' + kind
  button.type = 'button'
  button.textContent = label
  button.onclick = action
  return button
}

export function labelled(text, field) {
  const label = document.createElement('label')
  label.htmlFor = field.id
  label.textContent = text
  return label
}

const numbers = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

export function size(bytes) {
  if (bytes == null) return ''
  const unit = bytes < 1024 ** 2 ? 0 : bytes < 1024 ** 3 ? 1 : 2
  return numbers.format(bytes / 1024 ** (unit + 1)) + [' KiB', ' MiB', ' GiB'][unit]
}
