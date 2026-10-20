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

// ──────────────────────────────────────────────────────────────────────────
// Paste-parser (Donor Bureau portal page)
// ──────────────────────────────────────────────────────────────────────────

const MB_UTM_SLOTS = ['utm_term', 'utm_content', 'utm_medium', 'utm_source', 'utm_campaign'];

/**
 * Add Media Bridge attribution without changing any vendor-owned UTM value.
 * We prefer utm_term (the established rental convention), then use the first
 * other unused standard UTM slot. If all five slots are occupied, leave the
 * URL untouched instead of clobbering the vendor's tracking.
 */
export function addMediaBridgeTracking(url, value = 'mb') {
  if (!url || typeof url !== 'string') return url;
  const decoded = url.replace(/&amp;/gi, '&');
  const escapedValue = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (MB_UTM_SLOTS.some((key) => new RegExp(`[?&]${key}=${escapedValue}(?:&|#|$)`, 'i').test(decoded))) return url;
  const slot = MB_UTM_SLOTS.find((key) => !new RegExp(`[?&]${key}=`, 'i').test(decoded));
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
    // Keep the vendor URL untouched here. Destination-specific MB tracking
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
export function extractPreviewSnippet(html, fallback = 'Patriot') {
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
    // source URLs intact; wrapSponsoredRentalForList adds MB attribution to
    // an unused UTM slot at render time.
    html: rentalHtml,
    sanitizeReport: null,
    isNcpd,
    formData: {
      clientName: extractSponsorFromFilename(file.name),
      creativeId: null,
      campaignTitle: null,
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
    lists: Array.isArray(opts.lists) ? opts.lists.slice() : ['ic', 'tld'],
    pushStatus: {}, // { ic: 'pending'|'queued'|'success'|'error', tld: ... }
    createdAt: Date.now(),
  };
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
  if (listKey === 'ic') return (fd.subjectIc || fd.subjectTld || fd.subject || '').trim();
  if (listKey === 'tld') return (fd.subjectTld || fd.subjectIc || fd.subject || '').trim();
  return (fd.subjectIc || fd.subjectTld || fd.subject || '').trim();
}

// ──────────────────────────────────────────────────────────────────────────
// IC / TLD list shell wrapping (mirrors mb-cursor/src/js/rentalBatchUpload.js)
// ──────────────────────────────────────────────────────────────────────────

const SPONSORED_LIST_HEADER_LOGO = {
  ic:  '<img alt="Independent Citizen" src="https://eimagesrv.com/email/ic/IC_wordmark-main.png" width="300" style="vertical-align:top;border:0;outline:none;">',
  tld: '<img alt="The Liberty Dispatch" src="https://eimagesrv.com/email/tld/TLD-Logo-v2.png" width="300" style="vertical-align:top;border:0;outline:none;">',
};

const SPONSORED_LIST_FOOTER = {
  ic:
    '<tr><td style="padding-left:20px;padding-right:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#ffffff;font-size:12px;line-height:23px;color:#000000;padding-top:20px;padding-bottom:20px;text-align:left;"><center><hr><br>' +
    '&copy; 2026 Independent Citizen<br>11300 Astarita Ave<br>Partlow, VA 22534<br>' +
    'Material Connection Disclosure: The sender of this email may receive compensation for the advertising contained in this message. ' +
    'Any products or services offered by sponsors or advertisers have not been evaluated by Independent Citizen and as such no warranty or claims are made.<br><br>' +
    '<strong><span style="font-size:12px;">To opt-out of marketing emails like these, please unsubscribe below.</span><br></strong>' +
    '<a href="[unsubscribe]" style="text-decoration:underline;color:#4230fe;">Unsubscribe</a><br>' +
    '<a href="[webversion]" style="text-decoration:underline;color:#4230fe;">View Web Version</a></center></td></tr>',
  tld:
    '<tr><td style="padding-left:20px;padding-right:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#292c34;font-size:12px;line-height:23px;color:#ffffff;padding-top:20px;padding-bottom:20px;text-align:left;"><center><hr><br>' +
    '&copy; 2026 The Liberty Dispatch<br>11300 Astarita Ave<br>Partlow, VA 22534<br>' +
    'Material Connection Disclosure: The sender of this email may receive compensation for the advertising contained in this message. ' +
    'Any products or services offered by sponsors or advertisers have not been evaluated by The Liberty Dispatch and as such no warranty or claims are made.<br><br>' +
    '<strong><span style="font-size:12px;">To opt-out of marketing emails like these, please unsubscribe below.</span><br></strong>' +
    '<a href="[unsubscribe]" style="text-decoration:underline;color:hsl(220,100%,70%);">Unsubscribe</a><br>' +
    '<a href="[webversion]" style="text-decoration:underline;color:hsl(220,100%,70%);">View Web Version</a></center></td></tr>',
};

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
    if (/^https?:\/\//i.test(url)) return 'href="' + addMediaBridgeTracking(url, trackingValue) + '"';
    // sanitizeBodyLinks (run earlier, in createRentalFromFile) already
    // converted the vendor's tiered donate buttons into xlinkNx placeholders
    // carrying the button's dollar amount (e.g. "Donate $250" → xlink250x).
    // Blindly overwriting every href with the flat landing page — the old
    // behavior — collapsed every tier onto one identical link with no
    // amount, so a $10 click and a $1,000 click went to the same page.
    // Carry the amount through as a query param instead.
    const amountMatch = /^xlink(\d+)x$/i.exec(url);
    const trackedLandingPage = addMediaBridgeTracking(landingPageUrl, trackingValue);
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
  const trackingValue = listKey === 'tld' ? 'mb-tld' : 'mb-ic';
  const documentTitle = listKey === 'tld' ? 'The Liberty Dispatch' : 'Independent Citizen';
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
  const listFooterRow = SPONSORED_LIST_FOOTER[listKey] || SPONSORED_LIST_FOOTER.ic;

  const unsubscribeHeader =
    '<table border="0" cellpadding="0" cellspacing="0" role="presentation" width="100%" style="mso-table-lspace:0pt;mso-table-rspace:0pt;border-collapse:collapse;width:100%;"><tbody><tr>' +
    '<td style="padding:0;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;font-size:13px;line-height:17px;color:#181818;text-align:center;">' +
    '<div style="margin:0;padding:0;line-height:17px;">We appreciate your subscription to our alerts and updates.</div>' +
    '<div style="margin:2px 0 0;padding:0;line-height:17px;">To be removed from this list, ' +
    '<strong><a href="[unsubscribe]" style="text-decoration:underline;color:#3737ef;">unsubscribe here</a></strong>.</div>' +
    '<hr style="margin:6px 0 0;"></td></tr></tbody></table>';

  const sponsorHeader =
    '<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;max-width:600px;width:100%;margin:0 auto;" width="100%" align="center"><tbody>' +
    '<tr><td style="padding:0 20px;background-color:#ffffff;text-align:center;" align="center">' +
    '<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;max-width:600px;width:100%;margin:0 auto;" width="100%" align="center"><tbody>' +
    '<tr><td style="padding-top:16px;padding-bottom:8px;text-align:center;" align="center">' +
    '<div style="text-align:center;"><a href="' + (landingPage ? addMediaBridgeTracking(landingPage, trackingValue) : '#') + '" style="display:inline-block;">' + logoHtml + '</a></div></td></tr>' +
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
  if (!fd.subjectIc && !fd.subjectTld && !fd.subject) errors.push('IC or TLD subject');
  if (!fd.fromAlias)  errors.push('From Alias');
  if (!rental.html || rental.html.length < 50) errors.push('HTML body');
  return errors;
}
