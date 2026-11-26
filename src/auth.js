import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ApiError, createApi, ORIGIN } from './api.js'

const sessionName = /^(?:__Secure-)?(?:next-auth|authjs)\.session-token(?:\.\d+)?$/

export function sessionFile() {
  return process.env.IQUEST_SESSION_FILE ??
    join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'iquest', 'session-cookie')
}

export function sessionCookie(header) {
  if (/[\r\n]/.test(header.trim())) {
    throw new ApiError('Provide a single Cookie header line.', { code: 'USAGE' })
  }
  const cookies = new Map()
  for (const entry of header.trim().replace(/^cookie:\s*/i, '').split(';')) {
    const separator = entry.indexOf('=')
    if (separator < 1) continue
    const name = entry.slice(0, separator).trim()
    const value = entry.slice(separator + 1).trim()
    if (sessionName.test(name) && /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/.test(value)) {
      cookies.set(name, value)
    }
  }
  if (!cookies.size) {
    throw new ApiError('No IQuest session token in the Cookie header.', { code: 'USAGE' })
  }
  return [...cookies].map(([name, value]) => name + '=' + value).join('; ')
}

export async function loadCookie() {
  if (process.env.IQUEST_COOKIE) return sessionCookie(process.env.IQUEST_COOKIE)
  const header = await readFile(sessionFile(), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  return header ? sessionCookie(header) : undefined
}

export async function whoAmI(api) {
  const session = await api.json('/api/auth/session')
  if (!session?.user) {
    throw new ApiError('No active IQuest session. Run iquest auth login.', { code: 'UNAUTHORIZED' })
  }
  const { id, username, name } = session.user
  return { id, username, name, expires: session.expires }
}

export async function importCookie(header) {
  const cookie = sessionCookie(header)
  const account = await whoAmI(createApi(cookie))
  const path = sessionFile()
  const temp = path + '.' + randomUUID() + '.tmp'
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  try {
    await writeFile(temp, cookie + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
  return account
}

export async function loginWithEdge(timeoutMs, executablePath) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: 'msedge', executablePath, headless: false }).catch(cause => {
    throw new ApiError('Could not open Microsoft Edge. Install Edge or provide --edge-executable.', {
      code: 'BROWSER_UNAVAILABLE', cause,
    })
  })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(ORIGIN + '/signin', { waitUntil: 'domcontentloaded' })
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && !page.isClosed() && browser.isConnected()) {
      const cookies = await context.cookies(ORIGIN + '/api/auth/session')
      const scoped = cookies.filter(cookie =>
        cookie.domain.replace(/^\./, '') === new URL(ORIGIN).hostname && sessionName.test(cookie.name))
      if (scoped.length) {
        return await importCookie(scoped.map(cookie => cookie.name + '=' + cookie.value).join('; '))
      }
      await delay(1000)
    }
    throw new ApiError('IQuest login was not completed.', { code: 'LOGIN_INCOMPLETE' })
  } finally {
    await browser.close()
  }
}

export async function forgetCookie() {
  await rm(sessionFile(), { force: true })
  return { removed: true, environmentOverride: Boolean(process.env.IQUEST_COOKIE) }
}

export async function signOut(cookie, fetcher) {
  if (!cookie) throw new ApiError('No local IQuest session.', { code: 'UNAUTHORIZED' })

  const response = await createApi(cookie, { fetcher }).request('/api/auth/csrf')
  const csrf = response.headers.getSetCookie()
    .map(value => value.split(';', 1)[0])
    .find(value => /^(?:__Host-)?(?:next-auth|authjs)\.csrf-token=/.test(value))
  const { csrfToken } = await response.json().catch(() => ({})) ?? {}
  if (!response.ok || !csrf || typeof csrfToken !== 'string' || !csrfToken) {
    throw new ApiError('IQuest did not provide a sign-out token.', {
      code: 'SIGNOUT_FAILED', status: response.status,
    })
  }
  const result = await createApi(cookie + '; ' + csrf, { fetcher }).json('/api/auth/signout', {
    method: 'POST',
    body: new URLSearchParams({ csrfToken, callbackUrl: ORIGIN + '/', json: 'true' }),
  })
  if (result?.url !== ORIGIN + '/') {
    throw new ApiError('IQuest did not confirm sign-out.', { code: 'SIGNOUT_FAILED' })
  }
}
