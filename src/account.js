export class AccountAPI {
  constructor(client) {
    this.client = client;
  }

  /** GET /me */
  async me(opts = {}) {
    return this.client.request("/me", {
      headers: opts.features ? { "x-freepi-features": opts.features } : undefined,
      timeout: 15_000,
      signal: opts.signal,
    });
  }

  /** GET /me/stats */
  async stats(opts = {}) {
    return this.client.request("/me/stats", { timeout: 15_000, signal: opts.signal });
  }

  /** POST /me/consent */
  async submitConsent(consentVersion = this.client.consentVersion) {
    return this.client.request("/me/consent", {
      method: "POST",
      body: { consent_version: consentVersion },
      timeout: 15_000,
    });
  }

  /** POST /me/redeem */
  async redeem(code) {
    return this.client.request("/me/redeem", {
      method: "POST",
      body: { code: String(code ?? "").trim() },
      timeout: 20_000,
      redirect: "error",
    });
  }

  /** GET /me/referral */
  async referral() {
    return this.client.request("/me/referral", { timeout: 15_000 });
  }

  /** GET /me/referral/status */
  async referralStatus() {
    return this.client.request("/me/referral/status", { timeout: 15_000 });
  }

  /** POST /me/referral/opt-in */
  async referralOptIn(optIn) {
    return this.client.request("/me/referral/opt-in", {
      method: "POST",
      body: { opt_in: Boolean(optIn) },
      timeout: 15_000,
    });
  }

  /** GET /me/referral/leaderboard */
  async referralLeaderboard() {
    return this.client.request("/me/referral/leaderboard", { timeout: 15_000 });
  }

  /** GET /me/gift-codes (solo cuentas owner; el servidor responde 403 al resto). */
  async listGiftCodes() {
    return this.client.request("/me/gift-codes", { timeout: 15_000, redirect: "error" });
  }

  /** POST /me/gift-codes */
  async createGiftCode(credits) {
    return this.client.request("/me/gift-codes", {
      method: "POST",
      body: { credits },
      timeout: 15_000,
      redirect: "error",
    });
  }

  /** POST /bug-reports */
  async bugReport(description, opts = {}) {
    const body = {
      description: String(description ?? "").trim(),
      session_id: opts.sessionId ?? this.client.sessionId,
      cli_version: this.client.clientVersion,
      ...(opts.model ? { model: opts.model } : {}),
      client: opts.client || "cli",
    };
    if (!body.description) throw new Error("description requerida");
    if (body.description.length > 4000) throw new Error("description supera 4000 caracteres");
    return this.client.request("/bug-reports", {
      method: "POST",
      body,
      timeout: 15_000,
    });
  }

  /** POST /bug-reports con prefijo [feedback]. */
  async feedback(text, opts = {}) {
    const description = `[feedback] ${String(text ?? "").trim()}`;
    if (description.length > 4000) throw new Error("feedback supera 4000 caracteres (prefijo incluido)");
    return this.bugReport(description, opts);
  }

  /** POST /me/signup-src */
  async signupSrc(signupSrc) {
    return this.client.request("/me/signup-src", {
      method: "POST",
      body: { signup_src: signupSrc },
      timeout: 10_000,
      redirect: "error",
    });
  }

  /** POST /session/reset: libera un lease de sesión atascado. */
  async sessionReset() {
    return this.client.request("/session/reset", {
      method: "POST",
      timeout: 15_000,
      redirect: "error",
    });
  }

  /** GET /me/year-recap */
  async yearRecap() {
    return this.client.request("/me/year-recap", { timeout: 10_000 });
  }

  /** POST /me/year-recap/event */
  async yearRecapEvent(event) {
    return this.client.request("/me/year-recap/event", {
      method: "POST",
      body: { event, session_id: this.client.sessionId },
      timeout: 10_000,
    });
  }

  /** POST /telemetry/funnel (best-effort). */
  async reportFunnel(event, sessionId) {
    try {
      return await this.client.request("/telemetry/funnel", {
        method: "POST",
        body: { event, ...(sessionId ? { session_id: sessionId } : {}) },
        auth: Boolean(await this.client.getToken({ required: false })),
        timeout: 3000,
        redirect: "error",
      });
    } catch {
      return null;
    }
  }

  /** POST /telemetry/* genérico. */
  async telemetry(name, body, opts = {}) {
    try {
      return await this.client.request(`/telemetry/${name}`, {
        method: "POST",
        body,
        timeout: 4000,
        signal: opts.signal,
      });
    } catch (err) {
      if (opts.bestEffort) return null;
      throw err;
    }
  }

  /** GET /blog/posts (público). */
  async blogPosts() {
    return this.client.request("/blog/posts", { auth: false, timeout: 15_000 });
  }

  /** GET /health (público). */
  async health() {
    return this.client.request("/health", { auth: false, timeout: 10_000 });
  }

  /** GET /health/deep (público; puede responder 503 con body JSON). */
  async healthDeep(opts = {}) {
    return this.client.request("/health/deep", {
      auth: false,
      timeout: 10_000,
      signal: opts.signal,
      raw: opts.raw,
    });
  }
}
