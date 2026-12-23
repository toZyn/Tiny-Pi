import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TinyPi, HistoryStore } from '../src/index.js';

const json = (body, status = 200) => Response.json(body, { status });

test('catalog filters distinguish quota-free from unlimited', async () => {
  const client = new TinyPi({ fetchImpl: async (url, opts) => {
    assert.equal(url.pathname, '/client-version');
    assert.equal(opts.headers.has('authorization'), false);
    return json({ models: [{ id: 'a', access: 'free' }, { id: 'b', access: 'free_unlimited' }, { id: 'c', access: 'premium_only' }] });
  } });
  assert.deepEqual((await client.listModels({ freeOnly: true })).map(m => m.id), ['a', 'b']);
  assert.deepEqual((await client.listModels({ unlimitedOnly: true })).map(m => m.id), ['b']);
});

test('device login submits explicit consent and sends the poll secret', async () => {
  const paths = [];
  const client = new TinyPi({ fetchImpl: async (url, opts) => {
    paths.push(url.pathname);
    const body = JSON.parse(opts.body);
    if (url.pathname === '/auth/github/device') {
      assert.equal(body.poll_secret, true);
      return json({ session_id: 'session', poll_secret: 'secret', interval: 5 });
    }
    if (url.pathname === '/auth/consent') {
      assert.equal(body.consent_version, '4');
      return json({ ok: true });
    }
    assert.equal(body.poll_secret, 'secret');
    return json({ token: 'issued' });
  } });
  await assert.rejects(client.auth.loginDevice(), /consent/);
  assert.deepEqual(paths, []);
  assert.equal(await client.auth.loginDevice({ consentVersion: '4', onCode() {} }), 'issued');
  assert.equal(await client.getToken(), 'issued');
  assert.deepEqual(paths, ['/auth/github/device', '/auth/consent', '/auth/token']);
});

test('split GitHub login exposes user-facing fields and finishes on approval', async () => {
  const paths = [];
  const pi = new TinyPi({ fetchImpl: async (url, opts) => {
    paths.push(url.pathname);
    if (paths.length === 1) return json({ verification_uri: 'https://github.com/login/device', user_code: 'TEST-CODE', session_id: 'session', poll_secret: 'private' });
    if (paths.length === 2) return json({ ok: true });
    assert.equal(JSON.parse(opts.body).poll_secret, 'private');
    return json({ token: 'issued' });
  } });
  const pending = await pi.auth.beginGitHub();
  assert.equal(pending.url, 'https://github.com/login/device');
  assert.equal(pending.code, 'TEST-CODE');
  assert.deepEqual(paths, ['/auth/github/device']);
  assert.equal(await pi.auth.finishGitHub(pending, { consentVersion: '4' }), 'issued');
  assert.deepEqual(paths, ['/auth/github/device', '/auth/consent', '/auth/token']);
});

test('streams fragmented SSE and persists completed turns across instances', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tiny-pi-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = new TinyPi({ token: 'example', model: 'test', history: new HistoryStore({ dir }), fetchImpl: async (url, opts) => {
    assert.equal(url.pathname, '/v1/chat/completions');
    assert.equal(opts.headers.get('authorization'), 'Bearer example');
    assert.equal(opts.headers.get('x-session-id'), 'demo');
    assert.equal(JSON.parse(opts.body).stream, true);
    return new Response(new ReadableStream({ start(c) {
      for (const part of ['data: {"choices":[{"delta":{"content":"Hel', 'lo"},"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]\n\n']) c.enqueue(new TextEncoder().encode(part));
      c.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  } });
  await client.history.createSession({ id: 'demo' });
  let received = '';
  await client.send('demo', 'Hi', { onDelta: text => received += text });
  assert.equal(received, 'Hello');
  assert.deepEqual((await new HistoryStore({ dir }).getMessages('demo')).map(m => m.content), ['Hi', 'Hello']);
});

test('repeated turns reload history; overlapping turns on one session are rejected', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tiny-pi-repeat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = new HistoryStore({ dir });
  await history.createSession({ id: 'one', model: 'test' });
  await history.createSession({ id: 'two', model: 'test' });
  const calls = [];
  const opts = { token: 'fixture', history, fetchImpl: async (url, request) => {
    calls.push([request.headers.get('x-session-id'), JSON.parse(request.body).messages.map(m => m.content)]);
    return json({ choices: [{ message: { role: 'assistant', content: 'ack' } }] });
  } };
  const pi = new TinyPi(opts);
  const first = pi.send('one', 'first');
  await assert.rejects(pi.send('one', 'overlap'), { code: 'session_busy' });
  await Promise.all([first, pi.send('two', 'independent')]);
  await new TinyPi({ ...opts, history: new HistoryStore({ dir }) }).send('one', 'second');
  assert.deepEqual(calls.filter(([id]) => id === 'one').map(([, messages]) => messages), [['first'], ['first', 'ack', 'second']]);
  assert.deepEqual(calls.find(([id]) => id === 'two')[1], ['independent']);
});

test('ad requests are instance-scoped and impressions require a render confirmation', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push([url.pathname, opts.headers.get('x-session-id'), opts.headers.get('authorization')]);
    if (url.pathname === '/ads/next') {
      assert.equal(url.searchParams.get('own_only'), '1');
      return json({ ad_id: 'ad', click_token: 'fixture', source: 'own' });
    }
    assert.deepEqual(JSON.parse(opts.body), { ad_id: 'ad', click_token: 'fixture' });
    return json({ ok: true });
  };
  const a = new TinyPi({ fetchImpl, token: 'a' }), b = new TinyPi({ fetchImpl, token: 'b' });
  const [ad] = await Promise.all([a.ads.next(), b.ads.next()]);
  assert.notEqual(a.sessionId, b.sessionId);
  assert.throws(() => a.ads.reportRendered(ad), /actually rendered/);
  assert.equal((await a.ads.reportRendered(ad, { rendered: true })).ok, true);
  assert.deepEqual(calls, [['/ads/next', a.sessionId, 'Bearer a'], ['/ads/next', b.sessionId, 'Bearer b'], ['/ads/impression', a.sessionId, 'Bearer a']]);
});

test('reset requires the current account token and preserves server refusals', async () => {
  const client = new TinyPi({ token: 'guest-example', fetchImpl: async (url, req) => {
    assert.equal(url.pathname, '/session/reset');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.get('authorization'), 'Bearer guest-example');
    return json({ code: 'guest_login_required' }, 403);
  } });
  await assert.rejects(client.resetSession(), { status: 403, code: 'guest_login_required' });
  await assert.rejects(client.fetchResponse('//other.example/me'), /same-origin/);
});
