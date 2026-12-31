import assert from 'node:assert/strict'
import test from 'node:test'
import {
  forgotEmailKey, forgotIpKey, loginEmailKey, loginIpKey, loginThrottleDecision, signupIpKey,
  passwordChangeAccountKey, passwordChangeIpKey, passwordChangeThrottleDecision,
  LOGIN_EMAIL_FAILURE_LIMIT, LOGIN_IP_FAILURE_LIMIT,
  PASSWORD_CHANGE_ACCOUNT_FAILURE_LIMIT, PASSWORD_CHANGE_IP_FAILURE_LIMIT,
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

test('password-change keys are their own namespace and a missing IP shares the unknown bucket', () => {
  assert.notEqual(passwordChangeAccountKey('user-1'), loginEmailKey('user-1'))
  assert.notEqual(passwordChangeAccountKey('user-1'), passwordChangeAccountKey('user-2'))
  assert.equal(passwordChangeIpKey(null), passwordChangeIpKey('unknown'))
  assert.notEqual(passwordChangeIpKey(null), passwordChangeIpKey('203.0.113.7'))
  assert.ok(!passwordChangeIpKey('203.0.113.7').includes('203.0.113.7'))
})

test('the password-change throttle trips on the account bound first, then the IP bound', () => {
  const under = passwordChangeThrottleDecision(
    PASSWORD_CHANGE_ACCOUNT_FAILURE_LIMIT - 1, PASSWORD_CHANGE_IP_FAILURE_LIMIT - 1, 60, 60)
  assert.equal(under.throttled, false)
  const account = passwordChangeThrottleDecision(PASSWORD_CHANGE_ACCOUNT_FAILURE_LIMIT, 0, 321, 999)
  assert.deepEqual(account, { throttled: true, scope: 'account', retryAfterSec: 321 })
  const ip = passwordChangeThrottleDecision(0, PASSWORD_CHANGE_IP_FAILURE_LIMIT, 999, 654)
  assert.deepEqual(ip, { throttled: true, scope: 'ip', retryAfterSec: 654 })
})

test('forgot email keys canonicalise plus/dot variants to one inbox allowance', () => {
  assert.equal(forgotEmailKey('victim+1@example.com'), forgotEmailKey('victim@example.com'))
  assert.equal(forgotEmailKey('v.i.c.t.i.m@gmail.com'), forgotEmailKey('victim@googlemail.com'))
  assert.equal(forgotEmailKey('VICTIM+tag@Gmail.com.'), forgotEmailKey('victim@gmail.com'))
  assert.notEqual(forgotEmailKey('victim@example.com'), forgotEmailKey('other@example.com'))
  // Dots stay significant off Gmail.
  assert.notEqual(forgotEmailKey('v.ictim@example.com'), forgotEmailKey('victim@example.com'))
})

test('IP keys canonicalise respellings of one address to one allowance', () => {
  assert.equal(loginIpKey('203.0.113.7'), loginIpKey('::ffff:203.0.113.7'))
  assert.equal(loginIpKey('203.0.113.7'), loginIpKey('0:0:0:0:0:ffff:cb00:7107'))
  assert.equal(forgotIpKey('2001:0DB8:0000:0000:0000:0000:0000:0001'), forgotIpKey('2001:db8::1'))
  assert.equal(signupIpKey('fe80::1%eth0'), signupIpKey('FE80:0:0:0:0:0:0:1'))
  assert.equal(passwordChangeIpKey('::ffff:203.0.113.7'), passwordChangeIpKey('203.0.113.7'))
  assert.notEqual(loginIpKey('2001:db8::1'), loginIpKey('2001:db8::2'))
})
