// src/campaign/xlink-utils.js
//
// Shared xlink placeholder helpers (amount from CTA text, href tokens).
//
// Token grammar — ONE definition, imported everywhere:
//
//   xlinkx              → donate link, campaign's default amount
//   xlink25x            → donate link, $25
//   xlinkxrecurring     → default amount, MONTHLY (&frequency=monthly)
//   xlink25xrecurring   → $25/month
//
// Every module that recognizes, validates, or rewrites an xlink href must use
// XLINK_TOKEN_SOURCE / XLINK_HREF_RE rather than hand-rolling `xlink\d*x`. A
// stricter copy anywhere would treat a recurring token as a bogus href and
// silently rewrite it back to one-time, which is a wrong-donation-type bug
// nobody would catch until the money came in.

/** Raw pattern body, for embedding inside larger regexes. Has NO capture groups. */
export const XLINK_TOKEN_SOURCE = 'xlink\\d*x(?:recurring)?';

/** Whole-href match. Groups: 1 = amount digits (may be ''), 2 = 'recurring' | undefined. */
export const XLINK_HREF_RE = /^xlink(\d*)x(recurring)?$/i;

/** Global scan for tokens embedded in HTML. Same groups as XLINK_HREF_RE. */
export const XLINK_TOKEN_RE = /xlink(\d*)x(recurring)?/gi;

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** First $N in CTA label → donation amount (e.g. "CHIP IN $50" → 50). */
export function amountFromCtaText(text) {
  const m = String(text || '').match(/\$(\d+)/);
  return m ? Number(m[1]) : null;
}

/** True when the CTA copy asks for a monthly gift ("$25 a month", "monthly"). */
export function isRecurringCtaText(text) {
  return /\b(monthly|per month|a month|each month|every month|recurring)\b/i.test(String(text || ''));
}

/**
 * Build an xlink token.
 * @param {number|null} amount
 * @param {boolean} [recurring] — append the monthly marker
 */
export function xlinkHref(amount, recurring = false) {
  const base = amount && amount > 0 ? `xlink${amount}x` : 'xlinkx';
  return recurring ? `${base}recurring` : base;
}

/**
 * Parse an xlink href into its parts.
 * @returns {{ amount: number|null, recurring: boolean }|null} null if not an xlink
 */
export function parseXlinkHref(href) {
  const m = XLINK_HREF_RE.exec(String(href || '').trim());
  if (!m) return null;
  return {
    amount: m[1] ? Number(m[1]) : null,
    recurring: !!m[2],
  };
}

/** True for any xlink token, one-time or recurring. */
export function isXlinkHref(href) {
  return XLINK_HREF_RE.test(String(href || '').trim());
}

/**
 * Align xlink href with the $ amount in the anchor text (buttons + inline CTAs).
 * The recurring marker is carried over untouched: only the amount is re-synced,
 * because the frequency comes from the author's token, not from the label.
 */
export function syncXlinkAmountsFromText(html) {
  if (!html) return '';
  return html.replace(
    new RegExp(`<a\\b([^>]*\\bhref\\s*=\\s*["'])(${XLINK_TOKEN_SOURCE})(["'][^>]*>)>([\\s\\S]*?)</a>`, 'gi'),
    (full, pre, href, post, inner) => {
      const parsed = parseXlinkHref(href);
      const amount = amountFromCtaText(stripTags(inner));
      const next = xlinkHref(amount, parsed?.recurring ?? false);
      if (next.toLowerCase() === href.toLowerCase()) return full;
      return `<a${pre}${next}${post}>${inner}</a>`;
    },
  );
}
