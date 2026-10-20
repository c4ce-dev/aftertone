// src/campaign/graphic-apply.js
//
// Push Graphic panel FTP URL into body image src; fix broken donate <a> on graphics.
//
// The donate href on a graphic is auto-generated (never hand-authored), so it
// takes both the campaign's default amount AND its recurring flag.

import { isXlinkHref, xlinkHref } from './xlink-utils.js';
import {
  PLACEHOLDER_GRAPHIC_URL,
  PLACEHOLDER_VIDEO_GRAPHIC_URL,
} from '../hub/clients.js';

const PLACEHOLDER_URLS = new Set([
  PLACEHOLDER_GRAPHIC_URL,
  PLACEHOLDER_VIDEO_GRAPHIC_URL,
]);

export function isPlaceholderGraphicUrl(url) {
  const v = String(url || '').trim();
  if (!v) return true;
  if (PLACEHOLDER_URLS.has(v)) return true;
  return /placehold\.co\//i.test(v);
}


/** href points at an image file / CDN asset, not a landing page. */
function isImageLikeHref(href) {
  const h = String(href || '').trim();
  if (!h || h === '#') return true;
  if (isXlinkHref(h)) return false;
  if (/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(h)) return true;
  if (/placehold\.co|images\.unsplash\.com|picsum\.photos|upload\.wikimedia\.org/i.test(h)) return true;
  return false;
}

function patchImgSrc(attrs, ftpUrl, altText) {
  let next = attrs.replace(/\bsrc\s*=\s*["'][^"']*["']/i, `src="${ftpUrl}"`);
  if (!/\bsrc\s*=/i.test(next)) next += ` src="${ftpUrl}"`;
  if (altText) {
    if (/\balt\s*=/i.test(next)) {
      next = next.replace(/\balt\s*=\s*["'][^"']*["']/i, `alt="${altText}"`);
    } else {
      next += ` alt="${altText}"`;
    }
  }
  return `<img${next}>`;
}

function setAnchorHref(attrs, href) {
  const cleaned = attrs.replace(/\bhref\s*=\s*["'][^"']*["']/gi, '').trim();
  return ` href="${href}"${cleaned ? ` ${cleaned}` : ''}`;
}

/** Fix / wrap donate <a> around Donation Page & roadblock images. */
export function repairGraphicAnchors(bodyHtml, { amount = null, recurring = false, ctaType = 'stream' } = {}) {
  if (!bodyHtml) return '';
  void amount;
  void recurring;
  const donateHref = xlinkHref(ctaType);
  let out = bodyHtml;

  out = out.replace(
    /<div\b([^>]*\bclass\s*=\s*["'][^"']*\bvideo-roadblock\b[^"']*["'][^>]*)>([\s\S]*?)<\/div>/gi,
    (full, divAttrs, inner) => {
      const fixed = repairGraphicBlockInner(inner, donateHref);
      return `<div${divAttrs}>${fixed}</div>`;
    },
  );

  out = out.replace(
    /(<img\b[^>]*\balt\s*=\s*["']Donation Page["'][^>]*>)/gi,
    (imgTag, _c1, offset, whole) => {
      const before = whole.slice(Math.max(0, offset - 120), offset);
      if (/<a\b[^>]*>\s*$/i.test(before)) return imgTag;
      return `<a href="${donateHref}" style="text-decoration:none;">${imgTag}</a>`;
    },
  );

  return out;
}

function repairGraphicBlockInner(inner, donateHref) {
  const imgMatch = inner.match(/<img\b[^>]*\balt\s*=\s*["']Donation Page["'][^>]*>/i)
    || inner.match(/<img\b[^>]*>/i);
  if (!imgMatch) return inner;

  const imgTag = imgMatch[0];
  const anchorMatch = inner.match(/<a\b([^>]*)>[\s\S]*?<\/a>/i);
  if (anchorMatch) {
    const attrs = anchorMatch[1];
    const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']*)["']/i);
    const href = hrefMatch?.[1] ?? '';
    if (isXlinkHref(href)) return inner;
    if (!isImageLikeHref(href) && /^https?:\/\//i.test(href)) return inner;
    const newInner = inner.replace(
      /<a\b[^>]*>[\s\S]*?<\/a>/i,
      `<a${setAnchorHref(attrs, donateHref)} style="text-decoration:none;">${imgTag}</a>`,
    );
    return newInner;
  }
  return inner.replace(imgTag, `<a href="${donateHref}" style="text-decoration:none;">${imgTag}</a>`);
}

/** Update graphic image src in roadblocks + Donation Page imgs. */
export function applyGraphicToBodyHtml(bodyHtml, { ftpUrl, altText = null, amount = null, recurring = false } = {}) {
  if (!bodyHtml || !ftpUrl || isPlaceholderGraphicUrl(ftpUrl)) {
    return repairGraphicAnchors(bodyHtml || '', { amount, recurring });
  }

  const safeSrc = String(ftpUrl).trim();
  const safeAlt = altText != null && String(altText).trim() ? String(altText).trim() : null;

  let out = bodyHtml.replace(
    /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bvideo-roadblock\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi,
    (full, inner) => {
      const patched = inner.replace(
        /<img\b([^>]*)>/gi,
        (_m, attrs) => patchImgSrc(attrs, safeSrc, safeAlt),
      );
      return full.replace(inner, patched);
    },
  );

  out = out.replace(
    /<img\b([^>]*\balt\s*=\s*["']Donation Page["'][^>]*)>/gi,
    (_full, attrs) => patchImgSrc(attrs, safeSrc, safeAlt),
  );

  return repairGraphicAnchors(out, { amount, recurring });
}

/** Prepend a roadblock when the body has no embedded graphic yet. */
export function ensureRoadblockInBody(bodyHtml, { ftpUrl, altText = 'Donation Page', amount = null, recurring = false } = {}) {
  const hasGraphic = /video-roadblock|alt\s*=\s*["']Donation Page["']/i.test(bodyHtml || '');
  if (hasGraphic) return bodyHtml || '';
  const href = xlinkHref(amount, recurring);
  const block =
    `<div class="video-roadblock" style="text-align:center;margin:16px 0;">` +
    `<a href="${href}" style="text-decoration:none;">` +
    `<img src="${ftpUrl}" alt="${altText}" width="582" ` +
    `style="border:0;outline:none;max-width:97%;height:auto;display:block;margin:0 auto;">` +
    `</a></div>`;
  // Inline with body copy — after the first paragraph, not wedged between
  // the greeting and the first line of the pitch. Falls back to leading the
  // body only when there's no </p> to split on.
  const html = bodyHtml || '';
  const split = html.match(/^([\s\S]*?<\/p>)([\s\S]*)$/i);
  if (split) {
    const [, firstPara, rest] = split;
    return firstPara + block + rest;
  }
  return block + html;
}
