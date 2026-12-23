import { randomUUID } from 'node:crypto';
import { AccountAPI } from './account.js';
import { AdsAPI } from './ads.js';
import { VideoAPI } from './video.js';
import { createAuthAPI } from './auth.js';
import { ChatAPI } from './chat.js';
import { ToolsAPI } from './tools.js';
import { HistoryStore } from './history.js';
import { FreePiError, UnauthorizedError } from './errors.js';
import { DEFAULT_CLIENT_VERSION, DEFAULT_CONSENT_VERSION, resolveBaseUrl } from './config.js';
import { combineSignals } from './util.js';

export * from './errors.js';
export { HistoryStore } from './history.js';
export { collectStream, assembleChunks } from './chat.js';

function siteName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(name) || name.includes('--')) throw new TypeError('Invalid site name.');
  return name;
}

export class TinyPi {
  #token;
  #activeSessions = new Set();
  constructor({ token, getToken, baseUrl = resolveBaseUrl(), clientVersion = DEFAULT_CLIENT_VERSION,
    consentVersion = DEFAULT_CONSENT_VERSION, fetchImpl = fetch, history = new HistoryStore(), model, sessionId = randomUUID() } = {}) {
    const url = new URL(baseUrl);
    if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      throw new TypeError('Use HTTPS or a local HTTP test server.');
    }
    this.baseUrl = url.origin;
    this.#token = token;
    this.tokenProvider = getToken;
    Object.assign(this, { clientVersion, consentVersion, fetchImpl, history, model, sessionId, adContext: 'none' });
    this.auth = createAuthAPI(this);
    this.account = new AccountAPI(this);
    this.chat = new ChatAPI(this);
    this.tools = new ToolsAPI(this);
    this.ads = new AdsAPI(this);
    this.video = new VideoAPI(this);
    this.skills = { lookup: (selector, { signal } = {}) => this.request('/tools/skills', {
      method: 'POST', signal, body: { ...selector, client: 'cli', version: this.clientVersion, platform: process.platform, tools: [], stacks: [] },
    }) };
    this.sites = {
      config: () => this.request('/sites/config', { auth: false }),
      list: () => this.request('/sites'),
      publish: (spec, { confirm, signal } = {}) => {
        if (confirm !== true) throw new TypeError('Public publishing requires confirmation.');
        siteName(spec?.name);
        if (!Array.isArray(spec.files) || !spec.files.some(file => file?.path === 'index.html')) throw new TypeError('Supply explicit site files including index.html.');
        return this.request('/sites/publish', { method: 'POST', body: { ...spec, kind: 'site' }, signal });
      },
      collections: (name, { signal } = {}) => this.request(`/sites/${siteName(name)}/data`, { signal }),
      rows: (name, collection, { limit = 20, cursor, signal } = {}) => {
        if (typeof collection !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(collection)) throw new TypeError('Invalid collection name.');
        const query = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) });
        return this.request(`/sites/${siteName(name)}/data/${collection}?${query}`, { signal });
      },
      detail: name => this.request(`/sites/${siteName(name)}`),
      rollback: (name, versionId) => this.request(`/sites/${siteName(name)}/rollback`, { method: 'POST', body: { versionId } }),
      unpublish: (name, { confirm } = {}) => {
        if (confirm !== true) throw new TypeError('Unpublishing requires confirmation.');
        return this.request(`/sites/${siteName(name)}`, { method: 'DELETE' });
      },
    };
  }
  setToken(token) { this.#token = token; }
  async getToken({ required = true } = {}) {
    const token = this.#token ?? await this.tokenProvider?.();
    if (!token && required) throw new UnauthorizedError('A FreePi session token is required. Sign in with GitHub first.');
    return token;
  }
  async fetchResponse(path, { method = 'GET', body, headers, auth = true, timeout = 30_000, signal } = {}) {
    const url = new URL(path, this.baseUrl);
    if (url.origin !== this.baseUrl || url.username || url.password) throw new TypeError('Only same-origin API requests are supported.');
    const h = new Headers(headers);
    h.delete('authorization');
    if (auth) h.set('x-client-version', this.clientVersion);
    if (auth) h.set('authorization', `Bearer ${await this.getToken()}`);
    if (body !== undefined) h.set('content-type', 'application/json');
    return this.fetchImpl(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: combineSignals(timeout, signal) });
  }
  async throwResponseError(res) {
    const body = await res.json().catch(() => undefined);
    const code = body?.code ?? body?.error?.code ?? (typeof body?.error === 'string' ? body.error : undefined);
    throw new FreePiError(`FreePi HTTP ${res.status}${code ? ` (${code})` : ''}`, { status: res.status, code, body, headers: res.headers });
  }
  async request(path, opts = {}) {
    const res = await this.fetchResponse(path, opts);
    if (opts.raw) return res;
    if (!res.ok) await this.throwResponseError(res);
    if ([204, 205].includes(res.status)) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  getClientVersion() { return this.request('/client-version', { auth: false }); }
  async listModels({ freeOnly = false, unlimitedOnly = false } = {}) {
    const { models = [] } = await this.getClientVersion();
    return models.filter(m => !freeOnly && !unlimitedOnly || m.unavailable !== true &&
      (unlimitedOnly ? m.access === 'free_unlimited' : ['free', 'free_unlimited'].includes(m.access) || (!m.access && m.free === true)));
  }
  listSessions() { return this.history.listSessions(); }
  resetSession() { return this.account.sessionReset(); }
  async send(sessionId, content, { onDelta, signal, ...params } = {}) {
    if (this.#activeSessions.has(sessionId)) throw new FreePiError('A turn is already running for this session.', { code: 'session_busy' });
    this.#activeSessions.add(sessionId);
    try {
      return await this.#sendTurn(sessionId, content, { onDelta, signal, ...params });
    } finally {
      this.#activeSessions.delete(sessionId);
    }
  }
  async #sendTurn(sessionId, content, { onDelta, signal, ...params }) {
    const { meta, messages } = await this.history.requireSession(sessionId);
    const user = { role: 'user', content };
    const history = messages.map(({ id, timestamp, ...message }) => message);
    const payload = { model: meta.model ?? undefined, ...params, signal, sessionId, messages: [
      ...(meta.system ? [{ role: 'system', content: meta.system }] : []), ...history, user,
    ] };
    const result = onDelta ? await this.chat.streamText(payload, { onDelta }) : await this.chat.complete(payload);
    const message = onDelta ? result.message : result.choices?.[0]?.message;
    if (!message) throw new FreePiError('No assistant message in the response.');
    await this.history.addMessages(sessionId, [user, message]);
    return result;
  }
}
export default TinyPi;
