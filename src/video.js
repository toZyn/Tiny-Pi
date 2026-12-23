import { randomBytes } from 'node:crypto';

function jobPath(id) {
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) throw new TypeError('Invalid video job ID.');
  return `/tools/video/${id}`;
}

export class VideoAPI {
  constructor(client) { this.client = client; }
  enabled({ signal } = {}) { return this.client.request('/tools/video/enabled', { signal }); }
  models({ signal } = {}) { return this.client.request('/tools/video/models', { signal }); }
  quote(spec, { signal } = {}) {
    return this.client.request('/tools/video/quote', { method: 'POST', body: spec, signal });
  }
  submit(spec, { confirmedPriceCredits, confirmedPaidWith, signal } = {}) {
    if (!Number.isSafeInteger(confirmedPriceCredits) || confirmedPriceCredits <= 0) {
      throw new TypeError('Submitting a video requires explicit price confirmation.');
    }
    if (confirmedPaidWith !== undefined && !['purchased', 'premium'].includes(confirmedPaidWith)) throw new TypeError('Invalid credit wallet.');
    const body = { ...spec, confirmed_price_credits: confirmedPriceCredits, confirmed_paid_with: confirmedPaidWith };
    return this.client.request('/tools/video', { method: 'POST', body, signal, timeout: 120_000,
      headers: { 'x-freepi-video-confirmation': randomBytes(16).toString('hex') } });
  }
  status(id, { signal } = {}) { return this.client.request(jobPath(id), { signal }); }
  async download(id, { signal } = {}) {
    const response = await this.client.fetchResponse(`${jobPath(id)}/file`, { signal, timeout: 120_000 });
    if (!response.ok) await this.client.throwResponseError(response);
    return response;
  }
}
