// Landing-page draft + one Aftertone HTML template.
//
// Reads the campaign object already filled by Word extraction (subjects,
// body, links, lpConfig headline/subhead/YouTube). No second parse pass.
// Output is a standalone HTML file — no Anedot, no host, no 3847 server.

import { CLIENTS, resolveClientUrl } from '../hub/clients.js';

const CTA_LABELS = {
  stream: 'Listen now',
  tickets: 'Get tickets',
  merch: 'Shop merch',
  presave: 'Pre-save',
  watch: 'Watch',
  follow: 'Follow',
};

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function htmlToPlain(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function isHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim());
}

function pickedSubject(campaign) {
  const subjects = campaign.base?.subjects || [];
  const id = campaign.base?.defaultSubjectId;
  return (subjects.find((s) => s.id === id) || subjects[0] || {}).text || '';
}

function fallbackCtaUrl(campaign, client) {
  const base = resolveClientUrl(client).replace(/\/+$/, '');
  const slug = String(campaign.slug || '').replace(/^\/+|\/+$/g, '');
  if (base && slug) return `${base}/${slug}`;
  return base;
}

function defaultCta(campaign, client) {
  const primary = campaign.base?.primaryCta || 'stream';
  const links = campaign.base?.links || [];
  const match = links.find((l) => l.type === primary && isHttpUrl(l.url))
    || links.find((l) => isHttpUrl(l.url));
  const text = (match?.text || '').replace(/^▶\s*/, '').trim();
  return {
    label: campaign.lpConfig?.ctaLabel || text || CTA_LABELS[primary] || 'Listen now',
    url: campaign.lpConfig?.ctaUrl || match?.url || fallbackCtaUrl(campaign, client) || '',
  };
}

/** Site footer — not the email mailing block (no unsub / view-in-browser). */
export function buildLandingFooterHtml(draft) {
  const color = draft.brandColor || '#6b4e9b';
  const name = escapeHtml(draft.artistName || 'Aftertone Media');
  const city = escapeHtml(draft.city || '');
  const site = isHttpUrl(draft.siteUrl) ? draft.siteUrl.trim() : '';
  const siteHref = escapeHtml(site || '#');
  const meta = city;
  return `<footer class="lp-foot">
    <div class="lp-foot-name">${name}</div>
    ${meta ? `<div class="lp-foot-meta">${meta}</div>` : ''}
    <nav class="lp-foot-nav">
      ${site ? `<a href="${siteHref}" style="color:${escapeHtml(color)}">Official site</a>` : ''}
      ${site ? `<a href="${siteHref}/tour" style="color:${escapeHtml(color)}">Tour</a>` : ''}
      ${site ? `<a href="${siteHref}/privacy" style="color:${escapeHtml(color)}">Privacy</a>` : ''}
    </nav>
    <div class="lp-foot-copy">&copy; 2026 ${name}. Site by Aftertone Media.</div>
  </footer>`;
}

export function youtubeEmbedSrc(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const id = raw.match(/(?:youtu\.be\/|v=|embed\/)([A-Za-z0-9_-]{6,11})/)?.[1];
  return id ? `https://www.youtube.com/embed/${id}` : '';
}

/** Merge extracted campaign fields with any LP edits already saved on lpConfig. */
export function lpDraftFromCampaign(campaign) {
  if (!campaign) throw new Error('lpDraftFromCampaign: campaign required');
  const client = CLIENTS[campaign.sourceId] || {};
  const lp = campaign.lpConfig || {};
  const cta = defaultCta(campaign, client);
  return {
    campaignId: campaign.id,
    slug: campaign.slug,
    artistName: client.displayName || campaign.sourceId,
    artistShort: client.shortName || '',
    brandColor: client.buttonColor || '#6b4e9b',
    buttonTextColor: client.buttonTextColor || '#ffffff',
    logoPath: client.logoPath || '',
    city: client.city || '',
    siteUrl: resolveClientUrl(client),
    headline: lp.headlineOverride || pickedSubject(campaign) || campaign.slug,
    subhead: lp.subheadOverride || campaign.base?.previewText || client.city || '',
    supportingCopy: lp.supportingCopy || htmlToPlain(campaign.base?.bodyHtml || ''),
    ctaLabel: cta.label,
    ctaUrl: cta.url,
    youtubeUrl: lp.youtubeUrl || '',
    coverUrl: (!campaign.graphic?.isPlaceholder && campaign.graphic?.ftpUrl) || client.coverPath || '',
  };
}

