import { CLIENTS } from '../hub/clients.js';
import { LISTS } from '../hub/lists.js';

export function destinationIdForVariant(sourceId, variantKey) {
  if (variantKey === 'HF') return CLIENTS[sourceId]?.houseListId;
  if (variantKey === 'OHF') return CLIENTS[sourceId]?.crossHouseListId;
  return 'ic';
}

export function sendyListSlugForVariant(sourceId, variantKey) {
  const destinationId = destinationIdForVariant(sourceId, variantKey);
  return LISTS[destinationId]?.platforms?.sendy || null;
}

export function pickSubjectText(base) {
  const subjects = base?.subjects;
  const defaultSubjectId = base?.defaultSubjectId;
  if (!Array.isArray(subjects) || subjects.length === 0) return '';
  if (defaultSubjectId) {
    const match = subjects.find((s) => s.id === defaultSubjectId);
    if (match?.text) return match.text;
  }
  return subjects[0]?.text ?? '';
}

export function campaignSubject(campaign) {
  return pickSubjectText(campaign.base) || campaign.slug;
}

export function buildVendorEmail(campaign) {
  const codes = campaign.threeP.codesEnabled || [];
  const bodyLines = [
    `Campaign: ${campaign.slug}`,
    `Campaign ID: ${campaign.id}`,
    '',
    `Enabled 3P codes: ${codes.length ? codes.join(', ') : 'none'}`,
    '',
    'Please send according to approved campaign assets.',
  ];
  return {
    subject: `[3P Export] ${campaign.slug}`,
    body: bodyLines.join('\n'),
  };
}
