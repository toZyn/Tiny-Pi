import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FreePiError } from "./errors.js";
import { mimeForPath, randomHex, sleep, slugify } from "./util.js";

const MEDIA_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

async function loadImageFile(filePath) {
  const abs = resolve(filePath);
  const buf = await readFile(abs);
  const media = mimeForPath(abs);
  if (!MEDIA_EXT[media]) throw new Error(`Tipo de imagen no soportado para ${filePath}: ${media}`);
  return { abs, buf, media_type: media };
}

async function writeUnique(dir, filename, data) {
  await mkdir(dir, { recursive: true });
  const fh = await open(join(dir, filename), "wx", 0o644);
  try {
    await fh.writeFile(data);
  } finally {
    await fh.close();
  }
  return join(dir, filename);
}

export class ToolsAPI {
  constructor(client) {
    this.client = client;
  }

  async _post(path, body, opts = {}) {
    return this.client.request(path, {
      method: "POST",
      body,
      headers: opts.headers,
      timeout: opts.timeout ?? 180_000,
      signal: opts.signal,
      redirect: "error",
    });
  }

  /** POST /tools/web-search. sponsored=true pide además la línea patrocinada. */
  async webSearch({ query, num_results, sponsored = false, signal } = {}) {
    const headers = sponsored
      ? { "x-sponsored-ok": "1", "x-sponsored-link": "1" }
      : { "x-ad-context": "none" };
    return this._post("/tools/web-search", { query, ...(num_results !== undefined ? { num_results } : {}) }, { headers, timeout: 60_000, signal });
  }

  /** POST /tools/docs */
  async docsLookup({ library, query, library_id, signal } = {}) {
    return this._post(
      "/tools/docs",
      { library, query, ...(library_id ? { library_id } : {}) },
      { timeout: 60_000, signal },
    );
  }

  /** POST /tools/image (devuelve image_b64, media_type, cost_usd, model). */
  async generateImage({ prompt, aspect_ratio, signal } = {}) {
    return this._post(
      "/tools/image",
      { prompt, ...(aspect_ratio ? { aspect_ratio } : {}) },
      { timeout: 180_000, signal },
    );
  }

  async generateImageToFile({ prompt, aspect_ratio, name, dir = process.cwd(), signal } = {}) {
    const data = await this.generateImage({ prompt, aspect_ratio, signal });
    const ext = MEDIA_EXT[data.media_type];
    if (!ext) throw new Error(`media_type no soportado: ${data.media_type}`);
    const buf = Buffer.from(data.image_b64 || "", "base64");
    if (!buf.length) throw new Error("El servidor devolvió una imagen vacía");
    const filename = `${slugify(name || prompt)}-${randomBytes(3).toString("hex")}.${ext}`;
    const absPath = await writeUnique(join(resolve(dir), "images"), filename, buf);
    const relPath = `images/${filename}`;
    return { ...data, path: relPath, absPath, bytes: buf.length };
  }

  /** POST /tools/vision */
  async vision({ image_b64, media_type, question, signal } = {}) {
    return this._post(
      "/tools/vision",
      { image_b64, media_type, question },
      { timeout: 120_000, signal },
    );
  }

  async visionFile(filePath, question, opts = {}) {
    const img = await loadImageFile(filePath);
    return this.vision({
      image_b64: img.buf.toString("base64"),
      media_type: img.media_type,
      question,
      signal: opts.signal,
    });
  }

  /** POST /tools/svg o /tools/svg/jobs con polling. */
  async imageToSvg({ image_b64, media_type, style = "precise", max_tokens, signal } = {}) {
    const data = await this._mediaJob(
      "/tools/svg",
      {
        image_b64,
        media_type,
        style,
        ...(max_tokens !== undefined ? { max_tokens } : {}),
      },
      signal,
    );
    return data;
  }

