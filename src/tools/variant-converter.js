// Variant Converter — one promotional HTML document → Setlist / B-Side / Backstage.
// Deterministic: strip house chrome, rewrite CTA tracking, stamp destination branding.

import {
  stripUnsubscribeHeader,
  stripSponsorBar,
  stripProspectFooter,
  stripListLogos,
  flattenMergeTags,
  rewriteAllUrlsInHtml,
  extractUniqueHrefs,
} from './three-p-converter.js';

export const VARIANT_DESTINATIONS = [
  {
    id: 'setlist',
    label: 'Setlist',
    displayName: 'The Setlist',
    utmMedium: 'setlist',
    brandColor: '#1f8fd8',
    wordmark: 'THE SETLIST',
    tagline: 'This week’s essential listens',
    footer: '© 2026 The Setlist · Aftertone Media',
  },
  {
    id: 'bside',
    label: 'B-Side',
    displayName: 'B-Side',
    utmMedium: 'bside',
    brandColor: '#6b4e9b',
    wordmark: 'B-SIDE',
    tagline: 'Deep cuts and album notes',
    footer: '© 2026 B-Side · Aftertone Media',
  },
  {
    id: 'backstage',
    label: 'Backstage',
    displayName: 'Backstage',
    utmMedium: 'backstage',
    brandColor: '#c45a1a',
    wordmark: 'BACKSTAGE',
    tagline: 'Industry briefings for programmers',
    footer: '© 2026 Backstage · Aftertone Media',
  },
];

export function getVariantDestination(id) {
  return VARIANT_DESTINATIONS.find((d) => d.id === id) || null;
}

export function variantDestinationIds() {
  return VARIANT_DESTINATIONS.map((d) => d.id);
}

function extractBodyFragment(html) {
  const raw = String(html || '');
  const m = raw.match(/<body[^>]*>([\s\S]*?)<\/body\s*>/i);
  return m ? m[1].trim() : raw;
}

function stampDestinationChrome(bodyHtml, dest, { preview = '' } = {}) {
  const previewText = String(preview || '').slice(0, 160);
  const header =
    '<table border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;max-width:600px;width:100%;margin:0 auto;">' +
    '<tr><td style="padding:18px 20px 8px;text-align:center;font-family:Helvetica,Arial,sans-serif;font-size:22px;letter-spacing:0.14em;font-weight:700;color:' + dest.brandColor + ';">' +
    dest.wordmark +
    '</td></tr>' +
    '<tr><td style="padding:0 20px 14px;text-align:center;font-family:Georgia,serif;font-size:14px;color:#334;font-style:italic;">' +
    dest.tagline +
    '</td></tr></table>';
  const footer =
    '<table border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;max-width:600px;width:100%;margin:0 auto;">' +
    '<tr><td style="padding:20px;text-align:center;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:20px;color:#445;">' +
    dest.footer +
    '<br><br><strong><a href="[unsubscribe]" style="color:#111;text-decoration:underline;">Unsubscribe</a></strong>' +
    '</td></tr></table>';

  return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1.0">' +
    '<title>' + dest.displayName + '</title></head>' +
    '<body style="margin:0;padding:0;background:#e8eef4;">' +
    (previewText ? '<div style="display:none;max-height:0;overflow:hidden;">' + previewText + '</div>' : '') +
    '<center style="width:100%;background:#e8eef4;">' +
    '<table border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;max-width:600px;width:100%;margin:0 auto;background:#ffffff;">' +
    '<tr><td>' + header + bodyHtml + footer + '</td></tr></table></center></body></html>';
}

function countRewrites(html, medium) {
  const re = new RegExp(`utm_medium=${medium}\\b`, 'g');
  return (String(html).match(re) || []).length;
}

/**
 * Convert one promotional HTML email into a destination-branded variant.
 */
export function convertHtmlForDestination(html, destId, { preview = '' } = {}) {
  const dest = getVariantDestination(destId);
  const report = {
    destId,
    strippedUnsubHeader: false,
    strippedSponsorBar: false,
    strippedProspectFooter: false,
    strippedListLogos: false,
    rewrittenUrlCount: 0,
    flattenedMergeTagCount: 0,
  };
  if (!dest || !html) return { html: '', report };

  let out = html;
  const beforeUnsub = out;
  out = stripUnsubscribeHeader(out);
  report.strippedUnsubHeader = out !== beforeUnsub;

  const beforeSponsor = out;
  out = stripSponsorBar(out);
  report.strippedSponsorBar = out !== beforeSponsor;

  const beforeFooter = out;
  out = stripProspectFooter(out);
  report.strippedProspectFooter = out !== beforeFooter;

  const beforeLogos = out;
  out = stripListLogos(out);
  report.strippedListLogos = out !== beforeLogos;

  const flattened = flattenMergeTags(out);
  out = flattened.html;
  report.flattenedMergeTagCount = flattened.count;

  const rewritten = rewriteAllUrlsInHtml(out, dest.utmMedium);
  report.rewrittenUrlCount = countRewrites(rewritten, dest.utmMedium);
  out = stampDestinationChrome(extractBodyFragment(rewritten), dest, { preview });

  return { html: out, report };
}

export function convertHtmlForDestinations(html, destIds = variantDestinationIds(), opts = {}) {
  const out = {};
  for (const id of destIds) {
    out[id] = convertHtmlForDestination(html, id, opts);
  }
  return out;
}

export function buildVariantFilename({ slug = 'campaign', destId, dateStr } = {}) {
  const date = dateStr || new Date().toISOString().slice(0, 10);
  return `${String(slug || 'campaign').toLowerCase()}_${destId}_${date}.html`;
}

export function summarizeVariantLinks(html) {
  return extractUniqueHrefs(html);
}

export function validateVariantHtml(html, destId) {
  const dest = getVariantDestination(destId);
  const issues = [];
  if (!html || html.length < 80) issues.push('HTML is too short');
  if (!/<!doctype html>/i.test(html)) issues.push('Missing doctype');
  if (!/\[unsubscribe\]/i.test(html)) issues.push('Missing unsubscribe');
  if (dest && !html.includes(dest.wordmark)) issues.push(`Missing ${dest.label} wordmark`);
  return issues;
}
