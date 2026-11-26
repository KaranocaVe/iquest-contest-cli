import { createElement as h, useMemo, useState } from 'react'
import { Box, render, useApp, useInput, useWindowSize } from 'ink'
import { Context, contextTabs } from './context.js'
import { Mouse, MouseScope, mouseInput } from './mouse.js'
import { useEvaluation } from './runner.js'
import { date, getLayout, useQuery } from './screens.js'
import { Button, colors, line, Navigator, stateColor } from './ui.js'
import { Workspace } from './workspace.js'

const panes = ['nav', 'center', 'work']
const tabs = contextTabs.map(tab => tab.id)

function Header({ width, contest, catalog, task, session }) {
  const account = session.data
  const user = account ? '@' + (account.username ?? account.name ?? account.id) :
    session.loading ? 'Connecting…' : session.error ? 'Session unavailable' : 'Sign in with iquest auth login'
  const quota = catalog?.submitLimit == null ? '' :
    ' · ' + (catalog.submitsUsed ?? '—') + '/' + catalog.submitLimit + ' submissions'
  const schedule = contest?.state === 'UPCOMING' ? 'Opens ' + date(contest.opensAt) :
    contest?.state === 'RUNNING' ? 'Closes ' + date(contest.closesAt) : ''
  const wide = width >= 65

  return h(Box, { flexDirection: 'column', paddingX: 1, height: 2, flexShrink: 0 },
    h(Box, { justifyContent: 'space-between' },
      h(Box, { minWidth: 0, flexShrink: 1 },
        line(' IQUEST ', { color: '#142638', backgroundColor: colors.cyan, bold: true }),
        line('  ' + (contest?.title ?? 'Contest console'), { bold: true }),
        task ? line('  /  ' + task.title, { color: colors.mist }) : null,
      ),
      wide ? h(Box, { marginLeft: 1, maxWidth: Math.floor(width * 0.35), flexShrink: 0 },
        line(user, { color: account ? colors.green : colors.amber })) : null,
    ),
    h(Box, { justifyContent: 'space-between' },
      h(Box, { minWidth: 0, flexShrink: 1 },
        contest ? line(contest.state, { color: stateColor(contest.state), bold: true }) : null,
        line(quota || (!contest ? 'GPU kernel evaluation' : ''), { color: colors.mist }),
        wide && schedule ? line('  ·  ' + schedule + ' UTC+8', { color: colors.mist }) : null,
      ),
      !wide ? line(user, { color: account ? colors.green : colors.amber }) : null,
    ),
  )
}

function Footer({ focus, dialog, width, select, refresh, quit }) {
  const narrow = width < 65
  const compact = width < 81
  const actions = dialog ? 'Esc Cancel' : {
    nav: narrow ? '←→ Lists  ↑↓ Move  ↵ Open' : '←→ Switch lists   ↑↓ Move   Enter Open',
    center: narrow ? '←→ Tabs  ↑↓ Scroll' : '←→ Switch tabs   ↑↓ Scroll   PgUp/PgDn Jump',
    work: narrow ? 'o Output/Code  ↑↓ Scroll' : 'o Toggle output/code   ↑↓ Scroll   PgUp/PgDn Jump',
  }[focus]
  return h(Box, { flexDirection: 'column', paddingX: 1, height: 2, flexShrink: 0 },
    line(actions, { color: colors.mist }),
    dialog ? line(dialog === 'confirm' ? 'Ctrl+C Quit' : 'Ctrl+U Clear   Ctrl+C Quit', { color: colors.cyan }) :
      h(Box, { gap: 1 },
        line(compact ? 'Tab' : 'Tab / Shift+Tab Focus', { color: colors.mist }),
        ...panes.map((pane, index) => h(Button, { key: pane,
          label: (index + 1) + ' ' + (compact ? ['Nav', 'Read', 'Work'] : ['Explorer', 'Contest', 'Workspace'])[index],
          onClick: () => select(pane), active: pane === focus,
        })),
        h(Button, { label: compact ? 'R' : 'R Refresh', onClick: refresh }),
        h(Button, { label: compact ? 'q' : 'q Quit', onClick: quit }),
      ),
  )
}

