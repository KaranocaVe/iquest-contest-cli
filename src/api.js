import SuperJSON from 'superjson'

export const ORIGIN = 'https://competition.iquestlab.com'

export class ApiError extends Error {
  constructor(message, { code, status, cause, ...details } = {}) {
    super(message, { cause })
    this.code = code ?? 'API_ERROR'
    this.status = status
    this.details = details
  }
}

export function createApi(cookie, { fetcher = fetch } = {}) {
  async function request(path, options = {}) {
    const url = new URL(path, ORIGIN)
    if (url.origin !== ORIGIN) throw new ApiError('Unexpected API origin.', { code: 'PROTOCOL' })
    const headers = new Headers(options.headers)
    if (cookie) headers.set('Cookie', cookie)
    headers.set('Origin', ORIGIN)
    try {
      return await fetcher(url, {
        ...options,
        headers,
        redirect: 'manual',
        signal: options.signal ?? AbortSignal.timeout(30_000),
      })
    } catch (cause) {
      throw new ApiError('The connection to IQuest failed.', { code: 'NETWORK', cause })
    }
  }

  async function json(path, options) {
    const response = await request(path, options)
    const body = await response.json().catch(() => undefined)
    const rpcError = body?.error?.json
    if (response.ok && body !== undefined && !rpcError) return body

    const loginRequired = response.status === 401 ||
      (response.status >= 300 && response.status < 400 &&
        response.headers.get('location')?.includes('/signin'))
    const message = loginRequired ? 'Sign in with iquest auth login and retry.' :
      rpcError?.message ?? (typeof body?.error === 'string' ? body.error : undefined) ??
      body?.message ?? (response.ok ? 'IQuest returned invalid JSON.' : 'IQuest HTTP ' + response.status)
    throw new ApiError(message, {
      code: loginRequired ? 'UNAUTHORIZED' :
        rpcError?.data?.code ?? body?.code ?? (response.ok ? 'PROTOCOL' : 'HTTP_ERROR'),
      status: rpcError?.data?.httpStatus ?? response.status,
      admitted: body?.admitted,
      protocol: body?.protocol,
    })
  }

  async function rpc(procedure, input, { mutation = false, signal } = {}) {
    const path = '/api/trpc/' + procedure
    const serialized = input === undefined ? undefined : JSON.stringify(SuperJSON.serialize(input))
    const body = mutation
      ? await json(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: serialized,
        signal,
      })
      : await json(serialized === undefined ? path : path + '?input=' + encodeURIComponent(serialized), { signal })
    if (!body?.result?.data || !Object.hasOwn(body.result.data, 'json')) {
      throw new ApiError('Unexpected tRPC response.', { code: 'PROTOCOL' })
    }
    return SuperJSON.deserialize(body.result.data)
  }

  return { request, json, rpc }
}
