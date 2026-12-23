# Building a Provider with Tiny PI

Tiny PI is an upstream client, not a hosted API, gateway, or credential broker. This design applies to an application that exposes FreePi models to its own users. Confirm the upstream terms allow your deployment and traffic pattern before offering it to others.

## Request lifecycle

1. Authenticate the caller in your own application. Resolve that user's FreePi credential on the server from your credential store; never share a single user token across unrelated tenants or expose it to browsers.
2. Validate the requested model against the catalog and your own allowlist. Reject unavailable models and private models that require TIMP. A model's presence in the catalog is not proof of eligibility.
3. Apply per-user request and concurrency limits. A persistent conversation needs a stable session ID, and only one process should write to it at a time unless you coordinate writers externally. Use a separate history directory per tenant, or own the history in your database and pass `messages` to `chat.stream()` directly.
4. Forward completion chunks to your caller with backpressure. Use a deadline and cancel locally on disconnect. If implementing an OpenAI-compatible facade, forward finish reasons, tool calls, and usage when supplied; never invent missing usage or send a successful `[DONE]` after a failed stream.
5. Keep logs limited to request IDs, timings, status and model IDs. Avoid logging tokens, OAuth/device secrets, request bodies, ad click tokens or visitor data. Do not retry a partially streamed completion as if it were the same answer.

```js
import { TinyPi, FreePiError } from 'tiny-pi';

export async function* streamForUser({ getToken, model, sessionId, messages, signal }) {
  const pi = new TinyPi({ getToken, sessionId });
  try {
    yield* pi.chat.stream({ model, messages, signal, timeout: 60_000, includeUsage: true });
  } catch (error) {
    if (error instanceof FreePiError && error.isRateLimited) {
      throw new Error('Upstream rate limit reached', { cause: error });
    }
    throw error;
  }
}
```

This wrapper assumes the caller has already checked authorization, model policy, concurrency and payload size. It does not execute tool calls, save history, or forward private error payloads to clients.

## Daily quota and cost controls

| Signal | Provider behavior |
| --- | --- |
| `allowance_credits` and `remaining_credits_today` | Read `account.stats()` using the same account that serves requests. Cache briefly per account; refresh after significant usage or quota errors. Treat missing values as unknown. |
| `refill_at` | Use the server's timestamp for display and scheduling. Do not assume midnight in the user's locale, and do not call `resetSession()` to try to refill credits. |
| Catalog `free` and `free_unlimited` access | Treat these as server classifications, not a price guarantee. Set an explicit policy before falling back to another model. Never switch to a paid model silently. |
| Premium credits and quotes | Require user approval before paid video jobs or other chargeable operations. Local cancellation or a lost response may not cancel a charge. Keep returned job IDs and honor idempotency contracts where documented. |

Do not infer a universal daily dollar cost from one account's credit balance. The allowance, wallet and tool costs depend on account and backend policy. Apply your own per-user spending ceiling separately. If a batch runs near the allowance, stop or queue it until the server-reported reset rather than trying to rotate guest identities.

## Background ad retrieval without blocking chat

The provider may request an ad asynchronously for a user-facing placement. Keep that request off the critical path and bound both its concurrency and its timeout. A headless provider cannot view an ad on behalf of an absent user. A fetch, hidden iframe, background render, or pixel request is not a displayed impression. If no approved placement exists, leave advertising disabled. Do not report views or clicks merely because the data was fetched.

```js
export function scheduleAd({ pi, externalPlacement, publishAd, recordFailure, sessionId, turnId }) {
  if (!externalPlacement) return;
  void pi.ads.next({
    slot: 'banner', ownOnly: true, trigger: 'turn_end', sessionId, turnId,
    signal: AbortSignal.timeout(1500),
  }).then(ad => {
    if (ad) return publishAd(ad);
  }).catch(error => recordFailure(error.code ?? error.name));
}
```

`publishAd` means handing the creative to the approved frontend; it does not report an impression. Hold the original returned ad object server-side on the originating client. Associate it with an application-level placement ID and expire pending placements. After the frontend confirms a real display, call `pi.ads.reportRendered(ad, { rendered: true })`. Click reporting is separate and requires an actual click and direct-click mode. Only report an authorized Gravity pixel attempt if the provider integration actually attempted it for a displayed ad. No ad result or an ad timeout should delay or fail model inference.

## Operational checklist

- Pin the package to a tested release or commit and test catalog response changes before upgrading.
- Use offline fixtures for success, abort, timeout, empty ad responses, expired tokens and malformed server replies. Run an opt-in live check using a dedicated account and low output limits.
- Retry only safe reads with bounded backoff and jitter; observe `Retry-After` when provided. Avoid automatic replay of guest creation, video submissions and charged requests after ambiguous failures.
- Monitor time to first chunk, completion success, quota exhaustion, upstream throttling, and queue depth independently from advertising.
- Keep tenant data in separate storage and use documented retention and deletion policies. Do not mistake conversation history for a credential store or for FreePi's session lease state.
- Treat access-dependent features honestly. Live checks verified three ordinary models; they did not validate all paid tools, guest production availability, or private transport.
