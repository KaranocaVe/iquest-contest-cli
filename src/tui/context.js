import { createElement as h, useState } from 'react'
import { Box, useInput } from 'ink'
import { HitBox } from './mouse.js'
import { ScoreTrend, useScoreTrend } from './trend.js'
import { date, evaluationLines, score, time, useQuery } from './screens.js'
import { Button, clamp, colors, line, Notice, Panel, Reader, shiftIndex, stateColor, Tabs, visibleList } from './ui.js'

export const contextTabs = [
  { id: 'problem', label: 'Problem' },
  { id: 'rankings', label: 'Rankings' },
  { id: 'standings', label: 'Standings' },
  { id: 'history', label: 'History' },
]

function SubmissionHistory({ api, contest, task, refresh, focused, width, rows }) {
  const [index, setIndex] = useState(0)
  const [detail, setDetail] = useState(null)
  const [source, setSource] = useState(false)
  const [all, setAll] = useState(false)
  const [trend, setTrend] = useState(false)
  const byProblem = task && !all
  const list = useQuery(api, byProblem ? 'problems.getSubmissions' : 'submissions.getAllUserSubmissions',
    byProblem ? { contestId: contest.id, problemSlug: task.slug } : undefined, refresh)
  const entries = (byProblem ? list.data?.submissions : list.data) ?? []
  const trendModel = useScoreTrend({ entries, task, byProblem, enabled: trend })
  const record = useQuery(api, detail && 'submissions.getSubmissionById', { id: detail }, refresh)
  const cursor = Math.min(index, Math.max(0, entries.length - 1))
  const count = Math.max(1, rows - 3)
  const toggleScope = () => { setAll(value => !value); setIndex(0) }
  const toggleTrend = () => setTrend(value => !value)
  const toggleSource = () => setSource(value => !value)
  const open = id => { setDetail(id); setSource(false) }
  const back = () => setDetail(null)

  useInput((input, key) => {
    if (key.eventType === 'release' || key.ctrl || key.meta) return
    if (detail) {
      if (key.escape) back()
      if (input === 'v' && typeof record.data?.code === 'string') toggleSource()
      return
    }
    if (input === 'a' && task) {
      toggleScope()
      return
    }
    if (input === 't') {
      toggleTrend()
      return
    }
    if (trend) {
      if (key.escape) setTrend(false)
      else trendModel.handleInput(input, key)
      return
    }
    setIndex(shiftIndex(cursor, entries.length, key, count))
    if (key.return && entries[cursor]) open(entries[cursor].id)
  }, { isActive: focused })

  if (detail) {
    const data = record.data
    return h(Box, { flexDirection: 'column', flexGrow: 1 },
      line(detail, { color: colors.mist }),
      h(Box, { gap: 2 }, h(Button, { label: 'Esc Back', onClick: back }),
        typeof data?.code === 'string' ? h(Button, { label: 'v ' + (source ? 'Results' : 'Source'), onClick: toggleSource }) : null),
      !data ? h(Notice, { request: record, empty: 'Submission details unavailable' }) : h(Reader, { key: String(source), text: source ? data.code : evaluationLines(data).join('\n'),
        width, rows: rows - 2, focused, kind: source ? 'code' : undefined, horizontalWithShift: true,
        accent: stateColor(data.status) }),
    )
  }
  const compact = width < 43
  const controls = h(Box, { gap: compact ? 1 : 2 },
    line(byProblem ? 'This problem' : compact ? 'All history' : 'All submissions', { color: colors.mist }),
    task ? h(Button, { label: byProblem ? (compact ? 'a All' : 'a All submissions') :
      (compact ? 'a Problem' : 'a This problem'), onClick: toggleScope }) : null,
    h(Button, { label: trend ? 't List' : 't Trend', onClick: toggleTrend, active: trend }))
  if (trend) return h(Box, { flexDirection: 'column' }, controls,
    h(ScoreTrend, { model: trendModel, byProblem, request: list, width, rows: rows - 1 }))

  const visible = visibleList(entries, cursor, count)
  const scoreWidth = 12
  const statusWidth = 15
  const metadataWidth = width - statusWidth - scoreWidth - 1
  function row(status, points, metadata, statusStyle, scoreStyle) {
    return [
      h(Box, { width: statusWidth, flexShrink: 0 }, line(status, statusStyle)),
      h(Box, { width: metadataWidth, marginLeft: 1, flexShrink: 0 },
        metadataWidth >= 5 ? line(metadata, { color: colors.mist }) : null),
      h(Box, { width: scoreWidth, flexShrink: 0, justifyContent: 'flex-end' }, line(points, scoreStyle)),
    ]
  }
  return h(HitBox, { flexDirection: 'column', flexGrow: 1,
    onScroll: ({ y }) => { if (y) setIndex(value => clamp(value + y * 3, entries.length - 1)) },
  },
    controls,
    entries.length
      ? h(Box, null, ...row('  Status', 'Score', 'Submission', { color: colors.mist }, { color: colors.mist }))
      : h(Notice, { request: list, empty: 'No submissions' }),
    ...visible.items.map((item, offset) => {
      const selected = visible.start + offset === cursor
      const metadata = [!byProblem && item.problem?.title, item.language, item.gpuType, date(item.createdAt)]
        .filter(Boolean).join(' · ')
      return h(HitBox, { key: item.id, onClick: () => open(item.id) },
        ...row((selected ? '› ' : '  ') + (item.moderationStatus ?? item.status),
          score(item.contestScoreUnits), metadata,
          { color: selected ? colors.cyan : stateColor(item.status), bold: selected },
          { color: selected ? colors.cyan : undefined, bold: selected }),
      )
    }),
    entries.length ? line('↑↓ Select   Enter Details' +
      (entries.length > count ? '   ' + (cursor + 1) + '/' + entries.length : ''),
    { color: colors.mist, dimColor: true }) : null,
  )
}

