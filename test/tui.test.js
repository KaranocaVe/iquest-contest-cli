import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import test from 'node:test'
import stringWidth from 'string-width'
import { runTui } from '../src/tui/app.js'

function terminal() {
  const stdin = new PassThrough()
  Object.assign(stdin, { isTTY: true, setRawMode(mode) { stdin.isRaw = mode }, ref() {}, unref() {} })
  let frame = ''
  let protocol = ''
  const stdout = new Writable({
    write(chunk, _, done) {
      const data = chunk.toString()
      protocol += data.match(/\x1b\[\?100[06][hl]/g)?.join('') ?? ''
      const text = stripVTControlCharacters(data)
      if (text.includes('IQUEST')) frame = text
      done()
    },
  })
  Object.assign(stdout, { isTTY: true, columns: 132, rows: 32 })

  function position(label) {
    const lines = frame.split('\n')
    const row = lines.findIndex(line => line.includes(label))
    assert.notEqual(row, -1, label + ' is missing from the frame')
    return [stringWidth(lines[row].split(label)[0]) + 1, row + 1]
  }

  function clickAt(x, y) {
    stdin.write('\x1b[<0;' + x + ';' + y + 'M\x1b[<0;' + x + ';' + y + 'm')
  }

  return {
    stdin, stdout, position, clickAt, get protocol() { return protocol },
    click: label => clickAt(...position(label)),
    async scroll(label, direction) {
      const [x, y] = position(label)
      stdin.write('\x1b[<' + (direction > 0 ? 65 : 64) + ';')
      await delay(25)
      stdin.write(x + ';' + y + 'M')
    },
    send: keys => stdin.write(keys),
    resize(columns) {
      stdout.columns = columns
      stdout.emit('resize')
    },
    async expect(required, absent = []) {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (required.every(text => frame.includes(text)) && absent.every(text => !frame.includes(text))) return frame
        await delay(25)
      }
      assert.fail('Expected ' + JSON.stringify({ required, absent }) + ' in frame:\n' + frame)
    },
  }
}

