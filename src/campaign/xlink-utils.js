// Typed CTA placeholders. No dollar amounts.
//
//   xlink-stream    xlink-tickets    xlink-merch
//   xlink-presave   xlink-watch      xlink-follow
//   xlinkx          → campaign.primaryCta (default stream)

import { CTA_TYPES } from './schema.js';

export const CTA_TYPE_SET = new Set(CTA_TYPES);

export const XLINK_TOKEN_SOURCE = 'xlink(?:-[a-z]+|x)';
export const XLINK_HREF_RE = /^xlink(?:-([a-z]+)|x)$/i;
export const XLINK_TOKEN_RE = /xlink(?:-([a-z]+)|x)/gi;

export function ctaTypeFromText(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(ticket|tour|on-?sale|show)\b/.test(t)) return 'tickets';
  if (/\b(merch|shop|store|vinyl|tee)\b/.test(t)) return 'merch';
  if (/\b(pre-?save|presave)\b/.test(t)) return 'presave';
  if (/\b(watch|video|premiere|youtube)\b/.test(t)) return 'watch';
  if (/\b(follow|subscribe|instagram|social)\b/.test(t)) return 'follow';
  if (/\b(stream|listen|spotify|apple music|play)\b/.test(t)) return 'stream';
  return null;
}

export function xlinkHref(type = 'stream') {
  const t = CTA_TYPE_SET.has(type) ? type : 'stream';
  return `xlink-${t}`;
}

export function parseXlinkHref(href) {
  const m = XLINK_HREF_RE.exec(String(href || '').trim());
  if (!m) return null;
  const type = (m[1] || 'stream').toLowerCase();
  return { type: CTA_TYPE_SET.has(type) ? type : 'stream' };
}

export function isXlinkHref(href) {
  return XLINK_HREF_RE.test(String(href || '').trim());
}

/** Kept so older callers compile — amounts are gone. */
export function amountFromCtaText() {
  return null;
}

export function isRecurringCtaText() {
  return false;
}

export function syncXlinkAmountsFromText(html) {
  return html || '';
}

export function syncXlinkTypesFromText(html, fallbackType = 'stream') {
  if (!html) return '';
  return html.replace(
    /<a\b([^>]*\bhref\s*=\s*["'])(xlink(?:-[a-z]+|x))(["'][^>]*>)>([\s\S]*?)<\/a>/gi,
    (full, pre, href, post, inner) => {
      const inferred = ctaTypeFromText(inner.replace(/<[^>]+>/g, ' ')) || fallbackType;
      const next = xlinkHref(inferred);
      if (next.toLowerCase() === href.toLowerCase()) return full;
      return `<a${pre}${next}${post}>${inner}</a>`;
    },
  );
}
