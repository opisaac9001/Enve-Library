import assert from 'node:assert/strict'
import test from 'node:test'
import { directory } from '../lib/routes.mjs'

test('discovery distinguishes read and write operations for optional library features', () => {
  const expected = {
    'enve/admin/metadata/libraries/{libraryId}/schedule': ['GET', 'PATCH', 'POST'],
    'enve/admin/metadata/jobs/{jobId}/retry': ['POST'],
    'enve/admin/libraries/{libraryId}/sources/changes': ['GET', 'POST'],
    'enve/admin/hosted-feeds': ['GET', 'POST'],
    'enve/admin/hosted-feeds/{feedId}': ['DELETE', 'PATCH'],
    'books/{bookId}/cover': ['DELETE', 'GET', 'PUT'],
    'enve/podcasts/{showId}/automation': ['PATCH'],
    'audiobooks/{bookId}/chapters/lookup': ['POST'],
    'audiobooks/{bookId}/assets/{assetId}/compatible/window': ['POST'],
    'enve/file-moves/destinations': ['GET'],
    'enve/file-moves/preview': ['POST'],
    'enve/file-moves/apply': ['POST'],
  }
  for (const [path, methods] of Object.entries(expected)) {
    assert.deepEqual(Object.keys(directory.routes).filter(method => directory.routes[method].includes(path)).sort(), methods, path)
  }
  for (const [method, paths] of Object.entries(directory.routes)) {
    assert.equal(new Set(paths).size, paths.length, method)
  }
})
