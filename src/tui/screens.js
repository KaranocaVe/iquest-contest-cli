import { useEffect, useState } from 'react'
import { whoAmI } from '../auth.js'

export const score = units => typeof units === 'number' ? (units / 10_000).toFixed(2) + ' pts' : '—'
export const time = ms => typeof ms === 'number' ? ms.toFixed(4) + ' ms' : '—'
const beijingTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
})
export const date = value => value && Number.isFinite(new Date(value).valueOf())
  ? beijingTime.format(new Date(value)) : '—'

export function useQuery(api, procedure, input, refresh) {
  const query = procedure && JSON.stringify({ procedure, input })
  const [result, setResult] = useState({})
  useEffect(() => {
    if (!query) return
    const { procedure, input } = JSON.parse(query)
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
    const request = procedure === 'session'
      ? whoAmI({ json: path => api.json(path, { signal }) }).catch(error => {
        if (error.code === 'UNAUTHORIZED') return null
        throw error
      })
      : api.rpc(procedure, input, { signal })
    request.then(
      data => { if (!controller.signal.aborted) setResult({ query, refresh, data }) },
      error => { if (!controller.signal.aborted) setResult(previous => ({
        query, refresh, data: previous.query === query ? previous.data : undefined, error: error.message,
      })) },
    )
    return () => controller.abort()
  }, [api, query, refresh])
  if (!query) return {}
  if (query !== result.query) return { loading: true }
  return result.refresh === refresh ? result : { data: result.data, loading: true }
}

export function evaluationLines(data = {}) {
  const passed = data.passed_tests ?? data.passedTests
  const total = data.total_tests ?? data.totalTests
  const runtime = data.total_runtime_ms ?? data.totalRuntimeMs
  const points = data.contest_score_units ?? data.contestScoreUnits
  const benchmarks = data.benchmark_results ?? data.benchmarkResults ?? []
  const lines = [
    data.status,
    total != null ? 'Tests passed: ' + (passed ?? '—') + ' / ' + total : null,
    runtime != null ? 'GPU runtime: ' + time(runtime) : null,
    points != null ? 'Score: ' + score(points) : null,
    data.evaluation_ms != null ? 'Evaluation: ' + time(data.evaluation_ms) : null,
    data.message ?? data.errorMessage,
    data.details ?? data.errorDetails,
    data.stderr,
    data.stdout,
  ].filter(value => typeof value === 'string' && value.trim())
  if (benchmarks.length) {
    lines.push('', 'Benchmarks')
    for (const item of benchmarks) lines.push((item.name ?? 'Case ' + item.test_id) + '   ' + time(item.runtime_ms))
  }
  return lines
}

export function getLayout(columns) {
  if (columns < 65) return { mode: 'single', nav: columns, center: columns, work: columns }
  const nav = Math.min(29, Math.max(25, Math.floor(columns * 0.22)))
  if (columns < 105) return { mode: 'dual', nav, center: columns - nav - 1, work: columns - nav - 1 }
  const work = Math.min(58, Math.max(34, Math.floor(columns * 0.33)))
  return { mode: 'wide', nav, center: columns - nav - work - 2, work }
}