export function applyLpDraftToCampaign(campaign, draft) {
  campaign.lpConfig = campaign.lpConfig || {};
  campaign.lpConfig.headlineOverride = String(draft.headline || '').trim();
  campaign.lpConfig.subheadOverride = String(draft.subhead || '').trim();
  campaign.lpConfig.supportingCopy = String(draft.supportingCopy || '');
  campaign.lpConfig.ctaLabel = String(draft.ctaLabel || '').trim();
  campaign.lpConfig.ctaUrl = String(draft.ctaUrl || '').trim();
  if (draft.youtubeUrl != null) campaign.lpConfig.youtubeUrl = String(draft.youtubeUrl || '').trim();
  campaign.updatedAt = new Date().toISOString();
  return campaign;
}

export function renderLandingPageHtml(draft, { preview: _preview = false } = {}) {
  const color = draft.brandColor || '#6b4e9b';
  const fg = draft.buttonTextColor || '#ffffff';
  const ctaHref = isHttpUrl(draft.ctaUrl) ? draft.ctaUrl.trim() : '#';
  const copyHtml = escapeHtml(draft.supportingCopy || '')
    .split(/\n{2,}/)
    .filter(Boolean)
    .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
    .join('');
  const media = draft.coverUrl
    ? `<div class="lp-cover"><img src="${escapeHtml(draft.coverUrl)}" alt="${escapeHtml(draft.artistName)}"></div>`
    : `<div class="lp-cover" style="background:linear-gradient(155deg,${escapeHtml(color)} 0%,#141414 72%);">
         <div class="lp-cover-inner">
           <div class="lp-cover-name">${escapeHtml(draft.artistShort || draft.artistName || '')}</div>
           <div class="lp-cover-tag">${escapeHtml(draft.city || 'Aftertone Media')}</div>
         </div>
       </div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(draft.headline || draft.artistName)} · Aftertone</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #111; color: #f4f1ea; font-family: Helvetica, Arial, sans-serif; }
    .lp { max-width: 720px; margin: 0 auto; padding: 36px 20px 48px; }
    .lp-kicker { letter-spacing: 0.16em; font-size: 11px; text-transform: uppercase; color: ${escapeHtml(color)}; margin: 0 0 8px; }
    h1 { font-size: clamp(28px, 5vw, 42px); line-height: 1.15; margin: 0 0 12px; }
    .lp-sub { font-size: 18px; line-height: 1.45; color: #c8c2b6; font-style: italic; margin: 0 0 24px; }
    .lp-cover { position: relative; padding-bottom: 56.25%; height: 0; margin: 0 0 28px; border-radius: 8px; overflow: hidden; background: #1a1a1a; }
    .lp-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; border: 0; }
    .lp-cover-inner { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end; padding: 22px 24px; }
    .lp-cover-name { font-size: clamp(28px, 6vw, 44px); font-weight: 800; letter-spacing: 0.06em; line-height: 1; }
    .lp-cover-tag { margin-top: 8px; font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; opacity: 0.85; }
    .lp-copy { font-size: 16px; line-height: 1.6; color: #ddd8ce; }
    .lp-copy p { margin: 0 0 1em; }
    .lp-cta { display: inline-block; margin: 8px 0 28px; padding: 14px 28px; background: ${escapeHtml(color)}; color: ${escapeHtml(fg)}; font-weight: 700; font-size: 16px; text-decoration: none; border-radius: 6px; }
    .lp-foot { margin-top: 48px; padding-top: 28px; border-top: 1px solid #2a2a2a; text-align: center; color: #8a857c; font-size: 12px; line-height: 1.65; }
    .lp-foot-name { color: #f4f1ea; font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; margin-bottom: 6px; }
    .lp-foot-meta { margin-bottom: 14px; }
    .lp-foot-nav { display: flex; justify-content: center; gap: 18px; flex-wrap: wrap; margin-bottom: 16px; }
    .lp-foot-nav a { color: ${escapeHtml(color)}; text-decoration: none; font-weight: 600; }
    .lp-foot-nav a:hover { text-decoration: underline; }
    .lp-foot-copy { opacity: 0.85; }
  </style>
</head>
<body>
  <main class="lp">
    <p class="lp-kicker">${escapeHtml(draft.artistShort || 'Aftertone')} · Aftertone Media</p>
    ${media}
    <h1>${escapeHtml(draft.headline || '')}</h1>
    ${draft.subhead ? `<p class="lp-sub">${escapeHtml(draft.subhead)}</p>` : ''}
    ${ctaHref ? `<p><a class="lp-cta" href="${escapeHtml(ctaHref)}">${escapeHtml(draft.ctaLabel || 'Listen now')}</a></p>` : ''}
    <div class="lp-copy">${copyHtml || '<p></p>'}</div>
    ${buildLandingFooterHtml(draft)}
  </main>
</body>
</html>`;
}
