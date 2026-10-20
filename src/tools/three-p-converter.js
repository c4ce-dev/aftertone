// src/tools/three-p-converter.js
//
// Tools tab → AM → 3P converter.
//
// INPUT:  a complete pasted prospect-list HTML email (the kind we send to
//         IC or TLD — full DOCTYPE → </html> document, with unsubscribe
//         header, sponsor bar, AM body, and prospect-list footer).
//
// OUTPUT: one full HTML document per 3P vendor code (AV, BM, BMD, …),
//         where:
//           1. The unsub header strip is removed (vendor lists carry their own).
//           2. The sponsor bar is removed (3P recipients aren't on a Media
//              Bridge prospect list — they're on the vendor's list).
//           3. The dark prospect-list footer row (TLD #292c34 / IC #ffffff
//              with Material Connection Disclosure) is removed.
//           4. A minimal 3P footer line is appended in its place — just the
//              client display name, mirroring render.js's 3P footer choice.
//           5. Every donation URL is rewritten:
//                path:        …/{slug}-am         →  …/{slug}-am-{code}
//                utm_medium:  tld | ic            →  {code} (lowercased)
//              The utm_source / utm_campaign / amount values are preserved.
//
// Pure (no DOM, no fetch). Works server-side and client-side.

import { THREE_P_CODES } from '../campaign/schema.js';

// ──────────────────────────────────────────────────────────────────────────
// URL rewrite — AM donation URLs → 3P donation URLs
// ──────────────────────────────────────────────────────────────────────────

/**
 * Rewrite a single URL string: path slug `-am` → `-am-{code}`, utm_medium
 * `tld|ic` → `{code}`. URLs that don't look like AM donate URLs are left alone.
 *
 * @param {string} rawUrl  — may contain `&amp;` HTML entities
 * @param {string} code    — one of THREE_P_CODES (case-insensitive)
 * @returns {string}       — same URL, rewritten, with `&` re-encoded as `&amp;`
 *                            if the input had `&amp;`
 */
export function rewriteDonationUrlForCode(rawUrl, code) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  if (!/^https?:/i.test(rawUrl)) return rawUrl;
  const codeLower = String(code).toLowerCase();

  // The HTML attribute version often has &amp; — decode for URL parsing,
  // remember whether to re-encode on output.
  const hadAmpEntity = rawUrl.includes('&amp;');
  const decoded = hadAmpEntity ? rawUrl.replace(/&amp;/g, '&') : rawUrl;

  let u;
  try { u = new URL(decoded); } catch { return rawUrl; }

  // Only rewrite URLs that look like prospect-list donation links.
  // Heuristic: path ends in `-am` (with optional trailing slash) AND/OR
  // utm_medium is tld/ic. We accept either signal so a stripped-down URL
  // with just `?utm_medium=tld&amp;…` still rewrites.
  const path = u.pathname.replace(/\/+$/, '');
  const endsInAm = /-am$/.test(path);
  const utmMedium = (u.searchParams.get('utm_medium') || '').toLowerCase();
  // Prospect-list donate URLs mark the medium as the list (tld|ic) or the
  // generic `prospect` (hand-built creatives). All three become the vendor code.
  const isProspectMedium = ['tld', 'ic', 'prospect', 'setlist', 'bside', 'backstage', 'am'].includes(utmMedium);
  if (!endsInAm && !isProspectMedium) return rawUrl;

  if (endsInAm) {
    const trailing = u.pathname.endsWith('/') ? '/' : '';
    u.pathname = path + '-' + codeLower + trailing;
  }
  if (isProspectMedium) {
    u.searchParams.set('utm_medium', codeLower);
  }

  const out = u.toString();
  return hadAmpEntity ? out.replace(/&/g, '&amp;') : out;
}

/**
 * Rewrite every URL inside an HTML string. Walks `href="…"`, `src="…"`,
 * and `data-full-url="…"` attributes (single OR double quotes).
 */
export function rewriteAllUrlsInHtml(html, code) {
  if (!html) return '';
  const re = /\b(href|src|data-full-url)\s*=\s*("([^"]*)"|'([^']*)')/gi;
  return html.replace(re, (_, attr, _quoted, dq, sq) => {
    const url = dq != null ? dq : sq;
    const rewritten = rewriteDonationUrlForCode(url, code);
    const quote = dq != null ? '"' : "'";
    return `${attr}=${quote}${rewritten}${quote}`;
  });
}

