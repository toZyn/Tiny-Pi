import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import TinyPi, { HistoryStore } from 'tiny-pi';

test('guest lifecycle over HTTP: registration, chat, history and lease release', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tiny-guest-'));
  const calls = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = raw && JSON.parse(raw);
    calls.push(req.url);
    const reply = data => res.end(JSON.stringify(data));
    if (req.url === '/auth/guest' && !req.headers.authorization && !body.client && body.consent_version === '4') {
      return reply({ guest: true, token: 'fixture' });
    }
    if (req.headers.authorization === 'Bearer fixture') {
      if (req.url === '/me') return reply({ guest: true });
      if (req.url === '/session/reset') return reply({ released: true });
      if (req.url === '/v1/chat/completions' && body.messages.at(-1).content === 'Hello') {
        return reply({ choices: [{ message: { role: 'assistant', content: 'Hi' } }] });
      }
    }
    res.writeHead(400).end();
  });
  t.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const pi = new TinyPi({ baseUrl: `http://127.0.0.1:${server.address().port}`, history: new HistoryStore({ dir }), model: 'fixture' });
  await pi.auth.guest({ consentVersion: '4' });
  assert.equal((await pi.account.me()).guest, true);
  const { id } = await pi.history.createSession();
  await pi.send(id, 'Hello');
  assert.equal((await pi.history.getMessages(id, { limit: 1 }))[0].content, 'Hi');
  assert.equal((await pi.resetSession()).released, true);
  assert.equal((await pi.listSessions())[0].messageCount, 2);
  assert.deepEqual(calls, ['/auth/guest', '/me', '/v1/chat/completions', '/session/reset']);
});

test('cancelled guest registration does not send a request', async () => {
  const pi = new TinyPi({ fetchImpl: async () => assert.fail('Unexpected request') });
  await assert.rejects(pi.auth.guest({ consentVersion: '4', signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('guest registration does not retry an ambiguous network failure', async () => {
  let requests = 0;
  const pi = new TinyPi({ fetchImpl: async () => { requests++; throw new TypeError('Connection lost'); } });
  await assert.rejects(pi.auth.guest({ consentVersion: '4' }), /Connection lost/);
  assert.equal(requests, 1);
});

test('invalid guest credentials are not retained', async () => {
  const pi = new TinyPi({ fetchImpl: async () => Response.json({ guest: false, token: 'invalid' }) });
  await assert.rejects(pi.auth.guest({ consentVersion: '4' }), { code: 'invalid_guest_response' });
  assert.equal(await pi.getToken({ required: false }), undefined);
});
