// src/campaign/extract-apply.js
//
// Shared post-extraction pipeline — used by the UI upload flow, batch CLI,
// and /api/batch-word-docs so every path lands the same cleaned campaign fields.

import { stripPsPrefix, normalizeGreetingFallback, stripGreetingSignaturePs } from './greeting.js';
import { CLIENTS } from '../hub/clients.js';
import { findButtonCandidates } from './button-stamp.js';
import { inferCampaignLayout, applyLayoutType } from './batch-apply.js';
import { processCampaignBodyHtml, normalizeExtractedLinks } from './body-pipeline.js';
import { ensureCampaignLinks } from './link-repair.js';
import { restoreFormattingFromSource } from './format-restore.js';
import { sanitizeCampaignBody, summarizeLinkReport } from './sanitize.js';
import { extractBodyFromMammoth, extractPsFromMammoth, countStrongTags } from './mammoth-body.js';

// Re-export for callers that imported from here.
export { autoBoldDonateLinks } from './body-pipeline.js';

/** Claude sometimes returns subjects as a JSON string instead of an array. */
export function normalizeExtractedSubjects(subjects) {
  if (Array.isArray(subjects)) {
    return subjects.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof subjects === 'string') {
    const t = subjects.trim();
    if (!t) return [];
    if (t.startsWith('[')) {
      try {
        const parsed = JSON.parse(t);
        if (Array.isArray(parsed)) {
          return parsed.map((s) => String(s).trim()).filter(Boolean);
        }
      } catch {
        // fall through
      }
    }
    return [t];
  }
  return [];
}

/**
 * Apply Claude extraction output onto a campaign's base + lpConfig fields.
 *
 * @param {object} campaign — mutated in place
 * @param {object} out — raw extractFromDocx / /api/extract-claude result
 * @param {{ preserveSubjectPick?: boolean, sourceDocHtml?: string }} [opts]
 */
