import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { ApiError } from './api.js'

const routes = { run: '/api/submissions/sample', submit: '/api/submissions/direct-submit' }
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function uuid(value) {
  if (!uuidPattern.test(value)) throw new ApiError('Expected a UUID.', { code: 'USAGE' })
  return value
}

function validateReceipt(receipt, ids) {
  if (receipt?.protocol !== 2 || !uuidPattern.test(receipt.requestId) ||
      !uuidPattern.test(receipt.jobId) || typeof receipt.terminal !== 'boolean' ||
      (ids.requestId && receipt.requestId !== ids.requestId) ||
      (ids.jobId && receipt.jobId !== ids.jobId)) {
    throw new ApiError('IQuest returned an invalid evaluation receipt.', { code: 'PROTOCOL' })
  }
  return receipt
}

export async function lookupEvaluation(api, { requestId, jobId }, signal) {
  const path = requestId
    ? '/api/evaluations/by-request/' + uuid(requestId)
    : '/api/evaluations/' + uuid(jobId)
  return validateReceipt(await api.json(path, { signal }), { requestId, jobId })
}

export async function enqueue(api, mode, source, { requestId = randomUUID(), onRequest, signal } = {}) {
  uuid(requestId)
  onRequest?.(requestId)
  const body = JSON.stringify({ ...source, requestId })
  const timeout = AbortSignal.timeout(60_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  for (;;) {
    signal?.throwIfAborted()
    try {
      const response = await api.json(routes[mode], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tensara-Protocol': '2' },
        body,
        signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
      })
      return validateReceipt(response, { requestId })
    } catch (error) {
      signal?.throwIfAborted()
      const ignored = error.status === 503 && error.details?.protocol === 2 &&
        error.details?.admitted === false && ['DRAINING', 'REPLICA_BUSY'].includes(error.code)
      const uncertain = error.code === 'NETWORK' || error.code === 'PROTOCOL' ||
        error.status === 408 || (error.status >= 500 && error.details?.admitted !== false)
      if (!ignored && !uncertain) {
        throw new ApiError(error.message, {
          ...error.details, code: error.code, status: error.status, requestId, cause: error,
        })
      }

      if (uncertain && !deadline.aborted) {
        try {
          return await lookupEvaluation(api, { requestId }, AbortSignal.any([
            deadline, AbortSignal.timeout(10_000),
          ]))
        } catch (lookupError) {
          if ([401, 403, 410].includes(lookupError.status)) break
        }
      }
      if (deadline.aborted) break
      await delay(2000, undefined, { signal: deadline }).catch(() => undefined)
      if (deadline.aborted) break
    }
  }
  signal?.throwIfAborted()
  throw new ApiError('Evaluation admission could not be confirmed. Resume using the same request ID.', {
    code: 'ADMISSION_UNKNOWN', requestId,
  })
}

function parseFrame(fields) {
  let id = null
  let event = 'message'
  const lines = []
  for (const line of fields) {
    const separator = line.indexOf(':')
    if (separator < 1) continue
    const field = line.slice(0, separator)
    const value = line.slice(separator + 1).replace(/^ /, '')
    if (field === 'id') {
      id = Number(value)
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(id)) {
        throw new ApiError('Invalid evaluation event ID.', { code: 'PROTOCOL' })
      }
    }
    if (field === 'event') event = value
    if (field === 'data') lines.push(value)
  }
  if (!lines.length) return null
  let data
  try {
    data = JSON.parse(lines.join('\n'))
  } catch (cause) {
    throw new ApiError('Invalid evaluation event JSON.', { code: 'PROTOCOL', cause })
  }
  if (typeof data?.status !== 'string' ||
      (id === null && (event !== 'queue' || data.status !== 'IN_QUEUE' || data.jobTerminal))) {
    throw new ApiError('Invalid evaluation event.', { code: 'PROTOCOL' })
  }
  return { id, event, data }
}

