import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { createElement as h, useState } from 'react'
import { Box, Text, useInput, useWindowSize } from 'ink'
import TextInput from 'ink-text-input'
import wrapAnsi from 'wrap-ansi'
import { inferLanguage } from '../source.js'

const languages = [
  { value: undefined, label: 'Auto by extension' },
  { value: 'cuda', label: 'CUDA C++' },
  { value: 'python', label: 'Triton' },
  { value: 'cute', label: 'CuTe DSL' },
]
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const limit = (index, end) => Math.min(Math.max(0, index), Math.max(0, end))

function safe(value) {
  return String(value ?? '')
    .replaceAll('\r\n', '\n').replaceAll('\t', '  ')
    .replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, '')
}

export function line(value, props = {}) {
  return h(Text, { wrap: 'truncate-end', ...props }, safe(value))
}

export function Frame({ title, subtitle, controls, children }) {
  return h(Box, { flexDirection: 'column', paddingX: 1 },
    h(Box, { marginBottom: 1 },
      line('IQuest', { color: 'cyan', bold: true }),
      line(' / ' + title, { bold: true }),
    ),
    subtitle ? line(subtitle, { color: 'yellow' }) : null,
    children,
    h(Box, { marginTop: 1 }, line(controls, { dimColor: true })),
  )
}

function usePageMovement(size, pageSize, initial = 0, remember) {
  const [index, setIndex] = useState(initial)
  const selected = limit(index, size - 1)
  function move(key) {
    let delta
    if (key.upArrow) delta = -1
    if (key.downArrow) delta = 1
    if (key.pageUp) delta = -pageSize
    if (key.pageDown) delta = pageSize
    if (delta !== undefined) {
      const next = limit(selected + delta, size - 1)
      setIndex(next)
      remember?.(next)
    }
  }
  return { selected, move }
}

export function Menu({ screen, activate, initial, remember }) {
  const { rows } = useWindowSize()
  const lines = screen.lines ?? []
  const items = screen.items ?? []
  const shown = Math.max(1, rows - 6 - lines.length)
  const { selected, move } = usePageMovement(items.length, shown, initial, remember)
  const start = Math.min(Math.max(0, selected - Math.floor(shown / 2)), Math.max(0, items.length - shown))
  useInput((_, key) => {
    move(key)
    if (key.return && items[selected]) activate(items[selected].route)
  })
  return h(Frame, { title: screen.title, controls: '↑↓ Move   Enter Open   r Refresh   Esc Back   q Quit' },
    ...lines.map((value, index) => line(value, { key: index, dimColor: true })),
    h(Box, { flexDirection: 'column', marginTop: lines.length ? 1 : 0 },
      ...items.slice(start, start + shown).map((item, offset) => {
        const active = start + offset === selected
        return h(Box, { key: start + offset },
          line((active ? '› ' : '  ') + item.label, { color: active ? 'cyan' : undefined, bold: active }),
          item.detail ? line('  ' + item.detail, { dimColor: true }) : null,
        )
      }),
    ),
    items.length > shown ? line((selected + 1) + ' / ' + items.length, { dimColor: true }) : null,
  )
}

export function Document({ title, document, lines = [], controls = '↑↓ / PgUp PgDn Scroll   Esc Back   q Quit',
  subtitle }) {
  const { columns, rows } = useWindowSize()
  const body = wrapAnsi(safe(document).replace(/^\n+|\n+$/g, ''),
    Math.max(12, columns - 2), { hard: true, trim: false, wordWrap: true }).split('\n')
  const shown = Math.max(1, rows - 6 - lines.length - Number(Boolean(subtitle)))
  const lastOffset = Math.max(0, body.length - shown)
  const { selected, move } = usePageMovement(lastOffset + 1, shown)
  useInput((_, key) => move(key))
  return h(Frame, { title, controls, subtitle },
    ...lines.map((value, index) => line(value, { key: 'meta-' + index, dimColor: true })),
    ...body.slice(selected, selected + shown).map((value, index) => line(value || ' ', { key: index })),
    body.length > shown ? line('Lines ' + (selected + 1) + '–' + (selected + shown) + ' / ' + body.length,
      { dimColor: true }) : null,
  )
}

export function SourceForm({ route, prior, next }) {
  const gpus = route.problem.gpus?.length ? route.problem.gpus : ['H20']
  const [path, setPath] = useState(prior?.path ?? '')
  const [languageIndex, setLanguageIndex] = useState(Math.max(0,
    languages.findIndex(language => language.value === prior?.language)))
  const [gpuIndex, setGpuIndex] = useState(Math.max(0, gpus.indexOf(prior?.gpu)))
  const [focus, setFocus] = useState(0)
  const [error, setError] = useState('')
  const field = (index, label) => line((focus === index ? '› ' : '  ') + label,
    { bold: focus === index, color: focus === index ? 'cyan' : undefined })
  useInput((_, key) => {
    if (key.tab) setFocus(value => (value + (key.shift ? 2 : 1)) % 3)
    const delta = key.upArrow ? -1 : key.downArrow ? 1 : 0
    if (delta && focus === 1) setLanguageIndex(value => limit(value + delta, languages.length - 1))
    if (delta && focus === 2) setGpuIndex(value => limit(value + delta, gpus.length - 1))
    if (!key.return) return
    if (!path.trim()) return setError('Enter the path to your kernel source.')
    const file = path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(path)
    const language = languages[languageIndex].value ?? inferLanguage(file)
    if (!language) return setError('Use Tab to select a language for this file.')
    next({ path: file, language, gpu: gpus[gpuIndex] })
  })
  const title = route.mode === 'run' ? 'Run sample tests' : 'Submit for evaluation'
  return h(Frame, { title, subtitle: error, controls: 'Tab Change field   ↑↓ Change choice   Enter Continue   Esc Back' },
    line(route.contestId + ' / ' + route.slug, { dimColor: true }),
    h(Box, { flexDirection: 'column', marginTop: 1 },
      field(0, 'Source file'),
      h(Box, { marginLeft: 2 },
        h(TextInput, { value: path, onChange: value => setPath(value.replace(/[\r\n]+$/g, '')),
          focus: focus === 0, showCursor: focus === 0,
          placeholder: 'Path to solution.cu or solution.py' })),
      field(1, 'Language  ' + languages[languageIndex].label),
      field(2, 'GPU       ' + gpus[gpuIndex]),
    ),
  )
}

export function ResumeForm({ next }) {
  const [value, setValue] = useState('')
  const [byRequest, setByRequest] = useState(false)
  const [error, setError] = useState('')
  useInput((_, key) => {
    if (key.tab) setByRequest(value => !value)
    if (!key.return) return
    const id = value.trim()
    if (!idPattern.test(id)) return setError('Enter a full evaluation UUID.')
    next(byRequest ? { requestId: id } : { jobId: id })
  })
  return h(Frame, { title: 'Resume an evaluation', subtitle: error,
    controls: 'Tab Switch ID type   Enter Resume   Esc Back' },
  line(byRequest ? 'Request ID' : 'Job ID', { bold: true }),
  h(TextInput, { value, onChange: setValue, placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' }))
}
