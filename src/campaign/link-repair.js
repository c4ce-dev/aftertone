// src/campaign/link-repair.js
//
// Guarantee donate/watch CTAs always end up as working xlink anchors.

import { isDonateCtaText, buildEmailButtonHtml, ALREADY_BUTTON } from './button-stamp.js';
import { normalizeExtractedLinks } from './cta-enforce.js';
import { amountFromCtaText, isXlinkHref, xlinkHref, syncXlinkAmountsFromText } from './xlink-utils.js';

export { amountFromCtaText, xlinkHref, syncXlinkAmountsFromText } from './xlink-utils.js';

const NOT_CTA_LINE = /^(here is what|if we |as of this|i will not|summer is also|americans have|a longtime donor|he put \$)/i;

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** True for standalone CTA lines (▶ chip-in rows), not narrative paragraphs. */
export function isExplicitCtaLine(plainText) {
  const t = String(plainText || '').replace(/\s+/g, ' ').trim();
  if (!t || NOT_CTA_LINE.test(t)) return false;
  if (/^▶/.test(t)) return t.length <= 120;
  if (/^(CHIP IN|DONATE|MATCH|WATCH|DOUBLE|CLICK HERE|GIVE NOW|CONTRIBUTE)/i.test(t) && t.length <= 100) {
    return true;
  }
  if (t === t.toUpperCase() && /[A-Z]/.test(t) && t.length <= 80 && isDonateCtaText(t)) return true;
  return false;
}