export async function* readEvents(reader, touch = () => {}) {
  const decoder = new TextDecoder()
  const newline = /\r\n|[\r\n]/g
  const limit = 8_454_144
  const fields = []
  let buffer = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (!done) touch()
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
    newline.lastIndex = 0
    let offset = 0
    for (const match of buffer.matchAll(newline)) {
      const end = match.index + match[0].length
      // A CR at the end of a chunk may be the first half of CRLF.
      if (!done && end === buffer.length && match[0] === '\r') break
      const line = buffer.slice(offset, match.index)
      offset = end
      if (line) {
        size += line.length
        if (size > limit) throw new ApiError('Evaluation event is too large.', { code: 'PROTOCOL' })
        fields.push(line)
      } else {
        const frame = parseFrame(fields)
        fields.length = 0
        size = 0
        if (frame) yield frame
      }
    }
    buffer = buffer.slice(offset)
    if (size + buffer.length > limit) throw new ApiError('Evaluation event is too large.', { code: 'PROTOCOL' })
    if (done) return
  }
}

export async function waitForEvaluation(api, receipt, { timeoutMs, onEvent, after = 0, signal }) {
  const { jobId, requestId } = receipt
  const timeout = AbortSignal.timeout(timeoutMs)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const path = '/api/evaluations/' + uuid(jobId) + '/events?after='
  const events = []
  let cursor = after
  let attempt = 0
  let lastStatus = receipt.status
  function result(event) {
    return { ...receipt, terminal: true, status: event?.data.status ?? lastStatus,
      lastEventId: cursor, result: event?.data ?? null, events }
  }

  while (!deadline.aborted) {
    const idle = new AbortController()
    let timer
    let reader
    const touch = () => {
      clearTimeout(timer)
      timer = setTimeout(() => idle.abort(), 35_000)
    }
    try {
      touch()
      const response = await api.request(path + cursor, {
        headers: { Accept: 'text/event-stream', 'Last-Event-ID': String(cursor) },
        signal: AbortSignal.any([deadline, idle.signal]),
      })
      if (response.status === 204) {
        const snapshot = await lookupEvaluation(api, { jobId }, deadline)
        lastStatus = snapshot.status
        if (snapshot.terminal) return result()
      } else if ([400, 401, 403, 404, 410].includes(response.status)) {
        throw new ApiError('Evaluation events are unavailable (HTTP ' + response.status + ').', {
          status: response.status,
          code: response.status === 401 ? 'UNAUTHORIZED' :
            response.status === 410 ? 'EVALUATION_EXPIRED' : 'STREAM_UNAVAILABLE',
          requestId,
          jobId,
          lastEventId: cursor,
        })
      } else if (response.ok && response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
        reader = response.body.getReader()
        for await (const event of readEvents(reader, touch)) {
          if (event.id !== null && event.id <= cursor) continue
          if (event.id !== null) {
            cursor = event.id
            attempt = 0
            lastStatus = event.data.status
            events.push(event)
          }
          onEvent?.(event)
          if (event.data.jobTerminal) return result(event)
        }
      }
    } catch (error) {
      if ([400, 401, 403, 404, 410].includes(error.status) || error.code === 'PROTOCOL') {
        throw new ApiError(error.message, {
          ...error.details, code: error.code, status: error.status, requestId, jobId, lastEventId: cursor,
        })
      }
    } finally {
      clearTimeout(timer)
      idle.abort()
      await reader?.cancel().catch(() => undefined)
    }

    if (!deadline.aborted) {
      await delay(Math.min(500 * 2 ** Math.min(attempt++, 5), 15_000), undefined,
        { signal: deadline }).catch(() => undefined)
    }
  }

  signal?.throwIfAborted()
  throw new ApiError('Stopped waiting. The evaluation can be resumed.', {
    code: 'WAIT_TIMEOUT', requestId, jobId, lastEventId: cursor,
  })
}
