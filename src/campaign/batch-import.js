// src/campaign/batch-import.js
//
// Shared batch-import plumbing. Isomorphic on purpose: the browser (weekly
// multi-file upload on the Batch tab) and the server (api/batch-word-docs.js
// walking word-docs/) both build campaigns the exact same way, so an imported
// campaign is identical no matter which door it came through.
//
// Why this module exists:
//   - The campaign-assembly steps (createCampaign → ensureVariant → apply
//     extraction → markStepDone) were duplicated in api/batch-word-docs.js and
//     app.js. Two copies drifted (the API's OHF branch was unreachable).
//   - Extraction is ONE long Claude call per doc. Running a weekly drop of
//     10-15 docs one-at-a-time inside a single request is what blows request
//     timeouts, so both callers need the same bounded-parallel runner.

import { CLIENTS } from '../hub/clients.js';
import {
  createCampaign,
  ensureVariant,
  generateUniqueCampaignId,
  getAvailableListCodes,
  markStepDone,
} from './schema.js';
import { applyExtractionToCampaign } from './extract-apply.js';

/** How many extractions to run at once. Parallel enough to keep a weekly drop
 *  under a couple of minutes, small enough to stay clear of API rate limits. */
export const DEFAULT_IMPORT_CONCURRENCY = 4;

/** Campaign slug from a .docx filename — `June E3 They Sue.docx` → `june-e3-they-sue`. */
export function slugFromFilename(name) {
  return String(name || '')
    .replace(/\.docx$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Guess the client from the folder a doc was dropped in.
 *
 * Server side those folders are `word-docs/LG`, `word-docs/OMG House`,
 * `word-docs/OMG Prospect`. Browser side the same names arrive on
 * `file.webkitRelativePath` when the user picks a whole weekly-drop folder.
 * Anything we can't read confidently falls back to the caller's pick — the
 * client is a dropdown on every batch row, so a wrong guess is one click to fix.
 *
 * @param {string} relPath   — 'Weekly Drop/OMG House/big-murkowski.docx'
 * @param {string} fallback  — client id to use when no folder matches
 */
export function inferSourceIdFromPath(relPath, fallback = 'omg') {
  const segments = String(relPath || '')
    .split(/[/\\]/)
    .slice(0, -1) // drop the filename — only folders vote
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const seg of segments) {
    // LG-OMG before LG/OMG — it contains both words and would match either.
    if (/\blg[\s_-]*omg\b/.test(seg)) return 'lg_omg';
  }
  for (const seg of segments) {
    if (/\bomg\b/.test(seg)) return 'omg';
    if (/\blg\b/.test(seg)) return 'lg';
    if (CLIENTS[seg]) return seg;
  }
  return fallback;
}

/**
 * Run `worker` over `items` with at most `limit` in flight.
 *
 * Never rejects: every item resolves to `{ ok:true, value }` or
 * `{ ok:false, error }` in input order, so one corrupt .docx can't take the
 * other fourteen down with it (which is what `await` in a bare for-loop, or a
 * plain `Promise.all`, would do).
 */
export async function mapWithConcurrency(items, limit, worker) {
  const list = Array.from(items || []);
  if (list.length === 0) return [];

  const results = new Array(list.length);
  const lanes = Math.max(1, Math.min(Number(limit) || 1, list.length));
  let cursor = 0;

  async function lane() {
    for (;;) {
      const i = cursor++;
      if (i >= list.length) return;
      try {
        results[i] = { ok: true, value: await worker(list[i], i) };
      } catch (error) {
        results[i] = { ok: false, error };
      }
    }
  }

  await Promise.all(Array.from({ length: lanes }, lane));
  return results;
}

/**
 * Turn one finished extraction into a saveable campaign.
 *
 * Single source of truth for import shape — both import doors call this, so
 * an uploaded doc and a server-folder doc produce byte-identical campaigns.
 *
 * @param {object}  args
 * @param {string}  args.slug
 * @param {string}  args.sourceId
 * @param {object}  args.extraction      — /api/extract-claude payload
 * @param {Set}     [args.takenIds]      — existing ids; when passed, a
 *                                         collision-free id is assigned and
 *                                         added to the set
 * @param {string}  [args.sourceDocName] — original filename, shown in the UI
 * @param {string}  [args.importSource]  — provenance tag for markStepDone
 */
export function buildCampaignFromExtraction({
  slug,
  sourceId,
  extraction,
  takenIds = null,
  sourceDocName = '',
  importSource = 'batch-import',
}) {
  const c = createCampaign({ slug, sourceId, sourceKind: 'client' });

  if (takenIds) {
    c.id = generateUniqueCampaignId(slug, takenIds);
    takenIds.add(c.id);
  }

  c.lpConfig.listCodes = getAvailableListCodes(sourceId);
  ensureVariant(c, 'HF');
  ensureVariant(c, 'MB');
  // LG-OMG cross-promotes into OMG's house file. getAvailableListCodes() already
  // knows this — keep the variant in step with it rather than re-deciding here.
  if (c.lpConfig.listCodes.includes('OHF')) ensureVariant(c, 'OHF');

  if (sourceDocName) {
    c.meta = c.meta || {};
    c.meta.sourceDocName = sourceDocName;
  }

  const applied = applyExtractionToCampaign(c, extraction);
  markStepDone(c, 'extract', { source: importSource, file: sourceDocName || undefined });

  return { campaign: c, report: applied?.report || null };
}
