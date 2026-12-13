import { effectScope, reactive } from 'vue'
import { expect, it, vi } from 'vitest'
import type { ClubThreadPage } from '@bookorbit/types'
import { clubRequest } from './useClubs'
import { useThread } from './useThread'

vi.mock('./useClubs', () => ({ clubRequest: vi.fn<typeof fetch>() }))
it('discards an older page if the reader has switched checkpoints', async () => {
  let finish!: (value: ClubThreadPage) => void
  const pending = new Promise<ClubThreadPage>((resolve) => {
    finish = resolve
  })
  vi.mocked(clubRequest).mockReturnValueOnce(pending)
  const scope = effectScope()
  const post = { id: 30, author: 'Avery', body: 'Halfway', checkpoint: 50, postedAt: '2026-12-01', mine: true }
  const props = reactive({
    clubId: 4,
    checkpoint: 50,
    current: { id: 7, title: 'Winter Atlas', bookId: 3, progress: 50, offline: 0, finishBy: null, posts: [post], olderCheckpoints: [50] },
  })
  const thread = scope.run(() => useThread(props))!
  const load = thread.older()
  expect(clubRequest).toHaveBeenCalledWith('/4/reads/7/posts?checkpoint=50&before=30')
  props.checkpoint = 0
  finish({ posts: [{ ...post, id: 29 }], next: null })
  await load
  expect(thread.posts.value).toEqual([])
  expect(thread.hasOlder.value).toBe(false)
  scope.stop()
})
