import { createElement as h } from 'react'
import { Box, Text } from 'ink'
import { HitBox } from './mouse.js'
import { colors, line } from './ui.js'

const dots = [[1, 8], [2, 16], [4, 32], [64, 128]]

function plot(points, width, height, low, high) {
  const first = points[0].x
  const span = points.at(-1).x - first
  const right = width * 2 - 1
  const bottom = height * 4 - 1
  const positions = points.map(({ x, units }) => ({
    x: span ? Math.round((x - first) / span * right) : Math.floor(right / 2),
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

  return {
    positions,
    lines: grid.map(cells => Array.from(cells, value => value ? String.fromCharCode(0x2800 + value) : ' ').join('')),
  }
}

function marker(position, symbol, color) {
  return { x: Math.floor(position.x / 2), y: Math.floor(position.y / 4), symbol, color }
}

export function ScorePlot({ points, width, height, selected, own, select, labelX }) {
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
  const chart = plot(points, graphWidth, height, low, high)
  const first = labelX(points[0].x, graphWidth)
  const last = labelX(points.at(-1).x, graphWidth)
  const active = marker(chart.positions[selected], '◆', colors.cyan)
  const markers = [active]
  const mine = chart.positions[own] ? marker(chart.positions[own], '●', colors.green) : null
  if (mine) {
    if (active.x === mine.x && active.y === mine.y) active.color = mine.color
    else markers.push(mine)
  }

  function graphRow(value, index) {
    const rowMarkers = markers.filter(mark => mark.y === index).sort((a, b) => a.x - b.x)
    const text = []
    let offset = 0
    for (const mark of rowMarkers) {
      text.push(value.slice(offset, mark.x), h(Text, { key: mark.x, color: mark.color }, mark.symbol))
      offset = mark.x + 1
    }
    return h(Text, { key: index, color: colors.cyan, wrap: 'truncate-end' }, ...text, value.slice(offset))
  }

  function pick({ x, y }) {
    if (mine?.x === x && mine.y === y) {
      select(own)
      return
    }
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
        ...chart.lines.map(graphRow)),
    ),
    h(Box, { marginLeft: axisWidth + 2, width: graphWidth, justifyContent: 'space-between' },
      line(first, { color: colors.mist }),
      first !== last ? line(last, { color: colors.mist }) : null),
  )
}
