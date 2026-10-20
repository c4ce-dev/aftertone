import assert from 'node:assert/strict';
import { createCampaign, applySourceClient } from '../src/campaign/schema.js';
import { CLIENTS } from '../src/hub/clients.js';
import { buildEmailButtonHtml, rethemeStampedButtons } from '../src/campaign/button-stamp.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}`);
    console.log(`    ${err.message}`);
  }
}

console.log('\napply-source');

test('RDS is Redline Saints in the roster', () => {
  assert.equal(CLIENTS.redline.shortName, 'RDS');
  assert.equal(CLIENTS.redline.displayName, 'Redline Saints');
});

test('applySourceClient swaps artist and clears signature override', () => {
  const c = createCampaign({ slug: 'garage-nights', sourceId: 'mira', sourceKind: 'client' });
  c.base.signatureOverride = { senderName: 'Mira Vale', signoffGreeting: 'See you out there' };
  applySourceClient(c, 'redline');
  assert.equal(c.sourceId, 'redline');
  assert.deepEqual(c.base.signatureOverride, {});
});

test('rethemeStampedButtons recasts CTA buttons to the new brand color', () => {
  const c = createCampaign({ slug: 'garage-nights', sourceId: 'mira', sourceKind: 'client' });
  c.base.bodyHtml = buildEmailButtonHtml('xlink-stream', 'LISTEN', CLIENTS.mira);
  assert.match(c.base.bodyHtml, /#6b4e9b/);
  applySourceClient(c, 'redline');
  c.base.bodyHtml = rethemeStampedButtons(c.base.bodyHtml, CLIENTS.redline);
  assert.equal(c.sourceId, 'redline');
  assert.match(c.base.bodyHtml, /#c0392b/);
  assert.doesNotMatch(c.base.bodyHtml, /#6b4e9b/);
});

test('rethemeStampedButtons leaves non-button anchors alone', () => {
  const html = '<p><a href="https://example.com" style="color:#6b4e9b;">bio</a></p>';
  const out = rethemeStampedButtons(html, CLIENTS.redline);
  assert.equal(out, html);
});

test('applySourceClient rejects unknown artists', () => {
  const c = createCampaign({ slug: 'x', sourceId: 'mira', sourceKind: 'client' });
  assert.throws(() => applySourceClient(c, 'not-an-artist'));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
