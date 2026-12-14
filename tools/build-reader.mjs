import { copyFile, cp, mkdir, readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'

function replaceOnce(source, pattern, replacement) {
  const output = source.replace(pattern, replacement)
  if (output === source)
    throw new Error('Readium changed. Review the EPUB frame restrictions before rebuilding.')
  return output
}

const isolatePublication = {
  name: 'isolate-epub-publication',
  setup(builder) {
    builder.onLoad(
      { filter: /@readium\/navigator\/dist\/(?:epub\/(?:frame|fxl)\/\w+|injection\/epubInjectables)\.js$/ },
      async ({ path }) => {
        let contents = await readFile(path, 'utf8')
        if (/\/(?:FrameManager|FXLFrameManager)\.js$/.test(path)) {
          contents = replaceOnce(
            contents,
            '.sandbox.value="allow-same-origin allow-scripts"',
            '.sandbox.value="allow-same-origin"',
          )
        } else if (path.endsWith('/FrameBlobBuilder.js')) {
          contents = replaceOnce(
            contents,
            /`script-src \$\{\w+\} blob: 'unsafe-inline'`/,
            `"script-src 'none'"`,
          )
          contents = replaceOnce(contents, /`object-src \$\{\w+\} blob:`/, `"object-src 'none'"`)
          contents = replaceOnce(contents, /`child-src \$\{\w+\}`/, `"child-src 'none'"`)
        } else if (path.endsWith('/epubInjectables.js')) {
          contents = replaceOnce(
            contents,
            /\[\{id:"css-selector-generator",as:"script".+?\}\],(\w+)=\[\{id:"onload-proxy",as:"script".+?\}\]/,
            '[],$1=[]',
          )
        }
        return { contents }
      },
    )
  },
}

await mkdir('web/generated', { recursive: true })
const plugin = new ZipFile()
for (const file of [
  '_meta.lua', 'main.lua', 'enve_highlights.lua', 'enve_catalog.lua', 'enve_connection.lua',
  'enve_sessions.lua', 'enve_batch.lua', 'enve_gallery.lua', 'enve_labels.lua', 'enve_discovery.lua', 'enve_scan.lua',
]) {
  const path = 'enve.koplugin/' + file
  plugin.addBuffer(await readFile('koreader/' + path), path)
}
plugin.end()
await pipeline(plugin.outputStream, createWriteStream('web/generated/enve.koplugin.zip'))
await build({
  entryPoints: ['web/reader.js'],
  outfile: 'web/generated/reader.js',
  bundle: true,
  format: 'esm',
  target: ['safari17', 'chrome120', 'firefox120'],
  legalComments: 'inline',
  minify: true,
  plugins: [isolatePublication],
})

const pdf = 'node_modules/pdfjs-dist/'
const pdfOutput = 'web/generated/pdf/'
await mkdir(pdfOutput, { recursive: true })
await Promise.all([
  ...['pdf.min.mjs', 'pdf.worker.min.mjs'].map((name) => copyFile(pdf + 'legacy/build/' + name, pdfOutput + name)),
  ...['cmaps', 'standard_fonts', 'iccs', 'wasm'].map((name) => cp(pdf + name, pdfOutput + name, { recursive: true })),
])
