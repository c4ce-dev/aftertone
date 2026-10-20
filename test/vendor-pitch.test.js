import assert from 'node:assert/strict';
import { CLIENTS } from '../src/hub/clients.js';
import { buildSampleCampaignForClient } from '../src/campaign/seed-campaigns.js';
import {
  assembleCampaignPitch,
  buildVendorPitch,
  draftMediaPitch,
  extractPitchFieldsFromHtml,
  pitchContextFromCampaign,
} from '../src/tools/vendor-pitch.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}\n      ${err.message}`); }
}
function describe(label, fn) { console.log(`\n${label}`); fn(); }

describe('buildVendorPitch', () => {
  test('assembles greeting, blurb, and sign-off without metadata dump', () => {
    const text = buildVendorPitch({
      greeting: 'Hi there,',
      blurb: 'Mira has a new single.',
      sender: 'Mira Vale',
      subject: 'Midnight Static is out Friday',
      preview: 'Stream it, then get tickets.',
      signoff: 'Aftertone',
    });
    assert.match(text, /Hi there,/);
    assert.match(text, /Mira has a new single/);
    assert.match(text, /Thank you,\nAftertone/);
    assert.doesNotMatch(text, /Please see below/);
    assert.doesNotMatch(text, /Sender:/);
    assert.doesNotMatch(text, /Subject:/);
    assert.doesNotMatch(text, /Preview:/);
  });
});

describe('draftMediaPitch', () => {
  test('writes a local blog/playlist/radio pitch from structured fields', () => {
    const out = draftMediaPitch({
      artistName: 'Low Voltage',
      title: 'Grid Down',
      paragraphs: ['We shot Grid Down in one take because the second one always gets polite.'],
      audience: 'radio',
      primaryCta: 'watch',
    });
    assert.match(out.blurb, /Low Voltage/);
    assert.match(out.blurb, /radio programmers/);
    assert.match(out.blurb, /Grid Down/);
    assert.doesNotMatch(out.blurb, /fallback=/);
  });
});

describe('assembleCampaignPitch', () => {
  test('assembled pitch does not contain merge tags or shortName+slug salad', () => {
    const c = buildSampleCampaignForClient('nightschool');
    const { text, blurb, subject } = assembleCampaignPitch(c, CLIENTS.nightschool, {
      greeting: 'Hi there,',
      audience: 'blogs',
    });
    assert.doesNotMatch(text, /fallback=/);
    assert.doesNotMatch(text, /\[FirstName/);
    assert.doesNotMatch(text, /xlink-/);
    assert.doesNotMatch(text, /NS Night School/);
    assert.doesNotMatch(blurb, /NS Night School Late Period/);
    assert.match(text, /Night School/);
    assert.match(text, /Late Period/);
    assert.match(text, /Hi there,/);
    assert.match(text, /Thank you,\nAftertone/);
    assert.equal(subject, 'Late Period is in your headphones');
  });

  test('Night School pitch does not use Redline subjects', () => {
    const ns = buildSampleCampaignForClient('nightschool');
    const rl = buildSampleCampaignForClient('redline');
    const night = assembleCampaignPitch(ns, CLIENTS.nightschool, { audience: 'blogs' });
    const saints = pitchContextFromCampaign(rl, CLIENTS.redline);
    assert.doesNotMatch(night.text, /Garage Nights/);
    assert.doesNotMatch(night.text, /Detroit dates are live/);
    assert.doesNotMatch(night.text, /The Saints/);
    assert.doesNotMatch(night.blurb, /Redline/);
    assert.equal(night.subject, 'Late Period is in your headphones');
    assert.equal(saints.subject, 'Garage Nights: Detroit dates are live');
    assert.equal(saints.sender, 'The Saints');
  });

  test('each sample client gets a clean letter from its own fields', () => {
    for (const id of ['mira', 'redline', 'glass', 'nightschool', 'lowvolt']) {
      const c = buildSampleCampaignForClient(id);
      const { text, subject, sender } = assembleCampaignPitch(c, CLIENTS[id], { audience: 'blogs' });
      assert.doesNotMatch(text, /fallback=/);
      assert.doesNotMatch(text, /xlink-/);
      assert.match(text, new RegExp(CLIENTS[id].displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.ok(subject);
      assert.ok(sender);
      assert.doesNotMatch(text, new RegExp(`${CLIENTS[id].shortName}\\s+${CLIENTS[id].displayName}`));
    }
  });
});

describe('extractPitchFieldsFromHtml', () => {
  test('reads title as subject', () => {
    const f = extractPitchFieldsFromHtml('<html><head><title>Harbor Light</title></head><body><p>Hi</p></body></html>');
    assert.equal(f.subject, 'Harbor Light');
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
