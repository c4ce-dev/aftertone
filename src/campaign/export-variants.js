// src/campaign/export-variants.js
//
// Build every HTML export slice for a campaign — HF, OHF (if applicable),
// MB×IC, MB×TLD, and all 11 3P vendor codes. Used by batch zip export.

import { CLIENTS } from '../hub/clients.js';
import { THREE_P_CODES, buildTitle } from './schema.js';
import { render } from './render.js';
import { validateCampaignHtml } from './body-pipeline.js';

function htmlToPlainText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function pickDefaultSubject(campaign) {
  const subjects = campaign.base?.subjects || [];
  const id = campaign.base?.defaultSubjectId;
  const hit = subjects.find((s) => s.id === id);
  return (hit?.text || subjects[0]?.text || '').trim();
}

/**
 * @typedef {{ variantKey: string, opts: object, suffix: string }} ExportTarget
 */

/**
 * List every HTML file we should emit for one campaign.
 * Ignores lpConfig.listCodes — batch export is the full routing package.
 *
 * @param {object} campaign
 * @returns {ExportTarget[]}
 */
export function listCampaignExportTargets(campaign) {
  const client = CLIENTS[campaign.sourceId];
  if (!client) return [];

  /** @type {ExportTarget[]} */
  const targets = [];

  if (client.houseListId) {
    targets.push({ variantKey: 'HF', opts: {}, suffix: 'hf' });
  }
  if (client.crossHouseListId) {
    targets.push({ variantKey: 'OHF', opts: {}, suffix: 'ohf' });
  }

  targets.push(
    { variantKey: 'MB', opts: { destId: 'ic' }, suffix: 'mb-ic' },
    { variantKey: 'MB', opts: { destId: 'tld' }, suffix: 'mb-tld' },
  );

  for (const code of THREE_P_CODES) {
    targets.push({
      variantKey: '3P',
      opts: { destId: 'ic', threePCode: code },
      suffix: `3p-${code.toLowerCase()}`,
    });
  }

  return targets;
}

/**
 * Render all export targets for one campaign.
 *
 * @param {object} campaign
 * @param {{ includeFullDocument?: boolean }} [opts]
 * @returns {{ name: string, content: string }[]}
 */
export function buildCampaignExportFiles(campaign, opts = {}) {
  const { includeFullDocument = true } = opts;
  const files = [];

  for (const t of listCampaignExportTargets(campaign)) {
    try {
      const html = render(campaign, t.variantKey, { includeFullDocument, ...t.opts });
      files.push({
        name: `${campaign.sourceId}-${campaign.slug}-${t.suffix}.html`,
        content: html,
      });
    } catch (err) {
      console.warn(`[export] ${campaign.slug} ${t.suffix}:`, err.message);
    }
  }

  return files;
}

function campaignLayoutLabel(campaign) {
  const graphic = campaign.graphic || {};
  return (
    graphic.format ||
    (campaign.type === 'video' || campaign.lpConfig?.youtubeUrl
      ? 'roadblock-16-9'
      : 'sidebar-321-400')
  );
}

function buildCampaignAiSnapshot(campaign) {
  const manifest = exportManifestSummary(campaign);
  return {
    id: campaign.id,
    slug: campaign.slug,
    sourceId: campaign.sourceId,
    type: campaign.type,
    title: buildTitle(campaign, 'HF'),
    base: campaign.base,
    lpConfig: campaign.lpConfig,
    graphic: campaign.graphic,
    signatureOverride: campaign.base?.signatureOverride,
    lint: validateCampaignHtml({
      bodyHtml: campaign.base?.bodyHtml,
      psHtml: campaign.base?.psHtml,
      links: campaign.base?.links,
    }),
    exportManifest: manifest,
  };
}

/**
 * Plain-text + metadata brief for AI tools (no rendered HTML).
 *
 * @param {object} campaign
 * @param {{ includeHtmlManifest?: boolean, htmlFileNames?: string[] }} [opts]
 * @returns {string}
 */
