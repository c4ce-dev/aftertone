// src/campaign/batch-apply.js
//
// Pure batch-edit helpers — apply spreadsheet-style updates to many campaigns
// without opening each one in the editor.

import { CLIENTS } from '../hub/clients.js';
import { countUnstampedXlinks } from './button-stamp.js';
import { processCampaignBodyHtml, validateCampaignHtml } from './body-pipeline.js';
import { ensureCampaignLinks } from './link-repair.js';
import { restoreFormattingFromSource } from './format-restore.js';
import { normalizeGreetingFallback } from './render.js';
import { ensureVariant, getAvailableListCodes } from './schema.js';

function pickSubjectText(base) {
  const subjects = base?.subjects;
  const defaultSubjectId = base?.defaultSubjectId;
  if (!Array.isArray(subjects) || subjects.length === 0) return '';
  if (defaultSubjectId) {
    const match = subjects.find((s) => s.id === defaultSubjectId);
    if (match?.text) return match.text;
  }
  return subjects[0]?.text ?? '';
}

const PLACEHOLDER_URLS = new Set([
  'http://eimagesrv.wpengine.com/email/placeholder.png',
  'http://eimagesrv.wpengine.com/email/placeholder_video.png',
]);

/** Kebab-case slug for batch edits. */
export function normalizeBatchSlug(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Infer roadblock (video) vs sidebar from extraction signals. */
export function inferCampaignLayout({ bodyHtml = '', psHtml = '', youtubeUrl = '', links = [] } = {}) {
  if (String(youtubeUrl || '').trim()) return 'video';

  if (Array.isArray(links) && links.some((l) => l?.type === 'watch')) return 'video';

  const html = `${bodyHtml}\n${psHtml}`;
  if (/youtube\.com|youtu\.be/i.test(html)) return 'video';

  let watchLinks = 0;
  const anchorRe = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const text = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (/\bwatch\b/i.test(text) || /▶/.test(text)) watchLinks++;
  }
  if (watchLinks >= 2) return 'video';

  const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const watchMentions = (plain.match(/\bwatch\b/gi) || []).length;
  if (watchLinks >= 1 && watchMentions >= 2) return 'video';
  if (watchMentions >= 3) return 'video';

  return 'sidebar';
}

/** Layout signals from stored campaign + draft overrides. */
export function inferredLayoutForCampaign(campaign, draftExtras = {}) {
  return inferCampaignLayout({
    bodyHtml: campaign.base?.bodyHtml,
    psHtml: campaign.base?.psHtml,
    youtubeUrl: draftExtras.youtubeUrl ?? campaign.lpConfig?.youtubeUrl,
  });
}

/** Auto-set layout on draft until the user picks manually. */
export function syncDraftLayoutFromInference(campaign, draft) {
  if (draft?.layoutManual) return draft;
  draft.type = inferredLayoutForCampaign(campaign, draft);
  return draft;
}

export function subjectTextForDraft(campaign, draft, subjectId) {
  const edits = draft?.subjectEdits || {};
  if (subjectId && edits[subjectId] != null) return edits[subjectId];
  const sub = campaign.base?.subjects?.find((s) => s.id === subjectId);
  return sub?.text ?? '';
}

export function applyLayoutType(campaign, type) {
  const layoutType = type === 'sidebar' ? 'sidebar' : 'video';
  campaign.type = layoutType;
  campaign.graphic = campaign.graphic || {};
  campaign.graphic.format = layoutType === 'video' ? 'roadblock-16-9' : 'sidebar-321-400';
  return layoutType;
}

