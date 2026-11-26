import assert from 'node:assert/strict'
import test from 'node:test'
import { ORIGIN } from '../src/api.js'
import { sessionCookie, signOut } from '../src/auth.js'

test('imports only the IQuest session cookie chunks', () => {
  assert.equal(
    sessionCookie('Cookie: other=discard; __Secure-next-auth.session-token.0=abc; ' +
      '__Secure-next-auth.session-token.1=def; __Host-next-auth.csrf-token=discard\n'),
    '__Secure-next-auth.session-token.0=abc; __Secure-next-auth.session-token.1=def',
  )
  assert.throws(() => sessionCookie('unrelated=abc'), { code: 'USAGE' })
  assert.throws(() => sessionCookie('next-auth.session-token=abc\nHost: example.org'), { code: 'USAGE' })
})

test('remote sign-out sends the CSRF token and exactly its session and CSRF cookies', async () => {
  const session = '__Secure-next-auth.session-token=fixture'
  const csrf = '__Host-next-auth.csrf-token=token%7Chash'
  const calls = []
  await signOut(session, async (url, options) => {
    assert.equal(url.origin, ORIGIN)
    calls.push(url.pathname)
    if (url.pathname === '/api/auth/csrf') {
      assert.equal(options.headers.get('cookie'), session)
      const headers = new Headers()
      headers.append('Set-Cookie', 'acw_tc=ignore; Path=/')
      headers.append('Set-Cookie', csrf + '; Secure; HttpOnly; Path=/')
      return Response.json({ csrfToken: 'token' }, { headers })
    }
    assert.equal(url.pathname, '/api/auth/signout')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.get('cookie'), session + '; ' + csrf)
    assert.deepEqual(Object.fromEntries(options.body), {
      csrfToken: 'token', callbackUrl: ORIGIN + '/', json: 'true',
    })
    return Response.json({ url: ORIGIN + '/' })
  })
  assert.deepEqual(calls, ['/api/auth/csrf', '/api/auth/signout'])
})

test('remote sign-out rejects a missing CSRF cookie', async () => {
  await assert.rejects(signOut('next-auth.session-token=fixture',
    async () => Response.json({ csrfToken: 'token' })), { code: 'SIGNOUT_FAILED' })
})