export function buildCampaignAiBriefMarkdown(campaign, opts = {}) {
  const { includeHtmlManifest = false, htmlFileNames = [] } = opts;
  const client = CLIENTS[campaign.sourceId];
  const manifest = exportManifestSummary(campaign);
  const sig = campaign.base?.signatureOverride || {};
  const graphic = campaign.graphic || {};
  const layout = campaignLayoutLabel(campaign);
  const links = campaign.base?.links || [];

  const lines = [
    '# Campaign brief (for graphic captions & creative)',
    '',
    'Use this when the email still has placeholder graphics — write alt text,',
    'video still captions, and short overlay copy that match the body tone.',
    '',
    '## Identity',
    `- Client: ${client?.displayName || campaign.sourceId} (${client?.shortName || campaign.sourceId})`,
    `- Slug: ${campaign.slug}`,
    `- Type: ${campaign.type === 'video' ? 'Video (16:9 roadblock)' : 'Sidebar (portrait graphic)'}`,
    `- Layout: ${layout}`,
    '',
    '## Send',
    `- Default subject: ${pickDefaultSubject(campaign) || '(none)'}`,
    `- All subjects:`,
    ...(campaign.base?.subjects || []).map((s) => `  - ${s.text}${s.id === campaign.base?.defaultSubjectId ? ' (default)' : ''}`),
    `- Preview text: ${campaign.base?.previewText || '(none)'}`,
    `- Greeting fallback: ${campaign.base?.greeting || 'Friend'}`,
    '',
    '## Landing page',
    `- Headline: ${campaign.lpConfig?.headlineOverride || '(use client default)'}`,
    `- Subhead: ${campaign.lpConfig?.subheadOverride || '(none)'}`,
    `- YouTube: ${campaign.lpConfig?.youtubeUrl || '(none)'}`,
    '',
    '## Graphic (panel)',
    `- FTP URL: ${graphic.ftpUrl || '(placeholder — not uploaded yet)'}`,
    `- Placeholder: ${graphic.isPlaceholder !== false && !graphic.ftpUrl ? 'yes' : 'no'}`,
    `- Alt text: ${graphic.altText || 'Donation Page'}`,
    '',
    '## Signature',
    `- Signoff: ${sig.signoffGreeting || client?.signoffGreeting || ''}`,
    `- Name: ${sig.senderName || client?.senderName || ''}`,
    `- Line 1: ${sig.signatureLine1 ?? sig.senderTitle ?? client?.signatureLine1 ?? client?.senderTitle ?? ''}`,
    `- Line 2: ${sig.signatureLine2 ?? sig.organizationLine ?? client?.signatureLine2 ?? ''}`,
    '',
    '## CTA / donate links (registry)',
    ...(links.length
      ? links.map((l) => {
          const amt = l.amount != null && l.amount !== '' ? ` · amount ${l.amount}` : '';
          return `  - ${l.text || '(no label)'} (${l.type || 'donation'}${amt})`;
        })
      : ['  - (none recorded)']),
    '',
    '## Body (plain text)',
    htmlToPlainText(campaign.base?.bodyHtml) || '(empty)',
    '',
    '## P.S.',
    htmlToPlainText(campaign.base?.psHtml) || '(empty)',
  ];

  if (includeHtmlManifest && htmlFileNames.length) {
    lines.push(
      '',
      '## HTML files in this zip',
      ...htmlFileNames.map((n) => `- ${n}`),
    );
  } else {
    lines.push(
      '',
      '## Routing (when HTML is exported)',
      `- ${manifest.total} rendered variants (${manifest.house} house, ${manifest.mb} MB, ${manifest.threeP}×3P)`,
    );
  }

  return lines.join('\n');
}

/**
 * Metadata-only AI export — ai-brief.md + campaign.json (no HTML).
 *
 * @param {object} campaign
 * @returns {{ name: string, content: string }[]}
 */
export function buildCampaignAiMetadataFiles(campaign) {
  const prefix = `${campaign.sourceId}-${campaign.slug}`;
  return [
    {
      name: `${prefix}-ai-brief.md`,
      content: buildCampaignAiBriefMarkdown(campaign),
    },
    {
      name: `${prefix}-campaign.json`,
      content: JSON.stringify(buildCampaignAiSnapshot(campaign), null, 2),
    },
  ];
}

