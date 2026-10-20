// Demo Sendy brand map. Brand IDs are fake. Posts are drafts / dry-run only.

import { LISTS } from './lists.js';
import { CLIENTS } from './clients.js';

export const SENDY_ENDPOINT =
  (typeof process !== 'undefined' && process.env && process.env.SENDY_PROXY_URL) ||
  'https://sendy.aftertone.demo/proxy.php';

function houseBrand(id, label, n) {
  const c = CLIENTS[id];
  return {
    label,
    type: 'house',
    brandId: n,
    fromEmail: `hello@${id}.aftertone.demo`,
    replyTo: `hello@${id}.aftertone.demo`,
    defaultFromName: c?.senderName || label,
  };
}

export const SENDY_LISTS = {
  'mira-housefile': houseBrand('mira', 'Mira Vale Housefile', 11),
  'redline-housefile': houseBrand('redline', 'Redline Saints Housefile', 12),
  'glass-housefile': houseBrand('glass', 'Glass Harbor Housefile', 13),
  'nightschool-housefile': houseBrand('nightschool', 'Night School Housefile', 14),
  'lowvolt-housefile': houseBrand('lowvolt', 'Low Voltage Housefile', 15),
  'the-setlist': {
    label: 'The Setlist (Prospect)',
    type: 'prospect',
    brandId: 2,
    fromEmail: 'editor@setlist.aftertone.demo',
    replyTo: 'editor@setlist.aftertone.demo',
    defaultFromName: 'The Setlist',
    requiresFromName: true,
  },
  'b-side': {
    label: 'B-Side (Prospect)',
    type: 'prospect',
    brandId: 3,
    fromEmail: 'editor@bside.aftertone.demo',
    replyTo: 'editor@bside.aftertone.demo',
    defaultFromName: 'B-Side',
    requiresFromName: true,
  },
};

export function getSendyConfig(slug) {
  return SENDY_LISTS[slug] || null;
}

export function requiresFromName(slug) {
  return Boolean(SENDY_LISTS[slug]?.requiresFromName);
}

export function needsEmail(slug) {
  return Boolean(SENDY_LISTS[slug]?.needsEmail);
}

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
  push('AM', 'setlist');
  push('AM', 'bside');
  return out;
}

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
