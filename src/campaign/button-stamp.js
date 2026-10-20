// src/campaign/button-stamp.js
//
// Detect xlink donate anchors that should become CTA buttons (same HTML
// the editor's "Replace with email button" produces) and stamp them in batch.
//
// Button color defaults to the house yellow (#f7cb00 / black text) but a
// client can override it — e.g. Freedom Watch runs a red-button theme
// (see `buttonColor`/`buttonTextColor` on the client's src/hub/clients.js
// entry). Pass that client (or a plain { buttonColor, buttonTextColor }
// object) as `theme` to buildEmailButtonHtml and the functions that call it.

import {
  XLINK_HREF_RE,
  XLINK_TOKEN_SOURCE,
  amountFromCtaText,
  isRecurringCtaText,
  parseXlinkHref,
  xlinkHref,
} from './xlink-utils.js';

const XLINK_HREF = XLINK_HREF_RE;
const CTA_TEXT = /\b(listen|stream|spotify|tickets|tour|merch|shop|pre-?save|watch|premiere|follow|subscribe|click here)\b/i;
// STAMPED_BUTTON_MARKER lets us recognize an already-stamped button regardless
// of its theme color (yellow, red, whatever future clients need). The legacy
// #f7cb00 / cta-button-wrap checks stay for content stamped before this marker
// existed.
export const STAMPED_BUTTON_MARKER = 'data-am-cta-btn';
export const ALREADY_BUTTON = new RegExp(
  `${STAMPED_BUTTON_MARKER}|background-color\\s*:\\s*#f7cb00|cta-button-wrap`,
  'i',
);

