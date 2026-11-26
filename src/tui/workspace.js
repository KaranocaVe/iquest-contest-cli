import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import { createElement as h, useEffect, useRef, useState } from 'react'
import { Box, Text, useInput, usePaste } from 'ink'
import stringWidth from 'string-width'
import { inferLanguage } from '../source.js'
import { template } from '../templates.js'
import { evaluationLines } from './screens.js'
import { colors, line, Notice, Panel, Reader, stateColor } from './ui.js'

const languages = [
  { label: 'Auto' }, { value: 'cuda', label: 'CUDA C++' },
  { value: 'python', label: 'Triton' }, { value: 'cute', label: 'CuTe DSL' },
]
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function useSource(path, version) {
  const [loaded, setLoaded] = useState({})
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    async function load() {
      const info = await stat(path)
      if (!info.isFile()) throw new Error('Choose a regular source file')
      if (info.size > 1_048_576) throw new Error('Source file exceeds 1 MiB')
      return (await readFile(path, { encoding: 'utf8', signal: controller.signal })).slice(0, 32_768)
    }
    load().then(text => {
      if (!controller.signal.aborted) setLoaded({ path, version, text })
    }, error => {
      if (!controller.signal.aborted) setLoaded({ path, version, error: error.message })
    })
    return () => controller.abort()
  }, [path, version])
  return loaded.path === path && loaded.version === version ? loaded : { loading: Boolean(path) }
}

function Prompt({ mode, current, latest, finish, width }) {
  const initial = Array.from(mode === 'file' ? current ?? '' : latest?.jobId ?? latest?.requestId ?? '')
  const [field, setField] = useState({ chars: initial, cursor: initial.length })
  const input = useRef(field)
  const [error, setError] = useState(null)
  const [request, setRequest] = useState(Boolean(latest?.requestId && !latest.jobId))

  function edit(chars, cursor) {
    input.current = { chars, cursor }
    setField(input.current)
    setError(null)
  }

  function insert(text) {
    const { chars, cursor } = input.current
    const added = Array.from(text.replace(/[\x00-\x1F\x7F-\x9F]/g, ''))
    if (added.length) edit([...chars.slice(0, cursor), ...added, ...chars.slice(cursor)], cursor + added.length)
  }

  usePaste(text => {
    const id = text.trim()
    if (mode === 'resume' && uuid.test(id)) edit(Array.from(id), id.length)
    else insert(text)
  })
  useInput((keyText, key) => {
    if (key.eventType === 'release' || key.meta || key.escape) return
    if (key.ctrl) {
      if (keyText === 'u') edit([], 0)
      return
    }
    const { chars, cursor } = input.current
    if (key.tab && mode === 'resume') setRequest(value => !value)
    if (key.leftArrow || key.rightArrow) {
      edit(chars, Math.max(0, Math.min(chars.length, cursor + (key.leftArrow ? -1 : 1))))
    } else if (key.home || key.end) {
      edit(chars, key.home ? 0 : chars.length)
    } else if (key.backspace && cursor > 0) {
      edit([...chars.slice(0, cursor - 1), ...chars.slice(cursor)], cursor - 1)
    } else if (key.delete && cursor < chars.length) {
      edit([...chars.slice(0, cursor), ...chars.slice(cursor + 1)], cursor)
    } else if (key.return) {
      const value = chars.join('')
      if (!value.trim()) return setError('Enter a value.')
      if (mode === 'resume') {
        const id = value.trim()
        if (!uuid.test(id)) return setError('Enter a full evaluation UUID.')
        finish(request ? { requestId: id } : { jobId: id })
      } else {
        finish(value.startsWith('~/') ? resolve(homedir(), value.slice(2)) : resolve(value))
      }
    } else if (keyText) {
      insert(keyText)
    }
  })

  const before = field.chars.slice(0, field.cursor).join('')
  const cursor = field.chars[field.cursor] ?? ' '
  const after = field.chars.slice(field.cursor + 1).join('')
  const leftLimit = Math.max(0, width - stringWidth(cursor) - 2)
  const clipped = stringWidth(before) > leftLimit
  const left = clipped ? Array.from(before).slice(-leftLimit).reverse() : []
  if (clipped) {
    let cells = 0
    for (let i = 0; i < left.length; i++) {
      cells += stringWidth(left[i])
      if (cells > leftLimit) {
        left.length = i
        break
      }
    }
  }

  return h(Box, { flexDirection: 'column' },
    line(mode === 'file' ? 'Local source path' : request ? 'Request ID' : 'Job ID', { color: colors.cyan }),
    h(Text, { wrap: 'truncate-end' },
      clipped ? '…' + left.reverse().join('') : before,
      h(Text, { inverse: true }, cursor),
      after || (!field.chars.length ? h(Text, { color: colors.mist },
        mode === 'file' ? 'Path to your kernel source' : 'Paste evaluation UUID') : null),
    ),
    line(error ?? (mode === 'resume' ? 'Tab ID · Enter Connect · Esc' : 'Enter Open · Esc Cancel'),
      { color: error ? colors.amber : colors.mist }),
  )
}