function App({ api, track }) {
  const { exit } = useApp()
  const { columns, rows } = useWindowSize()
  const layout = getLayout(columns)
  const tooShort = rows < 18 || columns < 32
  const height = Math.max(14, rows - 4)
  const [focus, setFocus] = useState('nav')
  const [tab, setTab] = useState('problem')
  const [contestId, setContestId] = useState(null)
  const [slug, setSlug] = useState(null)
  const [refresh, setRefresh] = useState(0)
  const [submissionRefresh, updateSubmissions] = useState(0)
  const [sources, setSources] = useState({})
  const [dialog, setDialog] = useState(null)
  const session = useQuery(api, 'session', undefined, refresh)
  const contests = useQuery(api, 'contests.list', undefined, refresh)
  const sorted = useMemo(() => [...(contests.data ?? [])].sort((a, b) =>
    Number(b.state === 'RUNNING') - Number(a.state === 'RUNNING')), [contests.data])
  const contest = sorted.find(item => item.id === contestId) ?? sorted[0]
  const catalog = useQuery(api, contest && 'contests.get', { id: contest?.id }, refresh + submissionRefresh)
  const tasks = catalog.data?.tasks ?? []
  const task = tasks.find(item => item.slug === slug) ?? tasks[0]
  const problem = useQuery(api, task && 'problems.getById', { contestId: contest?.id, slug: task?.slug }, refresh)
  const sourceKey = JSON.stringify([contest?.id, task?.slug])
  const activeDialog = dialog?.key === sourceKey ? dialog.mode : null
  const textEntry = activeDialog === 'file' || activeDialog === 'resume'
  const evaluation = useEvaluation(api, track)
  const visible = {
    nav: !tooShort && (layout.mode !== 'single' || focus === 'nav'),
    center: !tooShort && (layout.mode === 'wide' || focus === 'center' || (layout.mode === 'dual' && focus === 'nav')),
    work: !tooShort && (layout.mode === 'wide' || focus === 'work'),
  }

  const reload = () => setRefresh(value => value + 1)

  useInput((input, key) => {
    if (key.eventType === 'release') return
    if ((key.ctrl && input === 'c') || (!textEntry && input === 'q')) return exit()
    if (activeDialog) {
      if (key.escape) setDialog(null)
      return
    }
    if (key.tab) {
      setFocus(previous => panes[(panes.indexOf(previous) + (key.shift ? 2 : 1)) % panes.length])
    } else if (/^[123]$/.test(input) && !key.ctrl && !key.meta) {
      setFocus(panes[Number(input) - 1])
    } else if (input === 'R') {
      reload()
    } else if (input === '[' || input === ']' || (focus === 'center' && !key.shift && (key.leftArrow || key.rightArrow))) {
      const step = input === '[' || key.leftArrow ? -1 : 1
      setTab(previous => tabs[(tabs.indexOf(previous) + step + tabs.length) % tabs.length])
    }
  })

  return h(Box, { width: columns, height: rows, flexDirection: 'column', overflow: 'hidden' },
    tooShort ? line('Resize terminal to at least 32 × 18  ·  q Quit', { color: colors.amber }) :
      h(Header, { width: columns, contest, catalog: catalog.data, task, session }),
    h(Box, { height, gap: 1, flexShrink: 0, display: tooShort ? 'none' : 'flex' },
      h(MouseScope.Provider, { value: { enabled: visible.nav && !activeDialog, focus: () => setFocus('nav') } },
        h(Box, { display: visible.nav ? 'flex' : 'none' },
          h(Navigator, {
            width: layout.nav, height, focused: visible.nav && focus === 'nav', contests: { ...contests, data: sorted },
            contest, catalog, task, onFocus: () => setFocus('nav'),
            onOpenTask: () => { if (layout.mode === 'single') setFocus('center') },
            selectContest: id => {
              if (id !== contest?.id) {
                setContestId(id)
                setSlug(null)
                setTab('problem')
              }
            },
            selectTask: slug => { setSlug(slug); setTab('problem') },
          }))),
      h(MouseScope.Provider, { value: { enabled: visible.center && !activeDialog, focus: () => setFocus('center') } },
        h(Box, { display: visible.center ? 'flex' : 'none' },
          h(Context, {
            api, width: layout.center, height, focused: visible.center && focus === 'center', tab,
            contest, task, problem, account: session.data, refresh: refresh + submissionRefresh,
            onFocus: () => setFocus('center'), selectTab: setTab,
          }))),
      h(MouseScope.Provider, { value: { enabled: visible.work } },
        h(Box, { display: visible.work ? 'flex' : 'none' },
          h(Workspace, {
            key: sourceKey, width: layout.work, height, focused: visible.work && focus === 'work',
            onFocus: () => setFocus('work'), problem,
            source: sources[sourceKey] ?? {},
            save: settings => setSources(current => ({
              ...current, [sourceKey]: { ...current[sourceKey], ...settings },
            })),
            dialog: activeDialog, setDialog: mode => setDialog(mode ? { mode, key: sourceKey } : null),
            view: evaluation.view,
            start: options => evaluation.start({ contestId: contest?.id, slug: task?.slug, ...options },
              options.mode === 'submit' ? () => updateSubmissions(value => value + 1) : undefined),
          }))),
    ),
    tooShort ? null : h(Footer, {
      focus, dialog: activeDialog, width: columns, select: setFocus, refresh: reload, quit: () => exit(),
    }),
  )
}

export async function runTui(api, { stdin = process.stdin, stdout = process.stdout, mouse = true } = {}) {
  let latest
  const track = job => { latest = job }
  const pointer = mouse ? mouseInput(stdin, stdout) : null
  try {
    const instance = render(h(Mouse.Provider, { value: pointer }, h(App, { api, track })), {
      stdin: pointer?.input ?? stdin, stdout, interactive: true, alternateScreen: true, exitOnCtrlC: false,
    })
    await instance.waitUntilExit()
  } finally {
    pointer?.close()
  }
  if (latest && !latest.terminal) {
    const target = latest.jobId ?? latest.requestId + ' --request-id'
    stdout.write('Resume with: iquest evaluations wait ' + target + '\n')
  }
}
