import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import { render, useApp, useInput } from 'ink'
import { enqueue, lookupEvaluation, waitForEvaluation } from '../evaluations.js'
import { readKernel } from '../source.js'
import { evaluationLines, loadScreen } from './screens.js'
import { Document, Frame, Menu, ResumeForm, SourceForm, line } from './ui.js'

const home = { kind: 'home' }

function Screen({ api, route, activate, lastJob, selections }) {
  const [state, setState] = useState({})
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    loadScreen(api, route, signal).then(
      screen => { if (!signal.aborted) setState({ screen }) },
      error => { if (!signal.aborted) setState({ error }) },
    )
    return () => controller.abort()
  }, [api, route])

  const { screen, error } = state
  if (error) return h(Frame, { title: 'Request failed', subtitle: error.message,
    controls: 'r Retry   Esc Back   q Quit' })
  if (!screen) return h(Frame, { title: 'Loading…', controls: 'Esc Back   q Quit' })
  if (screen.document) return h(Document, screen)

  const id = lastJob?.jobId ?? lastJob?.requestId
  const recent = id && route.kind === 'home' ? {
    label: lastJob.terminal ? 'View latest evaluation' : 'Reconnect to latest evaluation',
    detail: id,
    route: {
      kind: 'evaluation',
      ids: lastJob.jobId ? { jobId: id } : { requestId: id },
    },
  } : null
  return h(Menu, {
    screen: recent ? { ...screen, items: [...screen.items, recent] } : screen,
    activate,
    initial: selections.get(route),
    remember: index => selections.set(route, index),
  })
}

function Confirmation({ route, start }) {
  useInput((_, key) => { if (key.return) start() })
  return h(Frame, { title: 'Confirm submission', controls: 'Enter Submit   Esc Back   q Quit' },
    line(route.contestId + ' / ' + route.slug),
    line(route.settings.path),
    line(route.settings.language + ' · ' + route.settings.gpu, { dimColor: true }),
    line('This sends a scored submission and may use one contest attempt.', { color: 'yellow' }),
  )
}

function Evaluation({ api, route, track }) {
  const [view, setView] = useState({ phase: route.mode ? 'Reading kernel…' : 'Looking up job…' })
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller

    async function evaluate() {
      let receipt
      if (route.ids) {
        receipt = await lookupEvaluation(api, route.ids, AbortSignal.any([signal, AbortSignal.timeout(20_000)]))
      } else {
        const source = await readKernel(route.settings.path, {
          contestId: route.contestId, problemSlug: route.slug,
          language: route.settings.language, gpu: route.settings.gpu,
        })
        signal.throwIfAborted()
        receipt = await enqueue(api, route.mode, source, {
          signal,
          onRequest: requestId => {
            track({ requestId })
            setView({ phase: 'Waiting for admission…', requestId })
          },
        })
      }

      signal.throwIfAborted()
      track(receipt)
      setView({ phase: receipt.status, ...receipt })
      const result = await waitForEvaluation(api, receipt, {
        timeoutMs: 900_000,
        signal,
        onEvent: ({ data }) => {
          if (signal.aborted) return
          setView(previous => {
            const next = { ...previous }
            if (data.status === 'TEST_RESULT') {
              next.phase = 'CHECKING'
              next.tests = (previous.tests ?? 0) + 1
              next.totalTests = data.total_tests ?? previous.totalTests
            } else if (data.status === 'BENCHMARK_RESULT') {
              next.phase = 'BENCHMARKING'
              next.benchmarks = (previous.benchmarks ?? 0) + 1
            } else if (!['PTX', 'SASS', 'WARNING'].includes(data.status)) {
              next.phase = data.status
              next.ahead = data.ahead ?? previous.ahead
            }
            return next
          })
        },
      })

      if (signal.aborted) return
      track({ jobId: result.jobId, requestId: result.requestId, terminal: true })
      setView(previous => ({ ...previous, phase: result.status, finished: true,
        result: result.result ?? { status: result.status } }))
    }

    evaluate().catch(error => {
      if (signal.aborted) return
      if (route.mode && error.details?.requestId && error.code !== 'ADMISSION_UNKNOWN' && !error.details?.jobId) {
        track(null)
      }
      setView(previous => ({ ...previous, error: error.message }))
    })
    return () => controller.abort()
  }, [api, route, track])

  const title = route.ids ? 'Evaluation' : route.mode === 'run' ? 'Sample run' : 'Submission evaluation'
  const ids = [
    view.requestId && 'Request ID: ' + view.requestId,
    view.jobId && 'Job ID: ' + view.jobId,
    view.submissionId && 'Submission ID: ' + view.submissionId,
  ].filter(Boolean)
  if (view.finished) {
    return h(Document, { title, lines: ids, document: evaluationLines(view.result).join('\n') })
  }
  if (view.error) {
    return h(Document, { title, lines: ids, document: view.error, subtitle: 'Evaluation unavailable' })
  }

  return h(Frame, { title, controls: 'Esc Back   q Quit' },
    line(view.phase, { bold: true, color: 'cyan' }),
    view.phase === 'IN_QUEUE' && view.ahead != null ? line('Jobs ahead: ' + view.ahead) : null,
    view.tests !== undefined ? line('Test results received: ' + view.tests +
      (view.totalTests != null ? ' / ' + view.totalTests : '')) : null,
    view.benchmarks !== undefined ? line('Benchmark results received: ' + view.benchmarks) : null,
    ...ids.map(value => line(value, { key: value, dimColor: true })),
    view.jobId ? line('The evaluation continues on IQuest when you leave this view.', { dimColor: true }) : null,
  )
}

