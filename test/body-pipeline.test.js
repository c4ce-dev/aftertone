import assert from 'node:assert/strict';
import {
  processCampaignBodyHtml,
  repairDonateAnchors,
  autoBoldDonateLinks,
} from '../src/campaign/body-pipeline.js';
import { sanitizeBodyLinks } from '../src/campaign/sanitize.js';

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

console.log('\nbody-pipeline');

test('repairDonateAnchors adds xlinkx to href-less CTA', () => {
  const html = '<p><a><strong>MATCH YOUR GIFT BEFORE MIDNIGHT</strong></a></p>';
  const fixed = repairDonateAnchors(html);
  assert.match(fixed, /href="xlinkx"/);
});

test('sanitize converts YouTube CTA to xlinkx instead of stripping', () => {
  const { html, report } = sanitizeBodyLinks(
    '<p><a href="https://youtu.be/abc123">▶ WATCH NOW</a></p>',
  );
  assert.match(html, /href="xlinkx"/);
  assert.match(html, /WATCH NOW/);
  assert.equal(report.donationLinksConverted, 1);
  assert.equal(report.youtubeLinksStripped, 0);
});

test('sanitize converts external CTA URL to xlinkx', () => {
  const { html, report } = sanitizeBodyLinks(
    '<p><a href="https://www.okeefemediagroup.com/some-landing-page">▶ MATCH YOUR GIFT</a></p>',
  );
  assert.match(html, /href="xlinkx"/);
  assert.equal(report.donationLinksConverted, 1);
  assert.equal(report.otherLinksStripped, 0);
});

test('processCampaignBodyHtml stamps one ▶ and bolds dollar link', () => {
  const html = '<p>Give <a href="xlink35x">$35</a> today.</p><p><a href="xlinkx"><strong>▶ DONATE NOW</strong></a></p>';
  const out = processCampaignBodyHtml(html, { maxButtons: 1 });
  assert.match(out, /#f7cb00/);
  assert.match(out, /DONATE NOW/);
  assert.match(out, /<a[^>]*href="xlink35x"[^>]*><strong>\$35<\/strong><\/a>/);
});

test('autoBoldDonateLinks skips yellow button blocks', () => {
  const btn = '<div style="text-align:center"><a href="xlinkx" style="background-color:#f7cb00">GIVE</a></div>';
  const out = autoBoldDonateLinks(btn);
  assert.doesNotMatch(out, /<strong><a[^>]*#f7cb00/);
  assert.match(out, /href="xlinkx"/);
});

test('full pipeline keeps P.S. inline ▶ as link not button', () => {
  const html = '<p>P.S. Help us keep going. <a href="xlinkx">▶ MATCH MY GIFT</a></p>';
  const out = processCampaignBodyHtml(html);
  assert.doesNotMatch(out, /#f7cb00/);
  assert.match(out, /MATCH MY GIFT/);
});

test('full pipeline converts linkless ▶ to inline then one button when budget allows', () => {
  const html = '<p><strong>▶ CLOSE THE GAP — MATCH ENDS MIDNIGHT</strong></p>';
  const out = processCampaignBodyHtml(html, { maxButtons: 1 });
  assert.match(out, /#f7cb00/);
});

test('full pipeline handles anedot CTA with ▶ prefix outside bold link', () => {
  const html = '<p>▶ <strong><a href="https://secure.anedot.com/omg/foo">MATCH YOUR GIFT BEFORE MIDNIGHT</a></strong></p>';
  const out = processCampaignBodyHtml(html, { maxButtons: 1 });
  assert.match(out, /#f7cb00/);
  assert.match(out, /MATCH YOUR GIFT BEFORE MIDNIGHT/);
  assert.doesNotMatch(out, /secure\.anedot\.com/);
});

test('June E5 style: three ▶ CTAs become one button and two inline links', () => {
  const html = [
    '<p><a href="https://secure.anedot.com/okeefe-media-group/match"><strong>▶ CLOSE THE GAP — MATCH ENDS MIDNIGHT SUNDAY</strong></a></p>',
    '<p><a href="https://secure.anedot.com/okeefe-media-group/match"><strong>▶ MATCH YOUR GIFT BEFORE MIDNIGHT</strong></a></p>',
    '<p><a href="https://secure.anedot.com/okeefe-media-group/match"><strong>▶ DOUBLE MY GIFT — MATCH ENDS SUNDAY MIDNIGHT</strong></a></p>',
  ].join('\n');
  const out = processCampaignBodyHtml(html, { maxButtons: 2 });
  assert.equal((out.match(/#f7cb00/g) || []).length, 2);
  assert.match(out, /CLOSE THE GAP/);
  assert.match(out, /MATCH YOUR GIFT/);
  assert.match(out, /DOUBLE MY GIFT/);
});

test('link registry wraps bold-only ▶ paragraph as inline link before stamp', () => {
  const html = '<p><strong>▶ MATCH YOUR GIFT BEFORE MIDNIGHT</strong></p>';
  const links = [{ text: '▶ MATCH YOUR GIFT BEFORE MIDNIGHT', url: 'https://x.com', type: 'donation' }];
  const out = processCampaignBodyHtml(html, { linkRegistry: links, stampButtons: false });
  assert.doesNotMatch(out, /#f7cb00/);
  assert.match(out, /href="xlinkx"/);
  assert.match(out, /MATCH YOUR GIFT BEFORE MIDNIGHT/);
});

test('full pipeline keeps P.S. story as prose not button', () => {
  const html = '<p><strong>P.S.</strong> There is a man sitting at a desk who has no idea about the wire. Help us pay for the release.</p><p><a href="xlinkx"><strong>▶ MATCH MY GIFT</strong></a></p>';
  const out = processCampaignBodyHtml(html);
  const psPara = out.match(/<p><strong>P\.S\.<\/strong>[\s\S]*?<\/p>/)[0];
  assert.doesNotMatch(psPara, /#f7cb00/);
  assert.match(out, /#f7cb00/);
  assert.match(out, /MATCH MY GIFT/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
