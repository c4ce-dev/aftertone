// src/campaign/format-restore.js
//
// Re-apply bold / donate-link formatting from mammoth HTML when Claude drops it.

import { normalizeUnderlineToBold } from './link-repair.js';
import { amountFromCtaText, isRecurringCtaText, xlinkHref } from './xlink-utils.js';
import { isDonateCtaText } from './button-stamp.js';

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function normKey(s) {
  return stripTags(s).toLowerCase().replace(/[^a-z0-9$]+/g, '');
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Normalize <b> → <strong> for email-safe consistency. */
export function normalizeBoldTags(html) {
  if (!html) return '';
  return html
    .replace(/<b\b([^>]*)>/gi, '<strong$1>')
    .replace(/<\/b>/gi, '</strong>');
}

function collectPhrases(sourceHtml) {
  const byKey = new Map();

  const add = (text, kind, href = null) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length < 4) return;
    const key = normKey(t);
    if (!key) return;
    const prev = byKey.get(key);
    const entry = { text: t, kind, href };
    if (!prev || (kind === 'donateLink' && prev.kind !== 'donateLink')) {
      byKey.set(key, entry);
    }
  };

  let m;
  const emphasisRe = /<(strong|b|u)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  while ((m = emphasisRe.exec(sourceHtml)) !== null) {
    add(stripTags(m[2]), 'bold');
  }

  const anchorRe = /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = anchorRe.exec(sourceHtml)) !== null) {
    const inner = m[2];
    const text = stripTags(inner);
    if (!text) continue;
    const linked = /<(strong|b|u)\b/i.test(inner) || isDonateCtaText(text);
    if (linked) add(text, 'donateLink', m[1]);
  }

  return [...byKey.values()].sort((a, b) => b.text.length - a.text.length);
}

function alreadyEmphasized(html, text) {
  const esc = escapeRegex(text.slice(0, Math.min(text.length, 24)));
  return new RegExp(`<strong[^>]*>[^<]*${esc}`, 'i').test(html);
}

function alreadyLinked(html, text) {
  const esc = escapeRegex(text.slice(0, Math.min(text.length, 20)));
  return new RegExp(`<a\\b[^>]*>[\\s\\S]{0,80}?${esc}`, 'i').test(html);
}

/**
 * Wrap the first plain-text occurrence of `needle` (not inside <a> / <strong>)
 * with the `build(matched)` output.
 *
 * Tolerant of:
 *   • whitespace drift between source and target (Claude often collapses
 *     non-breaking spaces, double-spaces, or line breaks inside a phrase)
 *   • trailing punctuation differences ("A hug." in source vs "A hug" in
 *     target — match whichever way Claude wrote it)
 *
 * Without this tolerance the simple `indexOf(needle)` approach fails for
 * the majority of real-world Word-doc bolds where Claude paraphrases
 * spacing or strips terminal punctuation.
 */
function wrapFirstPlain(html, needle, build) {
  const n = needle.replace(/\s+/g, ' ').trim();
  if (!n) return html;

  // Build a whitespace-tolerant regex from the needle: every run of
  // whitespace in the source phrase becomes `\s+` in the search.
  const tolerantRe = new RegExp(
    n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'),
    'i',
  );

  const parts = html.split(/(<[^>]+>)/);
  let inA = 0;
  let inStrong = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.startsWith('<')) {
      if (/^<a\b/i.test(part)) inA += 1;
      else if (/^<\/a>/i.test(part)) inA = Math.max(0, inA - 1);
      else if (/^<strong\b/i.test(part)) inStrong += 1;
      else if (/^<\/strong>/i.test(part)) inStrong = Math.max(0, inStrong - 1);
      continue;
    }
    if (inA > 0 || inStrong > 0) continue;

    // Fast path: exact substring match
    let idx = part.indexOf(n);
    let len = n.length;
    if (idx < 0) {
      // Slow path: whitespace-tolerant regex match
      const m = tolerantRe.exec(part);
      if (!m) continue;
      idx = m.index;
      len = m[0].length;
    }
    const matched = part.slice(idx, idx + len);
    parts[i] = `${part.slice(0, idx)}${build(matched)}${part.slice(idx + len)}`;
    return parts.join('');
  }
  return html;
}

function boldInsideExistingAnchor(html, text) {
  const esc = escapeRegex(text);
  return html.replace(
    new RegExp(`(<a\\b[^>]*>)((?:(?!<\\/a>)[\\s\\S])*?)(${esc})((?:(?!<\\/a>)[\\s\\S])*?)(<\\/a>)`, 'i'),
    (full, open, pre, match, post, close) => {
      if (/<strong\b/i.test(full)) return full;
      return `${open}${pre || ''}<strong>${match}</strong>${post || ''}${close}`;
    },
  );
}

/**
 * Strip trailing prose punctuation from a phrase so the source-mammoth
 * version "A hug." matches Claude's reworded "A hug". Also produces a
 * leading-trim variant in case Claude opens a phrase with a comma break.
 */
function phraseVariants(text) {
  const variants = new Set();
  variants.add(text);
  // Trim common trailing punctuation
  const trimTrailing = text.replace(/[.,;:!?”’")\]}]+$/, '');
  if (trimTrailing && trimTrailing !== text) variants.add(trimTrailing);
  // Trim leading punctuation too
  const trimLeading = trimTrailing.replace(/^[.,;:!?“‘"(\[{]+/, '').trim();
  if (trimLeading && trimLeading !== trimTrailing) variants.add(trimLeading);
  return Array.from(variants).filter((v) => v.length >= 3);
}

function applyPhrase(html, { text, kind }) {
  if (kind === 'donateLink') {
    if (alreadyLinked(html, text)) {
      return boldInsideExistingAnchor(html, text);
    }
    const href = xlinkHref(amountFromCtaText(text), isRecurringCtaText(text));
    // Try the full phrase first, then punctuation-trimmed variants.
    for (const variant of phraseVariants(text)) {
      const next = wrapFirstPlain(html, variant, (n) => `<a href="${href}"><strong>${n}</strong></a>`);
      if (next !== html) return next;
    }
    return html;
  }
  if (alreadyEmphasized(html, text)) return html;
  // Try variants — full phrase, then sans trailing punctuation, then sans
  // leading. Catches the "A hug." → "A hug" mismatch that drops bolds.
  for (const variant of phraseVariants(text)) {
    const next = wrapFirstPlain(html, variant, (n) => `<strong>${n}</strong>`);
    if (next !== html) return next;
  }
  return html;
}

/**
 * Merge mammoth emphasis + underlined donate links into Claude body/ps HTML.
 */
export function restoreFormattingFromSource(sourceHtml, targetHtml) {
  if (!sourceHtml?.trim() || !targetHtml?.trim()) {
    return normalizeBoldTags(normalizeUnderlineToBold(targetHtml || ''));
  }
  let out = normalizeBoldTags(normalizeUnderlineToBold(targetHtml));
  for (const phrase of collectPhrases(sourceHtml)) {
    out = applyPhrase(out, phrase);
  }
  return out;
}
