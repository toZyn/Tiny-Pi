import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defaultHistoryDir } from "./config.js";

const VALID_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function validateId(id) {
  if (typeof id !== "string" || !VALID_ID.test(id)) {
    throw new Error(`Id de sesión inválido: ${JSON.stringify(id)}`);
  }
  return id;
}

function cleanEntry(entry) {
  if (!entry || typeof entry !== "object") throw new Error("La entrada debe ser un objeto");
  const role = typeof entry.role === "string" && entry.role ? entry.role : "user";
  const out = {
    ...entry,
    id: typeof entry.id === "string" && entry.id ? entry.id : randomUUID(),
    role,
    timestamp: entry.timestamp || new Date().toISOString(),
  };
  return out;
}

async function atomicWrite(path, content) {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  await writeFile(tmp, content, { mode: 0o600 });
  await rename(tmp, path);
}

/**
 * Historial persistente en disco:
 *   <dir>/<sessionId>/meta.json
 *   <dir>/<sessionId>/messages.jsonl
 *
 * Cada línea de messages.jsonl es una entrada JSON (role, content, timestamp, etc.).
 */
export class HistoryStore {
  constructor(opts = {}) {
    this.dir = opts.dir || defaultHistoryDir();
    this.locks = new Map();
  }

  sessionDir(id) {
    validateId(id);
    return join(this.dir, id);
  }

  metaPath(id) {
    return join(this.sessionDir(id), "meta.json");
  }

  messagesPath(id) {
    return join(this.sessionDir(id), "messages.jsonl");
  }

