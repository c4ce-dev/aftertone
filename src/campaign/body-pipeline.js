// src/campaign/body-pipeline.js
//
// Single idempotent pipeline for body/ps HTML after extraction or batch apply.
// Fixes missing hrefs, normalizes xlinks, sanitizes, stamps buttons, bolds links.

import { sanitizeBodyLinks } from './sanitize.js';
import { stripGreetingSignaturePs } from './render.js';
import {
  stampDonateButtons,
  isDonateCtaText,
  repairLinklessCtaParagraphs,
  removeEmptyParagraphs,
  ALREADY_BUTTON,
} from './button-stamp.js';
import {
  repairPlaceholderHrefs,
  wrapLinklessCtaLines,
  linkifyInlineCtaPhrases,
  normalizeUnderlineToBold,
  syncXlinkAmountsFromText,
} from './link-repair.js';
import { amountFromCtaText, xlinkHref } from './xlink-utils.js';
import { normalizeBoldTags, restoreFormattingFromSource } from './format-restore.js';
import { repairGraphicAnchors } from './graphic-apply.js';
import { enforceLinkRegistry, injectMissingRegistryLinks } from './cta-enforce.js';

export { validateCampaignHtml, normalizeExtractedLinks, injectMissingRegistryLinks } from './cta-enforce.js';

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Normalize xlink placeholder hrefs (trim, fix case). */
export function normalizeXlinkHrefs(html) {
  if (!html) return '';
  return html.replace(/<a\b([^>]*?)>/gi, (tag, attrs) => {
    const hrefMatch = attrs.match(/href\s*=\s*(["'])([^"']*)\1/i);
    if (!hrefMatch) return tag;
    const raw = hrefMatch[2].trim();
    const m = raw.match(/^xlink(\d*)x$/i);
    if (!m) return tag;
    const fixed = m[1] ? `xlink${m[1]}x` : 'xlinkx';
    if (fixed === raw) return tag;
    const nextAttrs = attrs.replace(hrefMatch[0], `href="${fixed}"`);
    return `<a${nextAttrs}>`;
  });
}

/** Add href="xlinkx" / xlinkNx to CTA anchors Claude left without a href. */
export function repairDonateAnchors(html) {
  if (!html) return '';
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner) => {
    const hrefMatch = attrs.match(/href\s*=\s*(["'])([^"']*)\1/i);
    const href = hrefMatch?.[2]?.trim() ?? '';
    if (href && href !== '#' && !/^#+$/i.test(href)) return full;
    if (!isDonateCtaText(stripTags(inner))) return full;
    const tag = xlinkHref(amountFromCtaText(stripTags(inner)));
    const extra = attrs.trim() ? ` ${attrs.trim()}` : '';
    return `<a href="${tag}"${extra}>${inner}</a>`;
  });
}

/** Bold inline xlink anchors — skip already-stamped CTA button blocks (any theme color). */
export function autoBoldDonateLinks(html) {
  if (!html) return html || '';
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner, offset, src) => {
    const hrefMatch = attrs.match(/href\s*=\s*["'](xlink\d*x)["']/i);
    if (!hrefMatch) return full;
    if (ALREADY_BUTTON.test(attrs)) return full;
    const before = src.slice(Math.max(0, offset - 48), offset);
    if (/^\s*<strong\b/i.test(inner)) return full;
    if (/<strong[^>]*>\s*$/i.test(before)) return full;
    return `<a${attrs}><strong>${inner}</strong></a>`;
  });
}

/**
 * Full post-extraction body processing — same path for import, batch apply, re-save.
 *
 * @param {string} html
 * @param {{ stripGreeting?: boolean, stampButtons?: boolean, linkRegistry?: object[], theme?: { buttonColor?: string, buttonTextColor?: string } }} [opts]
 */
export function processCampaignBodyHtml(html, {
  stripGreeting = false,
  stampButtons = true,
  maxButtons = 2,
  linkRegistry = null,
  defaultDonationAmount = null,
  defaultDonationRecurring = false,
  theme = null,
} = {}) {
  let out = String(html || '');
  out = normalizeBoldTags(out);
  out = normalizeUnderlineToBold(out);
  out = wrapLinklessCtaLines(out);
  out = repairPlaceholderHrefs(out);
  out = repairLinklessCtaParagraphs(out, theme);
  if (linkRegistry?.length) out = enforceLinkRegistry(out, linkRegistry, theme);
  out = repairDonateAnchors(out);
  out = normalizeXlinkHrefs(out);
  out = sanitizeBodyLinks(out).html;
  if (linkRegistry?.length) out = injectMissingRegistryLinks(out, linkRegistry, theme);
  out = linkifyInlineCtaPhrases(out);
  if (stripGreeting) out = stripGreetingSignaturePs(out);
  if (stampButtons) out = stampDonateButtons(out, { maxButtons, theme }).html;
  out = syncXlinkAmountsFromText(out);
  out = autoBoldDonateLinks(out);
  out = repairGraphicAnchors(out, { amount: defaultDonationAmount, recurring: defaultDonationRecurring });
  // Drop empty spacer <p>s everywhere — margins own all vertical spacing, so an
  // empty paragraph only adds inconsistent gaps (most visibly above/below buttons).
  out = removeEmptyParagraphs(out);
  return out;
}

/**
 * Idempotent link/bold/button repair before render (preview + export).
 * Re-applies mammoth emphasis when source HTML is stored on the campaign.
 */
export function prepareCampaignHtmlForRender(html, {
  linkRegistry = null,
  defaultDonationAmount = null,
  defaultDonationRecurring = false,
  maxButtons = 2,
  sourceDocHtml = null,
  theme = null,
} = {}) {
  let out = String(html || '');
  if (sourceDocHtml?.trim()) {
    out = restoreFormattingFromSource(sourceDocHtml, out);
  }
  return processCampaignBodyHtml(out, {
    stripGreeting: false,
    stampButtons: true,
    maxButtons,
    linkRegistry,
    defaultDonationAmount,
    defaultDonationRecurring,
    theme,
  });
}