/** Snapshot editable batch fields from a stored campaign. */
export function buildBatchDraft(campaign, { layoutManual = false } = {}) {
  const g = campaign.graphic || {};
  const ftp = (!g.isPlaceholder && g.ftpUrl) ? g.ftpUrl : '';
  const defaultSubjectId = campaign.base?.defaultSubjectId || campaign.base?.subjects?.[0]?.id || '';
  const draft = {
    sourceId: campaign.sourceId || 'omg',
    slug: campaign.slug || '',
    layoutManual,
    greeting: normalizeGreetingFallback(campaign.base?.greeting) || 'Friend',
    defaultSubjectId,
    subjectEdits: {},
    subjectText: pickSubjectText(campaign.base),
    graphicFtp: ftp,
    graphicFile: g.file || '',
    youtubeUrl: campaign.lpConfig?.youtubeUrl || '',
  };
  draft.type = layoutManual
    ? (campaign.type === 'sidebar' ? 'sidebar' : 'video')
    : inferredLayoutForCampaign(campaign, draft);
  return draft;
}

/** Apply subject pick + any per-variant text edits from the batch draft. */
function applySubjectDraft(campaign, draft) {
  campaign.base.subjects = campaign.base.subjects || [];
  const edits = { ...(draft.subjectEdits || {}) };
  const pickId = draft.defaultSubjectId || campaign.base.subjects[0]?.id;
  if (pickId && draft.subjectText != null) {
    edits[pickId] = String(draft.subjectText).trim();
  }
  for (const [id, text] of Object.entries(edits)) {
    const trimmed = String(text || '').trim();
    if (!trimmed) continue;
    const sub = campaign.base.subjects.find((s) => s.id === id);
    if (sub) sub.text = trimmed;
  }
  if (draft.defaultSubjectId && campaign.base.subjects.some((s) => s.id === draft.defaultSubjectId)) {
    campaign.base.defaultSubjectId = draft.defaultSubjectId;
  } else if (!campaign.base.subjects.length && draft.subjectText) {
    applySubjectText(campaign, draft.subjectText, null);
  }
}

/** Apply subject text onto campaign.base.subjects (create if missing). */
function applySubjectText(campaign, subjectText, preferredId) {
  const text = String(subjectText || '').trim();
  if (!text) return;
  campaign.base.subjects = campaign.base.subjects || [];
  const subjects = campaign.base.subjects;
  let target = preferredId && subjects.find((s) => s.id === preferredId);
  if (!target && campaign.base.defaultSubjectId) {
    target = subjects.find((s) => s.id === campaign.base.defaultSubjectId);
  }
  if (target) {
    target.text = text;
    campaign.base.defaultSubjectId = target.id;
    return;
  }
  if (subjects.length) {
    subjects[0].text = text;
    campaign.base.defaultSubjectId = subjects[0].id;
    return;
  }
  const id = 's1';
  campaign.base.subjects = [{ id, text, source: 'manual' }];
  campaign.base.defaultSubjectId = id;
}

/** Merge a draft row onto a campaign object (mutates campaign). */
export function applyBatchDraft(campaign, draft) {
  if (!campaign?.base) return campaign;

  if (draft.sourceId && CLIENTS[draft.sourceId]) {
    campaign.sourceId = draft.sourceId;
    campaign.lpConfig = campaign.lpConfig || {};
    campaign.lpConfig.listCodes = getAvailableListCodes(draft.sourceId);
    ensureVariant(campaign, 'HF');
    ensureVariant(campaign, 'MB');
    if (draft.sourceId === 'lg_omg') ensureVariant(campaign, 'OHF');
  }

  const slug = normalizeBatchSlug(draft.slug);
  if (slug) campaign.slug = slug;

  campaign.base.greeting = normalizeGreetingFallback(draft.greeting) || 'Friend';
  applySubjectDraft(campaign, draft);

  campaign.lpConfig = campaign.lpConfig || {};
  campaign.lpConfig.youtubeUrl = String(draft.youtubeUrl || '').trim();
  applyLayoutType(campaign, draft.type ?? campaign.type);

  campaign.graphic = campaign.graphic || {};
  const v = String(draft.graphicFtp || '').trim();
  if (!v || PLACEHOLDER_URLS.has(v)) {
    campaign.graphic.ftpUrl = null;
    campaign.graphic.isPlaceholder = true;
  } else {
    campaign.graphic.ftpUrl = v;
    campaign.graphic.isPlaceholder = false;
  }
  campaign.graphic.file = String(draft.graphicFile || '').trim() || null;

  const linkRegistry = ensureCampaignLinks(campaign);
  const sourceDocHtml = campaign.meta?.sourceDocHtml || '';
  let bodyIn = campaign.base.bodyHtml || '';
  let psIn = campaign.base.psHtml || '';
  if (sourceDocHtml) {
    bodyIn = restoreFormattingFromSource(sourceDocHtml, bodyIn);
    psIn = restoreFormattingFromSource(sourceDocHtml, psIn);
  }
  const theme = CLIENTS[campaign.sourceId];
  campaign.base.bodyHtml = processCampaignBodyHtml(bodyIn, {
    stripGreeting: false,
    stampButtons: true,
    maxButtons: 2,
    linkRegistry,
    theme,
  });
  campaign.base.psHtml = processCampaignBodyHtml(psIn, {
    stripGreeting: false,
    stampButtons: true,
    maxButtons: 1,
    linkRegistry,
    theme,
  });

  return campaign;
}