  async imageToSvgFile(filePath, opts = {}) {
    const img = await loadImageFile(filePath);
    const data = await this.imageToSvg({
      image_b64: img.buf.toString("base64"),
      media_type: img.media_type,
      style: opts.style,
      max_tokens: opts.max_tokens,
      signal: opts.signal,
    });
    if (!data?.svg) throw new Error("El servidor devolvió un SVG vacío");
    const filename = `${slugify(filePath)}-${randomBytes(3).toString("hex")}.svg`;
    const absPath = await writeUnique(join(resolve(opts.dir || process.cwd()), "svgs"), filename, data.svg);
    return { ...data, path: `svgs/${filename}`, absPath };
  }

  /** POST /tools/tweet */
  async draftTweet({ spark, num_candidates, top_k, temperature, signal } = {}) {
    return this._mediaJob(
      "/tools/tweet",
      {
        spark,
        ...(num_candidates !== undefined ? { num_candidates } : {}),
        ...(top_k !== undefined ? { top_k } : {}),
        ...(temperature !== undefined ? { temperature } : {}),
      },
      signal,
    );
  }

  /**
   * POST /tools/stack: top_tools, model_recommendations, track_product,
   * list_tracked, untrack_product, product_report.
   */
  async stack({ tool, arguments: args = {}, call_id } = {}, opts = {}) {
    return this._post(
      "/tools/stack",
      { tool, arguments: args, call_id: call_id || randomUUID() },
      { timeout: opts.timeout ?? 90_000, signal: opts.signal },
    );
  }

  /** GET /tools/data/search (tokens de bots; puede no estar disponible para cuentas normales). */
  async dataSearch({ q, platform } = {}, opts = {}) {
    const qs = new URLSearchParams();
    qs.set("q", q ?? "");
    if (platform) qs.set("platform", platform);
    return this.client.request(`/tools/data/search?${qs}`, {
      timeout: 30_000,
      signal: opts.signal,
    });
  }

  /** POST /tools/data/call */
  async dataCall({ service, params = {}, call_id, max_price_micros }, opts = {}) {
    return this._post(
      "/tools/data/call",
      { service, params, call_id: call_id || randomUUID(), max_price_micros },
      { timeout: opts.timeout ?? 120_000, signal: opts.signal },
    );
  }

  /**
   * Flujo de jobs de media del CLI:
   * POST /tools/{svg,tweet}/jobs?wait=20 -> 202 {job_id, poll_url}
   * fallback a POST /tools/{svg,tweet} si el endpoint de jobs no existe.
   */
  async _mediaJob(path, body, signal, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? 8 * 60_000;
    const deadline = Date.now() + timeoutMs;
    const timeout = () => Math.max(1000, deadline - Date.now());
    const submit = (p) =>
      this.client.fetchResponse(p, {
        method: "POST",
        body,
        timeout: timeout(),
        signal,
        redirect: "error",
      });

    let res = await submit(`${path}/jobs?wait=20`);
    if (res.status === 404) {
      const j = await res.clone().json().catch(() => null);
      const code = j?.error?.code ?? j?.code;
      if (code !== "job_not_found") {
        res = await submit(path);
      }
    }

    let guard = 0;
    while (res.status === 202) {
      if (++guard > 200) throw new Error("Demasiadas respuestas 202 en el job de media");
      const j = await res.json().catch(() => null);
      const jobId = j?.job_id;
      const pollUrl = typeof j?.poll_url === "string" && j.poll_url ? j.poll_url : `${path}/jobs/${jobId ?? ""}`;
      for (;;) {
        if (signal?.aborted) throw signal.reason ?? new Error("Aborted");
        if (Date.now() >= deadline) throw new FreePiError("Timeout esperando el job de media", { code: "timeout" });
        try {
          res = await this.client.fetchResponse(`${pollUrl}?wait=25`, {
            method: "GET",
            timeout: timeout(),
            signal,
            redirect: "error",
          });
          break;
        } catch (err) {
          if (signal?.aborted || Date.now() >= deadline) throw err;
          await sleep(2000, signal);
        }
      }
    }
    if (!res.ok) await this.client.throwResponseError(res, path, "POST");
    return res.json();
  }
}
