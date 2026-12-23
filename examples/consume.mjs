const response = await fetch(`http://127.0.0.1:${process.env.PORT ?? 8787}/chat`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt: process.argv.slice(2).join(' ') || 'Explain a rainbow in three sentences.' }),
  signal: AbortSignal.timeout(65_000),
});
if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
let pending = '';
let done = false;
for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
  pending += text;
  const frames = pending.split('\n\n');
  pending = frames.pop();
  for (const frame of frames) {
    const line = frame.split('\n').find(value => value.startsWith('data: '));
    if (!line) continue;
    const data = line.slice(6);
    if (data === '[DONE]') { done = true; break; }
    const chunk = JSON.parse(data);
    if (chunk.error) throw new Error(chunk.error);
    const fragment = chunk.choices?.[0]?.delta?.content;
    if (fragment) process.stdout.write(fragment);
  }
  if (done) break;
}
if (!done) throw new Error('Incomplete response');
process.stdout.write('\n');
