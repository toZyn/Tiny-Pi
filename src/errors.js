// Errores tipados del cliente FreePi.
export class FreePiError extends Error {
  constructor(message, opts = {}) {
    super(message, opts.cause ? { cause: opts.cause } : undefined);
    this.name = "FreePiError";
    this.status = opts.status ?? 0;
    this.code = opts.code ?? "";
    this.body = opts.body;
    this.headers = opts.headers;
    this.url = opts.url;
    this.method = opts.method;
  }

  get isUnauthorized() {
    return this.status === 401;
  }

  get isUpgradeRequired() {
    return this.status === 426 || this.code === "upgrade_required";
  }

  get isRateLimited() {
    return this.status === 429 || this.code === "rate_limited";
  }
}

export class UnauthorizedError extends FreePiError {
  constructor(message = "No hay token de FreePi. Haz login o pasa { token } al cliente.", opts = {}) {
    super(message, { ...opts, status: 401 });
    this.name = "UnauthorizedError";
  }
}

export class LoginDeniedError extends FreePiError {
  constructor(message = "El usuario canceló el inicio de sesión.", opts = {}) {
    super(message, { ...opts, code: opts.code ?? "login_denied" });
    this.name = "LoginDeniedError";
  }
}

export class LoginTimeoutError extends FreePiError {
  constructor(message = "El inicio de sesión expiró.", opts = {}) {
    super(message, { ...opts, code: opts.code ?? "login_timeout" });
    this.name = "LoginTimeoutError";
  }
}

export class DeviceCodeExpiredError extends FreePiError {
  constructor(message = "El código de dispositivo de GitHub expiró.", opts = {}) {
    super(message, { ...opts, code: opts.code ?? "expired_token" });
    this.name = "DeviceCodeExpiredError";
  }
}

export class PollAbortedError extends FreePiError {
  constructor(message = "Polling cancelado.", opts = {}) {
    super(message, { ...opts, code: opts.code ?? "poll_aborted" });
    this.name = "PollAbortedError";
  }
}

export class LoginAlreadyUsedError extends FreePiError {
  constructor(message = "El inicio de sesión ya se entregó una vez (409 already_used).", opts = {}) {
    super(message, { ...opts, code: opts.code ?? "already_used" });
    this.name = "LoginAlreadyUsedError";
  }
}

export class GuestUnavailableError extends FreePiError {
  constructor(message = "El trial de invitado no está disponible.", opts = {}) {
    super(message, { ...opts, code: opts.code ?? "guest_unavailable" });
    this.name = "GuestUnavailableError";
    this.reason = opts.reason;
  }
}
