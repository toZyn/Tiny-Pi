import { deviceReport } from './config.js';

export class AdsAPI {
  #ads = new WeakMap();
  constructor(client) { this.client = client; }

  async next({ slot = 'banner', ownOnly = true, trigger, turnId, sessionId = this.client.sessionId, layout, directClicks = false, gravityContext, signal } = {}) {
    if (!['banner', 'inline'].includes(slot)) throw new TypeError('Invalid ad slot.');
    if (trigger !== undefined && !['launch', 'user_message', 'turn_end'].includes(trigger)) throw new TypeError('Invalid ad trigger.');
    if (gravityContext !== undefined && (!/^[\w-]{1,10923}$/.test(gravityContext) || typeof gravityContext !== 'string')) throw new TypeError('Invalid Gravity context.');
    const { timezone, locale } = deviceReport();
    const query = new URLSearchParams({ slot, ...(ownOnly ? { own_only: '1' } : {}) });
    const ad = await this.client.request(`/ads/next?${query}`, { signal, timeout: 6500, headers: {
      'x-session-id': sessionId, 'x-ad-context': 'none', 'x-client-os': process.platform, 'x-client-arch': process.arch,
      ...(timezone ? { 'x-client-timezone': timezone } : {}), ...(locale ? { 'x-client-locale': locale } : {}),
      ...(trigger ? { 'x-ad-trigger': trigger } : {}), ...(turnId ? { 'x-turn-id': turnId } : {}),
      ...(layout ? { 'x-ad-layout': layout } : {}), ...(directClicks ? { 'x-ad-clicks': 'direct' } : {}),
      ...(gravityContext ? { 'x-gravity-context': gravityContext } : {}),
    } });
    if (!ad) return null;
    if (typeof ad.ad_id !== 'string' || typeof ad.click_token !== 'string') throw new TypeError('Invalid ad response.');
    this.#ads.set(ad, { sessionId, directClicks, source: ad.source, adId: ad.ad_id, clickToken: ad.click_token });
    return ad;
  }

  reportRendered(ad, { rendered, gravityPixelAttempted = false, signal } = {}) {
    if (rendered !== true) throw new TypeError('An actually rendered FreePi ad is required.');
    return this.#report(ad, { ...(gravityPixelAttempted ? { imp_fired: true } : {}) }, signal);
  }

  reportClick(ad, { clicked, signal } = {}) {
    if (clicked !== true || !this.#ads.get(ad)?.directClicks) throw new TypeError('A user click in direct-click mode is required.');
    return this.#report(ad, { clicked: true }, signal);
  }

  #report(ad, fields, signal) {
    const record = this.#ads.get(ad);
    if (!record || (fields.imp_fired && record.source !== 'gravity')) throw new TypeError('Invalid ad event.');
    return this.client.request('/ads/impression', { method: 'POST', headers: { 'x-session-id': record.sessionId },
      body: { ad_id: record.adId, click_token: record.clickToken, ...fields }, timeout: 6500, signal });
  }
}
