import assert from 'node:assert/strict';
import { amountFromCtaText, syncXlinkAmountsFromText } from '../src/campaign/xlink-utils.js';
import { processCampaignBodyHtml } from '../src/campaign/body-pipeline.js';
import { createCampaign } from '../src/campaign/schema.js';
import { render } from '../src/campaign/render.js';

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

console.log('\nxlink-utils');

test('amountFromCtaText reads first dollar amount', () => {
  assert.equal(amountFromCtaText('▶ CHIP IN $50 RIGHT NOW'), 50);
  assert.equal(amountFromCtaText('DONATE TO THE FUND'), null);
});

test('syncXlinkAmountsFromText upgrades xlinkx when label has $100', () => {
  const html = '<a href="xlinkx"><strong>Give $100 today</strong></a>';
  assert.match(syncXlinkAmountsFromText(html), /href="xlink100x"/);
});

test('yellow button with $50 in label resolves to amount=50 on AM Setlist', () => {
  const c = createCampaign({ slug: 'amt-test', sourceId: 'lg', sourceKind: 'client' });
  c.base.bodyHtml =
    '<p>▶ CHIP IN $50 RIGHT NOW TO FUND THE NEXT MOTION IN THE NEXT CASE</p>';
  const html = render(c, 'AM', { destId: 'ic', includeFullDocument: false });
  assert.match(html, /utm_medium=ic/);
  assert.match(html, /amount=50/);
  assert.doesNotMatch(html, /amount=35[^0-9]/);
});

test('P.S. inline chip-in link is bold inside anchor', () => {
  const html = processCampaignBodyHtml(
    '<p>P.S. Because of you. Chip in to the OMG Defense Fund today and finish.</p>',
    { maxButtons: 0 },
  );
  assert.match(html, /<a href="xlinkx"><strong>Chip in to the OMG Defense Fund today<\/strong><\/a>/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
