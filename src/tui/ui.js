import { createElement as h, useMemo, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import wrapAnsi from 'wrap-ansi'
import { markdownLines, terminalText } from './markdown.js'
import { HitBox } from './mouse.js'

export const colors = {
  cyan: '#67e8e3', mist: '#9baec3', border: '#405772', green: '#73e2a7', amber: '#ffc178', red: '#ff8b91',
}

export function line(value, props = {}) {
  return h(Text, { wrap: 'truncate-end', ...props }, terminalText(value).replaceAll('\n', ' '))
}

export function Panel({ title, width, height, focused, onClick, children }) {
  return h(HitBox, {
    onClick,
    width, height, flexShrink: 0, flexDirection: 'column', borderStyle: 'round',
    borderColor: focused ? colors.cyan : colors.border, paddingX: 1, overflow: 'hidden',
  }, line(title, { bold: true, color: focused ? colors.cyan : colors.mist }), children)
}

export function Button({ label, onClick, active, disabled, color, role = 'button' }) {
  return h(HitBox, { onClick: disabled ? undefined : onClick, 'aria-role': role,
    'aria-state': { disabled: Boolean(disabled), selected: active } },
    line(label, {
      color: disabled ? colors.mist : active ? '#142638' : color ?? colors.cyan, bold: !disabled,
      backgroundColor: active ? colors.cyan : undefined, dimColor: disabled,
    }),
  )
}

export function Tabs({ entries, value, compact, select }) {
  return h(Box, { marginBottom: 1 },
    ...entries.map(({ id, label }) => h(Button, {
      key: id, label: ' ' + (compact ? label.slice(0, 4) : label) + ' ', active: id === value,
      color: colors.mist, role: 'tab', onClick: () => select(id),
    })),
  )
}

export const clamp = (value, max) => Math.max(0, Math.min(value, max))

export function shiftIndex(current, size, key, pageSize) {
  if (key.home) return 0
  if (key.end) return Math.max(0, size - 1)
  const delta = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -pageSize : key.pageDown ? pageSize : 0
  return clamp(current + delta, size - 1)
}

export function visibleList(items, selected, count) {
  const start = Math.max(0, Math.min(selected - Math.floor(count / 2), items.length - count))
  return { start, items: items.slice(start, start + count) }
}

export function Reader({ text, width, rows, focused, kind, accent, horizontalWithShift = false }) {
  const content = useMemo(() => {
    if (kind === 'statement') return markdownLines(text, width).map(text => ({ text }))
    const body = terminalText(text).replace(/^\n+|\n+$/g, '')
    if (kind === 'code') return terminalText(text).replace(/\n$/, '').split('\n').map((text, index) => ({
      chars: Array.from(text), number: index + 1, comment: /^\s*(\/\/|# )/.test(text),
    }))
    return body.split('\n').flatMap(value =>
      wrapAnsi(value, Math.max(8, width), { hard: true, trim: false }).split('\n').map(text => ({ text })))
  }, [text, width, kind])
  const [offset, setOffset] = useState(0)
  const [column, setColumn] = useState(0)
  const pageSize = Math.max(1, rows - 1)
  const max = Math.max(0, content.length - pageSize)
  const start = Math.min(offset, max)
  const gutter = kind === 'code' ? Math.max(3, String(content.length).length) : 0
  const codeWidth = width - gutter - 1
  const longest = useMemo(() => kind === 'code' ?
    content.reduce((max, item) => Math.max(max, item.chars.length), 0) : 0, [kind, content])
  const lastColumn = Math.max(0, longest - codeWidth)
  const left = Math.min(column, lastColumn)
  useInput((_, key) => {
    if (kind === 'code' && (!horizontalWithShift || key.shift) && (key.leftArrow || key.rightArrow)) {
      const next = left + (key.leftArrow ? -8 : 8)
      setColumn(Math.max(0, Math.min(next, lastColumn)))
    }
    const next = shiftIndex(start, max + 1, key, pageSize)
    if (next !== start) setOffset(next)
  }, { isActive: focused })
  return h(HitBox, { flexDirection: 'column', flexGrow: 1, overflow: 'hidden',
    onScroll: ({ x, y }) => {
      if (y) setOffset(value => clamp(Math.min(value, max) + y * 3, max))
      if (x && kind === 'code') setColumn(value => clamp(Math.min(value, lastColumn) + x * 8, lastColumn))
    },
  },
    ...content.slice(start, start + pageSize).map((item, index) => {
      if (item.number) return h(Box, { key: start + index },
        h(Box, { width: gutter + 1, flexShrink: 0 },
          line(String(item.number).padStart(gutter) + ' ', { color: colors.mist, dimColor: true })),
        line(item.chars.slice(left, left + codeWidth).join('') || ' ', {
          color: item.comment ? colors.mist : undefined,
        }),
      )
      if (kind === 'statement') return h(Text, { key: start + index, wrap: 'truncate-end' }, item.text || ' ')
      return line(item.text || ' ', { key: start + index, color: index + start === 0 ? accent : undefined,
        bold: index + start === 0 && Boolean(accent) })
    }),
    max > 0 || lastColumn > 0 ? h(Box, { marginTop: 0, justifyContent: 'space-between' },
      line(lastColumn > 0 ? (horizontalWithShift ? 'Shift ' : '') + '←→  Col ' + (left + 1) : '',
        { color: colors.mist, dimColor: true }),
      max > 0 ? line((start + 1) + '–' + (start + pageSize) + ' / ' + content.length,
        { color: colors.mist, dimColor: true }) : null) : null,
  )
}

export function Notice({ request, empty }) {
  return line(request?.error ?? (request?.loading ? 'Loading…' : empty), {
    color: request?.error ? colors.amber : colors.mist,
  })
}

export function stateColor(state) {
  if (['RUNNING', 'ACCEPTED', 'PASSED'].includes(state)) return colors.green
  if (['FINISHED', 'INVALIDATED'].includes(state)) return colors.mist
  if (state && /ERROR|FAILED|WRONG|Unavailable/.test(state)) return colors.red
  return colors.amber
}

function NavRows({ entries, cursor, selected, count, onPick, onScroll }) {
  const selectedIndex = entries.findIndex(entry => entry.id === selected)
  const visible = visibleList(entries, cursor >= 0 ? cursor : selectedIndex, count)
  return h(HitBox, { flexDirection: 'column', height: count, overflow: 'hidden',
    onScroll: ({ y }) => { if (y) onScroll(y) },
  },
    ...visible.items.map((entry, index) => {
      const active = selected === entry.id
      const highlighted = visible.start + index === cursor
      return h(HitBox, { key: entry.id, onClick: () => onPick(entry.id) },
        line((highlighted ? '› ' : active ? '• ' : '  ') + entry.label, { bold: highlighted || active, color: highlighted ? colors.cyan :
          active ? colors.green : undefined, backgroundColor: highlighted ? '#193245' : undefined,
        }),
      )
    }))
}

export function Navigator({ width, height, focused, onFocus, contests, contest, catalog, task, selectContest, selectTask, onOpenTask }) {
  const [section, setSection] = useState('contests')
  const [contestCursor, setContestCursor] = useState(null)
  const [taskCursor, setTaskCursor] = useState(null)
  const allContests = contests.data ?? []
  const tasks = catalog.data?.tasks ?? []
  const index = (items, id, value, offset) => Math.max(0,
    items.findIndex(item => item[id] === (offset ?? value)))
  const contestIndex = index(allContests, 'id', contest?.id, contestCursor)
  const taskIndex = index(tasks, 'slug', task?.slug, taskCursor?.contestId === contest?.id ? taskCursor?.slug : null)
  const contestRows = Math.max(1, Math.min(allContests.length, Math.floor((height - 6) * 0.4)))
  const taskRows = Math.max(1, height - 6 - contestRows)
  function openContest(id) {
    setContestCursor(id)
    selectContest(id)
    setSection('tasks')
  }

  function openTask(slug) {
    setTaskCursor({ contestId: contest?.id, slug })
    selectTask(slug)
  }

  function moveContest(next) {
    setContestCursor(allContests[next]?.id)
  }

  function moveTask(next) {
    setTaskCursor({ contestId: contest?.id, slug: tasks[next]?.slug })
  }

  useInput((_, key) => {
    if (key.leftArrow || key.rightArrow) setSection(key.leftArrow ? 'contests' : 'tasks')
    if (section === 'contests') {
      const next = shiftIndex(contestIndex, allContests.length, key, contestRows)
      if (next !== contestIndex) moveContest(next)
      if (key.return && allContests[contestIndex]) openContest(allContests[contestIndex].id)
    } else {
      const next = shiftIndex(taskIndex, tasks.length, key, taskRows)
      if (next !== taskIndex) moveTask(next)
      if (key.return && tasks[taskIndex]) openTask(tasks[taskIndex].slug)
    }
  }, { isActive: focused })

  return h(Panel, { title: 'EXPLORER', focused, width, height, onClick: onFocus },
    line('Contests' + (allContests.length ? ' ' + (contestIndex + 1) + '/' + allContests.length : ''),
      { color: focused && section === 'contests' ? colors.cyan : colors.mist, bold: true }),
    allContests.length ? h(NavRows, { entries: allContests.map(item => ({ id: item.id, label: item.title })),
      cursor: focused && section === 'contests' ? contestIndex : -1, selected: contest?.id, count: contestRows,
      onPick: openContest, onScroll: y => { setSection('contests'); moveContest(clamp(contestIndex + y * 3, allContests.length - 1)) } })
      : h(Notice, { request: contests, empty: 'No visible contests' }),
    line('Problems', { color: focused && section === 'tasks' ? colors.cyan : colors.mist, bold: true }),
    tasks.length ? h(NavRows, { entries: tasks.map(item => ({ id: item.slug,
      label: [item.label, item.title].filter(Boolean).join('  ') })),
    cursor: focused && section === 'tasks' ? taskIndex : -1, selected: task?.slug, count: taskRows,
    onPick: slug => { setSection('tasks'); openTask(slug); onOpenTask() },
    onScroll: y => { setSection('tasks'); moveTask(clamp(taskIndex + y * 3, tasks.length - 1)) } })
      : h(Notice, { request: catalog, empty: 'No problems available' }),
  )
}