function Leaderboard({ entries, problem, width, rows, focused, account }) {
  const [index, setIndex] = useState(0)
  const byId = account?.id ? entries.findIndex(item => item.userId === account.id) : -1
  const ownIndex = byId >= 0 || !account?.username ? byId : entries.findIndex(item =>
    (!account.id || !item.userId) && item.username === account.username)
  const own = entries[ownIndex]
  const showRank = Boolean(account?.id || account?.username)
  const count = Math.max(1, rows - (showRank ? 3 : 2))
  const cursor = Math.min(index, Math.max(0, entries.length - 1))
  const { start, items } = visibleList(entries, cursor, count)
  const runtime = problem && width >= 40
  const nameWidth = width - 5 - 12 - (runtime ? 12 : 0)
  const jump = () => setIndex(ownIndex)

  useInput((input, key) => {
    if (key.eventType === 'release') return
    if (input === 'm' && !key.ctrl && !key.meta && own) jump()
    else setIndex(shiftIndex(cursor, entries.length, key, count))
  }, { isActive: focused })

  function row(rank, name, points, gpu, props) {
    return [
      h(Box, { width: 5, flexShrink: 0 }, line(rank, props)),
      h(Box, { width: nameWidth, flexShrink: 0 }, line(name, props)),
      h(Box, { width: 12, flexShrink: 0, justifyContent: 'flex-end' }, line(points, props)),
      runtime ? h(Box, { width: 12, flexShrink: 0, justifyContent: 'flex-end' }, line(gpu, props)) : null,
    ]
  }

  return h(HitBox, { flexDirection: 'column', flexGrow: 1,
    onScroll: ({ y }) => { if (y) setIndex(value => clamp(value + y * 3, entries.length - 1)) },
  },
    own ? h(Box, null, h(Button, {
      label: 'm My rank #' + (own.rank ?? ownIndex + 1), onClick: jump, color: colors.green,
    })) : showRank ? line('My rank —', { color: colors.mist }) : null,
    h(Box, null, ...row('#', 'Competitor', problem ? 'Score' : 'Total score', 'GPU time', { color: colors.mist })),
    ...items.map((item, offset) => {
      const current = start + offset
      const mine = current === ownIndex
      const selected = current === cursor && focused
      const name = (mine ? 'You ' : '') + (item.username ?? '—')
      return h(HitBox, {
        key: current, onClick: () => setIndex(current),
        backgroundColor: mine ? '#173b32' : selected ? '#193245' : undefined,
      }, ...row(item.rank ?? current + 1, name,
        score(item.contestScoreUnits ?? item.totalScoreUnits), time(item.totalRuntimeMs),
        { color: mine ? colors.green : selected ? colors.cyan : undefined, bold: mine || selected }))
    }),
    entries.length > count ? h(Box, { justifyContent: 'flex-end' },
      line((start + 1) + '–' + (start + items.length) + ' / ' + entries.length, { color: colors.mist })) : null,
  )
}

export function Context({ api, width, height, focused, onFocus, tab, selectTab, contest, task, problem, account, refresh }) {
  const rankings = useQuery(api, tab === 'rankings' && task && 'submissions.getProblemLeaderboard',
    task ? { contestId: contest.id, slug: task.slug } : undefined, refresh)
  const standings = useQuery(api, tab === 'standings' && contest && 'contests.standings',
    contest ? { id: contest.id } : undefined, refresh)
  const bodyWidth = width - 4
  const rows = height - 7
  let body
  if (tab === 'problem') {
    const data = problem.data
    const parameters = data?.parameters?.map(param =>
      param.name + ' (' + param.type + (String(param.pointer) === 'true' ? '*' : '') + ')')
    const statement = [data?.description?.trim() || 'No problem statement',
      parameters?.length ? '## Kernel parameters\n' + parameters.join('\n') : null].filter(Boolean).join('\n\n')
    body = !data ? h(Notice, { request: problem, empty: 'Select a contest and problem in Explorer' }) :
      h(Box, { flexDirection: 'column', flexGrow: 1 },
        line(data.title, { bold: true }),
        line([task?.label, task?.slug, data.difficulty].filter(Boolean).join(' · '), { color: colors.mist }),
        h(Reader, { key: task?.slug, text: statement,
          width: bodyWidth, rows: rows - 2, focused, kind: 'statement' }),
      )
  } else if (tab === 'history') {
    body = h(SubmissionHistory, { key: (contest?.id ?? '') + '/' + (task?.slug ?? ''),
      api, contest, task, refresh, focused, width: bodyWidth, rows })
  } else {
    const request = tab === 'rankings' ? rankings : standings
    const entries = tab === 'rankings' ? request.data : request.data?.rows
    body = entries?.length ? h(Leaderboard, {
      key: tab + ':' + contest?.id + ':' + task?.slug,
      entries, problem: tab === 'rankings', width: bodyWidth, rows, focused, account,
    }) : h(Notice, { request, empty: 'No ranked entries' })
  }
  return h(Panel, { title: 'CONTEST', focused, width, height, onClick: onFocus },
    h(Tabs, { entries: contextTabs, value: tab, compact: bodyWidth < 39, select: selectTab }),
    body,
  )
}