// ──────────────────────────────────────────────────────────────────────────
// Strippers — remove prospect-list chrome from a pasted AM email
// ──────────────────────────────────────────────────────────────────────────

/**
 * Find a `<table …>…</table>` block whose inner HTML matches `marker`,
 * and return [before, matched, after]. Walks balanced <table>…</table>
 * by counting nested table opens/closes (rough but works for email-table
 * pyramids in practice).
 *
 * Returns null if no match.
 */
function findTableContaining(html, marker) {
  const lower = html.toLowerCase();
  const markerLower = marker.toLowerCase();
  const markerIdx = lower.indexOf(markerLower);
  if (markerIdx < 0) return null;

  // Walk backward from markerIdx to find the opening <table whose body
  // the marker sits inside.
  let openTagStart = -1;
  let depth = 0;
  // Scan forward over the whole document, tracking table depth, until
  // we cover markerIdx — the opener at the outermost depth covering it
  // is what we want.
  const tagRe = /<\s*\/?table\b[^>]*>/gi;
  const stack = [];
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tagStart = m.index;
    const tagEnd = tagRe.lastIndex;
    const isClose = /^<\s*\//.test(m[0]);
    if (!isClose) {
      stack.push(tagStart);
    } else {
      const open = stack.pop();
      if (open == null) continue; // malformed — bail
      // If marker sits inside [open .. tagEnd], we have our block
      if (open <= markerIdx && markerIdx < tagEnd) {
        return {
          before: html.slice(0, open),
          matched: html.slice(open, tagEnd),
          after:  html.slice(tagEnd),
        };
      }
    }
  }
  return null;
}

/**
 * Find a `<tr …>…</tr>` block whose inner HTML matches `marker`. Same
 * approach as findTableContaining, scoped to <tr>.
 */
function findRowContaining(html, marker) {
  const lower = html.toLowerCase();
  const markerLower = marker.toLowerCase();
  const markerIdx = lower.indexOf(markerLower);
  if (markerIdx < 0) return null;

  const tagRe = /<\s*\/?tr\b[^>]*>/gi;
  const stack = [];
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const tagStart = m.index;
    const tagEnd = tagRe.lastIndex;
    const isClose = /^<\s*\//.test(m[0]);
    if (!isClose) {
      stack.push(tagStart);
    } else {
      const open = stack.pop();
      if (open == null) continue;
      if (open <= markerIdx && markerIdx < tagEnd) {
        return {
          before: html.slice(0, open),
          matched: html.slice(open, tagEnd),
          after:  html.slice(tagEnd),
        };
      }
    }
  }
  return null;
}

// A chrome block (unsub strip, sponsor bar) is normally its own small nested
// <table>. Removing that whole table is correct — but only when it IS a
// dedicated chrome table. In hand-built creatives the same text is just a <tr>
// inside the ONE outer container table that wraps the entire email; removing
// that table wipes the whole message (blank 3KB output). So: remove the
// enclosing table only when it's a small fraction of the document; otherwise
// remove just the enclosing <tr> row and leave the body intact.
const CHROME_TABLE_MAX_FRACTION = 0.5;

function removeEnclosingChrome(html, marker) {
  const table = findTableContaining(html, marker);
  if (table && table.matched.length <= html.length * CHROME_TABLE_MAX_FRACTION) {
    return table.before + table.after;
  }
  const row = findRowContaining(html, marker);
  if (row) return row.before + row.after;
  // Only a container-sized table matched and there's no discrete row — leave the
  // document untouched rather than delete the entire email.
  return html;
}

/** Strip the `We appreciate your subscription` unsub strip (table or row). */
export function stripUnsubscribeHeader(html) {
  if (!html || !/We appreciate your subscription/i.test(html)) return html;
  return removeEnclosingChrome(html, 'We appreciate your subscription');
}

/** Strip the IC/TLD sponsor bar (the "from our sponsor" block — table or row). */
export function stripSponsorBar(html) {
  if (!html) return html;
  // Aftertone Media emits "read the update below from our sponsor"; some creatives
  // say "message" instead of "update". Fall back to the shorter, always-present
  // "from our sponsor," phrase so both wordings match.
  const markers = [
    'read the update below from our sponsor',
    'read the message below from our sponsor',
    'from our sponsor,',
  ];
  for (const marker of markers) {
    if (html.toLowerCase().includes(marker.toLowerCase())) {
      return removeEnclosingChrome(html, marker);
    }
  }
  return html;
}

