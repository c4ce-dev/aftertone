// Partner desks — music-news lists and guest-artist sources that rent
// Aftertone prospect inventory (Setlist / B-Side). Not Aftertone-owned.

export const BROKERS = {
  pitchfork_desk: {
    id: 'pitchfork_desk',
    displayName: 'Pitch Desk',
    shortCode: 'PITCH',
    brandColor: '#c45c26',
    intakeSchemaKey: 'partner_html_v1',
    qaHooks: ['validate_cta_url'],
    notes: 'Music-news partner. Sends HTML + subject + primary CTA.',
  },
  tape_room: {
    id: 'tape_room',
    displayName: 'Tape Room',
    shortCode: 'TAPE',
    brandColor: '#3d5a80',
    intakeSchemaKey: 'partner_html_v1',
    qaHooks: ['validate_cta_url'],
    notes: 'Playlist / booking list partner.',
  },
};

export function getBroker(id) {
  return BROKERS[id];
}

export function allBrokerIds() {
  return Object.keys(BROKERS);
}

export function brokerIntakeSchemaKey(id) {
  return BROKERS[id]?.intakeSchemaKey;
}

export const BROKER_EXTRACTION_HINTS = {
  partner_html_v1: `
This is a partner (3P) music-industry brief. Expect:
- A subject line
- Body copy with industry CTAs (Listen, Get tickets, Shop, Pre-save, Watch)
- Links should be typed placeholders (xlink-stream, xlink-tickets, …) or real https URLs
- No donation amounts, no PAC language
- No footer (Aftertone adds Setlist/B-Side chrome)
`,
};
