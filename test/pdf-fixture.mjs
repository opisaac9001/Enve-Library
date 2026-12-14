export function pdfFixture(pages, note = '', width = 216) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pages.map((_, i) => 4 + i * 2 + ' 0 R').join(' ') + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (const page of pages) {
    const content = page + '\n'
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + width + ' 288] /Resources << /Font << /F1 3 0 R >> >> ' +
      '/Contents ' + (objects.length + 2) + ' 0 R >>', '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream')
  }
  let text = '%PDF-1.5\n% ' + note + '\n'
  const offsets = ['0000000000 65535 f ']
  for (const value of objects) {
    offsets.push(text.length.toString().padStart(10, '0') + ' 00000 n ')
    text += (offsets.length - 1) + ' 0 obj\n' + value + '\nendobj\n'
  }
  return Buffer.from(text + 'xref\n0 ' + offsets.length + '\n' + offsets.join('\n') + '\ntrailer\n<< /Size ' +
    offsets.length + ' /Root 1 0 R >>\nstartxref\n' + text.length + '\n%%EOF\n')
}