/** Strip the `Material Connection Disclosure` prospect-list footer row. */
export function stripProspectFooter(html) {
  const found = findRowContaining(html, 'Material Connection Disclosure');
  return found ? found.before + found.after : html;
}

// IC and TLD list-branding wordmarks always live in these asset folders; client
// logos live under their own client folders (…/email/omg/, …/email/fw/, etc.).
// So this src pattern uniquely identifies a list masthead — never a client logo.
const LIST_LOGO_SRC_RE = /eimagesrv\.com\/email\/(?:ic|tld)\//i;

function stripTagsToText(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when a table row holds only the list logo (no other text or images). */
function rowIsOnlyListLogo(rowHtml) {
  if (stripTagsToText(rowHtml)) return false; // row has visible copy — keep it
  const imgs = rowHtml.match(/<img\b[^>]*>/gi) || [];
  for (const img of imgs) {
    const sm = img.match(/\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i);
    const src = sm ? (sm[2] != null ? sm[2] : sm[3]) : '';
    if (!LIST_LOGO_SRC_RE.test(src)) return false; // a non-list image lives here too
  }
  return true;
}

/** Remove one list-logo image (with its wrapping donate anchor) inline. */
function removeListLogoInline(html, logoSrc) {
  const esc = logoSrc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const anchored = new RegExp(
    `<a\\b[^>]*>\\s*<img\\b[^>]*\\bsrc\\s*=\\s*["']${esc}["'][^>]*>\\s*<\\/a>`,
    'i',
  );
  if (anchored.test(html)) return html.replace(anchored, '');
  const bare = new RegExp(`<img\\b[^>]*\\bsrc\\s*=\\s*["']${esc}["'][^>]*>`, 'i');
  return html.replace(bare, '');
}

/**
 * Remove IC/TLD list-branding wordmarks. For 3P the recipient is on the vendor's
 * list, not IC/TLD, so the list masthead must never ship. In standard AM renders
 * the wordmark rides inside the sponsor-bar table (already stripped); this covers
 * hand-built creatives where the masthead is its own standalone row.
 *
 * When the logo sits alone in a row, the whole row goes (no empty gap). If it
 * shares a row with real copy, only the logo image is removed.
 */
export function stripListLogos(html) {
  if (!html) return html || '';
  let out = html;
  for (let guard = 0; guard < 50; guard++) {
    const imgRe = /<img\b[^>]*\bsrc\s*=\s*("([^"]*)"|'([^']*)')[^>]*>/gi;
    let hit = null;
    let m;
    while ((m = imgRe.exec(out)) !== null) {
      const src = m[2] != null ? m[2] : m[3];
      if (LIST_LOGO_SRC_RE.test(src)) { hit = src; break; }
    }
    if (!hit) break;
    const row = findRowContaining(out, hit);
    if (row && rowIsOnlyListLogo(row.matched)) {
      out = row.before + row.after;
    } else {
      out = removeListLogoInline(out, hit);
    }
  }
  return out;
}

// ──────────────────────────────────────────────────────────────────────────
// Client display-name extraction — used to seed the minimal 3P footer line.
// Tries (in order): the second logo's alt attribute, the <title>, otherwise
// returns the empty string.
// ──────────────────────────────────────────────────────────────────────────

export function extractClientDisplayName(html) {
  if (!html) return '';
  // Prefer "Please read the update below from our sponsor, X." — that's the
  // sponsor name as written by the platform. We pull the X.
  const sponsor = html.match(/from our sponsor,\s*([^.<]+?)\s*\./i);
  if (sponsor) return decodeHtmlEntities(sponsor[1].trim());

  // Otherwise: any <title>Support X</title>
  const title = html.match(/<title[^>]*>\s*Support\s+([^<]+?)\s*<\/title>/i);
  if (title) return decodeHtmlEntities(title[1].trim());

  // Otherwise: the first `alt="X"` on a logo-shaped image (height/width set)
  const alt = html.match(/<img[^>]+alt=["']([^"']+)["'][^>]*>/i);
  if (alt) return decodeHtmlEntities(alt[1].trim());

  return '';
}

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

// ──────────────────────────────────────────────────────────────────────────
// Sendy / Mautic merge-tag flattening.
//
// Prospect-list emails have `Dear [FirstName,fallback=Friend],` — that's
// platform-specific merge syntax. 3P vendor lists don't process it, so on
// arrival the recipient would literally see "Dear [FirstName,fallback=
// Friend]," in their inbox. Flatten to the fallback value so the rendered
// tag becomes `Dear Friend,` regardless of what the vendor's platform does.
// ──────────────────────────────────────────────────────────────────────────

