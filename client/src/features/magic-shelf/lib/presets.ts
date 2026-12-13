import { AUDIO_FORMAT_LIST, type GroupRule, type SortSpec } from '@bookorbit/types'

export type MagicShelfPreset = {
  key: string
  name: string
  description: string
  icon: string
  filter: GroupRule
  defaultSort: SortSpec[]
}

export const MAGIC_SHELF_PRESETS: readonly MagicShelfPreset[] = [
  {
    key: 'club-reads',
    name: 'Reading together',
    description: 'Current picks across your clubs, updated as hosts start new reads.',
    icon: 'Users',
    filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'clubPick', operator: 'isClubRead' }] },
    defaultSort: [{ field: 'title', dir: 'asc' }],
  },
  {
    key: 'past-club-reads',
    name: 'Past club picks',
    description: 'Books your clubs have discussed, even if you are still reading.',
    icon: 'History',
    filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'clubPick', operator: 'isPastClubRead' }] },
    defaultSort: [{ field: 'title', dir: 'asc' }],
  },
  {
    key: 'my-journal',
    name: 'Books I’ve written about',
    description: 'Books with a private journal entry, including imported notes and passages.',
    icon: 'NotebookPen',
    filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'journal', operator: 'isNotEmpty' }] },
    defaultSort: [{ field: 'title', dir: 'asc' }],
  },
  {
    key: 'up-next',
    name: 'Up next in series',
    description: 'The next unread book of every series you are working through.',
    icon: 'Sparkles',
    filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'seriesStatus', operator: 'isUpNext' }] },
    defaultSort: [
      { field: 'series', dir: 'asc' },
      { field: 'seriesIndex', dir: 'asc' },
    ],
  },
  {
    key: 'in-progress',
    name: 'In progress',
    description: 'Everything you have started but not finished, freshest first.',
    icon: 'BookOpen',
    filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'readProgress', operator: 'isInProgress' }] },
    defaultSort: [{ field: 'lastReadAt', dir: 'desc' }],
  },
  {
    key: 'unread-audiobooks',
    name: 'Unread audiobooks',
    description: 'Audiobooks you have not started yet.',
    icon: 'Headphones',
    filter: {
      type: 'group',
      join: 'AND',
      rules: [
        { type: 'rule', field: 'format', operator: 'includesAny', value: [...AUDIO_FORMAT_LIST] },
        { type: 'rule', field: 'readProgress', operator: 'isUnread' },
      ],
    },
    defaultSort: [{ field: 'addedAt', dir: 'desc' }],
  },
  {
    key: 'new-unread',
    name: 'New and unread',
    description: 'Unread books added in the last 30 days.',
    icon: 'Clock',
    filter: {
      type: 'group',
      join: 'AND',
      rules: [
        { type: 'rule', field: 'addedAt', operator: 'withinLast', value: 30 },
        { type: 'rule', field: 'readProgress', operator: 'isUnread' },
      ],
    },
    defaultSort: [{ field: 'addedAt', dir: 'desc' }],
  },
]