function Output({ width, height, focused, view }) {
  const phase = view?.phase
  const ids = [view?.jobId && 'Job ID: ' + view.jobId, view?.submissionId && 'Submission ID: ' + view.submissionId,
    view?.requestId && 'Request ID: ' + view.requestId].filter(Boolean)
  const progress = [
    phase === 'IN_QUEUE' && view?.ahead != null && 'Jobs ahead: ' + view.ahead,
    view?.tests != null && 'Tests received: ' + view.tests + (view.totalTests != null ? ' / ' + view.totalTests : ''),
    view?.benchmarks != null && 'Benchmarks received: ' + view.benchmarks,
  ].filter(Boolean)
  const result = view?.result ? evaluationLines(view.result).slice(1) : view?.error ? [view.error] : progress
  const details = [...result, ...ids].join('\n')
  return h(Panel, { title: 'EVALUATION', width, height, focused },
    line(phase ? phase + '  ·  ' + view.label : 'No evaluation selected', {
      bold: Boolean(phase), color: phase ? stateColor(phase) : colors.mist,
    }),
    details ? h(Reader, { key: view.jobId ?? view.requestId ?? view.label,
      text: details, width: width - 4, rows: height - 4, focused }) : null,
  )
}

export function Workspace({ width, height, focused, problem, source, save, dialog, setDialog, view, start }) {
  const [area, setArea] = useState('code')
  const [useTemplate, setUseTemplate] = useState(false)
  const [version, reload] = useState(0)
  const [hint, setHint] = useState(null)
  const loaded = useSource(source.path, version)
  const data = problem.data
  const gpus = data?.gpus?.length ? data.gpus : ['H20']
  const gpu = gpus.includes(source.gpu) ? source.gpu : gpus[0]
  const language = source.language ?? (source.path ? inferLanguage(source.path) : undefined)
  const name = languages.find(item => item.value === language)?.label ?? 'Auto'
  const starter = !source.path || useTemplate
  const code = starter && data ? template(data.parameters ?? [], language ?? 'cuda') : loaded.text

  function prepare(mode) {
    if (!data || view?.busy) return
    if (!source.path) return setDialog('file')
    if (loaded.error) return setHint(loaded.error)
    if (loaded.loading) return
    if (!language) return setHint('Press l to choose a language.')
    setHint(null)
    if (mode === 'submit') return setDialog('confirm')
    launch(mode)
  }

  function launch(mode) {
    setDialog(null)
    setArea('output')
    start({ mode, path: source.path, language, gpu })
  }

  useInput((input, key) => {
    if (dialog === 'confirm' && key.return) launch('submit')
    if (dialog) return
    if (input === 'j' && !view?.busy) setDialog('resume')
    if (input === 'o') setArea(value => value === 'code' ? 'output' : 'code')
    if (!data) return
    if (input === 'e') setDialog('file')
    if (input === 't' && source.path) {
      if (useTemplate) reload(value => value + 1)
      setUseTemplate(value => !value)
      setArea('code')
    }
    if (input === 'l') {
      save({ language: languages[(languages.findIndex(item => item.value === source.language) + 1) % languages.length].value })
      setHint(null)
    }
    if (input === 'g') save({ gpu: gpus[(gpus.indexOf(gpu) + 1) % gpus.length] })
    if (input === 'r') prepare('run')
    if (input === 's') prepare('submit')
    if (key.return && area === 'code') setDialog('file')
  }, { isActive: focused })

  const outputHeight = Math.max(7, Math.floor(height * 0.36))
  const codeHeight = Math.max(7, height - outputHeight)
  const codeFocused = focused && area === 'code'
  const outputFocused = focused && area === 'output' && !dialog
  const actionLabel = view?.busy ? 'Evaluation in progress' : 'r Run  s Submit  j Resume'
  return h(Box, { width, height, flexDirection: 'column', flexShrink: 0 },
    h(Panel, { title: 'KERNEL WORKSPACE', width, height: codeHeight, focused: codeFocused || Boolean(dialog) },
      dialog === 'file' || dialog === 'resume' ? h(Prompt, {
        key: dialog, mode: dialog, current: source.path, latest: view, width: width - 4,
        finish: value => {
          if (dialog === 'file') {
            save({ path: value })
            reload(count => count + 1)
            setUseTemplate(false)
            setArea('code')
            setHint(null)
          } else {
            setArea('output')
            start({ ids: value })
          }
          setDialog(null)
        },
      }) : dialog === 'confirm' ? h(Box, { flexDirection: 'column' },
        line('Submit for scoring?', { bold: true, color: colors.amber }),
        line(basename(source.path) + ' · ' + name + ' · ' + gpu),
        line('Uses a contest submission attempt', { color: colors.mist }),
        line('Enter Submit   Esc Cancel', { color: colors.cyan }),
      ) : h(Box, { flexDirection: 'column', flexGrow: 1, overflow: 'hidden' },
        line(data ? 'e File  l ' + name + '  g ' + gpu + (source.path ? '  t Tmpl' : '') : 'j Resume',
          { color: colors.mist }),
        data ? line(actionLabel, { color: view?.busy ? colors.amber : colors.cyan, bold: true }) : null,
        hint ? line(hint, { color: colors.amber }) : null,
        code !== undefined && data ? h(Box, { flexDirection: 'column', marginTop: 1, flexGrow: 1 },
          line(starter ? 'Starter template' : basename(source.path), { bold: true }),
          h(Reader, { key: source.path + ':' + starter + ':' + language, text: code, width: width - 4,
            rows: codeHeight - 7 - Number(Boolean(hint)), kind: 'code', focused: codeFocused && !dialog }),
        ) : h(Notice, { request: data ? loaded : problem, empty: data ? 'Choose a source file' : 'Select a problem' }),
      ),
    ),
    h(Output, { width, height: outputHeight, focused: outputFocused, view }),
  )
}