/**
 * Replace `[FirstName,fallback=X]` (and `[FirstName, fallback=X]`) with
 * just `X`. Case-insensitive on the field name. Returns the count of
 * substitutions made via the second tuple element so callers can report it.
 */
export function flattenMergeTags(html) {
  if (!html) return { html: '', count: 0 };
  let count = 0;
  const out = String(html).replace(
    /\[FirstName\s*,\s*fallback=([^\]]*)\]/gi,
    (_, fallback) => { count++; return String(fallback || '').trim(); },
  );
  return { html: out, count };
}

// ──────────────────────────────────────────────────────────────────────────
// Link summary — extract every unique href in the input HTML, classify each,
// and count occurrences. Used by the Tools UI to show the user exactly which
// links will end up in the rendered email so nothing slips through broken.
// ──────────────────────────────────────────────────────────────────────────

const PLACEHOLDER_HREFS = new Set(['[unsubscribe]', '[webversion]', '[preview]']);

/**
 * Classify a single href into one of:
 *   donate       — contains utm_campaign=am (will be rewritten to 3P)
 *   placeholder  — Sendy/Mautic placeholder ([unsubscribe], [webversion])
 *   anchor       — '#' or empty
 *   mailto       — `mailto:` link
 *   tel          — `tel:` link
 *   external     — any other http(s) URL (ad-hoc — left as-is by converter)
 *   other        — anything else (javascript:, data:, raw text)
 */
export function classifyHref(href) {
  if (href == null) return 'other';
  const h = String(href).trim();
  if (h === '' || h === '#') return 'anchor';
  if (PLACEHOLDER_HREFS.has(h)) return 'placeholder';
  if (h.startsWith('mailto:')) return 'mailto';
  if (h.startsWith('tel:')) return 'tel';
  if (/^https?:/i.test(h)) {
    // CTA URL heuristic = utm_campaign=am (case-insensitive). Allow
    // either decoded `&` or HTML-entity `&amp;` separators.
    if (/[?&](?:amp;)?utm_campaign=am\b/i.test(h)) return 'donate';
    return 'external';
  }
  return 'other';
}

/**
 * Walk the HTML for `href="…"` (and `href='…'`) attributes and return a
 * stable, ordered array of unique hrefs with classification + count.
 *
 * Returns: [{ href, count, type, decoded }] — `decoded` is the &amp;-decoded
 * version (handy for showing the user what the URL actually means).
 */
export function extractUniqueHrefs(html) {
  if (!html) return [];
  const re = /\bhref\s*=\s*("([^"]*)"|'([^']*)')/gi;
  const map = new Map();
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = (m[2] != null ? m[2] : m[3]) || '';
    if (!map.has(raw)) {
      map.set(raw, {
        href: raw,
        decoded: raw.replace(/&amp;/g, '&'),
        type: classifyHref(raw),
        count: 1,
      });
    } else {
      map.get(raw).count++;
    }
  }
  // Stable sort: donate first (most actionable), then placeholder, external,
  // mailto, tel, anchor, other. Within a group, ordered by first appearance.
  const order = ['donate', 'placeholder', 'external', 'mailto', 'tel', 'anchor', 'other'];
  const seen = Array.from(map.values());
  seen.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  return seen;
}

// ──────────────────────────────────────────────────────────────────────────
// Strip the gray outer background so the 3P HTML drops cleanly into a
// vendor's own template. Vendors set their own page bg + chrome — shipping
// the prospect-list `#dddddd` makes a hard edge inside their layouts.
// We only zap that color value (leaves any other inline body/center styles
// alone).
// ──────────────────────────────────────────────────────────────────────────

function stripOuterBackground(html) {
  if (!html) return html;
  let out = html;
  // Body
  out = out.replace(
    /(<body\b[^>]*style="[^"]*?)background-color\s*:\s*#dddddd\s*;?/gi,
    '$1',
  );
  out = out.replace(
    /<body\b([^>]*?)\sstyle="\s*"/gi,
    '<body$1',
  );
  // <center>
  out = out.replace(
    /(<center\b[^>]*style="[^"]*?)background-color\s*:\s*#dddddd\s*;?/gi,
    '$1',
  );
  out = out.replace(
    /(<center\b[^>]*style="[^"]*?)background\s*:\s*#dddddd\s*;?/gi,
    '$1',
  );
  out = out.replace(
    /<center\b([^>]*?)\sstyle="\s*"/gi,
    '<center$1',
  );
  return out;
}

