// src/campaign/schema.js
//
// Canonical campaign object — the single shape the entire app revolves around.
//
// Pure logic only. No I/O, no DOM, no fetch. Every screen reads from this
// schema and writes back via the helpers exported here.
//
// Key principles:
//   - Source × destination is the truth. Labels (HF/OHF/MB/3P) are derived.
//   - Anything goes anywhere. Crossover combos are flagged but allowed.
//   - Variant overrides: edit one variant without touching the others.
//   - Phase state lives on the campaign and powers the progress sheet.

import { CLIENTS } from '../hub/clients.js';
import { LISTS } from '../hub/lists.js';

// ──────────────────────────────────────────────────────────────────────────
// Campaign factory
// ──────────────────────────────────────────────────────────────────────────

/**
 * Create a fresh campaign object. All other fields default to empty/null.
 *
 * @param {object} init
 * @param {string} init.slug         — kebab-case identifier (drives title)
 * @param {string} init.sourceId     — client id (CLIENTS) or broker id (BROKERS)
 * @param {'client'|'broker'} init.sourceKind
 * @param {'video'|'sidebar'} [init.type='video']
 *   The two creative layouts a campaign can use:
 *     • 'video'   → 16:9 roadblock image at the top of the body
 *     • 'sidebar' → portrait image right-floated next to the body
 *   ('text' was the legacy name for 'sidebar'; renamed to avoid clashing
 *   with the eventual SMS channel which would also be a 'text' type.)
 * @returns {object} campaign
 */