/** Readiness chips for the batch table. */
export function batchRowStatus(campaign) {
  const hasBody = !!String(campaign.base?.bodyHtml || '').trim();
  const hasSubject = !!pickSubjectText(campaign.base);
  const hasGraphic = !!(campaign.graphic?.ftpUrl && !campaign.graphic?.isPlaceholder);
  const isVideo = campaign.type === 'video';
  const hasYoutube = !isVideo || !!String(campaign.lpConfig?.youtubeUrl || '').trim();
  const unstamped = countUnstampedXlinks(campaign.base?.bodyHtml || '')
    + countUnstampedXlinks(campaign.base?.psHtml || '');
  const lint = validateCampaignHtml({
    bodyHtml: campaign.base?.bodyHtml,
    psHtml: campaign.base?.psHtml,
    links: campaign.base?.links,
  });
  const hasButtons = hasBody && unstamped === 0 && lint.ok;
  return {
    hasBody,
    hasSubject,
    hasGraphic,
    hasYoutube,
    hasButtons,
    unstampedButtons: unstamped,
    lintIssues: lint.issues,
    // Graphics are added after HTML is done (Step 5) — never block batch ready.
    // YouTube URL is optional even for video (watch CTAs may be the only signal).
    ready: hasBody && hasSubject && hasButtons,
  };
}

/**
 * Parse pasted graphic URLs into draft updates.
 * One URL per line → matches campaigns in table order.
 * Or "slug<TAB>url" / "slug url" on the same line.
 */
export function parseGraphicPaste(text, campaigns) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const updates = {};
  let orderIdx = 0;
  for (const line of lines) {
    const urlMatch = line.match(/https?:\/\/\S+/i);
    if (!urlMatch) continue;
    const url = urlMatch[0];
    const prefix = line.slice(0, urlMatch.index).trim().replace(/[:\-–—]\s*$/, '').trim();
    let target = null;
    if (prefix) {
      target = campaigns.find((c) => c.slug === prefix)
        || campaigns.find((c) => c.slug.includes(prefix) || prefix.includes(c.slug));
    } else {
      target = campaigns[orderIdx];
      orderIdx += 1;
    }
    if (target) {
      updates[target.id] = { ...(updates[target.id] || {}), graphicFtp: url };
      const fileName = url.split('/').pop()?.split('?')[0];
      if (fileName) updates[target.id].graphicFile = fileName;
    }
  }
  return updates;
}

/** Apply graphic paste updates onto batch drafts. */
export function mergeGraphicPasteIntoDrafts(draftsById, campaigns, pasteText) {
  const parsed = parseGraphicPaste(pasteText, campaigns);
  const next = { ...draftsById };
  for (const c of campaigns) {
    if (!parsed[c.id]) continue;
    next[c.id] = { ...(next[c.id] || buildBatchDraft(c)), ...parsed[c.id] };
  }
  return next;
}
