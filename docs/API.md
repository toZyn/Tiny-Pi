# API Reference

The package exports `TinyPi` (named and default), `HistoryStore`, `collectStream`, `assembleChunks`, and the error classes. `tiny-pi/history` also exposes the history store. Methods are asynchronous unless noted; `chat.stream()` returns an async iterable. Returned objects generally retain server field names, including snake_case.

## Client

| Method | Contract |
| --- | --- |
| `new TinyPi(options?)` | `token`, `getToken`, `baseUrl`, `clientVersion`, `consentVersion`, `fetchImpl`, `history`, `model`, `sessionId`. Defaults include `https://api.freepi.ai` and a unique instance session ID. |
| `setToken(token)` / `getToken({ required = true }?)` | Change the in-memory token or resolve it from the supplied provider. Does not write a credential file. |
| `getClientVersion()` | Reads the public catalog response. |
| `listModels({ freeOnly, unlimitedOnly }?)` | Lists catalog entries. No filter returns the whole catalog. |
| `listSessions()` / `resetSession()` | List local histories / release the authenticated account's server lease. |
| `send(sessionId, content, options?)` | Uses stored context, then saves a completed turn. Takes normal chat options plus `onDelta`. |
| `request(path, options?)` | Same-origin JSON request. Accepts `method`, `body`, `headers`, `auth`, `timeout`, `signal`, `raw`. Returns `null` for empty success responses. With `raw: true`, returns the `Response` without status handling. |
| `fetchResponse(path, options?)` | Same transport without JSON decoding or success checks. Use for binary or protocol-specific responses. |

`FREEPI_BASE_URL` sets the default origin; custom HTTP is allowed only on loopback. `FREEPI_HISTORY_DIR` sets the default history directory. Request redirects are refused. Timeouts are milliseconds. An `AbortSignal` cancels the local request, not necessarily server-side work.

## Auth (`pi.auth`)

| Method | Contract |
| --- | --- |
| `beginGitHub()` | Returns `{ url, code, flow, expiresAt }`, with `expiresAt` in epoch milliseconds. Share only `url` and `code` with the initiating user. |
| `finishGitHub(pending, { consentVersion, signal, persist, onPending })` | Submits consent, polls, returns a FreePi token and installs it on this client unless `persist: false`. |
| `loginDevice(options)` / `loginBrowser(options)` | Combined flows; pass `consentVersion`, `onCode`, `signal`, and optional `persist`. The callbacks receive raw flow state; do not log it. |
| `startDeviceFlow()` / `submitAuthConsent({ sessionId, consentVersion, signupSrc, referralCode })` | Low-level GitHub device steps. |
| `startConnect({ consentVersion, signupSrc, referralCode, clientInfo })` | Starts a browser connect flow. |
| `pollToken({ endpoint, sessionId, pollSecret, interval, deadline, timeoutMs, signal, onPending, onSlowDown })` | Low-level poll; interval is in seconds, deadline is epoch milliseconds. Returns the issued response, not just the token. |
| `guest({ consentVersion, signupSrc, referralCode, persist, signal })` | Requests guest registration once. Server availability and eligibility apply. |

## Chat (`pi.chat`)

| Method | Result |
| --- | --- |
| `complete(params)` | Non-streaming completion response. |
| `stream(params)` | Async stream of OpenAI-compatible SSE JSON chunks. |
| `streamText(params, { onChunk, onDelta, onReasoning }?)` | Assembled `{ message, finish_reason, usage, chunks, ... }`. |
| `ask(prompt, params?)` | Assistant text for a user prompt or a supplied message array. |
| `collectStream(iterable)` / `assembleChunks(chunks)` | Package exports for assembling streamed chunks. |

Use a nonempty `messages` array with `complete`, `stream`, and `streamText`. Standard fields such as `model`, `max_tokens`, `temperature`, `tools`, and `tool_choice` are passed through. Supply `signal`, `timeout`, `sessionId`, and `turnId` separately within the options object. A tool call returned by the model is only data. Do not send private-model prompts using ordinary chat as a substitute for TIMP.

## Account (`pi.account`)

