/** Optional Basic authentication: off by default, on when a password is set, and compared in constant time. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { authorized, basicAuthFromEnv, basicAuthHeader, tokenMatches, webhookAllowed } from '../src/app/auth.ts'

const header = (user: string, password: string): string =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`

test('authentication is off without a password, and defaults the user to superagent', () => {
  assert.equal(basicAuthFromEnv({}), undefined)
  assert.deepEqual(basicAuthFromEnv({ SUPERAGENT_AUTH_PASSWORD: 'secret' }), { user: 'superagent', password: 'secret' })
  assert.deepEqual(
    basicAuthFromEnv({ SUPERAGENT_AUTH_USER: 'mei', SUPERAGENT_AUTH_PASSWORD: 'secret' }),
    { user: 'mei', password: 'secret' },
  )
})

test('only the exact Basic credentials are accepted', () => {
  const auth = { user: 'mei', password: 'secret' }
  const request = (authorization?: string) => ({ headers: authorization ? { authorization } : {} })
  assert.equal(authorized(request(header('mei', 'secret')), auth), true)
  assert.equal(authorized(request(`basic ${Buffer.from('mei:secret').toString('base64')}`), auth), true)
  assert.equal(authorized(request(header('mei', 'wrong')), auth), false)
  assert.equal(authorized(request(header('lin', 'secret')), auth), false)
  assert.equal(authorized(request(), auth), false)
  assert.equal(authorized(request('Bearer secret'), auth), false)
  assert.equal(authorized(request('Basic !!!not-base64!!!'), auth), false)
  assert.equal(authorized(request(basicAuthHeader(auth)), auth), true)
})

test('a webhook token is a separate credential and never matches an absent value', () => {
  assert.equal(tokenMatches('webhook-secret', 'webhook-secret'), true)
  assert.equal(tokenMatches('webhook-secret', 'wrong'), false)
  assert.equal(tokenMatches(undefined, 'webhook-secret'), false)
  assert.equal(tokenMatches('webhook-secret', undefined), false)
})

test('the webhook token only opens Source event paths, by query or header', () => {
  const token = 'webhook-secret'
  assert.equal(webhookAllowed({ url: '/api/sources/github/events?token=webhook-secret', headers: {} }, token), true)
  assert.equal(webhookAllowed({ url: '/api/sources/github/events', headers: { 'x-superagent-webhook-token': token } }, token), true)
  assert.equal(webhookAllowed({ url: '/api/sources/github/events?token=wrong', headers: {} }, token), false)
  assert.equal(webhookAllowed({ url: '/api/state?token=webhook-secret', headers: {} }, token), false)
  assert.equal(webhookAllowed({ url: '/api/sources/github/events?token=webhook-secret', headers: {} }, undefined), false)
})
