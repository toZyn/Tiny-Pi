# Tiny PI workshop: build, break, and repair a streaming integration

Start here if you want to understand the code rather than look up a method. You will run a real HTTP server with a simulated model, inspect the wire format, interrupt a reply, connect a real account, and learn which part of your application owns each piece of state. The offline labs need no login, no credits, and no global npm packages.

## Choose a path

| Goal | Start with | What you will have at the end |
| --- | --- | --- |
| Watch text arrive live | [Lab 1](#lab-1-run-the-provider) | Two working terminal programs |
| Build a chat UI or bridge | [Lab 2](#lab-2-follow-a-single-reply) | A decoder and a clear completion rule |
| Understand failure and cancellation | [Lab 3](#lab-3-break-the-stream) | Reproducible error cases, including partial output |
| Use your GitHub account | [Lab 4](#lab-4-switch-to-live-inference) | An authenticated local provider |
| Make a model remember something | [Lab 5](#lab-5-decide-who-owns-memory) | A repeatable history experiment |
| Add tools, ads, or billing checks | [Service cookbook](COOKBOOK.md) | Small programs with observable outcomes |

## Lab 1: Run the provider

Use Node.js 22 or later. These examples live in the repository; installing the release alone does not install this workshop. Run commands from the repository root. If you already have a checkout, use the latest `main` and skip the clone.

```sh
git clone https://github.com/toZyn/Tiny-Pi.git
cd Tiny-Pi
node --version
npm test
node examples/provider.mjs --offline
```

Leave the server running. In a second terminal, open the same folder and run:

```sh
node examples/consume.mjs "What is a rainbow?"
```

Expect `Hello from Tiny PI!`, printed in four parts over about a second. Ask a different question. The sentence stays the same because the [fixture](../examples/demo-fetch.mjs) generates deterministic data. Only the upstream model is simulated. The actual Tiny PI parser, HTTP connection, response writer, and [consumer](../examples/consume.mjs) are running. No FreePi account is involved.

To inspect the raw protocol, use the following command in a POSIX shell. `-N` disables curl's output buffering.

```sh
curl -N -i http://127.0.0.1:8787/chat -H 'Content-Type: application/json' --data '{"prompt":"Hello"}'
```

The first body event looks like this:

```text
data: {"choices":[{"index":0,"delta":{"content":"Hello"}}]}

```

The blank line ends one event. Later events contain ` from`, ` Tiny`, and ` PI!`. Whitespace is part of the text. Do not trim individual fragments. The last JSON event carries `finish_reason: "stop"`; the transport ends with `data: [DONE]`.

If port 8787 is already in use, choose a different one in **both** terminals:

```sh
PORT=8790 node examples/provider.mjs --offline
```

```sh
PORT=8790 node examples/consume.mjs
```

## Lab 2: Follow a single reply

Open [provider.mjs](../examples/provider.mjs) alongside [consume.mjs](../examples/consume.mjs). Trace one request in this order:

1. The consumer sends a JSON body containing `prompt`. The example accepts a string of up to 8,000 characters, with a 32 KiB request-body limit. It does not expose arbitrary upstream URLs, paid tool calls, or request headers to the caller.
2. The provider checks the public catalog for the configured model. It accepts ordinary, healthy-or-unknown entries marked unlimited. It will not silently choose another model. The lab defaults to `particle`.
3. `pi.chat.stream()` accepts an array of messages. Its async iterator yields decoded upstream JSON events. It does **not** yield strings containing `data:`. This is the boundary between the library and your server.
4. The provider encodes each object as one SSE frame. If `res.write` returns false, it waits for `drain` instead of allowing an unbounded queue of pending bytes. The local response is committed only after the first chunk so early failures can still use an HTTP status code.
5. The consumer decodes UTF-8 before splitting frames. A single network read may contain half a character, half an event, or several events. `TextDecoderStream` preserves incomplete UTF-8 sequences; the `pending` string preserves incomplete frames. This decoder targets the example server's single-line JSON and LF delimiters, not every possible SSE implementation.
6. The consumer prints only `choices[0].delta.content`. Empty content is normal for role, finish, usage, or tool-call events. Preserve the full event when building a general-purpose bridge. A text-only UI should not print an entire JSON object to the user.
7. On clean upstream completion the provider emits `[DONE]`. The consumer requires this marker before treating the answer as complete. A disconnected socket is not proof of success.

### Which method should I use?

| Method | When text becomes available | What you receive | Writes local messages? |
| --- | --- | --- | --- |
| `chat.ask(prompt, options)` | After completion | Text | No |
| `chat.complete({ messages })` | After completion | Full JSON including choices | No |
| `chat.stream({ messages })` | Per upstream event | Async iterable, including non-text events | No |
| `chat.streamText(params, handlers)` | Per callback, then assembled result | Text deltas plus a final object containing chunks | No |
| `send(id, prompt, { onDelta })` | Per callback, then assembled result | Streaming turn with stored context | Yes, after successful completion |
| `send(id, prompt)` | After completion | Non-streaming completion response | Yes, after successful completion |

For long answers, `chat.stream()` lets your application discard events once forwarded. `streamText()` retains the chunks to assemble its final result. Do not append the final assembled answer to a UI that already appended every fragment; that duplicates the answer.

### Measure time to first text yourself

Save this as `timing.mjs` in the repository root and run `node timing.mjs`. It uses the SDK directly, so the HTTP server need not be running.

```js
import { TinyPi } from 'tiny-pi';
import { demoFetch } from './examples/demo-fetch.mjs';

const pi = new TinyPi({ token: 'fixture', fetchImpl: demoFetch });
const start = performance.now();
const events = [];
const result = await pi.chat.streamText({
  model: 'particle', messages: [{ role: 'user', content: 'hello' }],
}, {
  onDelta: text => events.push({ ms: Math.round(performance.now() - start), text }),
});
console.table(events);
console.log({ firstTextMs: events[0]?.ms, totalMs: Math.round(performance.now() - start), answer: result.message.content });
```

The first row should precede the last by roughly 750 ms. These values measure artificial fixture delays, not FreePi model speed. In a live deployment, compare first text at the backend to first text at the browser. If the backend streams but the browser receives everything together, inspect compression, reverse-proxy buffering, and clients that call `response.json()` or `response.text()` instead of reading the body incrementally.

## Lab 3: Break the stream

Keep the offline server running and issue each command separately. The first two commands **should** exit with errors. These special prompts only have this meaning in offline mode.

```sh
node examples/consume.mjs limit
```

`HTTP 429` arrives before any text. Your UI can show a retry option. Avoid automatic retry loops. A second request while the lab is still busy also returns 429, but its body says `busy` instead of `upstream_failed`.

```sh
node examples/consume.mjs interrupt
```

The fixture produces `Hello` and then closes without `[DONE]`. HTTP headers have already been sent. The provider cannot replace 200 with a new status code, so it emits an `error` event. The consumer throws `stream_failed`. Mark the partial answer incomplete; do not pretend it finished or bill by counting visible words.

```sh
node examples/consume.mjs hello
```

A successful next request demonstrates that the `finally` block released the busy flag. Test cancellation by pressing Ctrl+C **in the consumer** during a response. The provider listens for the response closing and aborts its upstream stream. A local abort cannot guarantee that the upstream service stopped computing or reversed charges.

| Symptom | First check | Correction |
| --- | --- | --- |
| `ECONNREFUSED` | Provider terminal and port | Start the server and use the same port on both sides. |
| `invalid_prompt` | Body type, length, JSON syntax | Send a nonempty string under `prompt`, not an OpenAI `messages` array. |
| `model_unavailable` | Chosen model and catalog | Choose an eligible model; the offline catalog contains only `particle`. |
| `stream_failed` | Whether any text arrived | Preserve partial output separately and let the user retry deliberately. |
| Repeated text | UI appends deltas and final content | Use one output path. |
| No memory between requests | This example sends a single message | Use Lab 5 or own the complete transcript. |

## Lab 4: Switch to live inference

Stop the offline provider with Ctrl+C. Review the [terms](https://freepi.ai/terms) and [privacy notice](https://freepi.ai/privacy). If you accept consent version 4, start a new process without a preconfigured `FREEPI_TOKEN`:

```sh
node examples/provider.mjs --github 4
```

Use the printed GitHub URL and code in your own browser. The process must remain running. Wait for `Listening on ...`, then use the same consumer in the second terminal:

```sh
node examples/consume.mjs "Describe two ways to reduce food waste."
```

This is real inference. The words are no longer deterministic. To choose another model, set `TINY_PI_MODEL` before starting the provider. To reuse an authorized FreePi session, inject `FREEPI_TOKEN` from your existing secret manager and run `node examples/provider.mjs` without flags. Do not use a GitHub PAT. The example uses its in-memory credential until exit and never writes it to a file.

**Deployment boundary:** this is a single-user loopback lab. Anyone able to reach it can consume that account's quota. Do not expose it on a public interface. It has no application authentication, tenant isolation, durable queue, or distributed rate limiter. `GET /health` checks that the process is listening, not that upstream credentials work. There is no `/v1/chat/completions` route here; the deliberately small `/chat` contract is not a drop-in OpenAI server. See [production design](PROVIDER.md) before adapting it.

## Lab 5: Decide who owns memory

Save this as `memory.mjs` in the repository root and run `node memory.mjs`. The program runs entirely offline, generates a unique temporary directory, prints exactly which roles are sent on each request, and cleans up its own files.

```js
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TinyPi, HistoryStore } from 'tiny-pi';
import { demoFetch } from './examples/demo-fetch.mjs';

const dir = await mkdtemp(join(tmpdir(), 'tiny-workshop-'));
const open = () => new TinyPi({
  token: 'fixture', history: new HistoryStore({ dir }),
  fetchImpl: (url, opts) => {
    if (opts.body) console.log(JSON.parse(opts.body).messages.map(m => m.role));
    return demoFetch(url, opts);
  },
});
try {
  const first = open();
  const { id } = await first.history.createSession({ model: 'particle' });
  const options = { onDelta: text => process.stdout.write(text) };
  await first.send(id, 'one', options);
  console.log();
  const second = open();
  await second.send(id, 'two', options);
  console.log();
  console.table((await second.history.getMessages(id)).map(({ role, content }) => ({ role, content })));
} finally {
  await rm(dir, { recursive: true, force: true });
}
```

First request: `['user']`. Second request: `['user', 'assistant', 'user']`. There are four saved messages when the program exits. The model fixture has no memory. The client reconstructed the conversation by reading the same directory and session ID. Change the second call to use a new session and the role list returns to `['user']`.

A longer transcript also increases input size. For large conversations, choose a context policy before calling `chat.stream()` with an explicit array. `send()` uses saved history, not an automatic summarizer. Keep tool calls and their corresponding results together when trimming context. Use separate directories for separate accounts; a new `TinyPi` object alone does not isolate a shared history directory.
