import { createElement as h, useMemo, useState } from 'react'
import { Box } from 'ink'
import { ScorePlot } from './score-plot.js'
import { HitBox } from './mouse.js'
import { date, score } from './screens.js'
import { Button, clamp, colors, line, Notice, shiftIndex } from './ui.js'

function seriesFor(entries, task, byProblem) {
  const groups = new Map()
  for (const entry of entries) {
    const { contestScoreUnits: units, moderationStatus, problem, problemId } = entry
    const at = entry.createdAt ? new Date(entry.createdAt).getTime() : NaN
    if (!Number.isFinite(units) || !Number.isFinite(at) || moderationStatus === 'INVALIDATED') continue
    const contest = entry.contestConfigurationId ?? problem?.contestId ?? ''
    const key = byProblem ? task.slug : JSON.stringify([contest, problemId ?? problem?.slug ?? entry.id])
    if (!groups.has(key)) groups.set(key, {
      key, title: byProblem ? task.title : problem?.title ?? 'Unknown problem', contest, points: [],
    })
    groups.get(key).points.push({ id: entry.id, units, x: at })
  }
  for (const { points } of groups.values()) points.sort((a, b) => a.x - b.x)
  return [...groups.values()].sort((a, b) => b.points.at(-1).x - a.points.at(-1).x)
}

export function useScoreTrend({ entries, task, byProblem, enabled }) {
  const series = useMemo(() => enabled ? seriesFor(entries, task, byProblem) : [], [entries, task, byProblem, enabled])
  const [choice, setChoice] = useState({})
  const seriesIndex = Math.max(0, series.findIndex(item => item.key === choice.series))
  const current = series[seriesIndex]
  const points = current?.points ?? []
  const remembered = current?.key === choice.series ? points.findIndex(point => point.id === choice.point) : -1
  const selected = remembered >= 0 ? remembered : points.length - 1

  function choose(index) {
    if (points[index] && index !== selected) setChoice({ series: current.key, point: points[index].id })
  }

  function switchSeries(step) {
    const next = series[(seriesIndex + step + series.length) % series.length]
    if (next) setChoice({ series: next.key })
  }

  function handleInput(input, key) {
    if (series.length > 1 && (input === ',' || input === '.')) switchSeries(input === ',' ? -1 : 1)
    else choose(shiftIndex(selected, points.length, key, 5))
  }

  return { current, points, seriesIndex, seriesCount: series.length, selected, choose, switchSeries, handleInput }
}

export function ScoreTrend({ model, byProblem, request, width, rows }) {
  const { current, points, seriesIndex, seriesCount, selected, choose, switchSeries } = model
  const point = points[selected]
  if (!point) return h(Notice, { request, empty: 'No scored submissions with timestamps' })
  const multiple = seriesCount > 1
  const showContest = !byProblem && Boolean(current.contest) && rows >= 7
  const showControls = rows >= 8
  const height = Math.max(3, Math.min(12, rows - 3 - Number(showControls) - Number(showContest)))
  const timestamp = date(new Date(point.x))
  const first = date(new Date(points[0].x))
  const last = date(new Date(points.at(-1).x))
  const labelX = (value, width) => {
    const stamp = date(new Date(value))
    if (width >= 23) return stamp.slice(5)
    return first.slice(0, 10) === last.slice(0, 10) ? stamp.slice(11) : stamp.slice(5, 10)
  }
  return h(HitBox, { flexDirection: 'column',
    onScroll: ({ y }) => { if (y) choose(clamp(selected + y, points.length - 1)) },
  },
    h(Box, { gap: 1 },
      multiple ? h(Button, { label: '‹', onClick: () => switchSeries(-1) }) : null,
      h(Box, { flexGrow: 1, minWidth: 0 }, line(current.title, { bold: true })),
      multiple ? line((seriesIndex + 1) + '/' + seriesCount, { color: colors.mist }) : null,
      multiple ? h(Button, { label: '›', onClick: () => switchSeries(1) }) : null),
    showContest ? line(current.contest, { color: colors.mist }) : null,
    h(ScorePlot, { points, width, height, selected, select: choose, labelX }),
    line(score(point.units) + ' · ' + timestamp.slice(width < 32 ? 5 : 0), { color: colors.green, bold: true }),
    showControls ? line((selected + 1) + '/' + points.length + '  ↑↓ Point' + (multiple ? '  ,/. Series' : ''),
      { color: colors.mist }) : null,
  )
}