export function createCampaign({ slug, sourceId, sourceKind, type = 'video' }) {
  // Back-compat: accept the legacy 'text' value but normalize to 'sidebar'.
  if (type === 'text') type = 'sidebar';
  if (!slug) throw new Error('createCampaign: slug is required');
  if (!sourceId) throw new Error('createCampaign: sourceId is required');
  if (!['client', 'broker'].includes(sourceKind))
    throw new Error('createCampaign: sourceKind must be "client" or "broker"');

  const now = new Date().toISOString();

  return {
    id: generateCampaignId(slug),
    slug,
    sourceId,
    sourceKind, // 'client' | 'broker'
    type, // 'video' | 'sidebar'

    // Title is computed from slug + sourceId + active labels at render time.
    // titleOverride lets a user customize if they need to.
    titleOverride: null,

    // Base content — extracted from doc, edited in QA1/Step 3.
    base: {
      subjects: [], // [{ id, text, source: 'extracted'|'user' }]
      defaultSubjectId: null,
      greeting: 'Friend', // FName fallback (e.g. "Friend", "Patriot")
      bodyHtml: '',
      psHtml: '',
      links: [], // [{ id, text, url, amount, type }]
      previewText: '',
      // Was hardcoded to 35 regardless of client — every CLIENTS entry's own
      // defaultDonationAmount field was dead weight, unread by anything.
      // Falls back to 35 only if the client itself doesn't specify one.
      defaultDonationAmount: CLIENTS[sourceId]?.defaultDonationAmount ?? 35, // 25, 35, or custom
      // Monthly ask. Drives every AUTO-generated donate link (header logo,
      // sidebar/roadblock graphic, sponsor bar, metallic footer) — the ones
      // with no hand-authored token. Body CTAs stay per-token: write
      // xlink25xrecurring to make one specific CTA monthly.
      defaultDonationRecurring: false,
    },

    // LP-specific config (set in QA1, used by Step 4)
    lpConfig: {
      listCodes: [], // ['HF', 'MB', ...] — see getAvailableListCodes
      youtubeUrl: '', // required if type === 'video'
      headlineOverride: '', // override page default
      subheadOverride: '', // gray italic line below headline
    },

    // Per-variant overrides + approval state
    // Each variant inherits base, with optional override fields.
    variants: {}, // { HF: { approved, approvedAt, dirtyAt, overrides: {} }, ... }

    // Graphic config (Step 5)
    graphic: {
      file: null, // 'cho-investigation-skid-row.png'
      format: null, // 'roadblock-16-9' | 'sidebar-321-400'
      ftpUrl: null,
      altText: '',
      uploadedAt: null,
      isPlaceholder: false,
      // Hero-led: ftpUrl becomes a donate-linked masthead above the client
      // logo (both still above the greeting), instead of sitting as a body
      // row. Header-level choice — independent of sidebar vs roadblock body
      // layout. See renderHeroHeader in src/campaign/render.js.
      heroLed: false,
      // Optional second, distinct image for the hero masthead when the
      // campaign also wants its own separate sidebar/roadblock body image
      // (e.g. a hero graphic up top + a stat graphic further down) — leave
      // null to have heroLed reuse ftpUrl as the single shared graphic.
      heroUrl: null,
      // Most hero-led campaigns still want the body's own sidebar/roadblock
      // image too — this is the escape hatch for the minority that want the
      // hero and NOTHING else (no body image at all).
      heroOnly: false,
    },

    // Captions (Step 5) — every option saved as training data
    captions: {
      selectedId: null,
      options: [], // [{ id, text, source, biasUsed, editedFrom, savedAt }]
      biasHistory: [],
    },

    // 3P export state (Phase 5, post-approval)
    threeP: {
      codesEnabled: [], // ['AV', 'BM', ...]
      codeStatus: {}, // { AV: 'success'|'error'|'pending' }
      vendorEmail: { subject: '', previewText: '', body: '' },
      sentAt: null, // null until vendor emails actually fire
    },

    // Phase tracking — drives progress sheet
    phaseState: defaultPhaseState(),

    // Approval state per variant (so editing one doesn't unship others)
    // Mirror of variants[k].approved for easy at-a-glance reads.

    createdAt: now,
    updatedAt: now,
    sentAt: null,
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Label derivation — source × destination → routing label
// ──────────────────────────────────────────────────────────────────────────

/**
 * Derive the routing label (HF/OHF/MB/3P/crossover) from a source + destination.
 * Labels are NEVER stored on the campaign — always computed.
 *
 * @param {string} sourceId    — client or broker id
 * @param {'client'|'broker'} sourceKind
 * @param {string} destId      — list id
 * @returns {'HF'|'OHF'|'MB'|'3P'|'crossover'}
 */
export function labelFor(sourceId, sourceKind, destId) {
  const dest = LISTS[destId];
  if (!dest) return 'crossover';

  const isClientSource = sourceKind === 'client';
  const isHouse = dest.kind === 'house';

  if (isClientSource && isHouse) {
    // Client creative → house list
    if (dest.owner === sourceId) return 'HF'; // own house
    // OHF is reserved for LG-OMG → OMG only.
    if (sourceId === 'lg_omg' && dest.owner === 'omg') return 'OHF';
    return 'crossover'; // any other client→other-house pair
  }
  if (isClientSource && !isHouse) return 'MB'; // client → prospect (sponsored MB)
  if (!isClientSource && !isHouse) return '3P'; // broker → prospect
  if (!isClientSource && isHouse) return 'crossover'; // broker → house (rare)

  return 'crossover';
}

// ──────────────────────────────────────────────────────────────────────────
// Available list codes per source — enforces LG-OMG-only OHF rule
// ──────────────────────────────────────────────────────────────────────────

/**
 * Returns which list-code variants a client can target on the LP automator.
 *
 * - All clients: HF (own house), MB (sponsored prospect)
 * - LG-OMG only: HF, OHF (= OMG's house file), MB
 * - 3P codes (AV, BM, BMD, etc.) are NOT in this list — they live in the
 *   threeP block and are populated post-approval by the 3P export flow.
 *
 * @param {string} clientId
 * @returns {string[]}
 */
export function getAvailableListCodes(clientId) {
  const codes = ['HF', 'MB'];
  if (clientId === 'lg_omg') {
    // OHF = O'Keefe House File. Only LG-OMG sends to OMG's housefile
    // as a cross-promote variant. Position OHF between HF and MB for
    // logical grouping in pickers.
    codes.splice(1, 0, 'OHF');
  }
  return codes;
}

/**
 * The full set of 3P vendor codes used by the 3P export flow.
 * These are NOT campaign list codes — they're per-vendor LP+SMS slots
 * that get generated AFTER main flight approval.
 */
export const THREE_P_CODES = [
  'BM',
  'BMD',
  'BWL',
  'DPLOY',
  'EM',
  'HFS',
  'MHM',
  'OM',
  'OP',
  'POPA',
  'RFS',
  'RMET',
];

// ──────────────────────────────────────────────────────────────────────────
// Variant management
// ──────────────────────────────────────────────────────────────────────────

/**
 * Initialize a variant slot on a campaign. Idempotent.
 *
 * @param {object} campaign
 * @param {'HF'|'OHF'|'MB'|'3P'} variantKey
 */
export function ensureVariant(campaign, variantKey) {
  if (!campaign.variants[variantKey]) {
    campaign.variants[variantKey] = {
      approved: false,
      approvedAt: null,
      dirtyAt: null,
      overrides: {}, // { bodyHtml?, subjects?, links?, ... }
    };
  }
  return campaign.variants[variantKey];
}

/**
 * Apply an override to a variant. Marks it dirty (loses prior approval).
 *
 * @param {object} campaign
 * @param {string} variantKey
 * @param {object} override   — partial of base fields to override
 */
export function setVariantOverride(campaign, variantKey, override) {
  const v = ensureVariant(campaign, variantKey);
  v.overrides = { ...v.overrides, ...override };
  v.approved = false;
  v.dirtyAt = new Date().toISOString();
  campaign.updatedAt = new Date().toISOString();
}

/**
 * Mark a variant approved.
 *
 * @param {object} campaign
 * @param {string} variantKey
 */
export function approveVariant(campaign, variantKey) {
  const v = ensureVariant(campaign, variantKey);
  v.approved = true;
  v.approvedAt = new Date().toISOString();
  v.dirtyAt = null;
  campaign.updatedAt = new Date().toISOString();
}

/**
 * Resolve the merged data for rendering a specific variant.
 * Base fields + variant overrides. Does NOT render HTML — that's render().
 *
 * @param {object} campaign
 * @param {string} variantKey
 * @returns {object} resolved fields ready to feed render()
 */
export function resolveVariant(campaign, variantKey) {
  const v = campaign.variants[variantKey] ?? { overrides: {} };
  return { ...campaign.base, ...v.overrides };
}

// ──────────────────────────────────────────────────────────────────────────
// Phase state — powers the progress sheet
// ──────────────────────────────────────────────────────────────────────────

/**
 * Default phase state for a fresh campaign.
 * Matches the canonical pipeline (5 phases, P4 SMS gated, P5 3P gated).
 */
export function defaultPhaseState() {
  return {
    startedAt: new Date().toISOString(),
    activePhase: 1,
    activeStepId: null,

    steps: {
      // Phase 1 — Single doc priority
      doc_received: { done: true, at: new Date().toISOString() },
      extract: { done: false },
      edit_email: { done: false },
      save_email: { done: false },

      // Phase 2 — Assets parallel
      lp_hf: { done: false },
      lp_ohf: { done: false },
      lp_mb: { done: false },
      caption: { done: false },
      photoshop: { done: false },
      ftp_upload: { done: false },

      // Phase 3 — Wire & ship
      qa_wiring: { done: false },
      push_main: { done: false },

      // Phase 4 — gated by approval (3P run includes SMS variants)
      three_p_lps: { done: false, gated: true },
      three_p_verify: { done: false, gated: true },
      three_p_push: { done: false, gated: true },
    },

    approvalReceivedAt: null,
  };
}

/**
 * Mark a step done. Records timestamp and elapsed time since prior step started.
 *
 * @param {object} campaign
 * @param {string} stepId
 * @param {object} [meta]   — extra { duration?, source? }
 */
export function markStepDone(campaign, stepId, meta = {}) {
  const step = campaign.phaseState.steps[stepId];
  if (!step) throw new Error(`markStepDone: unknown step ${stepId}`);
  step.done = true;
  step.at = new Date().toISOString();
  if (meta.duration) step.duration = meta.duration;
  if (meta.source) step.source = meta.source;
  campaign.updatedAt = new Date().toISOString();
}

/**
 * Lift the approval gate. Unlocks Phase 4/5 steps.
 */
export function approveCampaign(campaign) {
  campaign.phaseState.approvalReceivedAt = new Date().toISOString();
  for (const stepId of [
    'three_p_lps',
    'three_p_verify',
    'three_p_push',
  ]) {
    if (campaign.phaseState.steps[stepId]) {
      campaign.phaseState.steps[stepId].gated = false;
    }
  }
  campaign.updatedAt = new Date().toISOString();
}

// ──────────────────────────────────────────────────────────────────────────
// Title helpers
// ──────────────────────────────────────────────────────────────────────────

/**
 * Build the canonical title display from the campaign object.
 * Format: `{client} ( {slug → Title Case} ) [{routing}] — {date} ×{iteration}`
 *
 * @param {object} campaign
 * @param {string} [routing='HF'] — which routing label to render in []
 * @param {number} [iteration=1]
 * @returns {string}
 */
export function buildTitle(campaign, routing = 'HF', iteration = 1) {
  if (campaign.titleOverride) return campaign.titleOverride;
  const client = CLIENTS[campaign.sourceId];
  const clientLabel = client?.shortName ?? campaign.sourceId.toUpperCase();
  const slugTitleCase = campaign.slug
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  const date = new Date(campaign.createdAt);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const yy = String(date.getFullYear()).slice(2);
  return `${clientLabel} ( ${slugTitleCase} ) [${routing}] — ${mm}/${dd}/${yy} ×${iteration}`;
}

// ──────────────────────────────────────────────────────────────────────────
// Internal: id generation
// ──────────────────────────────────────────────────────────────────────────

function generateCampaignId(slug) {
  const date = new Date().toISOString().slice(0, 10);
  return `${slug}-${date}`;
}

/**
 * Unique id for batch import — never collides with an existing campaign id
 * (same slug re-imported same day gets `-2`, `-3`, …).
 *
 * @param {string} slug
 * @param {Set<string>|string[]} takenIds
 */
export function generateUniqueCampaignId(slug, takenIds) {
  const taken = takenIds instanceof Set ? takenIds : new Set(takenIds);
  const date = new Date().toISOString().slice(0, 10);
  let base = `${slug}-${date}`;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}