/** Same markup as createQaRtfEditor case 'button' in app.js */
/** Recolor already-stamped CTA buttons to match a new artist theme. */
export function rethemeStampedButtons(html, theme) {
  if (!html) return html || '';
  const bg = theme?.buttonColor || '#f7cb00';
  const fg = theme?.buttonTextColor || '#000';
  return String(html).replace(/<a\b([^>]*data-am-cta-btn[^>]*)>/gi, (full, attrs) => {
    let next = attrs.replace(/background-color\s*:\s*[^;"]+/gi, `background-color:${bg}`);
    next = next.replace(/(?<!background-)color\s*:\s*[^;"]+/gi, `color:${fg}`);
    return `<a${next}>`;
  });
}

export function buildEmailButtonHtml(href, label, theme) {
  const safeHref = href || 'xlinkx';
  const text = String(label || 'Listen').trim();
  const bg = theme?.buttonColor || '#f7cb00';
  const fg = theme?.buttonTextColor || '#000';
  return (
    `<div style="text-align:center;margin:16px 0;">` +
    `<a href="${safeHref}" ${STAMPED_BUTTON_MARKER}="1" style="background-color:${bg};font-family:Helvetica,Arial,sans-serif;font-weight:700;font-size:18px;color:${fg};text-decoration:none;padding:14px 24px;border-radius:5px;display:inline-block;">${text}</a>` +
    `</div>`
  );
}

// Neutral dark used by the amount grid's OTHER tile — same #292c34 already
// used site-wide for dark footers (NCLU, Hostem, prospect lists). Not part of
// any client's theme; OTHER always renders this color regardless of client.
const AMOUNT_GRID_OTHER_BG = '#292c34';

/**
 * Build a Shane-style amount-picker grid: N preset-amount tiles (client-themed
 * via buttonColor/buttonTextColor) plus a trailing OTHER tile (always the
 * neutral dark, links to a bare xlinkx). Each cell is its own nested table —
 * Outlook needs that for bgcolor + border-radius to survive.
 */
export function buildAmountGridHtml(amounts = [25, 50, 100], theme) {
  const list = (amounts?.length ? amounts : [25, 50, 100])
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0);
  const bg = theme?.buttonColor || '#f7cb00';
  const fg = theme?.buttonTextColor || '#000';
  const widthPct = Math.floor(100 / (list.length + 1));

  const tile = (bgColor, fgColor, href, label) => (
    `<td style="padding:0 5px;" width="${widthPct}%">` +
    `<table border="0" cellpadding="0" cellspacing="0" role="presentation" width="100%" style="table-layout:fixed;"><tbody><tr>` +
    `<td align="center" bgcolor="${bgColor}" style="border-radius:6px;">` +
    `<a href="${href}" style="display:block;padding:15px 0;font-family:Arial,Helvetica,sans-serif;font-size:18px;font-weight:bold;color:${fgColor};text-decoration:none;">${label}</a>` +
    `</td></tr></tbody></table>` +
    `</td>`
  );

  const amountTiles = list.map((n) => tile(bg, fg, xlinkHref(n), `$${n}`)).join('');
  const otherTile = tile(AMOUNT_GRID_OTHER_BG, '#ffffff', xlinkHref(), 'OTHER');

  // table-layout:fixed is load-bearing here, same as the outer email shell —
  // without it, some clients (Sendy/Outlook observed) ignore the equal
  // width="25%" on each <td> and size columns by content instead, producing
  // one wide tile and three cramped ones instead of four equal columns.
  return (
    `<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:separate;table-layout:fixed;" width="100%"><tbody><tr>` +
    `${amountTiles}${otherTile}` +
    `</tr></tbody></table>`
  );
}

/** Bold xlink paragraph — doc convention for secondary ▶ CTAs. */
export function wrapInlineCtaParagraph(href, labelHtml) {
  const safeHref = href || 'xlinkx';
  const inner = /<strong|<a\b/i.test(labelHtml)
    ? labelHtml
    : `<strong>${String(labelHtml || '').trim()}</strong>`;
  return `<p><a href="${safeHref}">${inner}</a></p>`;
}

export function isTierDonateText(plainText) {
  const t = String(plainText || '').replace(/\s+/g, ' ').trim();
  return /^(LISTEN|GET TICKETS|SHOP|PRE-?SAVE|WATCH|FOLLOW)\b/i.test(t);
}

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isDonateCtaText(plainText) {
  const t = String(plainText || '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (/^▶/.test(t)) return t.length <= 120;
  if (/^(LISTEN NOW|GET TICKETS|SHOP NOW|PRE-?SAVE|WATCH NOW|FOLLOW)\b/i.test(t)) return true;
  if (isTierDonateText(t)) return true;
  if (CTA_TEXT.test(t) && (t === t.toUpperCase() || /^click here/i.test(t))) return true;
  if (t.length <= 80 && t === t.toUpperCase() && CTA_TEXT.test(t)) return true;
  return false;
}

/** True when a whole <p> should become a button — not narrative that mentions "help us". */
export function isStandaloneCtaParagraph(plainText) {
  const t = String(plainText || '').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  if (/^(here is what|if we |as of this|i will not|summer is also|americans have|a longtime donor|tonight at midnight|this is the last)/i.test(t)) {
    return false;
  }
  if (/the match expires/i.test(t) && !/^▶/.test(t)) return false;
  if (/^▶/.test(t)) return t.length <= 120;
  if (isTierDonateText(t)) return true;
  if (/^(LISTEN|GET TICKETS|SHOP|PRE-?SAVE|WATCH|FOLLOW|CLICK HERE)/i.test(t) && t.length <= 100) {
    return true;
  }
  return false;
}

/**
 * Yellow button only for tier rows or standalone ▶ shout lines (budget-limited).
 * Inline CTAs inside prose never become buttons.
 */
export function shouldBecomeYellowButton({
  plainText,
  paragraphOnly,
  buttonsStamped = 0,
  maxButtons = 2,
}) {
  const t = String(plainText || '').replace(/\s+/g, ' ').trim();
  if (!t || buttonsStamped >= maxButtons) return false;
  if (isTierDonateText(t)) return true;
  if (!paragraphOnly) return false;
  if (!/▶/.test(t)) return false;
  if (/the match expires/i.test(t) && !/^▶/.test(t.trim())) return false;
  const core = t.replace(/^▶\s*/, '').trim();
  if (core.split(/\s+/).length > 14) return false;
  const shouty = core === core.toUpperCase() && /[A-Z]{4,}/.test(core);
  const lead = /^(CLOSE THE GAP|DOUBLE|MATCH YOUR|CHIP IN|DONATE|WATCH|GIVE NOW|CLICK HERE)/i.test(core);
  return shouty || lead;
}

function scoreCandidate({ href, innerHtml, plainText, paragraphOnly }) {
  if (!XLINK_HREF.test(href)) return { score: 0, reason: 'not xlink' };
  if (ALREADY_BUTTON.test(innerHtml)) return { score: 0, reason: 'already button' };
  let score = 0;
  const reasons = [];
  if (paragraphOnly) { score += 3; reasons.push('standalone paragraph'); }
  if (CTA_TEXT.test(plainText)) { score += 3; reasons.push('cta wording'); }
  if (/^\$[\d,]+/.test(plainText)) { score += 2; reasons.push('amount lead'); }
  if (plainText.length > 0 && plainText.length <= 80) { score += 1; reasons.push('short label'); }
  if (plainText === plainText.toUpperCase() && /[A-Z]/.test(plainText) && plainText.length <= 80) {
    score += 2; reasons.push('all caps');
  }
  if (/^click\b/i.test(plainText)) { score += 2; reasons.push('click lead'); }
  if (/▶/.test(plainText)) { score += 2; reasons.push('play chevron'); }
  return { score, reason: reasons.join(', ') || 'weak' };
}

/** True when a <p> contains one xlink anchor and nothing else meaningful. */
function loneXlinkInParagraph(inner) {
  const anchors = [...inner.matchAll(new RegExp(`<a\\b[^>]*\\bhref\\s*=\\s*["'](${XLINK_TOKEN_SOURCE})["'][^>]*>([\\s\\S]*?)</a>`, 'gi'))];
  if (anchors.length !== 1) return null;
  const m = anchors[0];
  const href = m[1];
  const linkText = stripTags(m[2]);
  const withoutAnchor = inner.replace(m[0], '');
  const prefixText = stripTags(
    withoutAnchor
      .replace(/<strong[^>]*>|<\/strong>/gi, '')
      .replace(/<em[^>]*>|<\/em>/gi, '')
      .replace(/<br\s*\/?>/gi, ' '),
  );
  const leftover = prefixText.replace(/▶/g, '').trim();
  if (leftover) return null;
  const label = [prefixText, linkText].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || linkText;
  return { href, label, match: m[0], innerHtml: m[2] };
}

function enclosingParagraphInner(html, anchorIndex) {
  const before = html.slice(0, anchorIndex);
  const pOpen = before.lastIndexOf('<p');
  if (pOpen < 0) return null;
  const after = html.slice(anchorIndex);
  const pCloseRel = after.indexOf('</p>');
  if (pCloseRel < 0) return null;
  const block = html.slice(pOpen, anchorIndex + pCloseRel + 4);
  return block.replace(/^<p[^>]*>/i, '').replace(/<\/p>$/i, '');
}

/**
 * Find xlink anchors that look like donate buttons.
 * @returns {Array<{ href, label, score, reason, match }>}
 */
export function findButtonCandidates(html) {
  if (!html) return [];
  const out = [];
  const re = new RegExp(`<a\\b([^>]*\\bhref\\s*=\\s*["'](${XLINK_TOKEN_SOURCE})["'][^>]*)>([\\s\\S]*?)</a>`, 'gi');
  let m;
  while ((m = re.exec(html)) !== null) {
    const full = m[0];
    const href = m[2];
    const inner = m[3];
    const plainText = stripTags(inner);
    if (!plainText) continue;
    const pInner = enclosingParagraphInner(html, m.index);
    const lone = pInner ? loneXlinkInParagraph(pInner) : null;
    const paragraphOnly = !!lone;
    const label = lone?.label || plainText;
    const { score, reason } = scoreCandidate({
      href, innerHtml: inner, plainText: label, paragraphOnly,
    });
    if (score >= 3 && shouldBecomeYellowButton({ plainText: label, paragraphOnly, maxButtons: 99 })) {
      out.push({ href, label, score, reason, match: full, paragraphOnly });
    }
  }
  return out;
}

/** Paragraphs that are CTA text but have no anchor (Claude often bolds without linking). */
export function repairLinklessCtaParagraphs(html, theme) {
  if (!html) return '';
  return html.replace(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi, (full, pAttrs, inner) => {
    if (ALREADY_BUTTON.test(full)) return full;
    if (/<a\b/i.test(inner)) return full;
    const text = stripTags(inner);
    if (!isStandaloneCtaParagraph(text)) return full;
    // No anchor to inherit from — "give $25 a month" in the copy is the only
    // signal that this CTA is meant to be recurring.
    const recurring = isRecurringCtaText(text);
    if (isTierDonateText(text)) {
      return buildEmailButtonHtml(xlinkHref(amountFromCtaText(text), recurring), text, theme);
    }
    const labelHtml = /<strong|<em|<u/i.test(inner) ? inner : `<strong>${text}</strong>`;
    return wrapInlineCtaParagraph(xlinkHref(amountFromCtaText(text), recurring), labelHtml);
  });
}

/**
 * Replace qualifying standalone ▶ / tier CTAs with themed buttons (budget-limited,
 * yellow unless `theme` overrides buttonColor/buttonTextColor).
 * Other lone xlink CTAs stay as bold inline links.
 */
export function stampDonateButtons(html, { maxButtons = 2, theme } = {}) {
  if (!html) return { html: '', stamped: 0, candidates: [] };
  let stamped = 0;
  let buttonsStamped = 0;

  const result = html.replace(
    /<p\b([^>]*)>([\s\S]*?)<\/p>/gi,
    (full, pAttrs, inner) => {
      if (ALREADY_BUTTON.test(full)) return full;
      const lone = loneXlinkInParagraph(inner);
      if (!lone) return full;
      const plainText = lone.label;
      // The author's own token decides one-time vs monthly. Re-deriving the
      // href from the label alone silently downgraded xlink25xrecurring to a
      // one-time $25 gift.
      const isRecurring = !!parseXlinkHref(lone.href)?.recurring;
      if (shouldBecomeYellowButton({
        plainText,
        paragraphOnly: true,
        buttonsStamped,
        maxButtons,
      })) {
        stamped += 1;
        buttonsStamped += 1;
        const href = xlinkHref(amountFromCtaText(plainText), isRecurring);
        return buildEmailButtonHtml(href, plainText, theme);
      }
      if (!/▶/.test(plainText) && !isDonateCtaText(plainText)) return full;
      const href = xlinkHref(amountFromCtaText(plainText), isRecurring);
      const labelHtml = /<strong\b/i.test(lone.innerHtml) ? lone.innerHtml : `<strong>${lone.innerHtml || plainText}</strong>`;
      return `<p${pAttrs}><a href="${href}">${labelHtml}</a></p>`;
    },
  );

  const candidates = findButtonCandidates(html);
  return { html: result, stamped, candidates };
}

/** CTA paragraphs with no anchor — candidates repairLinklessCtaParagraphs would fix. */
export function findLinklessCtaParagraphs(html) {
  if (!html) return [];
  const out = [];
  html.replace(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi, (full, _attrs, inner) => {
    if (ALREADY_BUTTON.test(full)) return full;
    if (/<a\b/i.test(inner)) return full;
    const text = stripTags(inner);
    if (!isStandaloneCtaParagraph(text)) return full;
    out.push({ text, snippet: full.slice(0, 140) });
    return full;
  });
  return out;
}

/**
 * Remove empty paragraphs — any <p> whose only content is whitespace, &nbsp;,
 * or <br>. These carry no text; in an email they exist purely as manual spacers
 * (leftover from the editor or a .docx import) and produce inconsistent vertical
 * gaps, most visibly stacked on top of a button's own `margin:16px 0`. Spacing
 * is governed by paragraph/element margins, so dropping empties is lossless.
 *
 * A <p> containing an <img> (or any other real element) is never empty and is
 * kept. Idempotent — safe to run repeatedly.
 */
export function removeEmptyParagraphs(html) {
  if (!html) return html || '';
  return String(html).replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (full, inner) => {
    if (/<(img|table|div|iframe|video|hr)\b/i.test(inner)) return full;
    const visible = inner
      .replace(/<[^>]+>/g, '')          // drop inline tags (strong, em, a, br)
      .replace(/&nbsp;|&#160;/gi, '')   // drop non-breaking-space entities
      .replace(/[\s\u00a0]+/g, '');   // drop whitespace, incl. literal nbsp
    return visible ? full : '';
  });
}

/** Count xlink CTAs that are neither yellow buttons nor bold inline links. */
export function countUnstampedXlinks(html) {
  if (!html) return 0;
  let n = 0;
  const re = new RegExp(`<a\\b([^>]*\\bhref\\s*=\\s*["'](${XLINK_TOKEN_SOURCE})["'][^>]*)>([\\s\\S]*?)</a>`, 'gi');
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1];
    const inner = m[3];
    if (ALREADY_BUTTON.test(attrs)) continue;
    const text = stripTags(inner);
    if (!text) continue;
    if (!/▶/.test(text) && !isDonateCtaText(text)) continue;
    if (/^\s*<strong\b/i.test(inner)) continue;
    n += 1;
  }
  return n;
}