/** href="#" / empty / bogus — replace with xlink before sanitize. */
export function repairPlaceholderHrefs(html) {
  if (!html) return '';
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner) => {
    const hrefMatch = attrs.match(/href\s*=\s*(["'])([^"']*)\1/i);
    const href = hrefMatch?.[2]?.trim() ?? '';
    if (isXlinkHref(href)) return full;
    const bogus = !href || href === '#' || /^#+$/i.test(href);
    if (!bogus) return full;
    const text = stripTags(inner);
    if (!isExplicitCtaLine(text) && !isDonateCtaText(text)) return full;
    const amount = amountFromCtaText(text);
    const tag = xlinkHref(amount);
    const cleaned = attrs.replace(/\s*href\s*=\s*["'][^"']*["']/i, '').trim();
    return `<a href="${tag}"${cleaned ? ` ${cleaned}` : ''}>${inner}</a>`;
  });
}

/** Wrap bare ▶ / CHIP IN paragraphs — preserve inner <strong>/<em> from Word. */
export function wrapLinklessCtaLines(html) {
  if (!html) return '';
  return html.replace(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi, (full, attrs, inner) => {
    if (/<a\b/i.test(inner)) return full;
    if (ALREADY_BUTTON.test(full)) return full;
    const text = stripTags(inner);
    if (!isExplicitCtaLine(text)) return full;
    const href = xlinkHref(amountFromCtaText(text));
    const labelHtml = /<strong|<em|<u/i.test(inner) ? inner : `<strong>${text}</strong>`;
    return `<p${attrs}><a href="${href}">${labelHtml}</a></p>`;
  });
}

/**
 * Word underline → bold + inline donate link.
 *
 * Doc convention: an underlined phrase in the .docx is an inline CTA that
 * should render as `<a href="xlinkx"><strong>…</strong></a>` in the email.
 * The first two rules handle the case where the `<u>` is already inside an
 * `<a>` (preserve the link, swap underline for bold). The third rule —
 * standalone `<u>X</u>` — wraps in a default xlinkx anchor so the link
 * stamp lands without manual editing. The render-time donate-URL builder
 * resolves `xlinkx` to the campaign's donation URL.
 *
 * Skipped:
 *   • Empty / whitespace-only underline runs
 *   • Underlines whose stripped text is shorter than 2 chars (just symbols)
 */
export function normalizeUnderlineToBold(html) {
  if (!html) return '';
  let out = html
    // <a><u>X</u></a>          → <a><strong>X</strong></a>
    .replace(/<a\b([^>]*)>\s*<u>([\s\S]*?)<\/u>\s*<\/a>/gi, '<a$1><strong>$2</strong></a>')
    // <a><strong><u>X</u></strong></a> → <a><strong>X</strong></a>
    .replace(/<a\b([^>]*)>\s*<strong>\s*<u>([\s\S]*?)<\/u>\s*<\/strong>\s*<\/a>/gi, '<a$1><strong>$2</strong></a>')
    // Standalone <u>X</u> → <a href="xlinkx"><strong>X</strong></a>
    // (matches the writer's doc-underline-is-a-donate-link convention)
    .replace(/<u\b[^>]*>([\s\S]*?)<\/u>/gi, (full, inner) => {
      const text = String(inner).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
      // Skip empty / trivial underlines (Word sometimes emits decorative ones)
      if (text.length < 2) return `<strong>${inner}</strong>`;
      // Already bold inside? keep it bold but still link.
      const innerBolded = /<strong\b/i.test(inner) ? inner : `<strong>${inner}</strong>`;
      return `<a href="xlinkx">${innerBolded}</a>`;
    });
  return out;
}

/** Linkify inline donate phrases in prose (P.S. underlines, "chip in any amount", etc.). */
export function linkifyInlineCtaPhrases(html) {
  if (!html) return '';
  const patterns = [
    /\b(Chip in to the [^.<]{5,90}?(?:today|now|\.|—|–|-))/gi,
    /\b(chip in any amount(?:\s*,?\s*right now)?)/gi,
    /\b(Match your gift(?:\s+before[^.<]{0,40})?)/gi,
    /\b(right now,?\s+before the door closes)/gi,
    /\b(Double your gift below\s*—\s*before midnight\.?)/gi,
    /\b(give to the [^.<]{5,80}?Defense Fund[^.<]{0,40})/gi,
    /\b(WATCH THE VIDEO AND CHIP IN \$[\d]+[^.<]{0,60})/gi,
  ];
  let out = html;
  for (const re of patterns) {
    out = out.replace(re, (match, _g, offset, whole) => {
      const before = whole.slice(0, offset);
      if (/<a\b[^>]*>(?:(?!<\/a>)[\s\S])*$/i.test(before)) return match;
      const phrase = match.replace(/[.—–-]+$/, '').trim();
      if (!phrase || phrase.length < 8) return match;
      const href = xlinkHref(amountFromCtaText(phrase));
      return `<a href="${href}"><strong>${phrase}</strong></a>`;
    });
  }
  return out;
}

function linkKey(text) {
  return stripTags(text).toLowerCase().replace(/[^a-z0-9$]+/g, '').replace(/^▶/, '');
}

/** Rebuild links[] from xlink anchors + explicit CTA lines when registry was lost. */
export function inferLinksFromHtml(html) {
  if (!html) return [];
  const byKey = new Map();

  const anchorRe = /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const text = stripTags(m[2]);
    if (!text || text.length < 4) continue;
    if (!isExplicitCtaLine(text) && !isDonateCtaText(text)) continue;
    const key = linkKey(text);
    if (byKey.has(key)) continue;
    const amountFromHref = m[1].match(/^xlink(\d+)x$/i);
    byKey.set(key, {
      text,
      url: m[1],
      amount: amountFromHref ? Number(amountFromHref[1]) : amountFromCtaText(text),
      type: /watch/i.test(text) ? 'watch' : 'donation',
    });
  }

  html.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_full, inner) => {
    if (/<a\b/i.test(inner)) return _full;
    const text = stripTags(inner);
    if (!isExplicitCtaLine(text)) return _full;
    const key = linkKey(text);
    if (byKey.has(key)) return _full;
    byKey.set(key, {
      text,
      url: xlinkHref(amountFromCtaText(text)),
      amount: amountFromCtaText(text),
      type: /watch/i.test(text) ? 'watch' : 'donation',
    });
    return _full;
  });

  return normalizeExtractedLinks([...byKey.values()]);
}

/** Merge inferred links with any existing registry (inferred fills gaps). */
export function ensureCampaignLinks(campaign) {
  campaign.base = campaign.base || {};
  const existing = normalizeExtractedLinks(campaign.base.links || []);
  if (existing.length) {
    campaign.base.links = existing;
    return existing;
  }
  const combined = `${campaign.base.bodyHtml || ''}\n${campaign.base.psHtml || ''}`;
  campaign.base.links = inferLinksFromHtml(combined);
  return campaign.base.links;
}
