// src/campaign/rentals.js
//
// Rental flow logic — ported from mb-cursor's rental.html + rentalBatchUpload.js
// without the wizard chrome. Three responsibilities:
//
//   1. Parse a "Donor Bureau" portal paste into a rental record (clientName,
//      creativeId, subject, preheader, fromAlias, testSendStatus, landingPage,
//      htmlFilename, messageType).
//   2. Build a rental record from an uploaded .html file (multi-upload friendly).
//   3. Wrap the sponsored HTML in the IC or TLD shell — sponsor bar with the
//      list wordmark + "Please read the update from our sponsor, X" + the
//      list-specific footer with disclaimer + unsub.
//
// Pure (no DOM, no fetch) — push.js handles the actual Sendy POST.

import { LISTS, sponsoredListHeaderLogo } from '../hub/lists.js';

// ──────────────────────────────────────────────────────────────────────────
// Paste-parser (Donor Bureau portal page)
// ──────────────────────────────────────────────────────────────────────────

const AM_UTM_SLOTS = ['utm_term', 'utm_content', 'utm_medium', 'utm_source', 'utm_campaign'];

/**
 * Add Aftertone Media attribution without changing any vendor-owned UTM value.
 * We prefer utm_term (the established rental convention), then use the first
 * other unused standard UTM slot. If all five slots are occupied, leave the
 * URL untouched instead of clobbering the vendor's tracking.
 */
export function addAftertoneTracking(url, value = 'am') {
  if (!url || typeof url !== 'string') return url;
  const decoded = url.replace(/&amp;/gi, '&');
  const escapedValue = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (AM_UTM_SLOTS.some((key) => new RegExp(`[?&]${key}=${escapedValue}(?:&|#|$)`, 'i').test(decoded))) return url;
  const slot = AM_UTM_SLOTS.find((key) => !new RegExp(`[?&]${key}=`, 'i').test(decoded));
  if (!slot) return url;

  const hashAt = url.indexOf('#');
  const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const hash = hashAt >= 0 ? url.slice(hashAt) : '';
  const separator = base.includes('?') ? (/(?:&amp;)/i.test(base) ? '&amp;' : '&') : '?';
  return `${base}${separator}${slot}=${encodeURIComponent(value)}${hash}`;
}

function escapeRegex(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Extract the first non-empty, non-"Copy"-prefixed line after a label. */
function extractFieldValue(text, label) {
  const re = new RegExp(escapeRegex(label), 'i');
  const m = re.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  for (const raw of rest.split(/\r?\n/)) {
    const t = raw.trim();
    if (!t) continue;
    if (/^copy\s/i.test(t)) continue;
    return t;
  }
  return null;
}

/** Collect repeated Subject/Title or Subject Line fields in source order. */
export function extractRentalSubjectOptions(text) {
  if (!text || typeof text !== 'string') return [];
  const lines = text.split(/\r?\n/);
  const options = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const label = line.match(/^subject(?:\s*\/\s*title|\s+line)?(?:\s*\d+)?\s*(?::|-)?\s*(.*)$/i);
    if (!label) continue;
    let value = (label[1] || '').trim();
    if (!value) {
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j].trim();
        if (!candidate || /^copy\s/i.test(candidate)) continue;
        value = candidate;
        break;
      }
    }
    if (value && !options.includes(value)) options.push(value);
  }
  return options;
}

/** Donor Bureau paste → structured rental fields. */
export function parseDonorBureauPaste(text) {
  const r = {
    clientName: null,
    creativeId: null,
    subject: null,
    subjectOptions: [],
    preheader: null,
    fromAlias: null,
    testSendStatus: null,
    landingPage: null,
    htmlFilename: null,
    messageType: 'Email',
    errors: [],
  };
  if (!text || typeof text !== 'string') {
    r.errors.push('Empty paste');
    return r;
  }

  const messageType = extractFieldValue(text, 'Message Type');
  if (messageType) r.messageType = messageType.trim();

  const clientName = extractFieldValue(text, 'Client Name');
  if (clientName) r.clientName = clientName.trim();
  else r.errors.push('Client Name not found');

  const creativeIdLine = extractFieldValue(text, 'Creative ID');
  if (creativeIdLine) {
    const m = creativeIdLine.match(/(Em-[a-z0-9]+)/i);
    r.creativeId = (m ? m[1] : creativeIdLine).trim();
  } else r.errors.push('Creative ID not found');

  const subjectOptions = extractRentalSubjectOptions(text);
  r.subjectOptions = subjectOptions;
  const subjectLine = subjectOptions[0] || extractFieldValue(text, 'Subject/Title');
  if (subjectLine) r.subject = subjectLine.trim();
  else r.errors.push('Subject/Title not found');

  const preheader = extractFieldValue(text, 'Preheader');
  if (preheader !== null) {
    const t = preheader.trim();
    r.preheader = /^none specified$/i.test(t) ? '' : t;
  }

  const fromAlias = extractFieldValue(text, 'From Alias');
  if (fromAlias) r.fromAlias = fromAlias.trim();
  else r.errors.push('From Alias not found');

  const testSend = extractFieldValue(text, 'Test Send Status');
  if (testSend) r.testSendStatus = testSend.trim();

  const landingLine = extractFieldValue(text, 'Landing Page');
  if (landingLine) {
    const m = landingLine.match(/https?:\/\/[^\s]+/i);
    let lp = (m ? m[0] : landingLine).trim();
    // Keep the vendor URL untouched here. Destination-specific AM tracking
    // is added later while rendering the IC or TLD variant.
    r.landingPage = lp;
  } else r.errors.push('Landing Page not found');

  const htmlLine = extractFieldValue(text, 'Creative Message');
  if (htmlLine) {
    const m = htmlLine.match(/([A-Z0-9-]+\.html)/i);
    r.htmlFilename = (m ? m[1] : htmlLine).trim();
  }
  return r;
}

