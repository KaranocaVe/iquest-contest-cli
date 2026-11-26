import { useEffect, useRef, useState } from 'react'
import { enqueue, lookupEvaluation, waitForEvaluation } from '../evaluations.js'
import { readKernel } from '../source.js'

const pending = new Set(['PTX', 'SASS', 'WARNING'])

function progress(view, data) {
  if (data.status === 'TEST_RESULT') return {
    ...view, phase: 'CHECKING', tests: (view.tests ?? 0) + 1, totalTests: data.total_tests ?? view.totalTests,
  }
  if (data.status === 'BENCHMARK_RESULT') return {
    ...view, phase: 'BENCHMARKING', benchmarks: (view.benchmarks ?? 0) + 1,
  }
  return pending.has(data.status) ? view : { ...view, phase: data.status, ahead: data.ahead ?? view.ahead }
}

export function useEvaluation(api, track) {
  const [view, setView] = useState(null)
  const active = useRef(null)
  useEffect(() => () => active.current?.abort(), [])

  async function start({ ids, mode, contestId, slug, path, language, gpu }, refreshSubmissions) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const label = ids ? 'Resumed evaluation' : (mode === 'run' ? 'Sample run' : 'Submission') + ' · ' + slug
    setView({ label, phase: ids ? 'Looking up job…' : 'Reading source…', busy: true })
    try {
      let receipt
      if (ids) {
        receipt = await lookupEvaluation(api, ids, AbortSignal.any([signal, AbortSignal.timeout(20_000)]))
      } else {
        const source = await readKernel(path, { contestId, problemSlug: slug, language, gpu })
        signal.throwIfAborted()
        receipt = await enqueue(api, mode, source, {
          signal,
          onRequest: requestId => {
            track({ requestId })
            setView({ label, phase: 'Waiting for admission…', busy: true, requestId })
          },
        })
      }
      signal.throwIfAborted()
      track(receipt)
      if (mode === 'submit') refreshSubmissions?.()
      setView({ label, phase: receipt.status, busy: true, ...receipt })
      const result = await waitForEvaluation(api, receipt, {
        timeoutMs: 900_000, signal,
        onEvent: ({ data }) => { if (!signal.aborted) setView(view => progress(view, data)) },
      })
      if (!signal.aborted) {
        track({ ...receipt, terminal: true })
        if (mode === 'submit') refreshSubmissions?.()
        setView(view => ({ ...view, busy: false, phase: result.status, result: result.result ?? result }))
      }
    } catch (error) {
      if (signal.aborted) return
      if (mode && error.details?.requestId && error.code !== 'ADMISSION_UNKNOWN' && !error.details?.jobId) track(null)
      setView(view => ({ ...view, busy: false, phase: 'Unavailable', error: error.message }))
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return { view, start }
}