function App({ api, onTrack }) {
  const { exit } = useApp()
  const [stack, setStack] = useState([home])
  const [reload, setReload] = useState(0)
  const [sources, setSources] = useState({})
  const [lastJob, setLastJob] = useState(null)
  const selections = useRef(new WeakMap()).current
  const track = useCallback(job => {
    onTrack(job)
    setLastJob(job)
  }, [onTrack])
  const route = stack.at(-1)
  const isInput = route.kind === 'source' || route.kind === 'resume'
  const open = next => setStack(current => [...current, next])

  useInput((input, key) => {
    if ((key.ctrl && input === 'c') || (input === 'q' && !isInput)) return exit()
    if (key.escape) {
      if (stack.length > 1) setStack(current => current.slice(0, -1))
      return
    }
    if (input === 'r' && !isInput && !['evaluation', 'confirm'].includes(route.kind)) {
      setReload(value => value + 1)
    }
  })

  switch (route.kind) {
    case 'source': {
      const key = route.contestId + '/' + route.slug
      return h(SourceForm, { route, prior: sources[key], next: settings => {
        setSources(current => ({ ...current, [key]: settings }))
        open({ ...route, settings, kind: route.mode === 'submit' ? 'confirm' : 'evaluation' })
      } })
    }
    case 'resume':
      return h(ResumeForm, { next: ids => open({ kind: 'evaluation', ids }) })
    case 'confirm':
      return h(Confirmation, { route, start: () => setStack(current =>
        [...current.slice(0, -1), { ...route, kind: 'evaluation' }]) })
    case 'evaluation':
      return h(Evaluation, { api, route, track })
    default:
      return h(Screen, { key: stack.length + ':' + route.kind + ':' + reload, api, route,
        activate: open, lastJob, selections })
  }
}

export async function runTui(api) {
  let latest
  const onTrack = job => { latest = job }
  const instance = render(h(App, { api, onTrack }), { alternateScreen: true, exitOnCtrlC: false })
  await instance.waitUntilExit()
  if (latest && !latest.terminal) {
    const target = latest.jobId ?? latest.requestId + ' --request-id'
    process.stdout.write('Resume with: iquest evaluations wait ' + target + '\n')
  }
}
