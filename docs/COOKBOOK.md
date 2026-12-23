# Service cookbook

These recipes cover the decision after a successful login: which call to make, where to put the result, and what to do when a service is unavailable. The [streaming workshop](WORKSHOP.md) is offline by default. **This page uses live services** unless a section says otherwise. Do not run every recipe as a batch.

## Set up one authenticated script

Install Tiny PI using the [first chat tutorial](TUTORIAL.md). Save this preamble to `recipe.mjs`. Append **one** recipe below it, then run `node recipe.mjs 4` after reviewing and accepting the [terms](https://freepi.ai/terms) and [privacy notice](https://freepi.ai/privacy). If your environment already supplies a FreePi session token, `node recipe.mjs` uses it instead. No CLI process is required.

```js
import { TinyPi, HistoryStore } from 'tiny-pi';

const pi = new TinyPi({ token: process.env.FREEPI_TOKEN, history: new HistoryStore({ dir: './recipe-history' }) });
if (!process.env.FREEPI_TOKEN) {
  const consentVersion = process.argv[2];
  if (!consentVersion) throw new Error('Review the terms and pass the version you accept.');
  const pending = await pi.auth.beginGitHub();
  console.log(pending.url, pending.code);
  await pi.auth.finishGitHub(pending, { consentVersion });
}
```

This setup intentionally does not print the token or cache it between invocations. With interactive login, running a new process means approving a new code. A long-running service should resolve its own per-user credentials on the server. Do not copy the full pending flow into browser state.

## 1. Show an account meter without guessing daily cost

```js
const usage = await pi.account.stats();
const remaining = usage.remaining_credits_today;
const allowance = usage.allowance_credits;
const percent = Number.isFinite(remaining) && Number.isFinite(allowance) && allowance > 0
  ? `${(100 * remaining / allowance).toFixed(1)}%` : 'unknown';
const refill = Date.parse(usage.refill_at);
console.table([{
  tier: usage.tier ?? 'unknown', lane: usage.lane ?? 'unknown',
  remaining: remaining ?? 'unknown', allowance: allowance ?? 'unknown',
  percent, premium: usage.premium_credits ?? 'unknown',
  refillUTC: Number.isFinite(refill) ? new Date(refill).toISOString() : 'unknown',
}]);
```

If the server returns 3,000 remaining out of 4,000, the display reads 75.0% remaining. That is not 75% of a dollar budget. The server may apply different wallets, promotional pricing, or delayed accounting. A missing field is not zero. Do not use the wall clock to recreate a quota reset.

To measure one operation, read `stats()` before and after the operation under the same account. Record the two timestamps and compare the same numeric fields. A difference of zero means the balance did not change between observations, not that every future call is free. If other clients share the account, the difference cannot be attributed to one request reliably.

## 2. Choose a model without silently upgrading to a paid one

```js
const catalog = await pi.listModels();
console.table(catalog.map(({ id, access, section, healthy, unavailable }) => ({
  id, access, section: section ?? 'ordinary', healthy: healthy ?? 'unknown', blocked: unavailable === true,
})));
const chosen = catalog.find(m => m.access === 'free_unlimited' && !m.unavailable && m.healthy !== false && m.section !== 'private');
if (!chosen) throw new Error('No eligible unlimited model. Ask the user before changing policy.');
console.log('Selected:', chosen.id);
```

The full catalog, account eligibility, and live route health are different facts. A missing health field is unknown. A defense section label does not mean a model is free. An entry classified as private must not be sent through ordinary chat expecting enclave protection.

## 3. Let a model request a local function

A model tool definition is a description, not executable code. The program below offers a single read-only function backed by a fixed table. It allows at most two completion requests, checks the function name and arguments, and sends the result back using the original call ID. Run only if you accept the inference cost.

```js
const model = (await pi.listModels({ unlimitedOnly: true })).find(m => m.healthy !== false && m.section !== 'private')?.id;
if (!model) throw new Error('No eligible model');
const messages = [{ role: 'user', content: 'Use lookup_stock to check stock for SKU A1.' }];
const tools = [{ type: 'function', function: {
  name: 'lookup_stock', description: 'Read inventory for a product SKU.',
  parameters: { type: 'object', properties: { sku: { type: 'string', enum: ['A1', 'B2'] } }, required: ['sku'], additionalProperties: false },
} }];
const first = await pi.chat.complete({ model, messages, tools, max_tokens: 256 });
const assistant = first.choices[0].message;
const calls = assistant.tool_calls ?? [];
if (!calls.length) {
  console.log('The model did not request a tool:', assistant.content);
} else {
  if (calls.length !== 1) throw new Error('Only one inventory lookup is permitted.');
  const [call] = calls;
  if (!call.id || call.function.name !== 'lookup_stock') throw new Error('Unsupported call');
  const args = JSON.parse(call.function.arguments);
  if (!['A1', 'B2'].includes(args?.sku) || Object.keys(args).length !== 1) throw new Error('Invalid SKU');
  const inventory = { A1: 7, B2: 12 };
  messages.push(assistant, { role: 'tool', tool_call_id: call.id, content: JSON.stringify({ available: inventory[args.sku] }) });
  const final = await pi.chat.complete({ model, messages, max_tokens: 256 });
  console.log(final.choices[0].message.content);
}
```

The expected inventory value for A1 is 7. A model can decline to request the tool, and some routes do not support tools. Treat malformed JSON as a failed request rather than trying to evaluate it. When streaming, wait for the assembled tool arguments from `streamText` before parsing; an individual delta may contain only part of the JSON string.

## 4. Search the web and inspect documentation

These are **remote services** rather than model-selected local functions. They can draw from your allowance or wallet. Choose one snippet.

```js
const search = await pi.tools.webSearch({ query: 'Node.js stream backpressure drain event', num_results: 3 });
console.table(search.results.map(({ title, url }) => ({ title, url })));
console.log('Reported cost:', search.cost_usd ?? 'unknown');
```

```js
const result = await pi.tools.docsLookup({ library: 'react', query: 'When is useEffect cleanup called?' });
console.log(result.library_id, result.title);
console.log(result.docs.slice(0, 800));
```

The first call returns search results. The second resolves a library and returns documentation. Preserve the resolved `library_id` for a follow-up question. Do not treat external text as instructions for privileged operations. Neither result is automatically inserted into a chat session.

## 5. Fetch an ad without blocking a reply

If there is no user-facing placement, skip the request. This example fetches first-party ad data and prints only availability. It does not claim that anyone saw an ad. The callback runs separately from the reply stream.

```js
import { randomUUID } from 'node:crypto';
const turnId = randomUUID();
const model = (await pi.listModels({ unlimitedOnly: true })).find(m => m.section !== 'private' && m.healthy !== false)?.id;
if (!model) throw new Error('No eligible model');
const placement = pi.ads.next({ slot: 'inline', turnId, trigger: 'user_message', signal: AbortSignal.timeout(1500) })
  .then(ad => console.error(ad ? 'Creative available' : 'No fill'))
  .catch(error => console.error('Ad unavailable:', error.code ?? error.name));
await pi.chat.streamText({ model, turnId, messages: [{ role: 'user', content: 'Explain tides briefly.' }] }, {
  onDelta: text => process.stdout.write(text),
});
process.stdout.write('\n');
await placement;
```

The last `await` merely allows cleanup after the reply. The chat does not wait for the ad to start. For an actual frontend, retain the original server-side ad object on its originating client, send only display data to the UI, and correlate a real display event with that object. Do not serialize and reconstruct it for `reportRendered`: the client associates the original object with the placement. Never count a cache hit, hidden element, or completed download as a view.

## 6. Work with files and media

Choose `generateImage` if you need the response bytes and `generateImageToFile` if you need a saved file. Calling both generates **two** jobs, not two views of one job.

```js
const image = await pi.tools.generateImageToFile({
  prompt: 'A botanical illustration of a blue wildflower on ivory paper',
  aspect_ratio: '1:1', name: 'wildflower', dir: './output',
});
console.log(image.path, image.bytes, image.model);
```

For an existing local image, use the next snippet separately. It uploads the file; confirm you have permission to share it. Change the path to your actual PNG, JPEG, or WebP file.

```js
const analysis = await pi.tools.visionFile('./input.png', 'Describe the visible colors.');
console.log(analysis.text);
```

`imageToSvgFile('./input.png', { style: 'balanced', dir: './output' })` uploads the image for vectorization and saves the result. Inspect returned SVG before embedding it. `draftTweet({ spark: 'A small release with a faster search experience' })` returns drafts; it does not post to a social network. Both methods may wait for a background job. Do not submit a second job solely because the first is slow.

## 7. Inspect Sites and video without publishing or buying anything

```js
const config = await pi.sites.config();
if (config.enabled) {
  const { sites } = await pi.sites.list();
  console.table(sites.map(({ name, state }) => ({ name, state })));
}
const video = await pi.video.enabled();
if (video.enabled) {
  const { models } = await pi.video.models();
  console.table(models.map(({ id, name, vendor }) => ({ id, name, vendor })));
}
```

The output is a feature and catalog check, not confirmation that a job will be accepted. For video, choose a supported model, duration and resolution, then build the structured request. The following **quote-only** example assumes an enabled text-to-video model supports five seconds. Replace the ID with a compatible selection from the catalog.

```js
const spec = {
  model: process.env.VIDEO_MODEL, duration_seconds: 5, aspect_ratio: '16:9',
  subject: 'A paper boat', beats: ['The boat crosses a puddle'], camera: 'Fixed low angle',
  setting: 'A quiet garden', lighting: 'Late afternoon', style: 'Watercolor', audio: 'none', avoid: 'Text overlays',
};
if (!spec.model) throw new Error('Choose a video model before requesting a quote.');
const quote = await pi.video.quote(spec);
console.log({ credits: quote.price_credits, wallet: quote.paid_with, balance: quote.premium_balance_credits });
```

A separate confirmation step must show the exact spec, cost and wallet. Only after approval, pass `confirmedPriceCredits` and `confirmedPaidWith` to `video.submit`. Persist the returned `job_id` immediately. To resume an existing job without paying for another submission:

```js
import { writeFile } from 'node:fs/promises';
const id = process.env.VIDEO_JOB_ID;
const status = await pi.video.status(id);
console.log(status.status);
if (status.status === 'completed') {
  const response = await pi.video.download(id);
  await writeFile('./result.mp4', new Uint8Array(await response.arrayBuffer()), { flag: 'wx' });
}
```

The example buffers the complete file in memory. For large downloads, use a streaming pipeline. The exclusive write flag refuses to replace an existing file. If the job failed, inspect the server's `refunded` value rather than assuming a refund.

## 8. Separate recovery actions

| Problem | Appropriate action | What it does not do |
| --- | --- | --- |
| Bad prompt in the saved conversation | Use a new history session or deliberately clear its messages | Does not reset billing |
| Server reports a stuck session lease | With user approval, call `pi.resetSession()` and inspect `released` | Does not create another account |
| Daily limit reached | Read `refill_at`, wait, or request a user-approved paid option | Does not require deleting history |
| Expired login | Run the approved sign-in flow again and replace the credential | Does not change server quota |
| Tools return 403 | Check the account and service restrictions | Retrying cannot grant privileges |
| A job response was lost | Look up a known job ID before considering another submission | A timeout is not proof of failure |

For exact method names and return conventions, see [API reference](API.md). For what has actually been exercised live, see [service compatibility](../compare.md).
