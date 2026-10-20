import assert from 'node:assert/strict';

import {
  DEFAULT_IMPORT_CONCURRENCY,
  buildCampaignFromExtraction,
  inferSourceIdFromPath,
  mapWithConcurrency,
  slugFromFilename,
} from '../src/campaign/batch-import.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    const out = fn();
    if (out instanceof Promise) throw new Error('use testAsync for async tests');
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}`);
    console.log(`    ${err.message}`);
  }
}

const asyncTests = [];
function testAsync(name, fn) {
  asyncTests.push([name, fn]);
}

console.log('\nbatch-import');

// ── slugFromFilename ──────────────────────────────────────────────────────
test('slug from a .docx filename', () => {
  assert.equal(slugFromFilename('June_E3_They Sue They Lose.docx'), 'june-e3-they-sue-they-lose');
});

test('slug strips leading/trailing separators and punctuation', () => {
  assert.equal(slugFromFilename('  --The Big Murkowski!!.docx'), 'the-big-murkowski');
});

// ── inferSourceIdFromPath ─────────────────────────────────────────────────
test('infers omg from an "OMG House" folder', () => {
  assert.equal(inferSourceIdFromPath('word-docs/OMG House/x.docx', 'lg'), 'omg');
});

test('infers lg from an "LG" folder', () => {
  assert.equal(inferSourceIdFromPath('word-docs/LG/x.docx', 'omg'), 'lg');
});

test('LG-OMG wins over the bare LG and OMG matches', () => {
  assert.equal(inferSourceIdFromPath('Weekly Drop/LG-OMG/x.docx', 'omg'), 'lg_omg');
  assert.equal(inferSourceIdFromPath('Weekly Drop/lg omg/x.docx', 'omg'), 'lg_omg');
});

test('a deeper LG-OMG folder still beats a shallower OMG folder', () => {
  assert.equal(inferSourceIdFromPath('OMG/LG-OMG/x.docx', 'alf'), 'lg_omg');
});

test('an exact client id folder is honored', () => {
  assert.equal(inferSourceIdFromPath('drop/fw/x.docx', 'omg'), 'fw');
});

test('falls back to the caller pick when no folder matches', () => {
  assert.equal(inferSourceIdFromPath('big-murkowski.docx', 'nclu'), 'nclu');
  assert.equal(inferSourceIdFromPath('', 'alf'), 'alf');
});

test('the filename itself never votes on the client', () => {
  // "omg-big-murkowski.docx" sits in a plain folder — the doc name must not
  // flip the client, or a filename typo silently re-routes a campaign.
  assert.equal(inferSourceIdFromPath('drop/omg-big-murkowski.docx', 'lg'), 'lg');
});

// ── mapWithConcurrency ────────────────────────────────────────────────────
testAsync('runs every item and preserves input order', async () => {
  const out = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (n) => n * 2);
  assert.deepEqual(out.map((r) => r.value), [2, 4, 6, 8, 10]);
  assert.ok(out.every((r) => r.ok));
});

testAsync('never exceeds the concurrency limit', async () => {
  let inFlight = 0;
  let peak = 0;
  await mapWithConcurrency(Array.from({ length: 12 }, (_, i) => i), 4, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
  });
  assert.ok(peak <= 4, `peak concurrency ${peak} exceeded 4`);
  assert.ok(peak > 1, 'should actually run in parallel');
});

testAsync('one failure does not sink the rest of the batch', async () => {
  const out = await mapWithConcurrency([1, 2, 3], 3, async (n) => {
    if (n === 2) throw new Error('corrupt docx');
    return n;
  });
  assert.equal(out[0].ok, true);
  assert.equal(out[1].ok, false);
  assert.equal(out[1].error.message, 'corrupt docx');
  assert.equal(out[2].ok, true);
  assert.equal(out[2].value, 3);
});

testAsync('empty input is a no-op', async () => {
  assert.deepEqual(await mapWithConcurrency([], 4, async () => 1), []);
});

testAsync('a limit larger than the list does not hang', async () => {
  const out = await mapWithConcurrency([1, 2], 99, async (n) => n);
  assert.deepEqual(out.map((r) => r.value), [1, 2]);
});

// ── buildCampaignFromExtraction ───────────────────────────────────────────
const EXTRACTION = {
  subjects: ['First subject', 'Second subject'],
  greeting: 'Patriot',
  previewText: 'Preview line',
  bodyHtml: '<p>Body copy with a <a href="xlinkx">donate link</a>.</p>',
  psHtml: '<p>P.S. line</p>',
  links: [{ text: 'donate link', url: 'xlinkx', type: 'donation' }],
  lpHeadline: 'Headline',
  lpSubhead: '',
  youtubeUrl: '',
};

test('builds a campaign with HF + AM variants and the extraction applied', () => {
  const { campaign } = buildCampaignFromExtraction({
    slug: 'big-murkowski',
    sourceId: 'omg',
    extraction: EXTRACTION,
    sourceDocName: 'Big Murkowski.docx',
  });
  assert.equal(campaign.slug, 'big-murkowski');
  assert.equal(campaign.sourceId, 'omg');
  assert.deepEqual(campaign.lpConfig.listCodes, ['HF', 'AM']);
  assert.ok(campaign.variants.HF, 'HF variant');
  assert.ok(campaign.variants.AM, 'AM variant');
  assert.equal(campaign.variants.OHF, undefined, 'no OHF for a plain OMG campaign');
  assert.equal(campaign.base.subjects.length, 2);
  assert.equal(campaign.meta.sourceDocName, 'Big Murkowski.docx');
  assert.equal(campaign.phaseState.steps.extract.done, true);
  assert.equal(campaign.phaseState.steps.extract.source, 'batch-import');
});

test('lg_omg gets the OHF cross-house variant', () => {
  const { campaign } = buildCampaignFromExtraction({
    slug: 'cross-promote',
    sourceId: 'lg_omg',
    extraction: EXTRACTION,
  });
  assert.deepEqual(campaign.lpConfig.listCodes, ['HF', 'OHF', 'AM']);
  assert.ok(campaign.variants.OHF, 'OHF variant is created for lg_omg');
});

test('takenIds produces collision-free ids across one batch', () => {
  const taken = new Set();
  const a = buildCampaignFromExtraction({ slug: 'same-slug', sourceId: 'omg', extraction: EXTRACTION, takenIds: taken });
  const b = buildCampaignFromExtraction({ slug: 'same-slug', sourceId: 'omg', extraction: EXTRACTION, takenIds: taken });
  const c = buildCampaignFromExtraction({ slug: 'same-slug', sourceId: 'omg', extraction: EXTRACTION, takenIds: taken });
  const ids = [a.campaign.id, b.campaign.id, c.campaign.id];
  assert.equal(new Set(ids).size, 3, `expected 3 unique ids, got ${ids.join(', ')}`);
  assert.equal(taken.size, 3, 'takenIds is updated as it goes');
});

test('the per-client default donation amount survives import', () => {
  // FW asks for $25; everyone else $35. Import must not flatten that.
  const { campaign } = buildCampaignFromExtraction({ slug: 'fw-drop', sourceId: 'fw', extraction: EXTRACTION });
  assert.equal(campaign.base.defaultDonationAmount, 25);
});

test('a sane default concurrency is exported', () => {
  assert.ok(DEFAULT_IMPORT_CONCURRENCY >= 2 && DEFAULT_IMPORT_CONCURRENCY <= 8);
});

// ── run async tests, then report ──────────────────────────────────────────
(async () => {
  for (const [name, fn] of asyncTests) {
    try {
      await fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed++;
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
