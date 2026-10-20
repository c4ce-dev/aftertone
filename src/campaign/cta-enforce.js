// src/campaign/cta-enforce.js
//
// Ground-truth CTA repair from extraction link registry + pre-export lint.

import {
  buildEmailButtonHtml,
  wrapInlineCtaParagraph,
  isTierDonateText,
  countUnstampedXlinks,
  findLinklessCtaParagraphs,
  ALREADY_BUTTON,
} from './button-stamp.js';
import { amountFromCtaText, isRecurringCtaText, xlinkHref } from './xlink-utils.js';

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function normText(s) {
  return stripTags(s).toLowerCase();
}

/** Normalize Claude links[] — dedupe ▶ / non-▶ variants, prefer ▶ label. */
export function normalizeExtractedLinks(links) {
  const byKey = new Map();
  for (const l of links || []) {
    const text = String(l.text || '').trim();
    if (!text) continue;
    const key = normCompact(text).replace(/^▶/, '');
    if (!key) continue;
    const prev = byKey.get(key);
    const entry = {
      text,
      url: String(l.url || '').trim(),
      amount: l.amount != null && l.amount !== '' ? Number(l.amount) : null,
      type: l.type || 'donation',
    };
    if (!prev || (/^▶/.test(text) && !/^▶/.test(prev.text))) {
      byKey.set(key, entry);
    }
  }
  return [...byKey.values()].map((l, i) => ({ ...l, id: `l${i + 1}` }));
}

function normCompact(s) {
  return normText(s).replace(/[^a-z0-9$]+/g, '');
}

function linkTextPresent(html, linkText) {
  const compact = normCompact(stripTags(html));
  const needle = normCompact(linkText).replace(/^▶/, '');
  if (!needle || needle.length < 4) return true;
  const probe = needle.slice(0, Math.min(needle.length, 20));
  if (compact.includes(probe)) return true;
  // Yellow button blocks count as present
  const label = stripTags(linkText).replace(/^▶\s*/, '');
  if (label.length >= 6 && html.includes(label.slice(0, Math.min(label.length, 24)))) {
    return true;
  }
  return false;
}

function isTierDonateLink(text) {
  return isTierDonateText(stripTags(text));
}

/**
 * Append ONLY tiered amount buttons missing from html — never duplicate body CTAs
 * (injecting per body/ps separately was creating 3 extra buttons at the bottom).
 */
export function injectMissingRegistryLinks(html, links = [], theme) {
  if (!links?.length) return html || '';
  let out = html || '';
  const missing = links.filter(
    (l) => l?.text
      && ['donation', 'watch'].includes(l.type || 'donation')
      && isTierDonateLink(l.text)
      && !linkTextPresent(out, l.text),
  );
  if (!missing.length) return out;
  const blocks = missing.map((l) => {
    const href = xlinkHref(l.amount || amountFromCtaText(l.text), isRecurringCtaText(l.text));
    return buildEmailButtonHtml(href, l.text, theme);
  }).join('');
  return out + blocks;
}

/**
 * Use extraction link registry as ground truth — stamp paragraphs that match
 * a known CTA label but lost their anchor during HTML cleanup.
 */
export function enforceLinkRegistry(html, links = [], theme) {
  if (!html || !links?.length) return html;

  const registry = links.filter(
    (l) => l?.text && ['donation', 'watch'].includes(l.type || 'donation'),
  );
  if (!registry.length) return html;

  return html.replace(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi, (full, _attrs, inner) => {
    if (ALREADY_BUTTON.test(full)) return full;
    if (/href\s*=\s*["']xlink/i.test(inner)) return full;

    const text = normText(inner);
    if (!text) return full;

    const hit = registry.find((l) => {
      const want = normText(l.text);
      if (!want) return false;
      if (text === want) return true;
      if (text.length <= 100 && want.length <= 100 && (text.includes(want) || want.includes(text))) {
        return true;
      }
      return false;
    });
    if (!hit) return full;

    const label = stripTags(inner) || hit.text;
    const href = xlinkHref(
      hit.amount || amountFromCtaText(label) || amountFromCtaText(hit.text),
      isRecurringCtaText(label) || isRecurringCtaText(hit.text),
    );
    if (isTierDonateText(label)) return buildEmailButtonHtml(href, label, theme);
    const labelHtml = /<strong|<a\b/i.test(inner) ? inner : `<strong>${label}</strong>`;
    return wrapInlineCtaParagraph(href, labelHtml);
  });
}

/**
 * Lint body/ps HTML before export — surfaces anything the pipeline missed.
 *
 * @returns {{ ok: boolean, issues: Array<{ code, message, where?, count?, text? }> }}
 */
export function validateCampaignHtml({ bodyHtml = '', psHtml = '', links = [] } = {}) {
  const issues = [];
  const parts = [
    { where: 'body', html: bodyHtml },
    { where: 'ps', html: psHtml },
  ];

  for (const { where, html } of parts) {
    const unstamped = countUnstampedXlinks(html);
    if (unstamped > 0) {
      issues.push({
        code: 'unstamped-xlinks',
        where,
        count: unstamped,
        message: `${unstamped} donate link(s) not stamped as buttons (${where})`,
      });
    }

    const linkless = findLinklessCtaParagraphs(html);
    if (linkless.length) {
      issues.push({
        code: 'linkless-cta',
        where,
        count: linkless.length,
        message: `${linkless.length} CTA line(s) with no link (${where})`,
      });
    }
  }

  const combinedHtml = `${bodyHtml}\n${psHtml}`;
  for (const link of (links || []).filter((l) => ['donation', 'watch'].includes(l?.type || 'donation'))) {
    if (!linkTextPresent(combinedHtml, link.text)) {
      issues.push({
        code: 'missing-registry-link',
        text: link.text,
        message: `Extracted CTA missing from HTML: "${link.text.slice(0, 48)}${link.text.length > 48 ? '…' : ''}"`,
      });
    }
  }

  return { ok: issues.length === 0, issues };
}