/**
 * Index markdown for a multi-campaign AI metadata zip.
 *
 * @param {object[]} campaigns
 * @returns {string}
 */
export function buildBatchAiBundleIndexMarkdown(campaigns) {
  const date = new Date().toISOString().slice(0, 10);
  const rows = campaigns.map((c) => {
    const prefix = `${c.sourceId}-${c.slug}`;
    const subj = pickDefaultSubject(c) || '(no subject)';
    return `- **${prefix}** — ${subj}\n  - \`${prefix}-ai-brief.md\` · \`${prefix}-campaign.json\``;
  });
  return [
  '# Batch AI bundle',
  '',
  `Exported ${campaigns.length} campaign(s) on ${date}. No HTML — copy into chat for captions,`,
  'subject lines, or creative review while graphics are still placeholders.',
  '',
  'Each folder entry includes:',
  '- **ai-brief.md** — subjects, preview text, plain body + P.S., LP, graphic, signature',
  '- **campaign.json** — full structured snapshot (base, lpConfig, graphic, links, lint)',
  '',
  '## Campaigns',
  '',
  ...rows,
  '',
].join('\n');
}

/**
 * Metadata AI bundle for many campaigns (brief + json per row + index).
 *
 * @param {object[]} campaigns
 * @returns {{ name: string, content: string }[]}
 */
export function buildBatchAiMetadataExportFiles(campaigns) {
  const files = campaigns.flatMap((c) => buildCampaignAiMetadataFiles(c));
  if (campaigns.length > 1) {
    files.unshift({
      name: 'ai-bundle-index.md',
      content: buildBatchAiBundleIndexMarkdown(campaigns),
    });
  }
  return files;
}

/**
 * Full campaign package for AI tools — every HTML slice plus a plain-text brief
 * for graphic captions / placeholder-phase creative.
 *
 * @param {object} campaign
 * @param {{ includeFullDocument?: boolean }} [opts]
 * @returns {{ name: string, content: string }[]}
 */
export function buildCampaignAiExportBundle(campaign, opts = {}) {
  const prefix = `${campaign.sourceId}-${campaign.slug}`;
  const htmlFiles = buildCampaignExportFiles(campaign, opts);
  const metadata = buildCampaignAiMetadataFiles(campaign);
  const briefFile = metadata.find((f) => f.name.endsWith('-ai-brief.md'));
  if (briefFile) {
    briefFile.content = buildCampaignAiBriefMarkdown(campaign, {
      includeHtmlManifest: true,
      htmlFileNames: htmlFiles.map((f) => f.name),
    });
  }
  return [...htmlFiles, ...metadata];
}

/**
 * MB prospect sends — IC + TLD in one zip.
 *
 * @param {object} campaign
 * @param {{ includeFullDocument?: boolean }} [opts]
 * @returns {{ name: string, content: string }[]}
 */
export function buildMbIcTldExportFiles(campaign, opts = {}) {
  const { includeFullDocument = true } = opts;
  const targets = [
    { variantKey: 'MB', opts: { destId: 'ic' }, suffix: 'mb-ic' },
    { variantKey: 'MB', opts: { destId: 'tld' }, suffix: 'mb-tld' },
  ];
  return renderExportTargets(campaign, targets, includeFullDocument);
}

/**
 * All 11 3P vendor codes for one campaign.
 *
 * @param {object} campaign
 * @param {{ includeFullDocument?: boolean }} [opts]
 * @returns {{ name: string, content: string }[]}
 */
export function buildAllThreePExportFiles(campaign, opts = {}) {
  const { includeFullDocument = true, codes = THREE_P_CODES } = opts;
  const targets = codes.map((code) => ({
    variantKey: '3P',
    opts: { destId: 'ic', threePCode: code },
    suffix: `3p-${code.toLowerCase()}`,
  }));
  return renderExportTargets(campaign, targets, includeFullDocument);
}

