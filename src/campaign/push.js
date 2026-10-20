// src/campaign/push.js
//
// THE canonical push. One function. Routes a campaign variant to the right
// platform based on the destination list's `platforms` map.
//
// This file deliberately does NOT contain real Sendy/Mautic API calls yet.
// Those need credentials, API keys, and the kind of irreversible-action care
// that should happen with the user in the room. Instead, push() validates
// inputs, calls render() to get the canonical email HTML, picks the right
// platform adapter, and stamps phaseState on success.
//
// To wire real platforms later: replace the bodies of pushSendy() and
// pushMautic() with real API calls. Their function signatures and return
// shape should not change.
//
// Why one function:
//   The legacy code had four divergent push paths (signal-end-game,
//   dash modal, step6 push, 3P export). Subtle differences in subject
//   handling, link substitution, and footer assembly meant bugs fixed in
//   one path lived on in the other three. Single push() = single bug fix.

import { LISTS } from '../hub/lists.js';
import { CLIENTS } from '../hub/clients.js';
import { render } from './render.js';
import {
  resolveVariant,
  markStepDone,
  buildTitle,
  labelFor,
} from './schema.js';

// ──────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────

/**
 * Push a campaign variant to its destination list.
 *
 * @param {object} campaign
 * @param {'HF'|'OHF'|'MB'|'3P'} variantKey
 * @param {object} [opts]
 * @param {string} [opts.destId]       — explicit destination list id
 * @param {'sendy'|'mautic'} [opts.platform] — force a specific platform
 *                                              (otherwise pick the first one
 *                                              the list supports)
 * @param {boolean} [opts.dryRun=true] — when true, build but don't send.
 *                                        Default is TRUE while real platform
 *                                        adapters are stubbed.
 * @returns {Promise<{ ok: boolean, dryRun: boolean, platform: string,
 *                     destId: string, listSlug: string, subject: string,
 *                     htmlLength: number, sentAt: string|null }>}
 */
export async function push(campaign, variantKey, opts = {}) {
  const { destId: optDestId, platform: optPlatform, dryRun = true } = opts;

  // ---- Validate inputs ----
  if (!campaign) throw new Error('push: campaign required');
  if (!variantKey) throw new Error('push: variantKey required');
  const variant = campaign.variants?.[variantKey];
  if (!variant) {
    throw new Error(
      `push: variant "${variantKey}" not initialized on campaign "${campaign.id}"`,
    );
  }
  if (!variant.approved) {
    throw new Error(
      `push: variant "${variantKey}" is not approved — refusing to push dirty content`,
    );
  }

  // ---- Pick destination list ----
  const destId = optDestId ?? defaultDestForVariant(campaign, variantKey);
  if (!destId) {
    throw new Error(
      `push: could not derive destination list for variant "${variantKey}" on campaign "${campaign.id}"`,
    );
  }
  const destList = LISTS[destId];
  if (!destList) {
    throw new Error(`push: unknown destination list "${destId}"`);
  }

  // ---- Pick platform ----
  const platform =
    optPlatform ?? Object.keys(destList.platforms ?? {})[0] ?? null;
  if (!platform) {
    throw new Error(
      `push: list "${destId}" has no platforms configured — cannot route`,
    );
  }
  const listSlug = destList.platforms[platform];
  if (!listSlug) {
    throw new Error(
      `push: list "${destId}" has no slug for platform "${platform}"`,
    );
  }

  // ---- Build the payload ----
  const fields = resolveVariant(campaign, variantKey);
  const subject = pickSubject(fields);
  if (!subject) {
    throw new Error(
      `push: campaign "${campaign.id}" variant "${variantKey}" has no usable subject line`,
    );
  }

  const html = render(campaign, variantKey, { destId });
  const fromName = senderFromCampaign(campaign);
  const routing = labelFor(campaign.sourceId, campaign.sourceKind, destId);
  const title = buildTitle(campaign, routing);

  const payload = {
    title,
    subject,
    fromName,
    listSlug,
    html,
    previewText: fields.previewText ?? '',
  };

  // ---- Route ----
  let result;
  if (dryRun) {
    result = await dryRunSend(platform, payload);
  } else if (platform === 'sendy') {
    result = await pushSendy(payload);
  } else if (platform === 'mautic') {
    result = await pushMautic(payload);
  } else {
    throw new Error(`push: unsupported platform "${platform}"`);
  }

  // ---- Stamp phase state ----
  if (result.ok && !dryRun) {
    if (variantKey === '3P') {
      markStepDone(campaign, 'three_p_push', { source: platform });
    } else {
      markStepDone(campaign, 'push_main', { source: platform });
    }
    campaign.sentAt = new Date().toISOString();
  }

  return {
    ok: result.ok,
    dryRun,
    platform,
    destId,
    listSlug,
    subject,
    htmlLength: html.length,
    sentAt: result.ok && !dryRun ? new Date().toISOString() : null,
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Platform adapters (STUBS — wire real APIs here when ready)
// ──────────────────────────────────────────────────────────────────────────

/**
 * Sendy adapter. Real impl: POST to /api/campaigns/create.php with
 * api_key, from_name, from_email, reply_to, title, subject, html_text,
 * list_ids (slug-resolved), brand_id, send_campaign=1.
 *
 * Right now this throws — push() should be called with dryRun:true until
 * credentials are wired through the env / config.
 */
async function pushSendy(/* payload */) {
  throw new Error(
    'pushSendy: not yet implemented — Sendy API credentials and brand_id mapping must be supplied before live sends',
  );
}

/**
 * Mautic adapter. Real impl: build a Mautic campaign + segment send via the
 * Mautic REST API. OAuth2 token required.
 */
async function pushMautic(/* payload */) {
  throw new Error(
    'pushMautic: not yet implemented — Mautic OAuth2 + segment id mapping must be supplied before live sends',
  );
}

/**
 * Dry-run path — performs all the work except the actual send.
 * Returns { ok: true } so the caller can verify wiring without firing.
 */
async function dryRunSend(platform, payload) {
  // Sanity-check the payload shape so dry-run errors mirror real-run errors.
  if (!payload.subject) return { ok: false, reason: 'missing subject' };
  if (!payload.html) return { ok: false, reason: 'missing html' };
  if (!payload.listSlug) return { ok: false, reason: 'missing listSlug' };
  return { ok: true, platform, listSlug: payload.listSlug };
}

// ──────────────────────────────────────────────────────────────────────────
// Internal helpers
// ──────────────────────────────────────────────────────────────────────────

function defaultDestForVariant(campaign, variantKey) {
  const client = CLIENTS[campaign.sourceId];
  if (!client) return null;
  switch (variantKey) {
    case 'HF':
      return client.houseListId;
    case 'OHF':
      return client.crossHouseListId ?? null; // LG-OMG only
    case 'MB':
      // Real campaigns can pass an explicit destId via opts.destId (IC vs TLD).
      // Default to IC if unspecified.
      return 'ic';
    case '3P':
      return 'ic';
    default:
      return null;
  }
}

function pickSubject(fields) {
  const { subjects, defaultSubjectId } = fields;
  if (!Array.isArray(subjects) || subjects.length === 0) return '';
  if (defaultSubjectId) {
    const match = subjects.find((s) => s.id === defaultSubjectId);
    if (match) return match.text;
  }
  return subjects[0].text ?? '';
}

function senderFromCampaign(campaign) {
  const client = CLIENTS[campaign.sourceId];
  if (!client) return '';
  return client.senderName ?? client.displayName ?? '';
}
