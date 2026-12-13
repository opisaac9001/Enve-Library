import { mkdir, readFile } from 'node:fs/promises'
import { build } from 'esbuild'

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
