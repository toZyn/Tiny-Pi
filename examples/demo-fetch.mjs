import { setTimeout as wait } from 'node:timers/promises';

export async function demoFetch(url, options) {
  if (url.pathname === '/client-version') return Response.json({ models: [{ id: 'particle', access: 'free_unlimited' }] });
  if (url.pathname !== '/v1/chat/completions') throw new Error('Unsupported demo route');
  const prompt = JSON.parse(options.body).messages[0].content;
  if (prompt === 'limit') return Response.json({ code: 'rate_limited' }, { status: 429 });
  async function* events() {
    for (const content of ['Hello', ' from', ' Tiny', ' PI!']) {
      await wait(250, undefined, { signal: options.signal });
      yield Buffer.from(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
      if (prompt === 'interrupt') return;
    }
    yield Buffer.from('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }
  return new Response(events(), { headers: { 'content-type': 'text/event-stream' } });
}
