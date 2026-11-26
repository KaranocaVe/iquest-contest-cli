import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import test from 'node:test'
import { runTui } from '../src/tui/app.js'

function terminal() {
  const stdin = new PassThrough()
  Object.assign(stdin, { isTTY: true, setRawMode(mode) { stdin.isRaw = mode }, ref() {}, unref() {} })
  let frame = ''
  const stdout = new Writable({
    write(chunk, _, done) {
      const text = stripVTControlCharacters(chunk.toString())
      if (text.includes('IQUEST')) frame = text
      done()
    },
  })
  Object.assign(stdout, { isTTY: true, columns: 132, rows: 32 })

  return {
    stdin, stdout,
    send: keys => stdin.write(keys),
    resize(columns) {
      stdout.columns = columns
      stdout.emit('resize')
    },
    async expect(required, absent = []) {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (required.every(text => frame.includes(text)) && absent.every(text => !frame.includes(text))) return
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
  const submitted = []
  let stream
  let waits = 0
  const api = {
    async rpc(procedure, input) {
      if (procedure === 'contests.list') return [contest]
      if (procedure === 'contests.get') return { ...contest, tasks, submitsUsed: submitted.length }
      if (procedure === 'problems.getById') {
        const task = tasks.find(task => task.slug === input.slug)
        return { title: task.title, description: task.title + ' statement', gpus: ['H20', 'H100'] }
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

  tty.send('3')
  await tty.expect(['Toggle output/code'])
  tty.send('e')
  await tty.expect(['Local source path'])
  tty.send('\x1b[200~' + path + '\x1b[201~\r')
  await tty.expect(['solution.cu', 'fixture kernel'])
  tty.send('g')
  await tty.expect(['g H100'])
  tty.send('s')
  await tty.expect(['Submit for scoring?', 'solution.cu'])
  tty.send('\x1b')
  await tty.expect(['r Run  s Submit'], ['Submit for scoring?'])
  assert.equal(submitted.length, 0)

  tty.send('s')
  await tty.expect(['Submit for scoring?'])
  tty.send('\r')
  await tty.expect(['IN_QUEUE', '1/5 submissions'])
  assert.deepEqual(submitted, [{ contestId: 'practice', problemSlug: 'sample-0', code, language: 'cuda', gpuType: 'H100' }])
  stream.enqueue(Buffer.from('event: queue\ndata: {"status":"IN_QUEUE","ahead":2}\n\n'))
  await tty.expect(['Jobs ahead: 2'])

  tty.resize(48)
  await tty.expect(['EVALUATION', 'Jobs ahead: 2'], ['EXPLORER', 'Sample A statement'])
  tty.send('\t')
  await tty.expect(['EXPLORER'], ['KERNEL WORKSPACE', 'EVALUATION'])
  tty.send('\x1b[C')
  await delay(50)
  tty.send('\x1b[B')
  await tty.expect(['› 2  Sample B'])
  tty.send('\r')
  await tty.expect(['/  Sample B'])
  tty.send('2')
  await tty.expect(['Sample B statement'], ['EVALUATION'])
  stream.enqueue(Buffer.from('id: 1\ndata: {"status":"ACCEPTED","jobTerminal":true,"total_tests":3,"passed_tests":3}\n\n'))
  tty.send('3')
  await tty.expect(['ACCEPTED', 'Tests passed: 3 / 3'], ['EXPLORER'])
  assert.equal(waits, 1)
  tty.send('q')
  await tui
  assert.equal(tty.stdin.isRaw, false)
})
