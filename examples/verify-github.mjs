import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import TinyPi, { HistoryStore } from 'tiny-pi';

const consentVersion = process.argv.find(arg => arg.startsWith('--accepted-consent='))?.split('=')[1];
if (!consentVersion) {
  console.error('Review and accept the FreePi terms and privacy notice before passing --accepted-consent=<version>.');
  process.exit(2);
}
const pi = new TinyPi();
const pending = await pi.auth.beginGitHub();
console.log(`Open ${new URL(pending.url).origin}/login/device\nGitHub device code: ${pending.code}`);
await pi.auth.finishGitHub(pending, { consentVersion });
await pi.account.me();
const models = await pi.listModels();
const free = await pi.listModels({ freeOnly: true });
const freeIds = new Set(free.map(m => m.id));
console.table(models.map(({ id, access, section, healthy, unavailable }) => ({ id, access: access ?? 'unknown', section: section ?? 'default', healthy, unavailable })));
const requested = process.argv.find(arg => arg.startsWith('--model='))?.slice(8);
const model = requested ?? free.find(m => m.access === 'free_unlimited' && m.healthy !== false && m.section !== 'private')?.id;
const entry = models.find(m => m.id === model);
if (!entry || entry.unavailable || entry.healthy === false) throw new Error('Choose an available catalog model with --model=<id>.');
if (entry.section === 'private') throw new Error('Private models require the TIMP transport, which this client does not implement.');
if (!freeIds.has(model) && !process.argv.includes('--allow-paid')) {
  throw new Error('This model is not listed as free. Pass --allow-paid only if you accept potential credit charges.');
}
const dir = await mkdtemp(join(tmpdir(), 'tiny-pi-verify-'));
try {
  const prompts = ['Remember this word: cedar. Reply only OK.', 'What word did I ask you to remember? Reply with just the word.'];
  const token = await pi.getToken();
  const { id } = await new HistoryStore({ dir }).createSession({ model });
  let last;
  for (const prompt of prompts) {
    const client = new TinyPi({ token, history: new HistoryStore({ dir }) });
    console.log(`Testing ${model}: ${prompt}`);
    last = await client.send(id, prompt, { max_tokens: 128, timeout: 60_000,
      onDelta: text => process.stdout.write(text) });
    process.stdout.write('\n');
    if (!last.message.content.trim()) throw new Error('No text returned by the model.');
  }
  if (!/\bcedar\b/i.test(last.message.content)) throw new Error('The model did not recall the first turn.');
  if ((await new HistoryStore({ dir }).getMessages(id)).length !== 4) throw new Error('Unexpected history length.');
  console.log('Authenticated streaming and history resume checks passed.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
