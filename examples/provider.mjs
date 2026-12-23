import { once } from 'node:events';
import { createServer } from 'node:http';
import { TinyPi } from 'tiny-pi';

import { demoFetch } from './demo-fetch.mjs';

const offline = process.argv.includes('--offline');
const token = offline ? 'local-demo' : process.env.FREEPI_TOKEN;
if (!token && process.argv[2] !== '--github') throw new Error('Choose --offline, --github 4, or supply FREEPI_TOKEN.');
const model = process.env.TINY_PI_MODEL ?? 'particle';
const port = Number(process.env.PORT ?? 8787);
const pi = new TinyPi({ token, fetchImpl: offline ? demoFetch : fetch });
if (!token) {
  const consentVersion = process.argv[3];
  if (!consentVersion) throw new Error('Pass the consent version you accepted.');
  const pending = await pi.auth.beginGitHub();
  console.log(pending.url, pending.code);
  await pi.auth.finishGitHub(pending, { consentVersion });
}
let busy = false;

function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 32_768) return undefined;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return undefined; }
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') return json(res, 200, { ok: true });
  if (req.method !== 'POST' || req.url !== '/chat') return json(res, 404, { error: 'not_found' });
  if (busy) return json(res, 429, { error: 'busy' });
  busy = true;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
  res.once('close', () => controller.abort());
  try {
    const body = await readJson(req);
    if (typeof body?.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 8000) {
      if (!res.destroyed) json(res, 400, { error: 'invalid_prompt' });
      return;
    }
    const catalog = await pi.listModels({ unlimitedOnly: true });
    if (!catalog.some(entry => entry.id === model && entry.healthy !== false && entry.section !== 'private')) {
      return json(res, 503, { error: 'model_unavailable' });
    }
    for await (const chunk of pi.chat.stream({ model, signal, max_tokens: 500, messages: [
      { role: 'user', content: body.prompt },
    ] })) {
      if (!res.headersSent) res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no',
      });
      if (!res.write(`data: ${JSON.stringify(chunk)}\n\n`)) await once(res, 'drain', { signal });
    }
    if (!res.headersSent) return json(res, 502, { error: 'empty_stream' });
    res.end('data: [DONE]\n\n');
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) res.end('event: error\ndata: {"error":"stream_failed"}\n\n');
    else json(res, error.status === 429 ? 429 : 502, { error: 'upstream_failed' });
  } finally {
    busy = false;
  }
});
server.requestTimeout = 30_000;
server.listen(port, '127.0.0.1', () => console.log(`Listening on http://127.0.0.1:${server.address().port}`));