/**
 * @param {object} campaign
 * @param {ExportTarget[]} targets
 * @param {boolean} includeFullDocument
 * @returns {{ name: string, content: string }[]}
 */
function renderExportTargets(campaign, targets, includeFullDocument) {
  const files = [];
  for (const t of targets) {
    try {
      const html = render(campaign, t.variantKey, { includeFullDocument, ...t.opts });
      files.push({
        name: `${campaign.sourceId}-${campaign.slug}-${t.suffix}.html`,
        content: html,
      });
    } catch (err) {
      console.warn(`[export] ${campaign.slug} ${t.suffix}:`, err.message);
    }
  }
  return files;
}

/**
 * @param {object[]} campaigns
 * @param {{ includeFullDocument?: boolean }} [opts]
 * @returns {{ name: string, content: string }[]}
 */
export function buildBatchExportFiles(campaigns, opts = {}) {
  return campaigns.flatMap((c) => buildCampaignExportFiles(c, opts));
}

/** One representative 3P code in debug zips (not all 11). */
const DEBUG_3P_CODE = THREE_P_CODES[0];

/**
 * Slim export for debugging — HF, OHF (if any), MB×IC, MB×TLD, one 3P, plus raw JSON.
 *
 * @param {object} campaign
 * @returns {{ name: string, content: string }[]}
 */
export function buildDebugExportFiles(campaign) {
  const client = CLIENTS[campaign.sourceId];
  if (!client) return [];

  /** @type {ExportTarget[]} */
  const targets = [];
  if (client.houseListId) targets.push({ variantKey: 'HF', opts: {}, suffix: 'hf' });
  if (client.crossHouseListId) targets.push({ variantKey: 'OHF', opts: {}, suffix: 'ohf' });
  targets.push(
    { variantKey: 'MB', opts: { destId: 'ic' }, suffix: 'mb-ic' },
    { variantKey: 'MB', opts: { destId: 'tld' }, suffix: 'mb-tld' },
    {
      variantKey: '3P',
      opts: { destId: 'ic', threePCode: DEBUG_3P_CODE },
      suffix: `3p-${DEBUG_3P_CODE.toLowerCase()}`,
    },
  );

  const prefix = `${campaign.sourceId}-${campaign.slug}`;
  const files = [];

  for (const t of targets) {
    try {
      const html = render(campaign, t.variantKey, { includeFullDocument: true, ...t.opts });
      files.push({ name: `${prefix}-${t.suffix}.html`, content: html });
    } catch (err) {
      console.warn(`[debug-export] ${campaign.slug} ${t.suffix}:`, err.message);
    }
  }

  const lint = validateCampaignHtml({
    bodyHtml: campaign.base?.bodyHtml,
    psHtml: campaign.base?.psHtml,
    links: campaign.base?.links,
  });

  files.push({
    name: `${prefix}-debug.json`,
    content: JSON.stringify({
      id: campaign.id,
      slug: campaign.slug,
      sourceId: campaign.sourceId,
      type: campaign.type,
      greeting: campaign.base?.greeting,
      defaultSubjectId: campaign.base?.defaultSubjectId,
      subjects: campaign.base?.subjects,
      bodyHtml: campaign.base?.bodyHtml,
      psHtml: campaign.base?.psHtml,
      links: campaign.base?.links,
      youtubeUrl: campaign.lpConfig?.youtubeUrl,
      lint,
    }, null, 2),
  });

  return files;
}

/** Debug zip for selected campaigns — one of each variant type per campaign. */
export function buildBatchDebugExportFiles(campaigns) {
  return campaigns.flatMap((c) => buildDebugExportFiles(c));
}

/** Human summary for UI toasts. */
export function exportManifestSummary(campaign) {
  const targets = listCampaignExportTargets(campaign);
  const house = targets.filter((t) => t.variantKey === 'HF' || t.variantKey === 'OHF').length;
  const mb = targets.filter((t) => t.variantKey === 'MB').length;
  const threeP = targets.filter((t) => t.variantKey === '3P').length;
  return { total: targets.length, house, mb, threeP };
}
