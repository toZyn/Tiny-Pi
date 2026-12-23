import { platform } from "node:os";
import { DEFAULT_CONSENT_VERSION, deviceReport } from "./config.js";
import {
  DeviceCodeExpiredError,
  FreePiError,
  GuestUnavailableError,
  LoginAlreadyUsedError,
  LoginDeniedError,
  LoginTimeoutError,
  PollAbortedError,
  UnauthorizedError,
} from "./errors.js";
import { sleep } from "./util.js";

async function readBody(res) {
  const text = await res.text().catch(() => "");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 500) };
  }
}

function errCode(body) {
  return body?.code || (typeof body?.error === "object" ? body.error?.code : undefined) || (typeof body?.error === "string" ? body.error : "");
}

function errMessage(res, body) {
  return body?.message || (typeof body?.error === "object" ? body.error?.message : undefined) || (typeof body?.error === "string" ? body.error : "") || `HTTP ${res.status}`;
}

function checkUpgrade(res, body) {
  if (res.status === 426 || errCode(body) === "upgrade_required") {
    throw new FreePiError(errMessage(res, body) || "Versión de cliente por debajo del mínimo requerido.", {
      status: res.status,
      code: "upgrade_required",
      body,
    });
  }
}

async function postNoAuth(client, path, body, opts = {}) {
  return client.fetchResponse(path, {
    method: "POST",
    body,
    auth: false,
    timeout: opts.timeout ?? 15_000,
    signal: opts.signal,
    headers: opts.headers,
  });
}

