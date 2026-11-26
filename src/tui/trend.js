import { createElement as h, useMemo, useState } from 'react'
import { Box } from 'ink'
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
    groups.get(key).points.push({ id: entry.id, units, at })
  }
  for (const { points } of groups.values()) points.sort((a, b) => a.at - b.at)
  return [...groups.values()].sort((a, b) => b.points.at(-1).at - a.points.at(-1).at)
}

const dots = [[1, 8], [2, 16], [4, 32], [64, 128]]

function plot(points, width, height, low, high, selected) {
  const first = points[0].at
  const span = points.at(-1).at - first
  const right = width * 2 - 1
  const bottom = height * 4 - 1
  const positions = points.map(({ at, units }) => ({
    x: span ? Math.round((at - first) / span * right) : Math.floor(right / 2),
    y: Math.round((high - units) / (high - low) * bottom),
  }))
  const grid = Array.from({ length: height }, () => new Uint8Array(width))
  function dot(x, y) {
    grid[Math.floor(y / 4)][Math.floor(x / 2)] |= dots[y % 4][x % 2]
  }
  for (let i = 0; i < positions.length; i++) {
    const { x, y } = positions[i]
    dot(x, y)
    if (i === 0) continue
    const last = positions[i - 1]
    const dx = x - last.x
    const dy = y - last.y
    const steps = Math.max(Math.abs(dx), Math.abs(dy))
    for (let step = 1; step < steps; step++) {
      dot(Math.round(last.x + dx * step / steps), Math.round(last.y + dy * step / steps))
    }
  }

  const active = positions[selected]
  const column = Math.floor(active.x / 2)
  const row = Math.floor(active.y / 4)
  return {
    positions,
    lines: grid.map((cells, y) => Array.from(cells, (value, x) =>
      x === column && y === row ? '◆' : value ? String.fromCharCode(0x2800 + value) : ' ').join('')),
  }
}

function Plot({ points, width, height, selected, select }) {
  const first = date(new Date(points[0].at))
  const last = date(new Date(points.at(-1).at))
  let low = points.reduce((min, point) => Math.min(min, point.units), Infinity)
  let high = points.reduce((max, point) => Math.max(max, point.units), -Infinity)
  if (low === high) {
    high += 10_000
    low = low === 0 ? 0 : low - 10_000
  }
  const axis = value => (value / 10_000).toFixed(2)
  const top = axis(high)
  const bottom = axis(low)
  const axisWidth = Math.max(top.length, bottom.length)
  const graphWidth = Math.max(1, width - axisWidth - 2)
  const chart = plot(points, graphWidth, height, low, high, selected)
  const short = stamp => graphWidth >= 23 ? stamp.slice(5) : first.slice(0, 10) === last.slice(0, 10)
    ? stamp.slice(11) : stamp.slice(5, 10)

  function pick({ x, y }) {
    const nearest = chart.positions.reduce((best, point, index) => {
      const dx = Math.floor(point.x / 2) - x
      const dy = Math.floor(point.y / 4) - y
      const distance = dx * dx + dy * dy
      return distance <= best.distance ? { index, distance } : best
    }, { index: selected, distance: Infinity })
    select(nearest.index)
  }

  return h(Box, { flexDirection: 'column' },
    h(Box, null,
      h(Box, { flexDirection: 'column', flexShrink: 0, width: axisWidth + 2 },
        ...chart.lines.map((_, index) => {
          const tick = index === 0 ? top : index === height - 1 ? bottom :
            height >= 6 && index === Math.floor(height / 2) ? axis(high - (high - low) * index / (height - 1)) : ''
          return line(tick.padStart(axisWidth) + ' │', { color: colors.mist, key: index })
        })),
      h(HitBox, { flexDirection: 'column', width: graphWidth, height, onClick: pick },
        ...chart.lines.map((value, index) => line(value, { color: colors.cyan, key: index }))),
    ),
    h(Box, { marginLeft: axisWidth + 2, width: graphWidth, justifyContent: 'space-between' },
      line(short(first), { color: colors.mist }),
      first !== last ? line(short(last), { color: colors.mist }) : null),
  )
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
  const timestamp = date(new Date(point.at))
  return h(HitBox, { flexDirection: 'column',
    onScroll: ({ y }) => { if (y) choose(clamp(selected + y, points.length - 1)) },
  },
    h(Box, { gap: 1 },
      multiple ? h(Button, { label: '‹', onClick: () => switchSeries(-1) }) : null,
      h(Box, { flexGrow: 1, minWidth: 0 }, line(current.title, { bold: true })),
      multiple ? line((seriesIndex + 1) + '/' + seriesCount, { color: colors.mist }) : null,
      multiple ? h(Button, { label: '›', onClick: () => switchSeries(1) }) : null),
    showContest ? line(current.contest, { color: colors.mist }) : null,
    h(Plot, { points, width, height, selected, select: choose }),
    line(score(point.units) + ' · ' + timestamp.slice(width < 32 ? 5 : 0), { color: colors.green, bold: true }),
    showControls ? line((selected + 1) + '/' + points.length + '  ↑↓ Point' + (multiple ? '  ,/. Series' : ''),
      { color: colors.mist }) : null,
  )
}
