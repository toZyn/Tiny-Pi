# Tiny PI - Access to Free Pi Cli models

An unofficial, dependency-free Node.js client for FreePi. It sends HTTP requests directly without launching the CLI or executing model tool calls. Requires Node.js 22 or later.

## Learn by running the code

| What you want to do | Open this lesson |
| --- | --- |
| See words appear in a terminal without signing in | [Streaming workshop: server and consumer](docs/WORKSHOP.md#lab-1-run-the-provider) |
| Debug a broken stream or measure first response time | [Read the wire format and interrupt a response](docs/WORKSHOP.md#lab-2-follow-a-single-reply) |
| Connect GitHub and run real inference | [Live provider](docs/WORKSHOP.md#lab-4-switch-to-live-inference) |
| Understand how conversation memory works | [Inspect messages across two clients](docs/WORKSHOP.md#lab-5-decide-who-owns-memory) |
| Let a model call a local function | [Inventory lookup with a complete tool round trip](docs/COOKBOOK.md#3-let-a-model-request-a-local-function) |
| Check credits, retrieve ads, work with images, or resume video jobs | [Service cookbook](docs/COOKBOOK.md) |

## Install

From your application directory, install a packaged [GitHub release](https://github.com/toZyn/Tiny-Pi/releases):

```sh
npm install https://github.com/toZyn/Tiny-Pi/releases/download/v1.0.1/tiny-pi-1.0.1.tgz
```

Or install directly from the repository:

```sh
npm install github:toZyn/Tiny-Pi#main
```

For reproducible deployments, prefer a release or pin a commit. On `main`, a new `package.json` version triggers tests, a package installation check, and publication of the versioned tarball to GitHub Releases. This workflow does not publish to the npm registry.

## Start here

Follow the [hands-on tutorial](docs/TUTORIAL.md) to start with an empty directory, sign in, stream two replies, and inspect the saved session. The guide includes complete copy-and-run code and expected output.

## Documentation

- [Integration guide](docs/GUIDE.md): installation, GitHub authorization, streaming, persistent history, ads, credit handling, and troubleshooting.
- [API reference](docs/API.md): client options and callable methods by namespace.
- [Provider deployment guide](docs/PROVIDER.md): per-user credentials, daily quota and cost controls, non-blocking ad requests, and production checks.
- [Service compatibility](compare.md): tested features, server restrictions, and known gaps compared with Free Pi CLI.

## Guest compatibility check

The reference is the published `free-pi-cli@0.6.45`. The comparison launches it in a temporary home against a loopback server and compares the guest route, JSON body, and authentication-related headers with Tiny PI. A guest refusal triggers the official CLI's sign-in fallback; Tiny PI instead returns the refusal to the caller. It does not retry account creation or silently switch identity.

This maintainer check requires a checkout of this repository, the published reference CLI, and Python `pexpect`. It is not required to install or use Tiny PI.

The local HTTP test covers a successful guest lifecycle. A live `403 guest_unavailable` with `reason: disabled` means the backend did not issue credentials; it does not establish whether an authenticated guest chat or reset works in production.

## Catalog, sign-in, and chat

```js
import { TinyPi, HistoryStore } from 'tiny-pi';

const pi = new TinyPi({
  token: process.env.FREEPI_TOKEN,
  history: new HistoryStore({ dir: './chat-history' }),
});

console.table(await pi.listModels({ freeOnly: true }));
console.table(await pi.listModels({ unlimitedOnly: true }));

// Without a FreePi token: first present the FreePi terms and privacy notice,
// and pass the version only after the user accepts. Approve on GitHub.
// await pi.auth.loginDevice({ consentVersion: '4', onCode: ({ verification_uri, user_code }) => {
//   console.log(verification_uri, user_code);
// } });

const session = await pi.history.getOrCreateSession({ id: 'my-chat' });
await pi.send(session.id, 'Explain what a closure is.', {
  onDelta: text => process.stdout.write(text),
});
console.table(await pi.listSessions());
```

A GitHub personal access token or SSH key is not a FreePi credential. GitHub device authorization exchanges user approval for a FreePi session token. The token stays in memory; provide `token` or a `getToken` callback backed by your own secret store to reuse a login. See [terms](https://freepi.ai/terms) and [privacy](https://freepi.ai/privacy).

## GitHub sign-in from your application

```js
const pending = await pi.auth.beginGitHub();
// Display only the URL and code to the user who started this flow.
// Keep pending.flow (including the poll secret) server-side.
showGitHubPrompt({ url: pending.url, code: pending.code });

// Call after the user accepts the FreePi terms. GitHub approval is interactive.
await pi.auth.finishGitHub(pending, { consentVersion: '4', signal });
const profile = await pi.account.me();
```

Use a separate `TinyPi` client and an explicit, separate `HistoryStore({ dir })` per user. The default local history directory is shared by clients running under the same OS account. Keep FreePi credentials and pending flow state out of logs and client-side storage. If you prefer FreePi's browser connection page, `auth.loginBrowser({ consentVersion, onCode })` provides its `connect_url` and `confirm_code` after consent. Neither method opens a browser automatically.

## API surface

- `listModels()`, `listModels({ freeOnly: true })`, `listModels({ unlimitedOnly: true })`, `getClientVersion()`.
- `auth.loginDevice()`, `auth.loginBrowser()`, `auth.guest()` and separate start, consent, and poll methods. Guest access depends on server configuration.
- `resetSession()` releases the current credential's session lease if the server allows it. It does not create guest identities, reset quotas, or clear local history. `listSessions()` lists local sessions, not remote leases.
- `chat.complete()`, `chat.stream()` (async iterable), `chat.streamText()`, `chat.ask()`, and `send()` for chat with persistent history. A client rejects overlapping turns on the same session with `session_busy`. The file store is not a cross-process locking mechanism; do not write to the same session from multiple processes. History files contain plaintext conversations.
- `account` exposes profile, usage, credit redemption, referrals and reporting. `tools` exposes search, docs, image, vision, SVG, tweet drafts, Stack and data calls. `sites` exposes configuration, listing, details, visitor reads, confirmed publishing and unpublishing, and rollback. `skills.lookup()` returns skill data without executing it. `video` exposes availability, models, quotes, explicitly confirmed submissions, job status and binary downloads. Server permissions and charges apply.
- `ads.next()` returns ad data or `null` without rendering or recording an impression. Use `ownOnly: false` to request without the first-party-only filter. `ads.reportRendered()` reports an actual display. `ads.reportClick()` reports an actual click when the ad was requested with `directClicks: true`. Your application controls presentation and, for Gravity ads, supplies provider context and reports whether it attempted the authorized impression pixel. The module does not fire pixels or invent events.
- `request(path, options)` handles other JSON routes on the configured origin. `fetchResponse(path, options)` returns the original response for binary or custom formats.

This is not full CLI parity: it does not implement the local agent, TIMP private transport, or remote collaboration. Do not send confidential prompts through the ordinary chat endpoint expecting TIMP protection.
