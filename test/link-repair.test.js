import assert from 'node:assert/strict';
import fs from 'fs';
import { processCampaignBodyHtml } from '../src/campaign/body-pipeline.js';
import {
  repairPlaceholderHrefs,
  wrapLinklessCtaLines,
  linkifyInlineCtaPhrases,
  inferLinksFromHtml,
  ensureCampaignLinks,
} from '../src/campaign/link-repair.js';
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

console.log('\nlink-repair');

test('repairPlaceholderHrefs converts href="#" CTAs to xlink', () => {
  const html = '<p><a href="#">▶ DOUBLE YOUR GIFT — MATCH ENDS JUNE 15</a></p>';
  const out = repairPlaceholderHrefs(html);
  assert.match(out, /href="xlinkx"/);
  assert.doesNotMatch(out, /href="#"/);
});

test('wrapLinklessCtaLines wraps bare ▶ chip-in paragraph', () => {
  const html = '<p>► WATCH THE VIDEO AND CHIP IN $35 TO THE OMG DEFENSE FUND</p>';
  const out = wrapLinklessCtaLines(html);
  assert.match(out, /<a href="xlink35x"/);
  assert.match(out, /WATCH THE VIDEO/);
});

test('linkifyInlineCtaPhrases links chip-in inside P.S. prose', () => {
  const html = '<p>P.S. Because of you. Chip in to the OMG Defense Fund today and finish the next three.</p>';
  const out = linkifyInlineCtaPhrases(html);
  assert.match(out, /<a href="xlinkx"/);
  assert.match(out, /Chip in to the OMG Defense Fund today/);
});

test('full pipeline on June E1-style href="#" anchors', () => {
  const html = '<p><a href="#">▶ DOUBLE YOUR GIFT — MATCH ENDS JUNE 15</a></p><p><a href="#">CHIP IN — EVERY DOLLAR DOUBLED →</a></p>';
  const out = processCampaignBodyHtml(html);
  assert.match(out, /#f7cb00/);
  assert.doesNotMatch(out, /href="#"/);
});

test('inferLinksFromHtml rebuilds registry from processed body', () => {
  const html = processCampaignBodyHtml('<p>► CHIP IN $50 NOW</p>');
  const links = inferLinksFromHtml(html);
  assert.ok(links.length >= 1);
});

test('ensureCampaignLinks fills empty registry on campaign', () => {
  const c = createCampaign({ slug: 't', sourceId: 'omg', sourceKind: 'client' });
  c.base.bodyHtml = '<p>► WATCH AND CHIP IN $35</p>';
  c.base.links = [];
  ensureCampaignLinks(c);
  assert.ok(c.base.links.length >= 1);
});

test('LG e3 fresh extract has 2 body + 1 ps button not 6', async () => {
  const fs = await import('fs');
  const { extractFromDocx } = await import('../api/extract-claude.js');
  const { applyExtractionToCampaign } = await import('../src/campaign/extract-apply.js');
  const { createCampaign } = await import('../src/campaign/schema.js');
  const buf = fs.readFileSync('word-docs/LG/June_E3_They_Sue_They_Lose.docx');
  const out = await extractFromDocx({ docxBuffer: buf, target: 'all' });
  const c = createCampaign({ slug: 'lg-june-e3', sourceId: 'lg', sourceKind: 'client' });
  applyExtractionToCampaign(c, out);
  const count = (s) => (s.match(/#f7cb00/g) || []).length;
  assert.equal(count(c.base.bodyHtml), 2, `body buttons: ${count(c.base.bodyHtml)}`);
  assert.equal(count(c.base.psHtml), 1, `ps buttons: ${count(c.base.psHtml)}`);
  assert.ok((c.base.bodyHtml.match(/<strong>/gi) || []).length >= 1);
}, { skip: !process.env.ANTHROPIC_API_KEY });

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
