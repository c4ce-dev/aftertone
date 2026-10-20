// src/campaign/sanitize.js
//
// Body / P.S. link sanitizer. Doc extraction often drops hardcoded URLs into
// the body that bypass our canonical pipeline:
//
//   • Static donate pages (`/donate`, secure.anedot.com/...) — these would
//     ship to recipients without UTM tracking, without per-list rewrites
//     (no `lg-omg-` prefix, no `-mb-{3p_code}` suffix), and without amount
//     control. Convert them to `xlinkx` (or `xlinkNx` if an amount is in
//     the source URL) so push.js can wire the right link at send time.
//
//   • YouTube watch pages — legit videos belong in `lpConfig.youtubeUrl`,
//     not snuck into a body link. Strip the <a> wrapper, keep the text.
//
//   • Other random external URLs (random news links, social profiles, etc.)
//     — strip the link, keep the visible text. The body is for copy.
//
//   • Placeholder hrefs (xlinkx, xlinkNx, xpx, xroadblockx, xgraphicx, #) —
//     leave alone, they're already canonical.
//
// Returns { html, report } so callers can surface a "we cleaned N links" toast.

import { isDonateCtaText } from './button-stamp.js';
import { XLINK_TOKEN_SOURCE } from './xlink-utils.js';

const PLACEHOLDER_HREFS_RE = new RegExp(`^(${XLINK_TOKEN_SOURCE}|xpx|xroadblockx|xgraphicx|#)$`, 'i');
const DONATION_HOSTS_RE = /^(secure\.anedot\.com|secure\.winred\.com|donate\.americanlibertyfund\.com|.+\.revv\.co)$/i;
const DONATION_PATH_RE = /\/(donate|give|contribute)\b/i;
const YOUTUBE_HOSTS_RE = /^(www\.)?(youtube\.com|youtu\.be|m\.youtube\.com)$/i;

function stripTags(s) {
  return String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function toXlinkAnchor(attrs, inner, amount) {
  const tag = amount && /^\d+$/.test(amount) && Number(amount) > 0 ? `xlink${amount}x` : 'xlinkx';
  const sanitizedAttrs = attrs.replace(/\s*href\s*=\s*["'][^"']*["']/i, '');
  return `<a href="${tag}"${sanitizedAttrs}>${inner}</a>`;
}

/**
 *
 * @param {string} html
 * @returns {{ html: string, report: { donationLinksConverted: number, youtubeLinksStripped: number, otherLinksStripped: number, malformedStripped: number } }}
 */
export function sanitizeBodyLinks(html) {
  const empty = { donationLinksConverted: 0, youtubeLinksStripped: 0, otherLinksStripped: 0, malformedStripped: 0 };
  if (!html || typeof html !== 'string') return { html: '', report: { ...empty } };

  const report = { ...empty };

  const cleaned = html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, inner) => {
    const hrefMatch = attrs.match(/href\s*=\s*["']([^"']*)["']/i);
    if (!hrefMatch) {
      // <a> with no href at all — strip the tag, keep the inner content.
      report.malformedStripped++;
      return inner;
    }
    const href = hrefMatch[1].trim();

    // Already-canonical placeholder — leave the whole anchor alone.
    if (PLACEHOLDER_HREFS_RE.test(href)) return full;

    // href="#" is not a real link — treat as missing (link-repair fixes before sanitize).
    if (href === '#' || /^#+$/i.test(href)) {
      report.malformedStripped++;
      return inner;
    }

    // Schemes we never want to bake into a marketing email.
    if (/^(mailto|tel|javascript|about|file|data):/i.test(href)) {
      report.otherLinksStripped++;
      return inner;
    }

    // Try to parse — anything we can't parse is suspicious; strip it.
    // HTML correctly escapes "&" as "&amp;" inside an attribute value, so a
    // multi-param query string (?a=1&amp;amount=10) arrives here literally
    // containing "&amp;". new URL() doesn't know HTML entities — it would
    // split on "&" only, leaving "amp;amount" as the param key and silently
    // losing the real "amount" (and anything else past the first "&amp;").
    // Decode before parsing so query params resolve correctly.
    let url;
    try {
      url = new URL(href.replace(/&amp;/gi, '&'), 'https://placeholder.invalid/');
    } catch {
      report.malformedStripped++;
      return inner;
    }
    const host = url.host.toLowerCase();
    const path = url.pathname || '';

    // YouTube — inline prose links lose the wrapper; CTA-style watch links → xlinkx.
    if (YOUTUBE_HOSTS_RE.test(host)) {
      if (isDonateCtaText(stripTags(inner))) {
        report.donationLinksConverted++;
        return toXlinkAnchor(attrs, inner, url.searchParams.get('amount'));
      }
      report.youtubeLinksStripped++;
      return inner;
    }

    // Donation-looking → swap to xlinkx (or xlinkNx if the source URL had ?amount=N).
    const looksLikeDonation = DONATION_HOSTS_RE.test(host) || DONATION_PATH_RE.test(path);
    if (looksLikeDonation) {
      report.donationLinksConverted++;
      return toXlinkAnchor(attrs, inner, url.searchParams.get('amount'));
    }

    // CTA-looking external links (LP URLs, client sites) → xlinkx, not bare text.
    if (isDonateCtaText(stripTags(inner))) {
      report.donationLinksConverted++;
      return toXlinkAnchor(attrs, inner, url.searchParams.get('amount'));
    }

    // Anything else — strip the wrapper, keep the visible text.
    report.otherLinksStripped++;
    return inner;
  });

  return { html: cleaned, report };
}

/** Convenience: apply sanitize to both body + ps and merge their reports. */
export function sanitizeCampaignBody({ bodyHtml = '', psHtml = '' } = {}) {
  const b = sanitizeBodyLinks(bodyHtml);
  const p = sanitizeBodyLinks(psHtml);
  return {
    bodyHtml: b.html,
    psHtml: p.html,
    report: {
      donationLinksConverted: b.report.donationLinksConverted + p.report.donationLinksConverted,
      youtubeLinksStripped: b.report.youtubeLinksStripped + p.report.youtubeLinksStripped,
      otherLinksStripped: b.report.otherLinksStripped + p.report.otherLinksStripped,
      malformedStripped: b.report.malformedStripped + p.report.malformedStripped,
    },
  };
}

/** Human-readable summary line for toasts/console. */
export function summarizeLinkReport(report) {
  if (!report) return '';
  const parts = [];
  if (report.donationLinksConverted) parts.push(`${report.donationLinksConverted} donation link${report.donationLinksConverted === 1 ? '' : 's'} → xlinkx`);
  if (report.youtubeLinksStripped) parts.push(`${report.youtubeLinksStripped} YouTube link${report.youtubeLinksStripped === 1 ? '' : 's'} stripped`);
  if (report.otherLinksStripped) parts.push(`${report.otherLinksStripped} external link${report.otherLinksStripped === 1 ? '' : 's'} stripped`);
  if (report.malformedStripped) parts.push(`${report.malformedStripped} malformed`);
  return parts.length ? parts.join(' · ') : 'no link issues found';
}