export function createAuthAPI(client) {
  const api = {
    /** Start GitHub authorization without opening a browser or recording consent. */
    async beginGitHub() {
      const flow = await api.startDeviceFlow();
      const url = new URL(flow.verification_uri_complete ?? flow.verification_uri);
      if (url.origin !== 'https://github.com' || url.username || url.password || !flow.user_code || !flow.session_id) {
        throw new FreePiError('Unexpected GitHub authorization response.', { code: 'invalid_device_flow' });
      }
      return { url: url.href, code: flow.user_code, flow, expiresAt: Date.now() + (flow.expires_in > 0 ? flow.expires_in : 900) * 1000 };
    },

    /** Record explicit consent and wait for GitHub approval from a previously started flow. */
    async finishGitHub(start, { consentVersion, signal, persist = true, onPending } = {}) {
      if (!start?.flow?.session_id || !Number.isFinite(start.expiresAt)) throw new TypeError('A GitHub flow from beginGitHub is required.');
      signal?.throwIfAborted();
      if (Date.now() >= start.expiresAt) throw new LoginTimeoutError();
      await api.submitAuthConsent({ sessionId: start.flow.session_id, consentVersion });
      const issued = await api.pollToken({ sessionId: start.flow.session_id, pollSecret: start.flow.poll_secret,
        interval: start.flow.interval, deadline: start.expiresAt, signal, onPending });
      signal?.throwIfAborted();
      if (persist) client.setToken(issued.token);
      return issued.token;
    },

    /** POST /auth/github/device con poll_secret: true. */
    async startDeviceFlow() {
      const res = await postNoAuth(client, "/auth/github/device", { poll_secret: true }, { timeout: 10_000 });
      const body = await readBody(res);
      if (!res.ok) {
        checkUpgrade(res, body);
        throw new FreePiError(errMessage(res, body), { status: res.status, code: errCode(body), body });
      }
      return body;
    },

    /** POST /auth/consent: obligatorio antes de hacer polling en device flow. */
    async submitAuthConsent({ sessionId, consentVersion, signupSrc, referralCode } = {}) {
      if (!sessionId || !consentVersion) throw new Error('Session ID and accepted consent version are required.');
      const res = await postNoAuth(client, "/auth/consent", {
        session_id: sessionId,
        consent_version: consentVersion,
        ...(signupSrc ? { signup_src: signupSrc } : {}),
        ...(referralCode ? { referral_code: referralCode } : {}),
      });
      const body = await readBody(res);
      if (!res.ok) {
        checkUpgrade(res, body);
        throw new FreePiError(errMessage(res, body), { status: res.status, code: errCode(body), body });
      }
      return body;
    },

    /** POST /auth/connect/start ("Connect this terminal"). Registra el consentimiento. */
    async startConnect({ consentVersion, signupSrc, referralCode, clientInfo } = {}) {
      if (!consentVersion) throw new Error('Accepted consent version is required.');
      const res = await postNoAuth(
        client,
        "/auth/connect/start",
        {
          consent_version: consentVersion,
          client: clientInfo ?? { os: platform(), cli_version: client.clientVersion },
          ...(signupSrc ? { signup_src: signupSrc } : {}),
          ...(referralCode ? { referral_code: referralCode } : {}),
        },
        { headers: { "x-freepi-signin-exp": "1" } },
      );
      const body = await readBody(res);
      if (!res.ok) {
        checkUpgrade(res, body);
        throw new FreePiError(errMessage(res, body), { status: res.status, code: errCode(body), body });
      }
      return body;
    },

    /** Create one guest session. The token is retained in memory unless persist is false. */
    async guest({ consentVersion, signupSrc, referralCode, persist = true, signal } = {}) {
      if (typeof consentVersion !== 'string' || !consentVersion.trim() || consentVersion.length > 32) {
        throw new TypeError('An accepted consent version is required (1–32 characters).');
      }
      signal?.throwIfAborted();
      const res = await postNoAuth(client, "/auth/guest", {
        consent_version: consentVersion,
        ...(signupSrc ? { signup_src: signupSrc } : {}),
        ...(referralCode ? { referral_code: referralCode } : {}),
        ...deviceReport(),
      }, { timeout: 10_000, signal });
      const body = await readBody(res);
      signal?.throwIfAborted();
      if (!res.ok) {
        if (errCode(body) === "guest_unavailable") {
          throw new GuestUnavailableError(errMessage(res, body), {
            status: res.status,
            code: "guest_unavailable",
            reason: body.reason,
            body,
          });
        }
        checkUpgrade(res, body);
        throw new FreePiError(errMessage(res, body), { status: res.status, code: errCode(body), body });
      }
      if (body.guest !== true || typeof body.token !== 'string' || !body.token.trim()) {
        throw new FreePiError('Invalid guest response.', { code: 'invalid_guest_response' });
      }
      if (persist) client.setToken(body.token);
      return body;
    },

    /**
     * Polling de /auth/token (device) o /auth/connect/poll (connect).
     * Devuelve { token, guest_bonus_credits_granted? }.
     */
    async pollToken({
      endpoint = "/auth/token",
      sessionId,
      pollSecret,
      interval = 5,
      deadline,
      timeoutMs = 30_000,
      signal,
      onPending,
      onSlowDown,
    } = {}) {
      if (!sessionId) throw new Error("sessionId es requerido");
      let waitSeconds = Math.max(0, Number(interval) || 0);
      let networkFailures = 0;
      for (;;) {
        if (signal?.aborted) throw new PollAbortedError();
        if (deadline !== undefined && Date.now() >= deadline) throw new LoginTimeoutError();
        let res;
        try {
          res = await postNoAuth(
            client,
            endpoint,
            {
              session_id: sessionId,
              ...(pollSecret ? { poll_secret: pollSecret } : {}),
              ...deviceReport(),
            },
            { timeout: timeoutMs, signal },
          );
        } catch (err) {
          if (signal?.aborted) throw new PollAbortedError();
          networkFailures++;
          if (networkFailures >= 6) throw err;
          await sleep(Math.max(waitSeconds, 5) * 1000, signal);
          continue;
        }
        if (res.ok) {
          networkFailures = 0;
          const body = await readBody(res);
          signal?.throwIfAborted();
          if (typeof body.token === 'string' && body.token.trim()) return body;
          if (body.status === "pending") {
            onPending?.({ opened: body.opened });
            if (typeof body.retry_after === "number") {
              waitSeconds = Math.max(waitSeconds, body.retry_after);
              onSlowDown?.(body.retry_after);
            }
            await sleep(Math.max(waitSeconds, 1) * 1000, signal);
            continue;
          }
          if (body.code === "consent_required") {
            throw new FreePiError("consent_required: falta registrar el consentimiento antes del polling.", {
              code: "consent_required",
              body,
            });
          }
          throw new FreePiError("Respuesta inesperada de autenticación.", { body });
        }
        const body = await readBody(res);
        checkUpgrade(res, body);
        const code = errCode(body);
        if (res.status === 403 && code === "consent_required") {
          throw new FreePiError("consent_required: el servidor no registró el consentimiento.", { status: 403, code });
        }
        if (res.status === 403 && code === "denied") throw new LoginDeniedError();
        if (res.status === 410 && code === "expired") throw new LoginTimeoutError();
        if (body?.message === "expired_token" || code === "expired_token") throw new DeviceCodeExpiredError();
        if (code === "access_denied" || (res.status === 502 && code === "upstream_error" && body?.message === "access_denied")) {
          throw new LoginDeniedError();
        }
        if (code === "account_ceiling") {
          throw new FreePiError(errMessage(res, body), { status: res.status, code, body });
        }
        if (res.status === 409 && code === "already_used") throw new LoginAlreadyUsedError();
        if (res.status >= 500 || res.status === 429) {
          networkFailures++;
          if (networkFailures >= 6) throw new FreePiError(errMessage(res, body), { status: res.status, code, body });
          await sleep(Math.max(waitSeconds, 5) * 1000, signal);
          continue;
        }
        throw new FreePiError(errMessage(res, body), { status: res.status, code, body });
      }
    },

    /**
     * Flujo completo GitHub device:
     * start -> /auth/consent -> poll -> guardar token.
     * onCode recibe { user_code, verification_uri, verification_uri_complete, expires_in }.
     */
    async loginDevice({
      consentVersion,
      signupSrc,
      referralCode,
      onCode,
      signal,
      persist = true,
      interval,
      deadline,
      pollTimeoutMs,
      onPending,
      onSlowDown,
    } = {}) {
      if (!consentVersion) throw new Error('Accepted consent version is required.');
      const flow = await api.startDeviceFlow();
      await api.submitAuthConsent({
        sessionId: flow.session_id,
        consentVersion,
        signupSrc,
        referralCode,
      });
      const show = onCode || ((f) => {
        const url = f.verification_uri_complete || f.verification_uri;
        console.error(`Abre ${url} y autoriza el código ${f.user_code}`);
      });
      await show(flow);
      const until = deadline ?? (Date.now() + (Number(flow.expires_in) > 0 ? Number(flow.expires_in) * 1000 : 900_000) - 1000);
      const issued = await api.pollToken({
        endpoint: "/auth/token",
        sessionId: flow.session_id,
        pollSecret: flow.poll_secret,
        interval: interval ?? flow.interval,
        deadline: until,
        timeoutMs: pollTimeoutMs,
        signal,
        onPending,
        onSlowDown,
      });
      if (persist) client.setToken(issued.token);
      return issued.token;
    },

    /**
     * Flujo "Connect this terminal": start (incluye consent) -> poll /auth/connect/poll -> guardar token.
     * onCode recibe { connect_url, confirm_code, expires_in, interval }.
     */
    async loginBrowser({
      consentVersion,
      signupSrc,
      referralCode,
      clientInfo,
      onCode,
      signal,
      persist = true,
      interval,
      deadline,
      pollTimeoutMs = 120_000,
      onPending,
      onSlowDown,
    } = {}) {
      const flow = await api.startConnect({ consentVersion, signupSrc, referralCode, clientInfo });
      const show = onCode || ((f) => {
        console.error(`Abre ${f.connect_url} y confirma el código ${f.confirm_code}`);
      });
      await show(flow);
      const until = deadline ?? (Date.now() + (Number(flow.expires_in) > 0 ? Number(flow.expires_in) * 1000 : 1_800_000) - 1000);
      const issued = await api.pollToken({
        endpoint: "/auth/connect/poll",
        sessionId: flow.session_id,
        pollSecret: flow.poll_secret,
        interval: interval ?? flow.interval,
        deadline: until,
        timeoutMs: pollTimeoutMs,
        signal,
        onPending,
        onSlowDown,
      });
      if (persist) client.setToken(issued.token);
      return issued.token;
    },
  };
  return api;
}