// ──────────────────────────────────────────────────────────────────────────
// Filename derivation — produce the canonical 3P filename parts so the user
// can drop the downloaded files straight into a vendor folder without
// renaming. Naming convention:
//
//   {CLIENTCODE}_{campaign-title}_{VENDORCODE}_MB_{YYYY-MM-DD}.html
//
// Example for the OMG "cannot be beaten" prospect HTML:
//   OMG_cannot-be-beaten_AV_MB_2026-05-05.html
//
// We derive:
//   clientCode   — short uppercase code (OMG, ALF, NCLU, ...) by inspecting
//                  the donate URL's account-slug + path-prefix
//   campaignTitle — the URL slug WITHOUT the leading client prefix and
//                  WITHOUT the trailing -am (the campaign's pure name)
// ──────────────────────────────────────────────────────────────────────────

// Account-slug → client code map. Mirrors the rules in src/campaign/render.js
// (PLATFORM_BY_CLIENT + anedotAccountSlugForClient + winred special-case).
const ACCOUNT_SLUG_TO_CLIENT = {
  // Anedot
  'okeefemediagroup': 'OMG',
  'liberty-guard': 'LG',     // ambiguous: also LG-OMG; we resolve below
  'moms': 'MFA',
  'mfa': 'MFA',
  'omg': 'OMG',
  'lg': 'LG',
  // WinRed
  'national-constitutional-law-union': 'NCLU',
  'nclu': 'NCLU',
  // Revv
  'donate.americanlibertyfund.com': 'ALF',
  'loomered.revv.co': 'LL',
  'alf.revv.co': 'ALF',
  'll.revv.co': 'LL',
};

// Path-prefix → client code (strongest signal — embedded in the URL slug).
// Example path: /okeefemediagroup/lg-omg-cannot-be-beaten-am → "lg-omg" prefix
const PATH_PREFIX_TO_CLIENT = [
  // Order matters — longer prefixes first so "lg-omg-" wins over "lg-".
  ['lg-omg-', 'LG-OMG'],
  ['nclu-',   'NCLU'],
  ['omg-',    'OMG'],
  ['alf-',    'ALF'],
  ['mfa-',    'MFA'],
  ['lg-',     'LG'],
  ['ll-',     'LL'],
];

/**
 * Pull a representative donate URL out of HTML — the first href that points
 * at a donation host. Used by the filename deriver to read the campaign slug.
 */
function findFirstDonateUrl(html) {
  if (!html) return null;
  const re = /\bhref\s*=\s*("([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = (m[2] != null ? m[2] : m[3]) || '';
    if (classifyHref(raw) === 'donate') return raw.replace(/&amp;/g, '&');
  }
  return null;
}

/**
 * Derive {clientCode, campaignTitle} from any prospect-list HTML (or already-
 * converted 3P HTML). Returns nulls if it can't be inferred.
 */
export function deriveCampaignFilenameParts(html) {
  const url = findFirstDonateUrl(html);
  if (!url) return { clientCode: null, campaignTitle: null };
  let u;
  try { u = new URL(url); } catch { return { clientCode: null, campaignTitle: null }; }

  // Path is /{accountSlug}/{prefix}{slug}-am[-{code}]
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs.length < 2) return { clientCode: null, campaignTitle: null };
  const accountSlug = segs[0];
  let pathSlug = segs[1];

  // Strip trailing -am-{code} OR -am (we may be reading a converted file)
  pathSlug = pathSlug.replace(/-am(?:-[a-z0-9]+)?$/i, '');

  // Determine client code: prefer the path prefix (strongest signal),
  // fall back to the account-slug map. Then strip the prefix from pathSlug.
  let clientCode = null;
  let campaignTitle = pathSlug;
  for (const [prefix, code] of PATH_PREFIX_TO_CLIENT) {
    if (pathSlug.toLowerCase().startsWith(prefix)) {
      clientCode = code;
      campaignTitle = pathSlug.slice(prefix.length);
      break;
    }
  }
  if (!clientCode) {
    clientCode = ACCOUNT_SLUG_TO_CLIENT[u.hostname]
              || ACCOUNT_SLUG_TO_CLIENT[accountSlug]
              || null;
  }

  return {
    clientCode: clientCode,
    campaignTitle: campaignTitle || null,
  };
}

