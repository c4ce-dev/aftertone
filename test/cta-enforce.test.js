import assert from 'node:assert/strict';
import {
  normalizeExtractedLinks,
  enforceLinkRegistry,
  injectMissingRegistryLinks,
  validateCampaignHtml,
} from '../src/campaign/cta-enforce.js';
import { processCampaignBodyHtml } from '../src/campaign/body-pipeline.js';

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

console.log('\ncta-enforce');

test('normalizeExtractedLinks assigns ids and types', () => {
  const links = normalizeExtractedLinks([
    { text: 'Donate', url: 'https://x.com', amount: 35 },
    { text: '', url: 'https://y.com' },
  ]);
  assert.equal(links.length, 1);
  assert.equal(links[0].id, 'l1');
  assert.equal(links[0].amount, 35);
  assert.equal(links[0].type, 'donation');
});

test('enforceLinkRegistry wraps registry-matched ▶ as inline link', () => {
  const html = '<p><strong>▶ WATCH THE VIDEO</strong></p><p>More copy.</p>';
  const links = [{ text: '▶ WATCH THE VIDEO', type: 'watch' }];
  const out = enforceLinkRegistry(html, links);
  assert.doesNotMatch(out, /#f7cb00/);
  assert.match(out, /href="xlinkx"/);
  assert.match(out, /WATCH THE VIDEO/);
});

test('validateCampaignHtml flags bare xlink without bold', () => {
  const { ok, issues } = validateCampaignHtml({
    bodyHtml: '<p><a href="xlinkx">▶ DONATE NOW</a></p>',
  });
  assert.equal(ok, false);
  assert.ok(issues.some((i) => i.code === 'unstamped-xlinks'));
});

test('injectMissingRegistryLinks only appends tier donate rows', () => {
  const html = '<p>Body</p>';
  const links = [
    { text: '▶ MATCH MY GIFT', type: 'donation' },
    { text: '►  DONATE $35  ◄', amount: 35, type: 'donation' },
  ];
  const out = injectMissingRegistryLinks(html, links);
  assert.equal((out.match(/#f7cb00/g) || []).length, 1);
  assert.match(out, /DONATE \$35/);
  assert.doesNotMatch(out, /MATCH MY GIFT/);
});

test('validateCampaignHtml passes clean processed body', () => {
  const body = processCampaignBodyHtml('<p><a href="xlinkx"><strong>▶ DONATE NOW</strong></a></p>', { maxButtons: 1 });
  const { ok } = validateCampaignHtml({ bodyHtml: body });
  assert.equal(ok, true);
});

test('validateCampaignHtml flags linkless CTA paragraph', () => {
  const { ok, issues } = validateCampaignHtml({
    bodyHtml: '<p><strong>CLICK HERE TO DONATE</strong></p>',
  });
  assert.equal(ok, false);
  assert.ok(issues.some((i) => i.code === 'linkless-cta'));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
