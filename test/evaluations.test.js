import assert from 'node:assert/strict'
import test from 'node:test'
import { createApi } from '../src/api.js'
import { enqueue, readEvents, waitForEvaluation } from '../src/evaluations.js'

const requestId = '11111111-1111-4111-8111-111111111111'
const jobId = '22222222-2222-4222-8222-222222222222'
const receipt = { protocol: 2, requestId, jobId, status: 'IN_QUEUE', terminal: false }
const stream = chunks => new Response(new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
    controller.close()
  },
}), { headers: { 'Content-Type': 'text/event-stream' } })

test('recovers a lost Submit response via the original request ID', async () => {
  const calls = []
  const api = createApi(undefined, { fetcher: async (url, options) => {
    calls.push({ path: url.pathname, method: options.method })
    if (options.method === 'POST') {
      assert.equal(JSON.parse(options.body).requestId, requestId)
      assert.equal(options.headers.get('X-Tensara-Protocol'), '2')
      throw new Error('connection interrupted after acceptance')
    }
    return Response.json(receipt)
  } })
  assert.deepEqual(await enqueue(api, 'submit', { code: 'source' }, { requestId }), receipt)
  assert.deepEqual(calls, [
    { path: '/api/submissions/direct-submit', method: 'POST' },
    { path: '/api/evaluations/by-request/' + requestId, method: undefined },
  ])
})

test('reconnects at the last SSE event without counting replayed events twice', async () => {
  const cursors = []
  const api = createApi(undefined, { fetcher: async (url, options) => {
    const after = url.searchParams.get('after')
    cursors.push(after)
    assert.equal(options.headers.get('last-event-id'), after)
    const start = 'id: 1\r\ndata: {"status":"COMPILING"}\r\n\r\n'
    if (after === '0') return stream([start.slice(0, 8), start.slice(8)])
    return stream([start, 'id: 3\ndata: {"status":"ACCEPTED","jobTerminal":true}\n\n'])
  } })
  const result = await waitForEvaluation(api, receipt, { timeoutMs: 2000 })
  assert.equal(result.status, 'ACCEPTED')
  assert.deepEqual(cursors, ['0', '1'])
  assert.deepEqual(result.events.map(event => event.id), [1, 3])
})

test('returns the latest terminal verdict when the stream is already consumed', async () => {
  const api = createApi(undefined, { fetcher: async url =>
    url.pathname.endsWith('/events') ? new Response(null, { status: 204 }) :
      Response.json({ ...receipt, terminal: true, status: 'FAILED' }),
  })
  const result = await waitForEvaluation(api, receipt, { timeoutMs: 1000, after: 6 })
  assert.equal(result.status, 'FAILED')
  assert.equal(result.lastEventId, 6)
})

test('does not follow redirects with the IQuest Cookie header', async () => {
  const api = createApi('next-auth.session-token=fixture', { fetcher: async (_url, options) => {
    assert.equal(options.redirect, 'manual')
    return new Response(null, { status: 302, headers: { Location: 'https://example.invalid/' } })
  } })
  await assert.rejects(api.json('/api/auth/session'), { status: 302 })
  await assert.rejects(api.request('https://example.invalid/'), { code: 'PROTOCOL' })
})

test('parses mixed SSE line endings, queue updates, and multiline data across chunks', async () => {
  const input = stream([
    ': keepalive\r', '\n\n',
    'event: queue\r\ndata: {"status":"IN_QUEUE","ahead":2}\r\n\r',
    '\nid: 5\ndata: {"status":"PTX",\rdata: "content":"kernel"}\n\r',
    'id: 6\rdata: {"status":"SASS","content":"instructions"}\r\r',
    'id: 7\rdata: {"status":"PASSED","jobTerminal":true}\r\r',
  ]).body.getReader()
  const events = []
  for await (const event of readEvents(input)) events.push(event)
  assert.deepEqual(events, [
    { id: null, event: 'queue', data: { status: 'IN_QUEUE', ahead: 2 } },
    { id: 5, event: 'message', data: { status: 'PTX', content: 'kernel' } },
    { id: 6, event: 'message', data: { status: 'SASS', content: 'instructions' } },
    { id: 7, event: 'message', data: { status: 'PASSED', jobTerminal: true } },
  ])
})

test('returns the request ID and job ID when a stream is malformed', async () => {
  const api = createApi(undefined, { fetcher: async () =>
    stream(['id: 1\ndata: {"status":"COMPILING"}\n\nid: 2\ndata: {bad}\n\n']),
  })
  await assert.rejects(waitForEvaluation(api, receipt, { timeoutMs: 1000 }), {
    code: 'PROTOCOL',
    details: { requestId, jobId, lastEventId: 1 },
  })
})

test('returns admission errors without retrying POST', async () => {
  let requests = 0
  const api = createApi(undefined, { fetcher: async () => {
    requests++
    return Response.json({ code: 'ACTIVE_EVALUATION', error: 'Another evaluation is still active.' },
      { status: 429 })
  } })
  await assert.rejects(enqueue(api, 'run', { code: 'source' }, { requestId }), {
    code: 'ACTIVE_EVALUATION', status: 429, details: { requestId, admitted: undefined, protocol: undefined },
  })
  assert.equal(requests, 1)
})

test('leaving a waiting screen aborts the stream without retrying the job', async () => {
  const controller = new AbortController()
  let requests = 0
  const api = createApi(undefined, { fetcher: async (_url, { signal }) => {
    requests++
    assert.equal(signal.aborted, false)
    return new Response(new ReadableStream({
      start: stream => {
        signal.addEventListener('abort', () => stream.error(signal.reason), { once: true })
        controller.abort()
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } })
  } })
  await assert.rejects(waitForEvaluation(api, receipt, {
    timeoutMs: 2000, signal: controller.signal,
  }), { name: 'AbortError' })
  assert.equal(requests, 1)
})