/**
 * Build the canonical 3P filename for one vendor code.
 *   buildThreePFilename({ clientCode: 'OMG', campaignTitle: 'cannot-be-beaten' }, 'AV')
 *     → 'OMG_cannot-be-beaten_AV_MB_2026-05-05.html'
 */
export function buildThreePFilename(parts, vendorCode, dateStr) {
  const date = dateStr || new Date().toISOString().slice(0, 10);
  const c = (parts?.clientCode || 'CLIENT').toUpperCase();
  const t = (parts?.campaignTitle || 'campaign').toLowerCase();
  const v = String(vendorCode || '').toUpperCase();
  return `${c}_${t}_${v}_MB_${date}.html`;
}

// ──────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────

/**
 * Convert an AM (prospect-list) HTML email into the 3P version for one
 * vendor code.
 *
 * @param {string} html  — full prospect-list HTML, complete document
 * @param {string} code  — one of THREE_P_CODES (case-insensitive)
 * @returns {{ html: string, report: object }}
 *           html   — converted full HTML document, ready to download
 *           report — counts of what was stripped and rewritten
 */
export function convertAmHtmlTo3P(html, code) {
  const report = {
    code: String(code).toUpperCase(),
    strippedUnsubHeader: false,
    strippedSponsorBar: false,
    strippedProspectFooter: false,
    strippedListLogos: false,
    rewrittenUrlCount: 0,
    flattenedMergeTagCount: 0,
    clientDisplayName: '',
  };
  if (!html || typeof html !== 'string') {
    return { html: '', report };
  }
  if (!THREE_P_CODES.includes(report.code)) {
    // Allow lowercase / arbitrary input; just record it as-is in the report
    // and continue — the rewrites all use the code lowercased anyway.
  }

  // 1. Detect client display name BEFORE we strip the sponsor bar
  report.clientDisplayName = extractClientDisplayName(html);

  // 2. Strip prospect chrome
  let out = html;
  const beforeUnsub = out;
  out = stripUnsubscribeHeader(out);
  if (out !== beforeUnsub) report.strippedUnsubHeader = true;

  const beforeSponsor = out;
  out = stripSponsorBar(out);
  if (out !== beforeSponsor) report.strippedSponsorBar = true;

  const beforeFooter = out;
  out = stripProspectFooter(out);
  if (out !== beforeFooter) report.strippedProspectFooter = true;

  // Remove IC/TLD list wordmarks — for 3P these always come out (the standard
  // sponsor-bar strip catches them in normal renders; this catches hand-built
  // mastheads). Runs after the sponsor-bar strip so it's a no-op there.
  const beforeLogos = out;
  out = stripListLogos(out);
  if (out !== beforeLogos) report.strippedListLogos = true;

  // 3. Strip the gray prospect-list outer bg (#dddddd) on <body> + <center>.
  // Vendors paste this HTML into their own templates — the gray border
  // around the 600px column conflicts with theirs. Any metallic image
  // footer already inside the creative is left alone.
  out = stripOuterBackground(out);

  // 4. Flatten Sendy/Mautic merge tags ([FirstName,fallback=Friend] → Friend)
  // because vendor lists don't process this syntax.
  const flattened = flattenMergeTags(out);
  out = flattened.html;
  report.flattenedMergeTagCount = flattened.count;

  // 5. Rewrite every donation URL
  const beforeRewrite = out;
  out = rewriteAllUrlsInHtml(out, code);
  // Crude count: number of times utm_medium got swapped in
  const countMatches = (s, re) => (s.match(re) || []).length;
  const swapped = countMatches(out, new RegExp(`utm_medium=${String(code).toLowerCase()}\\b`, 'g'));
  report.rewrittenUrlCount = swapped;
  if (swapped === 0 && beforeRewrite === out) {
    // No URLs rewritten — flag so caller can warn user
    report.rewrittenUrlCount = 0;
  }

  return { html: out, report };
}

/**
 * Convert an AM email into all 11 3P variants at once.
 * Returns an object keyed by code: { AV: { html, report }, BM: { html, report }, … }
 */
export function convertAmHtmlToAllThreeP(html, codes = THREE_P_CODES) {
  const out = {};
  for (const code of codes) {
    out[code] = convertAmHtmlTo3P(html, code);
  }
  return out;
}
