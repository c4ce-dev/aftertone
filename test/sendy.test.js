// test/sendy.test.js
//
// Lock the Sendy brand registry + poster payload logic. These verify the
// LiberSend-confirmed brand mapping and that no draft posts with missing
// required fields.

import assert from 'node:assert/strict';
import { createCampaign } from '../src/campaign/schema.js';
import {
  SENDY_LISTS,
  SENDY_ENDPOINT,
  getSendyConfig,
  requiresFromName,
  needsEmail,
  allowedSendyListsForCampaign,
  buildSendyDraftPayload,
} from '../src/hub/sendy.js';

let passed = 0, failed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; failures.push({ name, err }); console.log(`  ✗ ${name}\n      ${err.message}`); }
}
function describe(label, fn) { console.log(`\n${label}`); fn(); }

describe('sendy registry — verified brand ids', () => {
  const expected = {
    'omg-housefile': 18,
    'alf-housefile': 1,
    'liberty-guard-housefile': 4,
    'lg-omg-housefile': 4,
    'mfa-housefile': 21,
    'loomered-housefile': 9,
    'nclu-housefile': 16,
    'hostem-housefile': 20,
    'fw-housefile': 10,
    'independent-citizen': 2,
    'the-liberty-dispatch': 3,
  };
  for (const [slug, brandId] of Object.entries(expected)) {
    test(`${slug} → brand ${brandId}`, () => {
      assert.equal(getSendyConfig(slug)?.brandId, brandId);
    });
  }

  test('endpoint is the LiberSend proxy', () => {
    assert.match(SENDY_ENDPOINT, /libersend\.com\/proxy\.php/);
  });

  test('LG house file sends as Bob Barr, not James', () => {
    const cfg = getSendyConfig('liberty-guard-housefile');
    assert.equal(cfg.defaultFromName, 'Bob Barr');
    assert.equal(cfg.fromEmail, 'bobbarr@libertyguard.org');
  });

  test('MFA sender + email verified', () => {
    const cfg = getSendyConfig('mfa-housefile');
    assert.equal(cfg.defaultFromName, 'Kimberly Fletcher');
    assert.equal(cfg.fromEmail, 'moms@momsforamerica.net');
  });

  test('IC + TLD require an explicit from-name (per-creative sender)', () => {
    assert.equal(requiresFromName('independent-citizen'), true);
    assert.equal(requiresFromName('the-liberty-dispatch'), true);
    assert.equal(requiresFromName('omg-housefile'), false);
  });

  test('Hostem send address confirmed (project@hostem.org), no longer needsEmail', () => {
    const cfg = getSendyConfig('hostem-housefile');
    assert.equal(cfg.fromEmail, 'project@hostem.org');
    assert.equal(cfg.defaultFromName, 'Shane Cory');
    assert.equal(needsEmail('hostem-housefile'), false);
  });
});

describe('allowedSendyListsForCampaign — routing', () => {
  test('OMG campaign → HF(omg) + MB(ic,tld), no OHF', () => {
    const c = createCampaign({ slug: 't', sourceId: 'omg', sourceKind: 'client' });
    const rows = allowedSendyListsForCampaign(c);
    const slugs = rows.map((r) => r.slug);
    assert.deepEqual(slugs, ['omg-housefile', 'independent-citizen', 'the-liberty-dispatch']);
    assert.equal(rows[0].variantKey, 'HF');
  });

  test('LG-OMG campaign → HF(lg-omg) + OHF routes to OMG brand 18', () => {
    const c = createCampaign({ slug: 't', sourceId: 'lg_omg', sourceKind: 'client' });
    const rows = allowedSendyListsForCampaign(c);
    const ohf = rows.find((r) => r.variantKey === 'OHF');
    assert.ok(ohf, 'OHF row present');
    assert.equal(ohf.slug, 'omg-housefile');
    assert.equal(ohf.config.brandId, 18);
  });

  test('FW campaign → HF(fw-housefile) posts as Larry Klayman, brand 10', () => {
    const c = createCampaign({ slug: 't', sourceId: 'fw', sourceKind: 'client' });
    const rows = allowedSendyListsForCampaign(c);
    const hf = rows.find((r) => r.variantKey === 'HF');
    assert.ok(hf, 'HF row present');
    assert.equal(hf.slug, 'fw-housefile');
    assert.equal(hf.config.brandId, 10);
    assert.equal(hf.config.defaultFromName, 'Larry Klayman');
    assert.equal(hf.config.fromEmail, 'larry@freedomwatchusa.org');
  });
});

describe('buildSendyDraftPayload — required-field guards', () => {
  const good = { slug: 'omg-housefile', title: 'T', subject: 'S', html: '<b>hi</b>', fromName: "James O'Keefe" };

  test('builds a complete draft payload (draft-only: no list_ids, no send)', () => {
    const p = buildSendyDraftPayload(good);
    assert.equal(p.get('brand_id'), '18');
    assert.equal(p.get('subject'), 'S');
    assert.equal(p.get('from_name'), "James O'Keefe");
    assert.equal(p.get('from_email'), 'james@okeefemediagroup.com');
    assert.equal(p.get('list_ids'), null, 'no list assignment — draft only');
    assert.equal(p.get('send_campaign'), null, 'never triggers a send');
  });

  test('throws when subject empty', () => {
    assert.throws(() => buildSendyDraftPayload({ ...good, subject: '' }), /subject is required/);
  });

  test('throws when from-name empty (e.g. unverified prospect)', () => {
    assert.throws(
      () => buildSendyDraftPayload({ slug: 'independent-citizen', subject: 'S', html: '<b>x</b>', fromName: '' }),
      /from name is required/
    );
  });

  test('Hostem resolves its verified email from config, override still wins', () => {
    const dflt = buildSendyDraftPayload({ slug: 'hostem-housefile', subject: 'S', html: '<b>x</b>', fromName: 'Shane Cory' });
    assert.equal(dflt.get('from_email'), 'project@hostem.org');
    assert.equal(dflt.get('brand_id'), '20');
    const override = buildSendyDraftPayload({
      slug: 'hostem-housefile', subject: 'S', html: '<b>x</b>',
      fromName: 'Matt Strickland', fromEmail: 'matt@hostem.org', replyTo: 'matt@hostem.org',
    });
    assert.equal(override.get('from_email'), 'matt@hostem.org');
    assert.equal(override.get('from_name'), 'Matt Strickland');
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
