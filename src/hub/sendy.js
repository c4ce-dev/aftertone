// src/hub/sendy.js
//
// Sendy brand registry — the single source of truth for posting drafts to
// LiberSend/Sendy. Brand IDs + sender identities were verified against the
// live LiberSend "Brands" list (Shane Cory account). Ported from the proven
// mb-cursor step7-upload flow.
//
// Keyed by the Sendy list slug (the value stored in lists.js
// platforms.sendy), so sendyListSlugForVariant(sourceId, variantKey) →
// getSendyConfig(slug) gives every variant the right brand automatically:
//
//   HF  → client house list slug   (e.g. omg-housefile → brand 18)
//   OHF → crossHouse list slug      (LG-OMG's OHF → omg-housefile → brand 18)
//   MB  → prospect list slug        (independent-citizen / the-liberty-dispatch)
//
// SAFETY: every post creates a DRAFT (no list_ids, no send). A human reviews
// and sends inside Sendy. Nothing here sends email.
//
// HUMAN VERIFICATION (required): the values below are PREFILLS ONLY. The Poster
// UI surfaces every field — brand, from_email, reply_to, from_name, subject —
// for EVERY selected list, and will not post a draft for a list until the
// operator has explicitly marked that list Verified. No list posts silently,
// house lists included.

import { LISTS } from './lists.js';
import { CLIENTS } from './clients.js';
import { destinationIdForVariant } from '../ui/campaign-ui-helpers.js';

/** Proven LiberSend proxy endpoint (mb-cursor). Overridable via env for the
 *  server-side path; the browser poster uses this constant directly. */
export const SENDY_ENDPOINT =
  (typeof process !== 'undefined' && process.env && process.env.SENDY_PROXY_URL) ||
  'https://washington.libersend.com/proxy.php';

/**
 * Brand config per Sendy list slug. Verified 2026-08-04 against LiberSend.
 *   type: 'house' | 'prospect'
 *   requiresFromName: true → the Poster must collect an explicit from-name
 *                            before it will post (prospect lists carry
 *                            different sponsor creatives each send).
 *   needsEmail: true → from/reply email still to be supplied; Poster blocks
 *                      this list until filled.
 *   altFromNames: optional alternates the operator may pick in the UI.
 */
export const SENDY_LISTS = {
  'omg-housefile': {
    label: 'OMG Housefile',
    type: 'house',
    brandId: 18,
    fromEmail: 'james@okeefemediagroup.com',
    replyTo: 'hi@okeefemediagroup.com',
    defaultFromName: "James O'Keefe",
  },
  'alf-housefile': {
    label: 'American Liberty Fund Housefile',
    type: 'house',
    brandId: 1,
    fromEmail: 'victory@americanlibertyfund.com',
    replyTo: 'victory@americanlibertyfund.com',
    defaultFromName: 'Shane Cory',
  },
  'liberty-guard-housefile': {
    label: 'Liberty Guard Housefile',
    type: 'house',
    brandId: 4,
    fromEmail: 'bobbarr@libertyguard.org',
    replyTo: 'bobbarr@libertyguard.org',
    defaultFromName: 'Bob Barr',
  },
  'lg-omg-housefile': {
    label: 'Liberty Guard — OMG Housefile',
    type: 'house',
    brandId: 4, // LG-OMG HF sends under the Liberty Guard brand
    fromEmail: 'james@libertyguard.org',
    replyTo: 'james@libertyguard.org',
    defaultFromName: "James O'Keefe",
  },
  'mfa-housefile': {
    label: 'Moms For America Housefile',
    type: 'house',
    brandId: 21,
    fromEmail: 'moms@momsforamerica.net',
    replyTo: 'moms@momsforamerica.net',
    defaultFromName: 'Kimberly Fletcher',
  },
  'loomered-housefile': {
    label: 'Loomered Housefile',
    type: 'house',
    brandId: 9,
    fromEmail: 'lauraloomer@loomered.com',
    replyTo: 'lauraloomer@loomered.com',
    defaultFromName: 'Laura Loomer',
  },
  'nclu-housefile': {
    label: 'NCLU Housefile',
    type: 'house',
    brandId: 16,
    fromEmail: 'victory@nclu.com',
    replyTo: 'victory@nclu.com',
    defaultFromName: 'John Pierce',
  },
  'hostem-housefile': {
    label: 'Project Hostem Housefile',
    type: 'house',
    brandId: 20,
    fromEmail: 'project@hostem.org',
    replyTo: 'project@hostem.org',
    defaultFromName: 'Shane Cory',
    altFromNames: ['Matt Strickland'], // sender varies by creative; Shane is default
  },
  'fw-housefile': {
    label: 'Freedom Watch Housefile',
    type: 'house',
    brandId: 10,
    fromEmail: 'larry@freedomwatchusa.org',
    replyTo: 'larry@freedomwatchusa.org',
    defaultFromName: 'Larry Klayman',
  },
  'independent-citizen': {
    label: 'Independent Citizen (Prospect)',
    type: 'prospect',
    brandId: 2,
    fromEmail: 'editor@independentcitizen.com',
    replyTo: 'editor@independentcitizen.com',
    defaultFromName: 'Independent Citizen',
    requiresFromName: true, // sender changes per sponsor creative — set at post time
  },
  'the-liberty-dispatch': {
    label: 'The Liberty Dispatch (Prospect)',
    type: 'prospect',
    brandId: 3,
    fromEmail: 'liberty@libertydispatch.com',
    replyTo: 'liberty@libertydispatch.com',
    defaultFromName: 'The Liberty Dispatch',
    requiresFromName: true,
  },
};

