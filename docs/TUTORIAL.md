# Build your first Tiny PI chat

In this tutorial you will install Tiny PI into a new project, list the models, sign in with GitHub, and run a two-turn conversation. The second turn uses a new client and reloads the messages from disk. No API key purchase or Free Pi CLI installation is required; model availability depends on your FreePi account.

## 1. Create a project and list the models

Run these commands in a terminal with Node.js 22 or later:

```sh
mkdir tiny-pi-demo
cd tiny-pi-demo
npm init -y
npm install https://github.com/toZyn/Tiny-Pi/releases/download/v1.0.1/tiny-pi-1.0.1.tgz
node --input-type=module -e 'import { TinyPi } from "tiny-pi"; const p = new TinyPi(); console.table((await p.listModels()).map(({ id, access }) => ({ id, access })));'
```

You should see a table of model IDs and access classifications. This does not sign you in or run inference. To see only free models, change `listModels()` to `listModels({ freeOnly: true })`; `unlimitedOnly: true` selects only models marked unlimited by the server.

## 2. Sign in, stream a reply, and resume the session

Review the FreePi terms and privacy notice before continuing. Save this complete program as `chat.mjs` in the project directory:

```js
import { TinyPi, HistoryStore } from 'tiny-pi';

const consentVersion = process.argv[2];
if (!consentVersion) throw new Error('Review the FreePi terms and pass the version you accept.');

const dir = './demo-history';
const history = new HistoryStore({ dir });
const pi = new TinyPi({ history });
const pending = await pi.auth.beginGitHub();
console.log(`Open ${pending.url}\nEnter this code: ${pending.code}`);
const token = await pi.auth.finishGitHub(pending, { consentVersion });

const models = await pi.listModels({ unlimitedOnly: true });
const model = models.find(m => m.healthy !== false && m.section !== 'private');
if (!model) throw new Error('No unlimited ordinary model is currently listed.');

const { id } = await history.createSession({ model: model.id, title: 'First conversation' });
console.log(`Model: ${model.id}\nSession: ${id}`);
const stream = { timeout: 60_000, max_tokens: 256, onDelta: text => process.stdout.write(text) };
console.log('First reply:');
await pi.send(id, 'Remember the word cedar. Reply only OK.', stream);
process.stdout.write('\n');

const resumed = new TinyPi({ token, history: new HistoryStore({ dir }) });
console.log('Second reply, using the saved conversation:');
await resumed.send(id, 'What word did I ask you to remember? Reply with only that word.', stream);
process.stdout.write('\n');
const saved = await resumed.history.requireSession(id);
console.log(`Saved messages: ${saved.messages.length}`);
```

After accepting the terms, run:

```sh
node chat.mjs 4
```

Open the printed GitHub URL and approve the device code while the terminal is still running. A successful demonstration looks like this (the model ID and session ID vary):

```text
Model: particle
Session: <session-id>
First reply:
OK
Second reply, using the saved conversation:
cedar
Saved messages: 4
```

`finishGitHub` returns a FreePi token and installs it on the first instance. The program passes that token to the second instance in memory. It does not write the token to disk. The history store writes the messages, and the second instance uses the same session ID to load them. If GitHub approval expires, rerun the program to get a new code. If no eligible unlimited model is listed, the program stops instead of silently spending credits.

### How to see responses in real time

The reply is printed as it arrives, not after `await pi.send(...)` completes. The `onDelta` callback receives each text fragment, and `process.stdout.write` writes the fragment without adding a newline. Add the final newline only when the stream finishes. Use a longer prompt if `OK` arrives in one fragment:

```js
await pi.send(id, 'Explain how DNS works in five short paragraphs.', {
  max_tokens: 500,
  timeout: 60_000,
  onDelta: fragment => process.stdout.write(fragment),
});
process.stdout.write('\n');
```

This is an extra live request and may use your allowance. If you need raw protocol chunks rather than plain text, use `for await (const chunk of pi.chat.stream({ model: model.id, messages }))`. Forward each chunk immediately to your consumer; collecting all chunks and then returning a JSON response is not real-time streaming. Neither mode guarantees one event per token or eliminates upstream buffering.

## 3. Inspect the history after the chat exits

```sh
node --input-type=module -e 'import { HistoryStore } from "tiny-pi"; const h = new HistoryStore({ dir: "./demo-history" }); for (const s of await h.listSessions()) { console.log(s.id, s.model); for (const m of await h.getMessages(s.id)) console.log(m.role, m.content); }'
```

No network request is made in this step. You should see two user messages and two assistant messages for each completed run. The directory contains plaintext and should not be committed.

## Try one service at a time

Insert these snippets into `chat.mjs` after `finishGitHub`, where `pi` is authenticated. Run the program again whenever you change it.

**Check your credits and refill date without submitting a job:**

```js
const usage = await pi.account.stats();
console.log({ remaining: usage.remaining_credits_today, refillAt: usage.refill_at });
```

**Request ad data without printing or reporting a view:**

```js
const ad = await pi.ads.next({ slot: 'banner', ownOnly: true });
console.log(ad ? 'The server supplied an ad.' : 'No ad is available.');
```

This only retrieves data. Your own UI chooses whether to render `ad.creative`. If it does, report the actual display using `await pi.ads.reportRendered(ad, { rendered: true })` with the original ad object. Do not report a view from the snippet above.

**Call the documentation tool:**

```js
const docs = await pi.tools.docsLookup({ library: 'react', query: 'useEffect cleanup function' });
console.dir(docs, { depth: 2 });
```

This is a live tool request and may use your allowance or credits. Use the previous read-only example if you only want to inspect your account.

## Where to go next

- Want to return streamed chunks to your own HTTP server rather than print them? See the [provider integration guide](PROVIDER.md).
- Want to use Sites, video quotes, or image generation? Find the function and options in the [API reference](API.md).
- Want to see what has actually been tested against FreePi? See the [compatibility matrix](../compare.md).
