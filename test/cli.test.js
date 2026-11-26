import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const entry = fileURLToPath(new URL('../bin/iquest.js', import.meta.url))

test('generates zsh completion without loading credentials or making a request', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [entry, 'completion', 'zsh'], {
    encoding: 'utf8',
    env: { ...process.env, IQUEST_COOKIE: 'invalid-cookie' },
  })
  assert.equal(status, 0, stderr)
  assert.equal(stderr, '')
  assert.match(stdout, /^#compdef iquest\n/)
  assert.match(stdout, /standings\) _iquest_contests_standings/)
  assert.match(stdout, /--language=\[[^\]]+\]:language:\(cuda triton python cute cute-dsl\)/)
  assert.match(stdout, /3:file:_files/)
  assert.match(stdout, /--no-mouse\[/)
})

test('rejects TUI usage without a terminal before loading credentials', () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [entry, 'tui'], {
    encoding: 'utf8',
    env: { ...process.env, IQUEST_COOKIE: 'invalid-cookie' },
  })
  assert.equal(status, 2)
  assert.equal(stdout, '')
  assert.deepEqual(JSON.parse(stderr).error, {
    code: 'USAGE', message: 'The TUI requires an interactive terminal.',
  })
})

function stubFetch() {
  const expected = JSON.parse(process.env.IQUEST_TEST_REQUEST)
  globalThis.fetch = async (url, options) => {
    const input = options.body ?? url.searchParams.get('input')
    const observed = {
      origin: url.origin,
      method: options.method ?? 'GET',
      path: url.pathname,
      input: input === null ? null : JSON.parse(input).json,
      cookie: options.headers.get('Cookie'),
    }
    const request = {
      origin: 'https://competition.iquestlab.com',
      method: expected.method,
      path: '/api/trpc/' + expected.procedure,
      input: expected.input,
      cookie: 'next-auth.session-token=fixture',
    }
    if (JSON.stringify(observed) !== JSON.stringify(request)) {
      throw new Error('Unexpected request: ' + JSON.stringify(observed))
    }
    if (expected.denied) {
      return Response.json({
        error: { json: { message: 'Forbidden', data: { code: 'FORBIDDEN', httpStatus: 403 } } },
      })
    }
    return Response.json({ result: { data: { json: expected.response } } })
  }
}

function invoke(args, expected, stdin) {
  const preload = 'data:text/javascript;base64,' +
    Buffer.from('(' + stubFetch.toString() + ')()').toString('base64')
  const { status, stdout, stderr } = spawnSync(process.execPath, [
    '--import', preload, entry, '--json', ...args,
  ], {
    encoding: 'utf8',
    input: stdin,
    env: {
      ...process.env, IQUEST_COOKIE: 'next-auth.session-token=fixture',
      IQUEST_TEST_REQUEST: JSON.stringify(expected),
    },
  })
  return { status, stdout, stderr }
}

test('problem submission filter returns the same list shape as unfiltered history', () => {
  const entries = [{ id: 'submission-1', status: 'ACCEPTED' }]
  const { status, stdout, stderr } = invoke(
    ['submissions', 'list', '--contest', 'practice', '--problem', 'selu'],
    {
      method: 'GET', procedure: 'problems.getSubmissions',
      input: { contestId: 'practice', problemSlug: 'selu' },
      response: { submissions: entries },
    },
  )
  assert.equal(status, 0, stderr)
  assert.deepEqual(JSON.parse(stdout), entries)
})

const configuration = {
  id: 'practice', title: 'Practice', opensAt: '2026-11-26T00:00:00.000Z',
  closesAt: '2026-11-27T00:00:00.000Z', submitLimit: 100, tasks: [{ slug: 'selu', basePoints: 1000 }],
}
const decision = {
  submissionId: 'submission-1', expectedRevision: 0, sourceSha256: '0'.repeat(64),
  verdict: 'VALID', reason: 'Reviewed', evidenceRefs: [],
}

for (const [args, method, procedure, input, stdin] of [
  [['status'], 'GET', 'organizer.status', null],
  [['usage', 'practice'], 'GET', 'organizer.gpuUsage', { contestId: 'practice' }],
  [['configurations'], 'GET', 'contests.configurations', null],
  [['invitations', 'practice'], 'GET', 'contests.invitations', { id: 'practice' }],
  [['review', 'submission-1'], 'GET', 'organizer.inspect', { submissionId: 'submission-1' }],
  [['invite', 'practice', 'Alpha,Beta', 'alpha'], 'POST', 'contests.invite', { id: 'practice', names: 'alpha\nbeta' }],
  [['uninvite', 'practice', '123'], 'POST', 'contests.uninvite', { id: 'practice', githubId: '123' }],
  [['save', '-', '--create', '--confirm-start'], 'POST', 'contests.save',
    { ...configuration, create: true, confirmStart: true }, configuration],
  [['delete', 'practice', '--confirm', 'practice'], 'POST', 'contests.delete', { id: 'practice' }],
  [['decide', '-'], 'POST', 'organizer.decide', decision, decision],
]) {
  test('organizer ' + args[0] + ' sends the expected RPC', () => {
    const response = args[0] === 'invite' ? [{ name: 'alpha', status: 'INVITED' }] : { ok: true }
    const result = invoke(['organizer', ...args], { method, procedure, input, response },
      stdin === undefined ? undefined : JSON.stringify(stdin))
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), response)
  })
}

test('reports an organizer permission error even when tRPC responds HTTP 200', () => {
  const { status, stdout, stderr } = invoke(['organizer', 'status'], {
    method: 'GET', procedure: 'organizer.status', input: null, denied: true,
  })
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.deepEqual(JSON.parse(stderr).error, {
    code: 'FORBIDDEN', message: 'Forbidden', status: 403,
  })
})
