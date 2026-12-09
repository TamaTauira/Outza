import assert from 'node:assert/strict'
import test from 'node:test'
import {
  forgotEmailKey, forgotIpKey, loginEmailKey, loginIpKey, loginThrottleDecision, signupIpKey,
  LOGIN_EMAIL_FAILURE_LIMIT, LOGIN_IP_FAILURE_LIMIT,
} from './login-rate-limit'

test('email keys normalise case and whitespace, so variants share one allowance', () => {
  assert.equal(loginEmailKey('  Person@Example.com '), loginEmailKey('person@example.com'))
  assert.equal(forgotEmailKey('PERSON@EXAMPLE.COM'), forgotEmailKey('person@example.com'))
})

test('keys never carry the raw address or IP, and namespaces never collide', () => {
  const email = 'person@example.com'
  const ip = '203.0.113.7'
  for (const key of [loginEmailKey(email), forgotEmailKey(email)]) assert.ok(!key.includes(email), key)
  for (const key of [loginIpKey(ip), signupIpKey(ip), forgotIpKey(ip)]) assert.ok(!key.includes(ip), key)
  assert.notEqual(loginEmailKey(email), forgotEmailKey(email))
  assert.notEqual(loginIpKey(ip), signupIpKey(ip))
  assert.notEqual(loginIpKey(ip), forgotIpKey(ip))
  assert.notEqual(loginEmailKey(email), loginIpKey(email))
})

test('different emails and different IPs get different keys', () => {
  assert.notEqual(loginEmailKey('a@example.com'), loginEmailKey('b@example.com'))
  assert.notEqual(loginIpKey('203.0.113.7'), loginIpKey('203.0.113.8'))
})

test('under both bounds the attempt proceeds', () => {
  const d = loginThrottleDecision(LOGIN_EMAIL_FAILURE_LIMIT - 1, LOGIN_IP_FAILURE_LIMIT - 1, 60, 60)
  assert.equal(d.throttled, false)
  assert.equal(d.scope, null)
})

test('the email bound trips at its limit and reports the email retry-after', () => {
  const d = loginThrottleDecision(LOGIN_EMAIL_FAILURE_LIMIT, 0, 321, 999)
  assert.equal(d.throttled, true)
  assert.equal(d.scope, 'email')
  assert.equal(d.retryAfterSec, 321)
})

test('the IP bound trips at its limit when the email bound has not', () => {
  const d = loginThrottleDecision(0, LOGIN_IP_FAILURE_LIMIT, 999, 654)
  assert.equal(d.throttled, true)
  assert.equal(d.scope, 'ip')
  assert.equal(d.retryAfterSec, 654)
})

test('the email bound is judged first when both have tripped', () => {
  const d = loginThrottleDecision(LOGIN_EMAIL_FAILURE_LIMIT + 3, LOGIN_IP_FAILURE_LIMIT + 9, 111, 222)
  assert.equal(d.throttled, true)
  assert.equal(d.scope, 'email')
  assert.equal(d.retryAfterSec, 111)
})