export function applyExtractionToCampaign(campaign, out, opts = {}) {
  const prevDefaultId = campaign.base?.defaultSubjectId;
  const prevSubjects = campaign.base?.subjects || [];

  const nextSubjects = normalizeExtractedSubjects(out.subjects).map((s, i) => ({
    id: `s${i + 1}`,
    text: s,
    source: 'extracted',
  }));

  campaign.base.subjects = nextSubjects;

  if (opts.preserveSubjectPick && prevDefaultId) {
    const stillExists = nextSubjects.some((s) => s.id === prevDefaultId);
    campaign.base.defaultSubjectId = stillExists
      ? prevDefaultId
      : (nextSubjects[0]?.id ?? null);
  } else {
    campaign.base.defaultSubjectId = nextSubjects[0]?.id ?? null;
  }

  if (
    opts.preserveSubjectPick &&
    prevDefaultId &&
    !nextSubjects.some((s) => s.id === campaign.base.defaultSubjectId)
  ) {
    const prevText = prevSubjects.find((s) => s.id === prevDefaultId)?.text;
    const byText = prevText && nextSubjects.find((s) => s.text === prevText);
    if (byText) campaign.base.defaultSubjectId = byText.id;
  }

  campaign.base.greeting = normalizeGreetingFallback(out.greeting || campaign.base.greeting) || 'Friend';
  campaign.base.previewText = out.previewText || '';
  campaign.base.links = normalizeExtractedLinks(out.links);

  const linkRegistry = campaign.base.links;
  const sourceDocHtml = opts.sourceDocHtml || out._sourceDocHtml || '';
  if (sourceDocHtml) {
    campaign.meta = campaign.meta || {};
    campaign.meta.sourceDocHtml = sourceDocHtml;
  }
  // BODY PICKER — mammoth wins when it has the bolds and Claude doesn't.
  //
  // Claude paraphrases the body into clean prose but silently drops most
  // inline <strong>. restoreFormattingFromSource() can only inject bolds
  // whose exact phrases still appear in Claude's text — so once Claude has
  // rewritten the body, the bolds are unrecoverable through that path.
  //
  // The reliable fix: when the source-doc mammoth HTML has meaningful
  // bolds inside its body region AND Claude's body has dropped them, use
  // the mammoth body region as the source-of-truth body. We still merge
  // Claude's bolds into it (in case Claude added new ones), then run the
  // normal sanitize/stamp pipeline downstream.
  let rawBody;
  let rawPs;
  let bodySource = 'claude'; // 'claude' | 'mammoth'
  if (sourceDocHtml) {
    const claudeBody = out.bodyHtml || '';
    const mammothBody = extractBodyFromMammoth(sourceDocHtml);
    const claudeBolds = countStrongTags(claudeBody);
    const mammothBolds = countStrongTags(mammothBody);
    // Prefer the mammoth body when it carries real inline bolds Claude lost.
    // Threshold: mammoth has 3+ more bolds than Claude AND mammoth has any
    // bolds at all. Avoids switching for docs with no inline emphasis.
    if (mammothBody && mammothBolds >= 2 && mammothBolds - claudeBolds >= 2) {
      rawBody = restoreFormattingFromSource(sourceDocHtml, mammothBody);
      bodySource = 'mammoth';
    } else {
      rawBody = restoreFormattingFromSource(sourceDocHtml, claudeBody);
    }
    // P.S. — same logic. If mammoth has a P.S. with bolds and Claude
    // didn't, use mammoth's.
    const claudePs = out.psHtml || '';
    const mammothPs = extractPsFromMammoth(sourceDocHtml);
    const claudePsBolds = countStrongTags(claudePs);
    const mammothPsBolds = countStrongTags(mammothPs);
    if (mammothPs && mammothPsBolds >= 1 && mammothPsBolds > claudePsBolds) {
      rawPs = stripPsPrefix(restoreFormattingFromSource(sourceDocHtml, mammothPs));
    } else {
      rawPs = stripPsPrefix(restoreFormattingFromSource(sourceDocHtml, claudePs));
    }
  } else {
    rawBody = out.bodyHtml || '';
    rawPs = stripPsPrefix(out.psHtml || '');
  }
  if (campaign.meta) campaign.meta.bodySource = bodySource;

  // Report from a dry-run sanitize on raw extraction (processCampaignBodyHtml re-sanitizes).
  const linkReport = sanitizeCampaignBody({
    bodyHtml: out.bodyHtml || '',
    psHtml: out.psHtml || '',
  }).report;

  const theme = CLIENTS[campaign.sourceId];
  campaign.base.bodyHtml = processCampaignBodyHtml(rawBody, {
    stripGreeting: true,
    stampButtons: opts.stampButtons !== false,
    maxButtons: 2,
    linkRegistry,
    theme,
  });
  campaign.base.psHtml = processCampaignBodyHtml(rawPs, {
    stripGreeting: false,
    stampButtons: opts.stampButtons !== false,
    maxButtons: 1,
    linkRegistry,
    theme,
  });

  ensureCampaignLinks(campaign);

  if (out.senderName || out.senderTitle) {
    campaign.base.signatureOverride = campaign.base.signatureOverride || {};
    if (out.senderName) campaign.base.signatureOverride.senderName = out.senderName;
    if (out.senderTitle) campaign.base.signatureOverride.signatureLine1 = out.senderTitle;
  }

  const hubClient = CLIENTS[campaign.sourceId];
  campaign.base.bodyHtml = stripGreetingSignaturePs(campaign.base.bodyHtml, {
    senderName:
      campaign.base.signatureOverride?.senderName || hubClient?.senderName,
    signoffGreeting:
      campaign.base.signatureOverride?.signoffGreeting || hubClient?.signoffGreeting,
  });

  campaign.lpConfig = campaign.lpConfig || {};
  campaign.lpConfig.headlineOverride = out.lpHeadline || '';
  campaign.lpConfig.subheadOverride = out.lpSubhead || '';
  campaign.lpConfig.youtubeUrl = out.youtubeUrl || '';

  applyLayoutType(campaign, inferCampaignLayout({
    bodyHtml: campaign.base.bodyHtml,
    psHtml: campaign.base.psHtml,
    youtubeUrl: campaign.lpConfig.youtubeUrl,
    links: out.links,
  }));

  return {
    campaign,
    report: linkReport,
    buttonCandidates: findButtonCandidates(campaign.base.bodyHtml),
    linkSummary: summarizeLinkReport(linkReport),
  };
}
