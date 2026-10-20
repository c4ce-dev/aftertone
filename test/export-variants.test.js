import assert from 'node:assert/strict';
import { createCampaign } from '../src/campaign/schema.js';
import {
  listCampaignExportTargets,
  buildCampaignExportFiles,
  buildDebugExportFiles,
  buildAmProspectExportFiles,
  buildAllThreePExportFiles,
  buildCampaignAiExportBundle,
  buildCampaignAiMetadataFiles,
  buildBatchAiMetadataExportFiles,
  exportManifestSummary,
} from '../src/campaign/export-variants.js';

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

console.log('\nexport-variants');

test('OMG campaign gets HF + AM-ic + AM-tld + 12 3P', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
  c.base.bodyHtml = '<p>Body</p>';
  c.base.subjects = [{ id: 's1', text: 'Subj', source: 'extracted' }];
  const targets = listCampaignExportTargets(c);
  assert.equal(targets.filter((t) => t.variantKey === 'HF').length, 1);
  assert.equal(targets.filter((t) => t.variantKey === 'OHF').length, 0);
  assert.equal(targets.filter((t) => t.variantKey === 'AM').length, 2);
  assert.equal(targets.filter((t) => t.variantKey === '3P').length, 12);
  assert.equal(targets.length, 15);
});

test('LG-OMG campaign includes OHF house file', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'lg_omg', sourceKind: 'client' });
  const targets = listCampaignExportTargets(c);
  assert.ok(targets.some((t) => t.suffix === 'ohf'));
  assert.equal(targets.length, 16);
});

test('buildCampaignExportFiles renders each suffix', () => {
  const c = createCampaign({ slug: 'fox', sourceId: 'omg', sourceKind: 'client' });
  c.base.bodyHtml = '<p>Test body</p>';
  c.base.subjects = [{ id: 's1', text: 'Hello', source: 'extracted' }];
  const files = buildCampaignExportFiles(c);
  assert.equal(files.length, 15);
  assert.ok(files.some((f) => f.name === 'omg-fox-hf.html' && f.content.includes('Test body')));
  assert.ok(files.some((f) => f.name === 'omg-fox-am-setlist.html'));
  assert.ok(files.some((f) => f.name === 'omg-fox-am-bside.html'));
  assert.ok(files.some((f) => f.name === 'omg-fox-3p-bmd.html'));
});

test('exportManifestSummary counts slices', () => {
  const c = createCampaign({ slug: 'x', sourceId: 'lg_omg', sourceKind: 'client' });
  const s = exportManifestSummary(c);
  assert.equal(s.house, 2);
  assert.equal(s.mb, 2);
  assert.equal(s.threeP, 12);
  assert.equal(s.total, 16);
});

test('buildAmProspectExportFiles returns IC and TLD only', () => {
  const c = createCampaign({ slug: 'fox', sourceId: 'omg', sourceKind: 'client' });
  c.base.bodyHtml = '<p>Test body</p>';
  c.base.greeting = 'Patriot';
  c.base.subjects = [{ id: 's1', text: 'Hello', source: 'extracted' }];
  const files = buildAmProspectExportFiles(c);
  assert.equal(files.length, 2);
  assert.ok(files.some((f) => f.name === 'omg-fox-am-setlist.html'));
  assert.ok(files.some((f) => f.name === 'omg-fox-am-bside.html'));
  assert.ok(files.every((f) => f.content.includes('[FirstName')));
});

test('buildAllThreePExportFiles returns 12 codes with flattened names', () => {
  const c = createCampaign({ slug: 'fox', sourceId: 'omg', sourceKind: 'client' });
  c.base.bodyHtml = '<p>Test body</p>';
  c.base.greeting = 'Patriot';
  c.base.subjects = [{ id: 's1', text: 'Hello', source: 'extracted' }];
  const files = buildAllThreePExportFiles(c);
  assert.equal(files.length, 12);
  const bm = files.find((f) => f.name === 'omg-fox-3p-bm.html');
  assert.ok(bm);
  assert.match(bm.content, /Dear Patriot,/);
  assert.ok(!bm.content.includes('[FirstName'));
});

test('buildCampaignAiMetadataFiles has brief + json only', () => {
  const c = createCampaign({ slug: 'fox', sourceId: 'omg', sourceKind: 'client', type: 'video' });
  c.base.bodyHtml = '<p>Hidden camera <strong>footage</strong>.</p>';
  c.base.previewText = 'Watch now';
  c.base.subjects = [{ id: 's1', text: 'ON TAPE: Stein confronts', source: 'extracted' }];
  c.base.defaultSubjectId = 's1';
  const files = buildCampaignAiMetadataFiles(c);
  assert.equal(files.length, 2);
  assert.ok(!files.some((f) => f.name.endsWith('.html')));
  const brief = files.find((f) => f.name.endsWith('-ai-brief.md'));
  assert.match(brief.content, /Preview text: Watch now/);
  assert.match(brief.content, /Hidden camera footage/);
  assert.doesNotMatch(brief.content, /## HTML files in this zip/);
});

test('buildBatchAiMetadataExportFiles adds index for multiple campaigns', () => {
  const a = createCampaign({ slug: 'a', sourceId: 'lg', sourceKind: 'client' });
  const b = createCampaign({ slug: 'b', sourceId: 'omg', sourceKind: 'client' });
  const files = buildBatchAiMetadataExportFiles([a, b]);
  assert.equal(files.length, 5); // index + 2×2
  assert.ok(files.some((f) => f.name === 'ai-bundle-index.md'));
});

test('buildCampaignAiExportBundle includes all HTML plus ai-brief', () => {
  const c = createCampaign({ slug: 'fox', sourceId: 'omg', sourceKind: 'client', type: 'video' });
  c.base.bodyHtml = '<p>Hidden camera <strong>footage</strong>.</p>';
  c.base.previewText = 'Watch now';
  c.base.subjects = [{ id: 's1', text: 'ON TAPE: Stein confronts', source: 'extracted' }];
  c.base.defaultSubjectId = 's1';
  const files = buildCampaignAiExportBundle(c);
  assert.equal(files.length, 17); // 15 html + brief + json
  const brief = files.find((f) => f.name.endsWith('-ai-brief.md'));
  assert.ok(brief);
  assert.match(brief.content, /graphic captions/i);
  assert.match(brief.content, /Hidden camera footage/);
  assert.match(brief.content, /ON TAPE: Stein confronts/);
  assert.ok(files.some((f) => f.name.endsWith('-campaign.json')));
});

test('buildDebugExportFiles emits one of each variant plus debug.json', () => {
  const c = createCampaign({ slug: 'fox', sourceId: 'omg', sourceKind: 'client' });
  c.base.bodyHtml = '<p>Test body</p>';
  c.base.subjects = [{ id: 's1', text: 'Hello', source: 'extracted' }];
  const files = buildDebugExportFiles(c);
  assert.equal(files.length, 5); // hf, am-setlist, am-bside, 1×3p, debug.json
  assert.ok(files.some((f) => f.name === 'omg-fox-hf.html'));
  assert.ok(files.some((f) => f.name === 'omg-fox-am-setlist.html'));
  assert.ok(files.some((f) => f.name === 'omg-fox-am-bside.html'));
  assert.ok(files.some((f) => f.name.endsWith('-debug.json')));
  assert.ok(!files.some((f) => f.name.includes('3p-bmd'))); // not full 11×3P
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
