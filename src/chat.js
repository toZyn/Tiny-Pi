import { randomUUID } from "node:crypto";
import { FreePiError } from "./errors.js";
import { encodeAdContext, parseSSE } from "./util.js";

const CLIENT_ONLY_KEYS = new Set([
  "sessionId",
  "turnId",
  "adContext",
  "headers",
  "timeout",
  "signal",
  "subagent",
  "persist", "includeUsage", "onChunk", "onDelta", "onReasoning",
]);

function splitParams(params = {}) {
  const body = {};
  for (const [k, v] of Object.entries(params)) {
    if (!CLIENT_ONLY_KEYS.has(k) && v !== undefined) body[k] = v;
  }
  return body;
}

export function assembleChunks(chunks) {
  const out = {
    id: undefined,
    object: "chat.completion",
    created: undefined,
    model: undefined,
    message: { role: "assistant", content: "" },
    finish_reason: null,
    usage: undefined,
    chunks,
  };
  const toolCalls = new Map();
  let reasoning = "";
  for (const chunk of chunks) {
    if (!out.id && chunk.id) out.id = chunk.id;
    if (!out.model && chunk.model) out.model = chunk.model;
    if (!out.created && chunk.created) out.created = chunk.created;
    if (chunk.usage) out.usage = chunk.usage;
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
    if (!choice) continue;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === "string") out.message.content += delta.content;
    if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = Number.isInteger(tc.index) ? tc.index : 0;
        let cur = toolCalls.get(index);
        if (!cur) {
          cur = { id: tc.id || "", type: tc.type || "function", function: { name: "", arguments: "" } };
          toolCalls.set(index, cur);
        }
        if (tc.id) cur.id = tc.id;
        if (tc.type) cur.type = tc.type;
        if (tc.function?.name) cur.function.name += tc.function.name;
        if (tc.function?.arguments) cur.function.arguments += tc.function.arguments;
      }
    }
    if (choice.finish_reason) out.finish_reason = choice.finish_reason;
  }
  if (reasoning) out.message.reasoning_content = reasoning;
  if (toolCalls.size) {
    out.message.tool_calls = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);
  }
  if (out.finish_reason === null) out.finish_reason = out.message.tool_calls?.length ? "tool_calls" : "stop";
  return out;
}

export async function collectStream(iterable) {
  const chunks = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return assembleChunks(chunks);
}

export class ChatAPI {
  constructor(client) {
    this.client = client;
  }

  async resolveModel(model) {
    if (model) return model;
    if (this.client.model) return this.client.model;
    if (this.client.defaultModel) return this.client.defaultModel;
    const cv = await this.client.getClientVersion();
    const chosen = cv?.default_model || cv?.models?.[0]?.id || cv?.model || "particle";
    this.client.defaultModel = chosen;
    return chosen;
  }

  buildHeaders(params = {}) {
    const headers = { ...(params.headers || {}) };
    const sessionId = params.sessionId ?? this.client.sessionId;
    if (sessionId && !headers["x-session-id"]) headers["x-session-id"] = String(sessionId);
    if (!headers["x-turn-id"]) headers["x-turn-id"] = params.turnId || randomUUID();
    if (!headers["x-ad-context"]) {
      const ad = params.adContext !== undefined ? params.adContext : this.client.adContext;
      const encoded = encodeAdContext(ad);
      if (encoded) headers["x-ad-context"] = encoded;
    }
    if ((params.subagent ?? this.client.subagent) && !headers["x-freepi-subagent"]) {
      headers["x-freepi-subagent"] = "1";
    }
    return headers;
  }

  async buildBody(params = {}) {
    const body = splitParams(params);
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      throw new Error("messages debe ser un array no vacío");
    }
    body.model = await this.resolveModel(body.model);
    return body;
  }

  /** POST /v1/chat/completions sin streaming. Devuelve la respuesta JSON completa. */
  async complete(params = {}) {
    const body = await this.buildBody({ ...params, stream: false });
    return this.client.request("/v1/chat/completions", {
      method: "POST",
      body,
      headers: this.buildHeaders(params),
      timeout: params.timeout ?? 900_000,
      signal: params.signal,
    });
  }

  /**
   * POST /v1/chat/completions con streaming. Async iterable de chunks JSON de OpenAI.
   * Uso: for await (const chunk of client.chat.stream({ messages })) ...
   */
  async *stream(params = {}) {
    const body = await this.buildBody({ ...params, stream: true });
    if (params.includeUsage) body.stream_options = { ...body.stream_options, include_usage: true };
    const res = await this.client.fetchResponse("/v1/chat/completions", {
      method: "POST",
      body,
      headers: { ...this.buildHeaders(params), Accept: "text/event-stream" },
      timeout: params.timeout ?? 900_000,
      signal: params.signal,
    });
    if (!res.ok) await this.client.throwResponseError(res, "/v1/chat/completions", "POST");
    if (!res.body) throw new FreePiError("La respuesta de streaming no tiene body");
    for await (const data of parseSSE(res.body, params.signal)) {
      if (data === "[DONE]") return;
      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk?.error) {
        throw new FreePiError(chunk.error.message || "Error en streaming", {
          code: chunk.error.code,
          body: chunk,
        });
      }
      yield chunk;
    }
    params.signal?.throwIfAborted();
    throw new FreePiError('The completion stream ended before [DONE].');
  }

  /**
   * Streaming con callbacks y ensamblado final.
   * Devuelve el mismo formato que assembleChunks(...).
   */
  async streamText(params = {}, handlers = {}) {
    const chunks = [];
    const onChunk = handlers.onChunk || params.onChunk;
    const onDelta = handlers.onDelta || params.onDelta;
    const onReasoning = handlers.onReasoning || params.onReasoning;
    for await (const chunk of this.stream(params)) {
      chunks.push(chunk);
      onChunk?.(chunk);
      const delta = chunk.choices?.[0]?.delta;
      if (typeof delta?.content === "string" && delta.content) onDelta?.(delta.content, chunk);
      if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) onReasoning?.(delta.reasoning_content, chunk);
    }
    return assembleChunks(chunks);
  }

  /** Atajo: devuelve solo el texto del asistente. */
  async ask(prompt, params = {}) {
    const messages = Array.isArray(prompt) ? prompt : [...(params.messages || []), { role: "user", content: String(prompt) }];
    const res = await this.complete({ ...params, messages });
    return res?.choices?.[0]?.message?.content ?? "";
  }
}