  async _withLock(id, fn) {
    const prev = this.locks.get(id) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    const tail = prev.then(() => next);
    this.locks.set(id, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  async _readJson(path) {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw new Error(`No se pudo leer ${path}: ${err.message}`);
    }
  }

  async _readMessages(id) {
    let raw;
    try {
      raw = await readFile(this.messagesPath(id), "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") return [];
      throw err;
    }
    const out = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // ignora una línea corrupta al final de un archivo interrumpido
      }
    }
    return out;
  }

  async listSessions() {
    let names;
    try {
      names = await readdir(this.dir, { withFileTypes: true });
    } catch (err) {
      if (err?.code === "ENOENT") return [];
      throw err;
    }
    const sessions = [];
    for (const ent of names) {
      if (!ent.isDirectory() || !VALID_ID.test(ent.name)) continue;
      const meta = await this._readJson(join(this.dir, ent.name, "meta.json")).catch(() => null);
      if (meta) sessions.push(meta);
    }
    sessions.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    return sessions;
  }

  async getSession(id) {
    validateId(id);
    const meta = await this._readJson(this.metaPath(id));
    if (!meta) return null;
    const messages = await this._readMessages(id);
    return { meta, messages };
  }

  async requireSession(id) {
    const s = await this.getSession(id);
    if (!s) throw new Error(`No existe la sesión ${id}`);
    return s;
  }

  async createSession(meta = {}) {
    const id = validateId(meta.id || randomUUID());
    const now = new Date().toISOString();
    const record = {
      id,
      title: meta.title ?? "",
      createdAt: meta.createdAt || now,
      updatedAt: meta.updatedAt || now,
      model: meta.model ?? null,
      system: meta.system ?? null,
      messageCount: 0,
      metadata: meta.metadata ?? {},
    };
    return this._withLock(id, async () => {
      const existing = await this._readJson(this.metaPath(id));
      if (existing && !meta.overwrite) throw new Error(`La sesión ${id} ya existe`);
      await mkdir(this.sessionDir(id), { recursive: true, mode: 0o700 });
      await atomicWrite(this.metaPath(id), JSON.stringify(record, null, 2));
      if (meta.overwrite) await writeFile(this.messagesPath(id), "", { mode: 0o600 });
      return record;
    });
  }

  async getOrCreateSession(meta = {}) {
    const id = validateId(meta.id || randomUUID());
    const existing = await this.getSession(id);
    if (existing) return existing.meta;
    return this.createSession({ ...meta, id });
  }

  async updateMeta(id, patch = {}) {
    validateId(id);
    return this._withLock(id, async () => {
      const meta = await this._readJson(this.metaPath(id));
      if (!meta) throw new Error(`No existe la sesión ${id}`);
      const next = {
        ...meta,
        ...patch,
        id: meta.id,
        createdAt: meta.createdAt,
        updatedAt: patch.updatedAt || new Date().toISOString(),
      };
      await atomicWrite(this.metaPath(id), JSON.stringify(next, null, 2));
      return next;
    });
  }

  async addMessages(id, entries) {
    validateId(id);
    const list = Array.isArray(entries) ? entries : [entries];
    const clean = list.map(cleanEntry);
    return this._withLock(id, async () => {
      const meta = await this._readJson(this.metaPath(id));
      if (!meta) throw new Error(`No existe la sesión ${id}`);
      await mkdir(this.sessionDir(id), { recursive: true, mode: 0o700 });
      const payload = clean.map((e) => JSON.stringify(e)).join("\n") + (clean.length ? "\n" : "");
      if (payload) await appendFile(this.messagesPath(id), payload, { mode: 0o600 });
      const nextMeta = {
        ...meta,
        messageCount: (meta.messageCount || 0) + clean.length,
        updatedAt: new Date().toISOString(),
      };
      await atomicWrite(this.metaPath(id), JSON.stringify(nextMeta, null, 2));
      return clean;
    });
  }

  async addMessage(id, entry) {
    const [saved] = await this.addMessages(id, entry);
    return saved;
  }

  async getMessages(id, opts = {}) {
    validateId(id);
    let messages = await this._readMessages(id);
    if (opts.before) {
      const idx = messages.findIndex((m) => m.id === opts.before);
      if (idx !== -1) messages = messages.slice(0, idx);
    }
    if (opts.limit && messages.length > opts.limit) {
      messages = messages.slice(-opts.limit);
    }
    return messages;
  }

  async clearMessages(id) {
    validateId(id);
    return this._withLock(id, async () => {
      const meta = await this._readJson(this.metaPath(id));
      if (!meta) throw new Error(`No existe la sesión ${id}`);
      await writeFile(this.messagesPath(id), "", { mode: 0o600 });
      const nextMeta = { ...meta, messageCount: 0, updatedAt: new Date().toISOString() };
      await atomicWrite(this.metaPath(id), JSON.stringify(nextMeta, null, 2));
      return nextMeta;
    });
  }

  async deleteSession(id) {
    validateId(id);
    return this._withLock(id, async () => {
      await rm(this.sessionDir(id), { recursive: true, force: true });
    });
  }

  async forkSession(id, newId = randomUUID(), patch = {}) {
    validateId(id);
    validateId(newId);
    const src = await this.requireSession(id);
    const now = new Date().toISOString();
    const meta = {
      ...src.meta,
      ...patch,
      id: newId,
      title: patch.title ?? (src.meta.title ? `${src.meta.title} (fork)` : ""),
      createdAt: now,
      updatedAt: now,
      messageCount: src.messages.length,
    };
    await mkdir(this.sessionDir(newId), { recursive: true, mode: 0o700 });
    await atomicWrite(this.metaPath(newId), JSON.stringify(meta, null, 2));
    await writeFile(
      this.messagesPath(newId),
      src.messages.map((m) => JSON.stringify(m)).join("\n") + (src.messages.length ? "\n" : ""),
      { mode: 0o600 },
    );
    return { meta, messages: src.messages };
  }

  async exportSession(id) {
    return this.requireSession(id);
  }

  async importSession(data, opts = {}) {
    const src = data?.meta && data?.messages ? data : { meta: {}, messages: data };
    const id = validateId(opts.id || src.meta.id || randomUUID());
    const now = new Date().toISOString();
    const messages = (src.messages || []).map(cleanEntry);
    const meta = {
      id,
      title: src.meta.title ?? "",
      createdAt: src.meta.createdAt || now,
      updatedAt: now,
      model: src.meta.model ?? null,
      system: src.meta.system ?? null,
      messageCount: messages.length,
      metadata: src.meta.metadata ?? {},
    };
    if (!opts.overwrite) {
      const existing = await this.getSession(id);
      if (existing) throw new Error(`La sesión ${id} ya existe`);
    }
    await mkdir(this.sessionDir(id), { recursive: true, mode: 0o700 });
    await atomicWrite(this.metaPath(id), JSON.stringify(meta, null, 2));
    await writeFile(
      this.messagesPath(id),
      messages.map((m) => JSON.stringify(m)).join("\n") + (messages.length ? "\n" : ""),
      { mode: 0o600 },
    );
    return { meta, messages };
  }

  async search(query, opts = {}) {
    const q = String(query || "").toLowerCase();
    if (!q) return [];
    const sessions = await this.listSessions();
    const hits = [];
    for (const meta of sessions) {
      const messages = await this.getMessages(meta.id).catch(() => []);
      for (const m of messages) {
        const hay = JSON.stringify({
          content: m.content,
          reasoning_content: m.reasoning_content,
          tool_calls: m.tool_calls,
          name: m.name,
        }).toLowerCase();
        if (hay.includes(q)) {
          hits.push({ sessionId: meta.id, title: meta.title, message: m });
          if (opts.limit && hits.length >= opts.limit) return hits;
        }
      }
    }
    return hits;
  }

  async stats() {
    const sessions = await this.listSessions();
    let messages = 0;
    for (const s of sessions) messages += s.messageCount || 0;
    let bytes = 0;
    for (const s of sessions) {
      try {
        bytes += (await stat(this.sessionDir(s.id))).size;
      } catch {}
    }
    return { sessions: sessions.length, messages, bytes, dir: this.dir };
  }
}

export { validateId as validateSessionId };
