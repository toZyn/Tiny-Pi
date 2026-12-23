# Integration Guide

## Install and make the first request

Use Node.js 22 or later. Tiny PI is an ECMAScript module and does not launch Free Pi CLI.

```sh
npm install https://github.com/toZyn/Tiny-Pi/releases/download/v1.0.1/tiny-pi-1.0.1.tgz
```

```js
import { TinyPi } from 'tiny-pi';

const pi = new TinyPi({ token: process.env.FREEPI_TOKEN });
console.table(await pi.listModels());
const account = await pi.account.me();
const text = await pi.chat.ask('Explain the difference between a queue and a stack.', {
  model: 'particle',
  max_tokens: 200,
  timeout: 45_000,
});
console.log(text);
```

Catalog requests need no credentials. Model IDs and eligibility can change; choose from the current catalog. `freeOnly` includes free models with allowance limits; `unlimitedOnly` selects entries expressly advertised as `free_unlimited`. A catalog entry does not guarantee account access or that a route is currently healthy.

## Authentication

`FREEPI_TOKEN` above is your application's environment variable, not an automatically loaded setting. Pass a FreePi session token explicitly or supply `getToken` backed by your own secret store. A GitHub PAT or SSH key is not a FreePi token.

### Device authorization for a web application

1. Start a flow with `await pi.auth.beginGitHub()`.
2. Show `pending.url` and `pending.code` only to the same user who requested sign-in. Store the complete `pending` object server-side under that user's application session and expire it at `pending.expiresAt`. Do not send `pending.flow` or its poll secret to the browser or logs.
3. Present the FreePi terms and privacy notice. After explicit acceptance, call `await pi.auth.finishGitHub(pending, { consentVersion, signal })`. The user must approve on GitHub. Start at most one poll loop per flow.
4. Store the returned token securely if you need to reuse it across processes. `persist: false` leaves the client token unchanged; the function still returns the token. On expiry or denial, start a new flow at the user's request.

For FreePi browser connect, `auth.loginBrowser({ consentVersion, onCode, signal })` delivers `connect_url` and `confirm_code` to your callback. The lower-level `startConnect` and `pollToken` can be used if the frontend and polling lifecycle are separate. Never log the entire connect response; it contains private flow state.

Guest registration is optional and server-controlled. `auth.guest({ consentVersion, signal })` makes one registration attempt. On `guest_unavailable` do not retry in a loop; offer normal sign-in. A network timeout does not prove that the server did not create an account.

## Streaming and persisted conversations

```js
import { TinyPi, HistoryStore } from 'tiny-pi';

const history = new HistoryStore({ dir: './application-data/user-42' });
const pi = new TinyPi({ getToken: () => process.env.FREEPI_TOKEN, history });
const { id } = await history.getOrCreateSession({ id: 'notes', model: 'particle' });
const abort = new AbortController();
const result = await pi.send(id, 'Summarize what we discussed.', {
  signal: abort.signal,
  timeout: 60_000,
  onDelta: text => process.stdout.write(text),
});
console.log(result.finish_reason);
```

`chat.stream()` yields raw completion chunks. `chat.streamText()` additionally assembles the answer and supports `onChunk`, `onDelta`, and `onReasoning`. `chat.complete()` and `chat.ask()` do not write history. `send()` uses saved history, selects streaming when given `onDelta`, and writes the user and assistant messages after a successful response. To resume, recreate a client with the same history directory and conversation ID. For tool calls, your application interprets the returned tool data and supplies any follow-up messages; Tiny PI does not run commands or tools automatically.

Use a separate history directory and client per application user. History contains plaintext, not a credential store. The default directory is shared by clients under the same OS identity. A client reports `session_busy` for overlapping turns on one session. Coordinate cross-process writers externally; create separate sessions to run independent turns. Deleting history does not change remote quota or release a server lease.

## Advertisements without rendering

```js
const ad = await pi.ads.next({ slot: 'banner', ownOnly: true });
if (ad) {
  await showAdInYourApplication(ad.creative);
  await pi.ads.reportRendered(ad, { rendered: true });
}
```

`showAdInYourApplication` represents your renderer, which must resolve only after actual display. Omitting it and the report leaves ad retrieval as data only. Keep the same ad object on the same Tiny PI instance for reporting. In direct-click mode, call `reportClick` only on a real user click. If direct-click mode is not used, follow the server-supplied click URL according to the provider contract instead of double-reporting. Treat URLs and creative content as untrusted display data. Tiny PI does not generate Gravity SDK signals, contact pixels automatically, or send chat history for ad targeting.

## Credits and costly operations

`account.stats()` may return `remaining_credits_today`, `allowance_credits`, `premium_credits`, `lane`, and `refill_at`. Display values reported by the backend rather than estimating them. `refill_at` is an ISO timestamp when available; `resetSession()` releases a session lease and does not refill credits. Do not retry charged tool calls blindly after a timeout.

For video: fetch the catalog, quote the exact intended spec, show the user the price and wallet, then submit only after approval. Keep the returned job ID, poll `video.status(id)` with bounded intervals, and call `video.download(id)` when complete. A local cancellation does not necessarily cancel a submitted server job. Sites publishing is public; pass explicitly reviewed files and do not upload credential files or confidential data.

## Error handling and verification

`FreePiError` exposes `status`, `code`, and, for HTTP errors, the parsed `body` when available. Network failures and aborts can be native errors. Handle `401` by reauthorizing, `403` by checking account eligibility, `429` by respecting server backoff, and `426` by upgrading or checking compatibility. Inspect `isUnauthorized`, `isRateLimited`, and `isUpgradeRequired` when handling a `FreePiError`. Do not log full error bodies or headers indiscriminately.

From a repository checkout, run `npm test` for offline tests. After reviewing and accepting the terms, use `npm run verify:github -- --accepted-consent=4 --model=particle` for a live two-turn chat and history check. Non-free inference requires `--allow-paid` in that script. Review [service compatibility](../compare.md) before relying on a feature in production.