| Group | Methods |
| --- | --- |
| Profile and usage | `me(options?)`, `stats(options?)` |
| Account actions | `submitConsent(consentVersion)`, `signupSrc(source)`, `redeem(code)`, `sessionReset()` |
| Referrals and gifts | `referral()`, `referralStatus()`, `referralOptIn(boolean)`, `referralLeaderboard()`, `listGiftCodes()`, `createGiftCode(credits)` |
| Public metadata | `health()`, `healthDeep({ signal, raw }?)`, `blogPosts()` |
| Reports and telemetry | `bugReport(description, options?)`, `feedback(text, options?)`, `yearRecap()`, `yearRecapEvent(event)`, `reportFunnel(event, sessionId)`, `telemetry(name, body, options?)` |

Server permissions apply to all mutations. Telemetry is explicit, not automatically posted by these wrappers. `healthDeep({ raw: true })` can be used to inspect an unhealthy HTTP status with its body.

## Tools (`pi.tools`) and skills (`pi.skills`)

| Method | Inputs / result |
| --- | --- |
| `webSearch({ query, num_results, sponsored, signal })` | Search results; sponsored content is requested only when enabled. |
| `docsLookup({ library, query, library_id, signal })` | Documentation response. |
| `generateImage({ prompt, aspect_ratio, signal })` | Raw image result, including base64 data. |
| `generateImageToFile({ prompt, aspect_ratio, name, dir, signal })` | Generates and writes a uniquely named local file. |
| `vision({ image_b64, media_type, question, signal })` / `visionFile(path, question, options?)` | Image analysis; file variant explicitly reads and uploads the file. |
| `imageToSvg({ image_b64, media_type, style, max_tokens, signal })` / `imageToSvgFile(path, options?)` | SVG result or a local file; supports job polling. |
| `draftTweet({ spark, num_candidates, top_k, temperature, signal })` | Ranked drafts via the media job flow. |
| `stack({ tool, arguments, call_id }, options?)` | Stack operation; some reports cost premium credits. |
| `dataSearch({ q, platform }, options?)` / `dataCall({ service, params, call_id, max_price_micros }, options?)` | Bot data endpoints; permission and billing rules apply. |
| `pi.skills.lookup(selector, { signal }?)` | Requests skill data by selector; never executes returned text or helpers. |

Methods return data by default; only the explicitly named file helpers write files. Treat returned HTML, SVG, links, skill text, and other tool content as untrusted input. Use the same caller-controlled `call_id` where appropriate when retrying an idempotent data operation.

## Ads, sites, and video

| Namespace | Methods |
| --- | --- |
| `ads` | `next({ slot, ownOnly, trigger, turnId, sessionId, layout, directClicks, gravityContext, signal }?)`, `reportRendered(ad, { rendered: true, gravityPixelAttempted, signal })`, `reportClick(ad, { clicked: true, signal })`. |
| `sites` | `config()`, `list()`, `detail(name)`, `publish(spec, { confirm: true, signal })`, `rollback(name, versionId)`, `unpublish(name, { confirm: true })`, `collections(name, options?)`, `rows(name, collection, { limit, cursor, signal }?)`. |
| `video` | `enabled(options?)`, `models(options?)`, `quote(spec, options?)`, `submit(spec, { confirmedPriceCredits, confirmedPaidWith, signal })`, `status(id, options?)`, `download(id, options?)`. |

A site publish spec includes `name` and explicit `files` with `path`, `contentBase64`, and optional `contentType`. An `index.html` file is required. Video `download` returns a `Response`, not a written file. Ads return `null` when the service reports no ad; requesting an ad is not an impression.

## History (`pi.history` or `new HistoryStore({ dir })`)

| Group | Methods |
| --- | --- |
| Create and access | `createSession(meta?)`, `getOrCreateSession(meta?)`, `listSessions()`, `getSession(id)`, `requireSession(id)`, `updateMeta(id, patch)` |
| Messages | `addMessage(id, entry)`, `addMessages(id, entries)`, `getMessages(id, { before, limit }?)`, `clearMessages(id)` |
| Lifecycle | `deleteSession(id)`, `forkSession(id, newId?, patch?)`, `exportSession(id)`, `importSession(data, { id, overwrite }?)` |
| Search and inspection | `search(query, { limit }?)`, `stats()`, `sessionDir(id)`, `metaPath(id)`, `messagesPath(id)` |

Session metadata supports an ID, title, model, system prompt, and application metadata. Messages are stored in JSON Lines with metadata in a separate JSON file. `getSession` can return `null`; `requireSession` throws if missing. `before` is a message ID and `limit` selects the most recent matching messages.