test('TUI confirms a scored submission once and keeps its evaluation during navigation and resize', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'iquest-tui-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'solution.cu')
  const code = '// fixture kernel\n'
  await writeFile(path, code)
  const contest = { id: 'practice', title: 'Practice', state: 'RUNNING', submitLimit: 5 }
  const tasks = ['Sample A', 'Sample B'].map((title, index) => ({
    label: String(index + 1), title, slug: 'sample-' + index,
  }))
  const jobId = '00000000-0000-4000-8000-000000000001'
  const submissionId = '00000000-0000-4000-8000-000000000002'
  const history = [
    { id: submissionId, status: 'ACCEPTED', language: 'cuda', contestScoreUnits: 9807968, createdAt: '2026-11-26T04:00:00Z' },
    { id: 'zero', status: 'ACCEPTED', contestScoreUnits: 0, createdAt: '2026-11-26T03:00:00Z' },
    { id: 'failed', status: 'COMPILE_ERROR', contestScoreUnits: null },
    { id: 'old', status: 'ACCEPTED', moderationStatus: 'INVALIDATED', contestScoreUnits: 9780711,
      createdAt: '2026-11-26T05:00:00Z' },
  ]
  const submitted = []
  let detailRequests = 0
  let stream
  let waits = 0
  const api = {
    async rpc(procedure, input) {
      if (procedure === 'contests.list') return [contest]
      if (procedure === 'contests.get') return { ...contest, tasks, submitsUsed: submitted.length }
      if (procedure === 'problems.getById') {
        const task = tasks.find(task => task.slug === input.slug)
        const extra = input.slug === 'sample-0' ? '\n\n' + Array.from({ length: 28 }, (_, i) => '## Section ' + i).join('\n\n') : ''
        return { title: task.title, description: task.title + ' statement' + extra, gpus: ['H20', 'H100'] }
      }
      if (procedure === 'submissions.getProblemLeaderboard') return [{ username: 'example-runner', rank: 1 }]
      if (procedure === 'problems.getSubmissions') return { submissions: history }
      if (procedure === 'submissions.getAllUserSubmissions') return [
        ...history.map(item => ({ ...item, problem: { title: 'Sample B', slug: 'sample-b' } })),
        { id: 'other', status: 'ACCEPTED', contestScoreUnits: 10240000, createdAt: '2026-11-26T02:00:00Z',
          problem: { title: 'Earlier heat', slug: 'sample-b', contestId: 'older-contest' } },
      ]
      if (procedure === 'submissions.getSubmissionById') {
        detailRequests++
        return { status: 'ACCEPTED', code: '// Previous submission' }
      }
      throw new Error('Unexpected RPC ' + procedure)
    },
    async json(path, options) {
      if (path === '/api/auth/session') return { user: { username: 'fixture' } }
      assert.equal(path, '/api/submissions/direct-submit')
      assert.equal(options.method, 'POST')
      const { requestId, ...payload } = JSON.parse(options.body)
      submitted.push(payload)
      return { protocol: 2, requestId, jobId, submissionId, status: 'IN_QUEUE', terminal: false }
    },
    async request(path, { signal }) {
      assert.equal(path, '/api/evaluations/' + jobId + '/events?after=0')
      waits++
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } })
    },
  }
  const tty = terminal()
  const tui = runTui(api, tty)
  t.after(async () => {
    tty.send('\x03')
    await tui
  })
  await tty.expect(['EXPLORER', 'CONTEST', 'KERNEL WORKSPACE', 'EVALUATION', 'Sample A statement', '@fixture'])

  assert.match(tty.protocol, /\x1b\[\?1000h\x1b\[\?1006h/)
  await tty.scroll('Sample A statement', 1)
  await tty.expect(['Section 9'], ['Sample A statement'])
  tty.click('Rankings')
  await tty.expect(['GPU time', 'example-runner'])
  tty.click('History')
  const historyFrame = await tty.expect(['This problem', 'Score', '980.80 pts', '0.00 pts', '978.07 pts'])
  assert.match(historyFrame, /ACCEPTED[^│\n]*980\.80 pts/)
  assert.match(historyFrame, /COMPILE_ERROR[^│\n]*— +│/)
  assert.match(historyFrame, /INVALIDATED[^│\n]*978\.07 pts/)
  tty.click('t Trend')
  const chartFrame = await tty.expect(['t List', '◆', '980.80 pts · 2026-11-26 12:00', '2/2'], ['978.07 pts'])
  assert.match(chartFrame, /[⠁-⣿]/)
  const lastPoint = tty.position('◆')
  tty.send('\x1b[A')
  await tty.expect(['0.00 pts · 2026-11-26 11:00', '1/2'])
  tty.clickAt(...lastPoint)
  await tty.expect(['980.80 pts · 2026-11-26 12:00'])
  tty.click('a All submissions')
  await tty.expect(['All submissions', 'Sample B', '◆', '980.80 pts ·', ',/. Series'])
  tty.send('.')
  await tty.expect(['Earlier heat', 'older-contest', '1024.00 pts ·'])
  tty.click('‹')
  await tty.expect(['980.80 pts ·'], ['Earlier heat'])
  tty.resize(32)
  await tty.expect(['t List', '980.80 pts · 11-26 12:00', '◆'], ['EXPLORER'])
  tty.send('t')
  await tty.expect(['t Trend'])
  tty.resize(132)
  await tty.expect(['All submissions', 'a This problem', 'Sample B · cuda', '980.80 pts'])
  tty.resize(32)
  const narrowFrame = await tty.expect(['980.80 pts', '0.00 pts', '978.07 pts'], ['EXPLORER'])
  assert.match(narrowFrame, /COMPILE_ERROR[^│\n]*— +│/)
  assert.equal(detailRequests, 0)
  tty.resize(132)
  await tty.expect(['EXPLORER', '980.80 pts'])
  tty.click('a This problem')
  await tty.expect(['This problem', 'a All submissions', '980.80 pts'])
  tty.click('ACCEPTED')
  await tty.expect(['v Source', 'Esc Back'])
  tty.click('v Source')
  await tty.expect(['Previous submission'])
  tty.click('Esc Back')
  await tty.expect(['This problem', 'ACCEPTED'])

  tty.click('e File')
  await tty.expect(['Local source path', 'Ctrl+U Clear'])
  tty.send('\x1b[200~' + path + '\x1b[201~')
  await tty.expect(['solution.cu'])
  tty.click('Enter Open')
  await tty.expect(['solution.cu', 'fixture kernel'])
  tty.click('g H20')
  await tty.expect(['g H100'])
  tty.click('s Submit')
  await tty.expect(['Submit for scoring?', 'solution.cu'])
  tty.click('Esc Cancel')
  await tty.expect(['r Run  s Submit'], ['Submit for scoring?'])
  assert.equal(submitted.length, 0)

  tty.send('s')
  await tty.expect(['Submit for scoring?'])
  tty.click('2  Sample B')
  await tty.expect(['/  Sample A', 'Submit for scoring?'])
  tty.click('Enter Submit')
  await tty.expect(['IN_QUEUE', '1/5 submissions'])
  assert.deepEqual(submitted, [{ contestId: 'practice', problemSlug: 'sample-0', code, language: 'cuda', gpuType: 'H100' }])
  stream.enqueue(Buffer.from('event: queue\ndata: {"status":"IN_QUEUE","ahead":2}\n\n'))
  await tty.expect(['Jobs ahead: 2'])

  tty.resize(48)
  await tty.expect(['EVALUATION', 'Jobs ahead: 2'], ['EXPLORER', 'Sample A statement'])
  tty.click('1 Nav')
  await tty.expect(['EXPLORER'], ['KERNEL WORKSPACE', 'EVALUATION'])
  tty.click('2  Sample B')
  await tty.expect(['/  Sample B', 'Sample B statement'], ['EVALUATION'])
  stream.enqueue(Buffer.from('id: 1\ndata: {"status":"ACCEPTED","jobTerminal":true,"total_tests":3,"passed_tests":3}\n\n'))
  tty.send('3')
  await tty.expect(['ACCEPTED', 'Tests passed: 3 / 3'], ['EXPLORER'])
  assert.equal(waits, 1)
  tty.send('q')
  await tui
  assert.equal(tty.stdin.isRaw, false)
  assert.match(tty.protocol, /\x1b\[\?1006l\x1b\[\?1000l/)
})

test('TUI shows and jumps to the signed-in user on both leaderboards', async t => {
  const account = { id: 'viewer-id', username: 'fixture' }
  const contest = { id: 'practice', title: 'Practice', state: 'RUNNING' }
  const tasks = [
    { label: '1', title: 'Sample A', slug: 'sample-a' },
    { label: '2', title: 'Sample B', slug: 'sample-b' },
  ]
  const competitors = Array.from({ length: 34 }, (_, index) => ({
    username: 'runner-' + (index + 1),
    userId: 'runner-id-' + index,
  }))
  const rankings = [
    ...competitors.slice(0, 33).map((item, index) => ({ ...item, contestScoreUnits: 5000000 - index * 50000 })),
    { username: 'ranked-me', userId: account.id, contestScoreUnits: 1234500 },
  ]
  const standings = [
    ...competitors.slice(0, 33).map((item, index) => ({
      ...item, rank: index + 1, totalScoreUnits: 30000000 - index * 500000,
    })),
    { username: account.username, rank: 33, totalScoreUnits: 14000000 },
  ]
  const api = {
    async json() { return { user: account } },
    async rpc(procedure, input) {
      if (procedure === 'contests.list') return [contest]
      if (procedure === 'contests.get') return { ...contest, tasks }
      if (procedure === 'problems.getById') return { title: input.slug, description: 'Problem statement' }
      if (procedure === 'submissions.getProblemLeaderboard') {
        return input.slug === 'sample-a' ? rankings : [{ username: account.username, userId: 'other-id' }]
      }
      if (procedure === 'contests.standings') return { rows: standings }
      throw new Error('Unexpected RPC ' + procedure)
    },
  }
  const tty = terminal()
  const tui = runTui(api, tty)
  t.after(async () => { tty.send('\x03'); await tui })
  await tty.expect(['Problem statement', '@fixture'])

  tty.click('Rankings')
  await tty.expect(['m My rank #34', 'runner-1'], ['You ranked-me'])
  tty.send('m')
  await tty.expect(['m My rank #34', 'You ranked-me'])
  tty.send('\x1b[H')
  await tty.expect(['m My rank #34', 'runner-1'], ['You ranked-me'])
  tty.click('m My rank #34')
  await tty.expect(['You ranked-me'])
  tty.click('t Chart')
  const chartFrame = await tty.expect(['Score by rank', '#34 You ranked-me', '123.45 pts', '◆', 't Table'])
  assert.match(chartFrame, /[⠁-⣿]/)
  const ownPosition = tty.position('◆')
  tty.send('\x1b[H')
  await tty.expect(['#1 runner-1', '500.00 pts', '●'])
  tty.clickAt(...ownPosition)
  await tty.expect(['#34 You ranked-me', '123.45 pts'])
  tty.click('t Table')
  await tty.expect(['You ranked-me', 't Chart'], ['Score by rank'])

  tty.click('Standings')
  await tty.expect(['Total score', 'm My rank #33'], ['You fixture'])
  tty.click('m My rank #33')
  await tty.expect(['33   You fixture'])
  tty.send('t')
  await tty.expect(['Total score by rank', '#33 You fixture', '1400.00 pts'])
  tty.send('\x1b[H')
  await tty.expect(['#1 runner-1', '●'])
  tty.click('m My rank #33')
  await tty.expect(['#33 You fixture'])
  tty.resize(32)
  await tty.expect(['#33 You fixture', '1400.00 pts', 'm My rank #33', 't Table'], ['EXPLORER'])
  tty.send('\x1b')
  await tty.expect(['33   You fixture', 't Chart'], ['Total score by rank'])

  tty.resize(132)
  await tty.expect(['EXPLORER', '2  Sample B'])
  tty.click('2  Sample B')
  await tty.expect(['/  Sample B', 'Problem statement'])
  tty.click('Rankings')
  await tty.expect(['My rank —', 'fixture', 't Chart'], ['You fixture', 'm My rank #'])
  tty.send('t')
  await tty.expect(['t Chart'], ['Score by rank'])
  tty.send('q')
  await tui
})