// ──────────────────────────────────────────────────────────────────────────
// Filename helpers + rental record builder
// ──────────────────────────────────────────────────────────────────────────

/** Extract a short sponsor token from a filename (NCPD-EM-193B.html → NCPD). */
export function extractSponsorFromFilename(filename) {
  if (!filename || typeof filename !== 'string') return null;
  const base = filename.replace(/\.html?$/i, '').trim();
  const segment = base.split('-')[0];
  return segment || null;
}

/** Rough preview text from sanitized body HTML (first ~120 chars of plain text). */
export function extractPreviewSnippet(html, fallback = 'Friend') {
  if (!html) return '';
  const stripped = String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '';
  // Skip a leading "Dear X," / "Hello X,"
  const cleaned = stripped.replace(/^(?:Dear|Hello|Hi|Hey)\s+[^,]{1,40},\s*/i, '');
  return cleaned.slice(0, 120);
}

/**
 * Build a rental record from an uploaded HTML file's content. Sanitizes the
 * body so any sneaky donate URLs become xlinkx and external links get
 * stripped before they ever ship to recipients.
 *
 * @param {{ name: string, size?: number }} file
 * @param {string} html — file.text() output
 * @returns {object} rental record
 */
export function createRentalFromFile(file, html, opts = {}) {
  const isNcpd = /ncpd/i.test(file.name);
  const rentalHtml = html || '';
  const preheader = extractPreviewSnippet(rentalHtml);
  return {
    id: `rental-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName: file.name,
    fileSize: file.size || (html ? html.length : 0),
    // Rental creatives arrive with vendor-owned, per-link tracking. Keep the
    // source URLs intact; wrapSponsoredRentalForList adds AM attribution to
    // an unused UTM slot at render time.
    html: rentalHtml,
    sanitizeReport: null,
    isNcpd,
    formData: {
      clientName: extractSponsorFromFilename(file.name),
      creativeId: null,
      campaignTitle: String(file.name || '').replace(/\.html?$/i, ''),
      subject: null,
      subjectIc: null,
      subjectTld: null,
      preheader,
      fromAlias: null,
      testSendStatus: null,
      landingPage: null,
      messageType: 'Email',
    },
    rentalParse: null,
    vendor: opts.vendor || null, // 'donorbureau' | 'olympic'
    lists: Array.isArray(opts.lists) ? opts.lists.slice() : ['setlist', 'bside', 'backstage'],
    pushStatus: {}, // { ic: 'pending'|'queued'|'success'|'error', tld: ... }
    createdAt: Date.now(),
  };
}

/** House AM campaigns only — never rental-shaped partner creatives. */
export function isHouseCampaignRecord(row) {
  if (!row || typeof row !== 'object') return false;
  const id = String(row.id || '');
  if (id.startsWith('rental-') || id.startsWith('camp-')) return false;
  if (row.fileName && row.formData && !row.sourceId) return false;
  return Boolean(row.slug && row.sourceId);
}

export function isolateHouseCampaigns(campaigns) {
  return (campaigns || []).filter(isHouseCampaignRecord);
}

/** Partner creatives only — never AM store campaigns or camp-* wrappers. */
export function isSponsoredRentalRecord(row) {
  if (!row || typeof row !== 'object') return false;
  if (isHouseCampaignRecord(row)) return false;
  const id = String(row.id || '');
  if (!id || id.startsWith('camp-')) return false;
  if (row.campaignId) return false;
  return Boolean(row.fileName || row.formData || row.html != null);
}

export function isolateSponsoredRentals(rentals) {
  return (rentals || []).filter(isSponsoredRentalRecord);
}

/** Apply a parsed Donor Bureau result to a rental's formData. */
export function applyParseToRental(rental, parsed) {
  if (!rental || !parsed) return rental;
  rental.rentalParse = { ...parsed, parsedAt: Date.now() };
  rental.formData = {
    ...rental.formData,
    clientName: parsed.clientName || rental.formData.clientName,
    creativeId: parsed.creativeId || rental.formData.creativeId,
    campaignTitle: parsed.campaignTitle || rental.formData.campaignTitle,
    subject: parsed.subject || rental.formData.subject,
    subjectTld: parsed.subjectOptions?.[0] || rental.formData.subjectTld,
    subjectIc: parsed.subjectOptions?.[1] || rental.formData.subjectIc,
    preheader: parsed.preheader != null ? parsed.preheader : rental.formData.preheader,
    fromAlias: parsed.fromAlias || rental.formData.fromAlias,
    testSendStatus: parsed.testSendStatus || rental.formData.testSendStatus,
    landingPage: parsed.landingPage || rental.formData.landingPage,
    messageType: parsed.messageType || rental.formData.messageType || 'Email',
  };
  rental.vendor = 'donorbureau';
  return rental;
}

/** Resolve a destination-specific subject, falling back to the shared one. */
export function subjectForRentalList(rental, listKey) {
  const fd = rental?.formData || {};
  // The opposite list is the explicit fallback. `subject` is retained only
  // as a migration bridge for rentals saved before list-specific subjects.
  if (listKey === 'backstage') {
    return (fd.subjectBackstage || fd.subjectIc || fd.subjectTld || fd.subject || '').trim();
  }
  if (listKey === 'setlist' || listKey === 'ic') return (fd.subjectIc || fd.subjectTld || fd.subject || '').trim();
  if (listKey === 'bside' || listKey === 'tld') return (fd.subjectTld || fd.subjectIc || fd.subject || '').trim();
  return (fd.subjectIc || fd.subjectTld || fd.subjectBackstage || fd.subject || '').trim();
}

// ──────────────────────────────────────────────────────────────────────────
// IC / TLD list shell wrapping (mirrors mb-cursor/src/js/rentalBatchUpload.js)
// ──────────────────────────────────────────────────────────────────────────

export const SPONSORED_LIST_HEADER_LOGO = {
  setlist: sponsoredListHeaderLogo('setlist'),
  bside: sponsoredListHeaderLogo('bside'),
  backstage: sponsoredListHeaderLogo('backstage'),
  ic: sponsoredListHeaderLogo('setlist'),
  tld: sponsoredListHeaderLogo('bside'),
};

function sponsoredListFooterRow(listKey) {
  const destId = listKey === 'tld' ? 'bside'
    : listKey === 'ic' ? 'setlist'
    : listKey;
  const footerHtml = LISTS[destId]?.footerHtml || LISTS.setlist.footerHtml;
  return '<tr><td style="padding:0;">' + footerHtml + '</td></tr>';
}

/** Append a query param onto a URL, respecting whether it already has a "?". */
function appendParam(url, key, value) {
  const hashAt = url.indexOf('#');
  const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const hash = hashAt >= 0 ? url.slice(hashAt) : '';
  const separator = base.includes('?') ? (/(?:&amp;)/i.test(base) ? '&amp;' : '&') : '?';
  return base + separator + key + '=' + encodeURIComponent(value) + hash;
}

function replaceLinksInHtml(htmlContent, landingPageUrl, trackingValue) {
  if (!htmlContent || !landingPageUrl) return htmlContent;
  return htmlContent.replace(/href=["']([^"']+)["']/gi, (m, url) => {
    if (url === '[unsubscribe]' || url === '[webversion]') return m;
    // Vendor URLs are authoritative. Preserve every existing query parameter
    // and add our marker only in an unused UTM slot.
    if (/^https?:\/\//i.test(url)) return 'href="' + addAftertoneTracking(url, trackingValue) + '"';
    // sanitizeBodyLinks (run earlier, in createRentalFromFile) already
    // converted the vendor's tiered donate buttons into xlinkNx placeholders
    // carrying the button's dollar amount (e.g. "Donate $250" → xlink250x).
    // Blindly overwriting every href with the flat landing page — the old
    // behavior — collapsed every tier onto one identical link with no
    // amount, so a $10 click and a $1,000 click went to the same page.
    // Carry the amount through as a query param instead.
    const amountMatch = /^xlink(\d+)x$/i.exec(url);
    const trackedLandingPage = addAftertoneTracking(landingPageUrl, trackingValue);
    if (amountMatch) return 'href="' + appendParam(trackedLandingPage, 'amount', amountMatch[1]) + '"';
    return 'href="' + trackedLandingPage + '"';
  });
}

/**
 * Wrap a rental's sponsored body in the proper IC or TLD list shell.
 * Returns a complete `<!doctype html>...</html>` document ready for Sendy.
 *
 * @param {object} rental — result of createRentalFromFile (+ applyParseToRental)
 * @param {'ic'|'tld'} listKey
 * @returns {string} full email HTML
 */
export function wrapSponsoredRentalForList(rental, listKey) {
  const fd = rental.formData || {};
  const sponsorName = fd.clientName || 'Our Sponsor';
  const previewText = fd.preheader || 'Support our sponsor today.';
  const landingPage = fd.landingPage || '';
  const trackingValue = listKey === 'backstage'
    ? 'am-backstage'
    : (listKey === 'tld' || listKey === 'bside') ? 'am-bside'
    : 'am-setlist';
  const documentTitle = listKey === 'backstage' ? 'Backstage'
    : (listKey === 'tld' || listKey === 'bside') ? 'B-Side'
    : 'The Setlist';
  const rawHtml = rental.html || '';

  // Pull the inner <body> if a full doc was uploaded
  let bodyFragment = rawHtml;
  if (/<\s*html[\s>]|<\s*body[\s>]/i.test(rawHtml)) {
    const m = rawHtml.match(/<body[^>]*>([\s\S]*?)<\/body\s*>/i);
    if (m && m[1]) bodyFragment = m[1].trim();
  }

  let normalized = landingPage ? replaceLinksInHtml(bodyFragment, landingPage, trackingValue) : bodyFragment;
  // Width/margin normalizations (carry-over from rentalBatchUpload.js)
  normalized = normalized
    .replace(/width\s*=\s*["']500["']/gi, 'width="600"')
    .replace(/width\s*:\s*500px/gi, 'width: 600px')
    .replace(/margin\s*:\s*0\s+auto\s*;?/gi, 'margin: 0;')
    .replace(/margin\s*:\s*0\s+auto(?![;])/gi, 'margin: 0')
    .replace(/padding:\s*20px\s+0(px)?\s*;?/i, 'padding: 0;')
    // Mailchimp merge tag → canonical Sendy/Mautic merge tag (render.js uses the same fallback convention)
    .replace(/\*\|FNAME\|\*/gi, '[FirstName,fallback=Patriot]')
    // Vendor exports often wrap their whole email in a full-page shell
    // (e.g. Stripo's "es-wrapper", class="body" on <body>) sized
    // width:100%;height:100% to fill their own standalone page. Once lifted
    // into our fixed-width container that height:100% resolves against the
    // browser viewport instead of a real page and balloons into a background
    // box that spills past our email's boundaries. height:100% has no
    // legitimate use inside an embedded fragment, so strip it outright.
    .replace(/height\s*=\s*["']100%["']\s*/gi, '')
    .replace(/height\s*:\s*100%\s*;?/gi, '');

  // Vendor HTML (Stripo/Mailchimp exports) often relies on a <head> media
  // query (e.g. ".adapt-img{width:100%!important;height:auto!important}")
  // to make fixed-pixel-width images shrink on mobile. That <head> never
  // makes it into the wrap (only <body> is kept), so without this the
  // images stay locked to their declared width and look oversized/broken
  // once the fluid wrapper table reflows on a phone. Make every <img>
  // responsive directly via inline style so it degrades safely everywhere.
  normalized = normalized.replace(/<img\b([^>]*)>/gi, (full, attrs) => {
    if (/style\s*=/.test(attrs)) {
      return `<img${attrs.replace(/style\s*=\s*(["'])(.*?)\1/i, (m, q, style) =>
        `style=${q}${style.replace(/;?\s*$/, ';')}max-width:100%;height:auto;${q}`)}>`;
    }
    return `<img${attrs} style="max-width:100%;height:auto;">`;
  });

  const logoHtml = SPONSORED_LIST_HEADER_LOGO[listKey] || SPONSORED_LIST_HEADER_LOGO.ic;
  const listFooterRow = sponsoredListFooterRow(listKey);

  const unsubscribeHeader =
    '<table border="0" cellpadding="0" cellspacing="0" role="presentation" width="100%" style="mso-table-lspace:0pt;mso-table-rspace:0pt;border-collapse:collapse;width:100%;"><tbody><tr>' +
    '<td style="padding:0;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;font-size:13px;line-height:17px;color:#181818;text-align:center;">' +
    '<div style="margin:0;padding:0;line-height:17px;">Thanks for being on this list.</div>' +
    '<div style="margin:2px 0 0;padding:0;line-height:17px;">Don\'t want these emails? ' +
    '<strong><a href="[unsubscribe]" style="text-decoration:underline;color:#111111;font-weight:700;">Unsubscribe</a></strong>.</div>' +
    '<hr style="margin:6px 0 0;"></td></tr></tbody></table>';

  const sponsorHeader =
    '<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;max-width:600px;width:100%;margin:0 auto;" width="100%" align="center"><tbody>' +
    '<tr><td style="padding:0 20px;background-color:#ffffff;text-align:center;" align="center">' +
    '<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;max-width:600px;width:100%;margin:0 auto;" width="100%" align="center"><tbody>' +
    '<tr><td style="padding-top:16px;padding-bottom:8px;text-align:center;" align="center">' +
    '<div style="text-align:center;"><a href="' + (landingPage ? addAftertoneTracking(landingPage, trackingValue) : '#') + '" style="display:inline-block;text-decoration:none;">' + logoHtml + '</a></div></td></tr>' +
    '<tr><td style="padding-top:8px;padding-bottom:12px;font-family:\'Palatino\',serif;font-size:16px;line-height:20px;color:#2c2c2c;text-align:center;" align="center">' +
    '<hr style="margin:0 0 10px 0;">Please read the update below from our sponsor, ' + sponsorName + '.<hr style="margin:10px 0 0 0;">' +
    '</td></tr></tbody></table></td></tr></tbody></table>';

  // Some vendor exports (e.g. Stripo/full-doc templates like the TPPAC
  // creative) already ship their own fixed ~600px-wide, self-padded content
  // table. Adding our own 40px side padding on top of that blows the total
  // width past our 600px shell (600 + 80 = 680) and creates horizontal
  // overflow. Only add outer padding for bare content fragments that don't
  // already bring their own near-600px table.
  const hasOwnFixedWidthTable = /(?:width\s*[:=]\s*["']?)(5[5-9]\d|6[0-2]\d)(?:px)?["']?/i.test(normalized);
  const bodyCellPadding = hasOwnFixedWidthTable ? '0' : '0 20px';

  const bodyTable =
    '<table border="0" cellpadding="0" cellspacing="0" class="sponsored-body-table" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
    '<tr><td class="sponsored-body-cell" style="padding:' + bodyCellPadding + ';background-color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:26px;color:#111;width:100%;text-align:left;" width="100%" align="left">' +
    normalized + '</td></tr></tbody></table>';

  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">' +
    '<title>' + documentTitle + '</title><style>body{width:100%;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;margin:0;padding:0;background-color:#dddddd;}' +
    'table{mso-table-lspace:0pt;mso-table-rspace:0pt;border-collapse:collapse;width:100%;}img{border:0;outline:none;-ms-interpolation-mode:bicubic;}' +
    // Vendor exports (Stripo, etc.) often set fixed pixel widths on nested
    // tables/cells (width="558", style="width:600px") and rely on their own
    // <head> media query to force them fluid below ~600px — a media query
    // that never survives the wrap (only <body> is kept). Inline width
    // always beats an external stylesheet selector regardless of
    // specificity, so a plain `table{width:100%}` rule above can't override
    // it; !important is required. Recreate that same breakpoint override
    // here so nested vendor tables actually shrink instead of forcing
    // horizontal overflow / clipped content on narrow screens.
    '@media only screen and (max-width:620px){table{width:100% !important;}img{max-width:100% !important;height:auto !important;}}' +
    '</style></head><body style="background-color:#dddddd;">' +
    '<div style="width:0;height:0;overflow:hidden;position:absolute;line-height:0;font-size:0;color:#fff;">' + (previewText || '') + '</div>' +
    '<center style="width:100%;table-layout:fixed;background-color:#dddddd;">' +
    '<table border="0" cellpadding="0" cellspacing="0" role="presentation" style="border-collapse:collapse;background-color:#ffffff;margin:0 auto;max-width:600px;width:100%;font-family:Arial,Helvetica,sans-serif;color:#000000;" width="100%"><tbody>' +
    '<tr><td style="text-align:left;background-color:#ffffff;padding:0;" align="left">' +
    unsubscribeHeader + sponsorHeader + bodyTable + '</td></tr>' + listFooterRow + '</tbody></table></center></body></html>';
}

/** Validate a rental's required fields for push. */
export function validateRentalForPush(rental) {
  const errors = [];
  if (!rental) return ['rental missing'];
  const fd = rental.formData || {};
  if (!fd.clientName) errors.push('Client Name');
  if (!fd.campaignTitle) errors.push('Campaign title');
  if (!fd.subjectIc && !fd.subjectTld && !fd.subjectBackstage && !fd.subject) errors.push('Subject');
  if (!fd.fromAlias)  errors.push('From name');
  if (!rental.html || rental.html.length < 50) errors.push('HTML body');
  return errors;
}

export const DISTRIBUTION_DESTINATIONS = [
  { id: 'setlist', label: 'Setlist', full: 'The Setlist', color: '#1f8fd8' },
  { id: 'bside', label: 'B-Side', full: 'B-Side', color: '#6b4e9b' },
  { id: 'backstage', label: 'Backstage', full: 'Backstage', color: '#c45a1a' },
];

export function validateWrappedHtml(html, destId) {
  const issues = [];
  if (!html || html.length < 80) issues.push('HTML too short');
  if (!/<!doctype html>/i.test(html || '')) issues.push('Missing doctype');
  if (!/\[unsubscribe\]/i.test(html || '')) issues.push('Missing unsubscribe');
  const mark = { setlist: 'THE SETLIST', bside: 'B-SIDE', backstage: 'BACKSTAGE', ic: 'THE SETLIST', tld: 'B-SIDE' }[destId];
  if (mark && !(html || '').includes(mark)) issues.push(`Missing ${destId} branding`);
  return issues;
}

/** Parse, stamp, and validate one file × one destination. */
export function processRentalForDestination(rental, destId) {
  const fieldErrors = validateRentalForPush(rental);
  const html = wrapSponsoredRentalForList(rental, destId);
  const htmlErrors = validateWrappedHtml(html, destId);
  return {
    destId,
    html,
    ok: fieldErrors.length === 0 && htmlErrors.length === 0,
    fieldErrors,
    htmlErrors,
  };
}

export function processDistributionBatch(rentals, destIds) {
  const items = [];
  for (const rental of rentals || []) {
    for (const destId of destIds || []) {
      items.push({ rentalId: rental.id, fileName: rental.fileName, ...processRentalForDestination(rental, destId) });
    }
  }
  const ok = items.filter((i) => i.ok).length;
  return { items, ok, failed: items.length - ok, total: items.length };
}

/** Full table-based partner/artist creative — hero, greeting, body, CTAs. */
export function buildFeaturedCreativeHtml({
  title = 'New release',
  eyebrow = '',
  artist = '',
  kicker = '',
  color = '#1f8fd8',
  greeting = 'Hey [FirstName,fallback=Friend],',
  paragraphs = [],
  ctas = [],
  note = '',
} = {}) {
  const paras = (paragraphs || []).map((p) =>
    `<p style="margin:0 0 14px;">${p}</p>`
  ).join('\n    ');
  const buttons = (ctas || []).map((cta, i) => {
    const href = cta.href || '#';
    const label = cta.label || 'Read more';
    if (i === 0) {
      return `<a href="${href}" style="display:inline-block;background:${color};color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-size:14px;font-weight:700;letter-spacing:0.06em;text-decoration:none;padding:14px 28px;border-radius:999px;">${label}</a>`;
    }
    return `<div style="margin-top:12px;font-family:Helvetica,Arial,sans-serif;font-size:13px;"><a href="${href}" style="color:${color};font-weight:700;">${label}</a></div>`;
  }).join('\n      ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>${title}</title></head>
<body>
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;font-family:Georgia,'Times New Roman',serif;color:#162433;">
  <tr><td style="padding:4px 8px 14px;text-align:center;font-family:Helvetica,Arial,sans-serif;font-size:11px;letter-spacing:0.32em;font-weight:700;color:#5f7f9a;">${eyebrow || artist}</td></tr>
  <tr><td style="padding:0;">
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">
      <tr><td align="center" bgcolor="#12324a" style="padding:42px 24px 36px;background:linear-gradient(180deg,#0d2438 0%,${color} 58%,#cfefff 100%);color:#ffffff;text-align:center;">
        <div style="font-family:Helvetica,Arial,sans-serif;font-size:12px;letter-spacing:0.28em;font-weight:700;">${artist}</div>
        <div style="font-size:32px;line-height:1.15;font-weight:700;margin:10px 0 8px;">${title}</div>
        <div style="font-family:Helvetica,Arial,sans-serif;font-size:13px;letter-spacing:0.04em;opacity:0.92;">${kicker}</div>
      </td></tr>
    </table>
  </td></tr>
  <tr><td style="padding:22px 8px 8px;font-size:16px;line-height:1.65;">
    <p style="margin:0 0 14px;">${greeting}</p>
    ${paras}
  </td></tr>
  <tr><td align="center" style="padding:10px 8px 22px;">
      ${buttons}
  </td></tr>
  ${note ? `<tr><td style="padding:0 8px 18px;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#5f7f9a;text-align:center;">${note}</td></tr>` : ''}
</table>
</body></html>`;
}

/** 3P partner creatives — never AM house artists (mira, redline, glass, …). */
export const EXAMPLE_SPONSORED_PARTNERS = [
  {
    id: 'harborline',
    fileName: 'harborline-night-glass.html',
    clientName: 'Harborline Records',
    artist: 'GLASS HARBOR',
    eyebrow: 'HARBORLINE RECORDS',
    heroTitle: 'Night Glass',
    kicker: 'Deluxe vinyl · limited pressing · out this Friday',
    color: '#1f8fd8',
    mailGreeting: 'Hey [FirstName,fallback=Friend],',
    paragraphs: [
      'Glass Harbor spent a year tracking <em>Night Glass</em> live to tape — no click, no polish-for-polish’s-sake. The deluxe LP is a 180g pressing with a gatefold booklet, two unreleased B-sides, and a download of the full session notes.',
      'Pre-order before this run sells through. Subscribers who order this week get the midnight-blue variant and an invite to the listening-room playback in Brooklyn.',
      'The original analog reels stay in the Harborline vault. What you get is the record they mixed for the room: wide, a little dangerous, and louder than the streaming master.',
    ],
    ctas: [
      { href: 'https://harborlinerecords.example/night-glass', label: 'Pre-order the vinyl' },
      { href: 'https://harborlinerecords.example/night-glass#listen', label: 'Hear the title track' },
    ],
    campaignTitle: 'Night Glass — deluxe vinyl',
    subjectIc: 'Glass Harbor drops Night Glass on deluxe vinyl',
    subjectTld: 'The B-side of Night Glass is already iconic',
    subjectBackstage: 'Night Glass vinyl + listening-room hold for Backstage',
    preheader: 'Limited pressing. Pre-order the deluxe vinyl before it sells through.',
    ctaUrl: 'https://harborlinerecords.example/night-glass',
    lpCopy: 'Deluxe vinyl from Harborline. Pre-order Night Glass before this pressing sells through.',
    note: 'Harborline Records · partner creative for Aftertone lists',
  },
  {
    id: 'northroom',
    fileName: 'northroom-after-dark.html',
    clientName: 'Northroom Live',
    artist: 'NORTHROOM LIVE',
    eyebrow: 'NORTHROOM LIVE',
    heroTitle: 'After Dark',
    kicker: 'Four rooms · no festival tents · tickets live now',
    color: '#c45a1a',
    mailGreeting: 'Hey [FirstName,fallback=Friend],',
    paragraphs: [
      'Northroom booked the rooms we actually want to stand in — low ceilings, loud PAs, and a door time that is not a rumor.',
      'After Dark is a four-date run. First two cities already moved. If you want the hold, grab it this week before the rooms pretend they are exclusive.',
      'Subscriber lists get the early window. Same night, same stage, no openers we did not pick.',
    ],
    ctas: [
      { href: 'https://northroom.example/after-dark', label: 'Get tickets' },
      { href: 'https://northroom.example/after-dark#dates', label: 'See the dates' },
    ],
    campaignTitle: 'After Dark — live dates',
    subjectIc: 'Northroom After Dark tickets are live',
    subjectTld: 'Four rooms. After Dark. Tickets this week.',
    subjectBackstage: 'After Dark holds for Backstage before the rooms fill',
    preheader: 'Four rooms. Tickets are up. First two cities already moved.',
    ctaUrl: 'https://northroom.example/after-dark',
    lpCopy: 'After Dark is Northroom’s four-date run. Get tickets before the rooms fill.',
    note: 'Northroom Live · partner creative for Aftertone lists',
  },
  {
    id: 'coilpress',
    fileName: 'coilpress-midnight-stock.html',
    clientName: 'Coil Press',
    artist: 'COIL PRESS',
    eyebrow: 'COIL PRESS',
    heroTitle: 'Midnight Stock',
    kicker: '180g pressing · merch drop · ships this week',
    color: '#6b4e9b',
    mailGreeting: 'Hey [FirstName,fallback=Friend],',
    paragraphs: [
      'Coil Press cut Midnight Stock as a short run: 180g black, a printed inner, and the merch that actually matches the jacket.',
      'This is a plant drop, not a drip campaign. Order this week and it ships from the same floor that pressed it.',
      'The cassette bundle is limited. If you want the object, grab it with the vinyl — we will not reprint the first plate.',
    ],
    ctas: [
      { href: 'https://coilpress.example/midnight-stock', label: 'Order the vinyl' },
      { href: 'https://coilpress.example/midnight-stock#merch', label: 'Shop the merch' },
    ],
    campaignTitle: 'Midnight Stock — pressing drop',
    subjectIc: 'Coil Press: Midnight Stock is on the plant floor',
    subjectTld: 'The Midnight Stock merch actually matches the jacket',
    subjectBackstage: 'Midnight Stock vinyl + cassette hold for Backstage',
    preheader: 'Short-run vinyl and merch. Ships this week from the plant.',
    ctaUrl: 'https://coilpress.example/midnight-stock',
    lpCopy: 'Coil Press short-run vinyl and merch. Order Midnight Stock before the first plate is done.',
    note: 'Coil Press · partner creative for Aftertone lists',
  },
  {
    id: 'tidepool',
    fileName: 'tidepool-first-listen.html',
    clientName: 'Tidepool Radio',
    artist: 'TIDEPOOL RADIO',
    eyebrow: 'TIDEPOOL RADIO',
    heroTitle: 'First Listen',
    kicker: 'Premiere tonight · stream the session · add it to the board',
    color: '#1a8f6e',
    mailGreeting: 'Hey [FirstName,fallback=Friend],',
    paragraphs: [
      'Tidepool is premiering the First Listen session tonight — one take, no click, the mix they sent us for the room rather than the algorithm.',
      'Stream it when the clock hits. If it belongs on your show or your playlist, the add link is in the letter — we kept the tracking honest.',
      'We only write when there is something to play. Tonight there is.',
    ],
    ctas: [
      { href: 'https://tidepool.example/first-listen', label: 'Stream the premiere' },
      { href: 'https://tidepool.example/first-listen#add', label: 'Add it to the board' },
    ],
    campaignTitle: 'First Listen — premiere',
    subjectIc: 'Tidepool premieres First Listen tonight',
    subjectTld: 'One take. First Listen is on Tidepool tonight.',
    subjectBackstage: 'First Listen session hold — stream then add',
    preheader: 'Premiere tonight. Stream the session, then add it if it belongs.',
    ctaUrl: 'https://tidepool.example/first-listen',
    lpCopy: 'Tidepool Radio premieres First Listen tonight. Stream the session, then add it to the board.',
    note: 'Tidepool Radio · partner creative for Aftertone lists',
  },
];

function featuredHtmlFromPartnerSpec(spec) {
  return buildFeaturedCreativeHtml({
    title: spec.heroTitle,
    eyebrow: spec.eyebrow,
    artist: spec.artist,
    kicker: spec.kicker,
    color: spec.color,
    greeting: spec.mailGreeting || 'Hey [FirstName,fallback=Friend],',
    paragraphs: spec.paragraphs,
    ctas: spec.ctas,
    note: spec.note,
  });
}

export function exampleSponsoredKey(rental) {
  const file = String(rental?.fileName || '').replace(/\.html?$/i, '').toLowerCase();
  if (file) return file;
  return String(rental?.formData?.clientName || '').trim().toLowerCase();
}

/** Polished mock partner HTML — music-industry, list-ready for wrap/stamp. */
export const EXAMPLE_SPONSORED_HTML = featuredHtmlFromPartnerSpec(EXAMPLE_SPONSORED_PARTNERS[0]);

function partnerSpecFromOpts(opts = {}) {
  if (opts.spec) return opts.spec;
  if (opts.partnerId) {
    return EXAMPLE_SPONSORED_PARTNERS.find((p) => p.id === opts.partnerId) || EXAMPLE_SPONSORED_PARTNERS[0];
  }
  return EXAMPLE_SPONSORED_PARTNERS[0];
}

/**
 * Build a rental as if the user pasted/uploaded an example partner creative.
 */
export function createExampleSponsoredRental(opts = {}) {
  const spec = partnerSpecFromOpts(opts);
  const html = featuredHtmlFromPartnerSpec(spec);
  const rental = createRentalFromFile(
    { name: spec.fileName, size: html.length },
    html,
    { lists: opts.lists || ['setlist', 'bside', 'backstage'] },
  );
  rental.id = `rental-ex-${spec.id}`;
  rental.partnerColor = spec.color;
  rental.formData = {
    ...rental.formData,
    clientName: spec.clientName,
    campaignTitle: spec.campaignTitle,
    fromAlias: 'Aftertone Media',
    subjectIc: spec.subjectIc,
    subjectTld: spec.subjectTld,
    subjectBackstage: spec.subjectBackstage,
    preheader: spec.preheader,
    landingPage: spec.ctaUrl,
  };
  return rental;
}

export function createExampleSponsoredSet(opts = {}) {
  return EXAMPLE_SPONSORED_PARTNERS.map((spec) => createExampleSponsoredRental({ ...opts, spec }));
}

/** Add the partner example set without duplicating file names already in the picker. */
export function mergeExampleSponsoredRentals(existing, opts = {}) {
  const current = isolateSponsoredRentals(existing);
  const have = new Set(current.map(exampleSponsoredKey).filter(Boolean));
  const added = [];
  for (const row of createExampleSponsoredSet(opts)) {
    const key = exampleSponsoredKey(row);
    if (have.has(key)) continue;
    have.add(key);
    added.push(row);
  }
  return { rentals: [...current, ...added], added };
}
