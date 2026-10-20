// Named body pipeline. Recite these five stages:
//   restore → normalize → link → cta → graphic
// restore runs first when source-doc HTML is present (prepareCampaignHtmlForRender).

import { sanitizeBodyLinks } from './sanitize.js';
import { stripGreetingSignaturePs } from './greeting.js';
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
} from './link-repair.js';
import { ctaTypeFromText, syncXlinkTypesFromText, xlinkHref } from './xlink-utils.js';
import { normalizeBoldTags, restoreFormattingFromSource } from './format-restore.js';
import { repairGraphicAnchors } from './graphic-apply.js';
import { enforceLinkRegistry, injectMissingRegistryLinks } from './cta-enforce.js';

export { validateCampaignHtml, normalizeExtractedLinks, injectMissingRegistryLinks } from './cta-enforce.js';

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeXlinkHrefs(html) {
  if (!html) return '';
  return html.replace(/<a\b([^>]*?)>/gi, (tag, attrs) => {
    const hrefMatch = attrs.match(/href\s*=\s*(["'])([^"']*)\1/i);
    if (!hrefMatch) return tag;
    const raw = hrefMatch[2].trim();
    const m = raw.match(/^xlink(?:-([a-z]+)|x)$/i);
    if (!m) return tag;
    const fixed = m[1] ? `xlink-${m[1].toLowerCase()}` : 'xlink-stream';
    if (fixed === raw) return tag;
    const nextAttrs = attrs.replace(hrefMatch[0], `href="${fixed}"`);
    return `<a${nextAttrs}>`;
  });
}

export function repairDonateAnchors(html) {
  if (!html) return '';
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner) => {
    const hrefMatch = attrs.match(/href\s*=\s*(["'])([^"']*)\1/i);
    const href = hrefMatch?.[2]?.trim() ?? '';
    if (href && href !== '#' && !/^#+$/i.test(href)) return full;
    if (!isDonateCtaText(stripTags(inner))) return full;
    const tag = xlinkHref(ctaTypeFromText(stripTags(inner)) || 'stream');
    const extra = attrs.trim() ? ` ${attrs.trim()}` : '';
    return `<a href="${tag}"${extra}>${inner}</a>`;
  });
}

export function autoBoldDonateLinks(html) {
  if (!html) return html || '';
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner, offset, src) => {
    const hrefMatch = attrs.match(/href\s*=\s*["'](xlink(?:-[a-z]+|x))["']/i);
    if (!hrefMatch) return full;
    if (ALREADY_BUTTON.test(attrs)) return full;
    const before = src.slice(Math.max(0, offset - 48), offset);
    if (/^\s*<strong\b/i.test(inner)) return full;
    if (/<strong[^>]*>\s*$/i.test(before)) return full;
    return `<a${attrs}><strong>${inner}</strong></a>`;
  });
}

function stageNormalize(html) {
  let out = normalizeBoldTags(html);
  out = normalizeUnderlineToBold(out);
  out = removeEmptyParagraphs(out);
  return out;
}

function stageLink(html, { linkRegistry, theme } = {}) {
  let out = wrapLinklessCtaLines(html);
  out = repairPlaceholderHrefs(out);
  out = repairDonateAnchors(out);
  out = normalizeXlinkHrefs(out);
  out = sanitizeBodyLinks(out).html;
  if (linkRegistry?.length) out = enforceLinkRegistry(out, linkRegistry, theme);
  if (linkRegistry?.length) out = injectMissingRegistryLinks(out, linkRegistry, theme);
  return out;
}

function stageCta(html, { theme, stampButtons, maxButtons, stripGreeting, primaryCta } = {}) {
  let out = repairLinklessCtaParagraphs(html, theme);
  out = linkifyInlineCtaPhrases(out);
  if (stripGreeting) out = stripGreetingSignaturePs(out);
  if (stampButtons) out = stampDonateButtons(out, { maxButtons, theme }).html;
  out = syncXlinkTypesFromText(out, primaryCta || 'stream');
  out = autoBoldDonateLinks(out);
  return out;
}

function stageGraphic(html, { primaryCta } = {}) {
  return repairGraphicAnchors(html, { ctaType: primaryCta || 'stream' });
}

export const BODY_PIPELINE_STAGES = [
  { id: 'restore', label: 'Re-apply source-doc emphasis when stored' },
  { id: 'normalize', label: 'Tags, underline→bold, empty paragraphs' },
  { id: 'link', label: 'Placeholders, typed xlinks, registry, sanitize' },
  { id: 'cta', label: 'Industry buttons from typed links' },
  { id: 'graphic', label: 'Wrap body images with primary CTA' },
];

export function processCampaignBodyHtml(html, {
  stripGreeting = false,
  stampButtons = true,
  maxButtons = 2,
  linkRegistry = null,
  primaryCta = 'stream',
  defaultDonationAmount = null,
  defaultDonationRecurring = false,
  theme = null,
} = {}) {
  void defaultDonationAmount;
  void defaultDonationRecurring;
  let out = String(html || '');
  out = stageNormalize(out);
  out = stageLink(out, { linkRegistry, theme });
  out = stageCta(out, { theme, stampButtons, maxButtons, stripGreeting, primaryCta });
  out = stageGraphic(out, { primaryCta });
  out = removeEmptyParagraphs(out);
  return out;
}

export function prepareCampaignHtmlForRender(html, {
  linkRegistry = null,
  primaryCta = 'stream',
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
    primaryCta,
    defaultDonationAmount,
    defaultDonationRecurring,
    theme,
  });
}
