// src/hub/brokers.js
//
// Broker registry — vendors whose creative we run on our prospect lists (3P).
// Each broker has a different intake schema and its own per-broker QA checks.
//
// Adding a new broker = add an entry here + register its intake schema.
// extract-claude.js routes to broker-specific extraction prompts based on
// `intakeSchemaKey` so the LLM knows what fields to pull from the brief.

export const BROKERS = {
  donor_bureau: {
    id: 'donor_bureau',
    displayName: 'Donor Bureau',
    shortCode: 'DB',
    brandColor: '#c47918',
    intakeSchemaKey: 'donor_bureau_v1',
    qaHooks: ['validate_db_link_format', 'check_xpx_placeholders'],
    notes:
      'Standard DB intake schema. Vendor sends docx with: subject, body, donate URL with xpx placeholders, no footer (vendor adds).',
  },

  olympic: {
    id: 'olympic',
    displayName: 'Olympic',
    shortCode: 'OL',
    brandColor: '#6b4cb0',
    intakeSchemaKey: 'olympic_v1',
    qaHooks: ['validate_olympic_tracking', 'check_xpx_placeholders'],
    notes:
      'Olympic intake. Slightly different field layout from DB — uses tracking pixel placeholders.',
  },
};

/** Get broker by id, or undefined */
export function getBroker(id) {
  return BROKERS[id];
}

/** All broker ids (for "Load rental" picker) */
export function allBrokerIds() {
  return Object.keys(BROKERS);
}

/** Get the intake schema key for an extractor to route on */
export function brokerIntakeSchemaKey(id) {
  return BROKERS[id]?.intakeSchemaKey;
}

/**
 * Per-broker extraction prompt fragments. Used by extract-claude.js to
 * tailor the system prompt when source is a broker, not a client.
 *
 * Each fragment describes the broker's expected doc shape so Claude
 * knows what fields to pull and which placeholder conventions to expect.
 */
export const BROKER_EXTRACTION_HINTS = {
  donor_bureau_v1: `
This is a Donor Bureau (DB) brokered email brief. The doc should contain:
- A subject line block (sometimes labeled "Subject:")
- Body text with donate links containing xpx placeholders (e.g. "donate now/x35x")
- The xpx tokens (x35x, x50x, x100x) are donation amount placeholders that
  the system substitutes per-list at push time
- No footer or unsubscribe (vendor adds their own)
- Sender name is usually inline with the signature block`,

  olympic_v1: `
This is an Olympic brokered email brief. The doc should contain:
- A subject line block
- Body text with donate links and Olympic-specific tracking pixels
- Olympic uses xpx placeholders for amounts and additional tokens for tracking
- No footer (vendor adds theirs)
- May include an "Olympic ID" field at the top that should be captured as metadata`,
};