/** Get the brand config for a Sendy list slug (or null). */
export function getSendyConfig(slug) {
  return SENDY_LISTS[slug] || null;
}

/** Does this list require the operator to set an explicit from-name first? */
export function requiresFromName(slug) {
  return Boolean(SENDY_LISTS[slug]?.requiresFromName);
}

/** Is this list missing its send email (poster should block it)? */
export function needsEmail(slug) {
  return Boolean(SENDY_LISTS[slug]?.needsEmail);
}

/**
 * The Sendy lists a given campaign can post to, each tied back to the SIGNAL
 * variant that renders it:
 *   • the client's house list (HF)
 *   • the cross-house list (OHF) when the client has one (LG-OMG)
 *   • both MB prospect lists (IC, TLD)
 *
 * Returns [{ slug, variantKey, destId, config }] in a stable order.
 */
export function allowedSendyListsForCampaign(campaign) {
  const sourceId = campaign?.sourceId;
  const out = [];
  const push = (variantKey, destId) => {
    const slug = LISTS[destId]?.platforms?.sendy;
    const config = slug ? SENDY_LISTS[slug] : null;
    if (slug && config) out.push({ slug, variantKey, destId, config });
  };

  const hf = CLIENTS[sourceId]?.houseListId;
  if (hf) push('HF', hf);

  const ohf = CLIENTS[sourceId]?.crossHouseListId;
  if (ohf) push('OHF', ohf);

  // MB prospecting — both house prospect lists are available for any client.
  push('MB', 'ic');
  push('MB', 'tld');

  return out;
}

/**
 * Build the exact form payload mb-cursor posted to proxy.php to create a
 * Sendy DRAFT. All sender fields come from the operator-VERIFIED UI values
 * (fromEmail / replyTo / fromName); config values are only fallbacks. brand_id
 * is taken from the verified registry (identity, not free-typed). `html` is the
 * canonical render() output for the variant.
 *
 * Throws if a required field is empty so the Poster can surface it rather than
 * posting a half-filled draft.
 */
export function buildSendyDraftPayload({ slug, title, subject, html, fromName, fromEmail, replyTo }) {
  const cfg = SENDY_LISTS[slug];
  if (!cfg) throw new Error(`Unknown Sendy list slug: ${slug}`);

  const finalSubject = (subject || '').trim();
  const finalFromEmail = (fromEmail ?? cfg.fromEmail ?? '').trim();
  const finalReplyTo = (replyTo ?? cfg.replyTo ?? finalFromEmail).trim();
  const finalFromName = (fromName ?? cfg.defaultFromName ?? '').trim();

  if (!finalSubject) throw new Error(`${cfg.label}: subject is required`);
  if (!finalFromEmail) throw new Error(`${cfg.label}: from email is required`);
  if (!finalFromName) throw new Error(`${cfg.label}: from name is required`);
  if (!html) throw new Error(`${cfg.label}: rendered HTML is empty`);

  const params = new URLSearchParams();
  params.append('title', (title || finalSubject).trim());
  params.append('subject', finalSubject);
  params.append('html_text', html);
  params.append('brand_id', String(cfg.brandId));
  params.append('from_email', finalFromEmail);
  params.append('reply_to', finalReplyTo);
  params.append('from_name', finalFromName);
  return params;
}
