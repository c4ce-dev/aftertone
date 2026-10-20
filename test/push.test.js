// test/push.test.js
//
// Validate push() routing in dry-run mode. We're not testing live Sendy or
// Mautic delivery (those adapters are stubbed and throw — by design, until
// credentials are wired in). What we ARE testing:
//
//   - push() refuses unapproved variants
//   - push() resolves the destination list from variantKey by default
//   - push() honors opts.destId override
//   - push() picks a platform from the list's platforms map
//   - push() routes LG-OMG OHF to omg_hf
//   - push() rejects bad inputs with informative errors

import assert from 'node:assert/strict';
import {
  createCampaign,
  approveVariant,
  ensureVariant,
} from '../src/campaign/schema.js';
import { push } from '../src/campaign/push.js';

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve(fn())
    .then(() => {
      passed++;
      console.log(`  ✓ ${name}`);
    })
    .catch((err) => {
      failed++;
      failures.push({ name, err });
      console.log(`  ✗ ${name}`);
      console.log(`      ${err.message}`);
    });
}

function describe(label, fn) {
  console.log(`\n${label}`);
  return fn();
}

function makeCampaign(sourceId = 'omg', sourceKind = 'client') {
  const c = createCampaign({
    slug: 'cash-for-sigs',
    sourceId,
    sourceKind,
    type: 'video',
  });
  c.base.subjects = [{ id: 's1', text: 'Test subject', source: 'extracted' }];
  c.base.defaultSubjectId = 's1';
  c.base.bodyHtml = '<p>Hello.</p>';
  return c;
}

// ──────────────────────────────────────────────────────────────────────────
// Tests (async because push is async)
// ──────────────────────────────────────────────────────────────────────────

await describe('push() — gating', async () => {
  await test('refuses unapproved variant', async () => {
    const c = makeCampaign();
    ensureVariant(c, 'HF'); // not approved
    await assert.rejects(() => push(c, 'HF'), /not approved/);
  });

  await test('refuses missing variant', async () => {
    const c = makeCampaign();
    await assert.rejects(() => push(c, 'HF'), /not initialized/);
  });

  await test('refuses missing campaign or variantKey', async () => {
    await assert.rejects(() => push(null, 'HF'), /campaign required/);
    const c = makeCampaign();
    approveVariant(c, 'HF');
    await assert.rejects(() => push(c, ''), /variantKey required/);
  });
});

await describe('push() — destination derivation', async () => {
  await test('HF defaults to client.houseListId', async () => {
    const c = makeCampaign('omg');
    approveVariant(c, 'HF');
    const r = await push(c, 'HF');
    assert.equal(r.destId, 'omg_hf');
    assert.equal(r.ok, true);
    assert.equal(r.dryRun, true);
  });

  await test('AM defaults to ic', async () => {
    const c = makeCampaign('alf');
    approveVariant(c, 'AM');
    const r = await push(c, 'AM');
    assert.equal(r.destId, 'ic');
  });

  await test('opts.destId overrides default', async () => {
    const c = makeCampaign('alf');
    approveVariant(c, 'AM');
    const r = await push(c, 'AM', { destId: 'tld' });
    assert.equal(r.destId, 'tld');
  });

  await test('LG-OMG OHF routes to omg_hf', async () => {
    const c = makeCampaign('lg_omg');
    approveVariant(c, 'OHF');
    const r = await push(c, 'OHF');
    assert.equal(r.destId, 'omg_hf');
  });

  await test('non-LG-OMG OHF cannot derive a dest (no crossHouseListId)', async () => {
    const c = makeCampaign('omg');
    approveVariant(c, 'OHF');
    await assert.rejects(() => push(c, 'OHF'), /could not derive destination/);
  });
});

await describe('push() — platform routing', async () => {
  await test('picks first platform from list.platforms when not specified', async () => {
    const c = makeCampaign('omg');
    approveVariant(c, 'HF');
    const r = await push(c, 'HF'); // omg_hf has sendy + mautic; first wins
    assert.equal(r.platform, 'sendy');
    assert.equal(r.listSlug, 'omg-housefile');
  });

  await test('honors explicit platform choice', async () => {
    const c = makeCampaign('omg');
    approveVariant(c, 'HF');
    const r = await push(c, 'HF', { platform: 'mautic' });
    assert.equal(r.platform, 'mautic');
    assert.equal(r.listSlug, 'omg-housefile');
  });

  await test('rejects platform a list does not support', async () => {
    const c = makeCampaign('alf'); // alf_hf has only sendy
    approveVariant(c, 'HF');
    await assert.rejects(
      () => push(c, 'HF', { platform: 'mautic' }),
      /no slug for platform/,
    );
  });
});

await describe('push() — payload sanity', async () => {
  await test('uses default subject when defaultSubjectId is set', async () => {
    const c = makeCampaign('omg');
    c.base.subjects = [
      { id: 's1', text: 'First option', source: 'extracted' },
      { id: 's2', text: 'Second option', source: 'extracted' },
    ];
    c.base.defaultSubjectId = 's2';
    approveVariant(c, 'HF');
    const r = await push(c, 'HF');
    assert.equal(r.subject, 'Second option');
  });

  await test('falls back to first subject if defaultSubjectId is missing', async () => {
    const c = makeCampaign('omg');
    c.base.subjects = [{ id: 's1', text: 'Only one', source: 'extracted' }];
    c.base.defaultSubjectId = null;
    approveVariant(c, 'HF');
    const r = await push(c, 'HF');
    assert.equal(r.subject, 'Only one');
  });

  await test('refuses to send when subject list is empty', async () => {
    const c = makeCampaign('omg');
    c.base.subjects = [];
    approveVariant(c, 'HF');
    await assert.rejects(() => push(c, 'HF'), /no usable subject/);
  });

  await test('htmlLength reflects actual rendered html size', async () => {
    const c = makeCampaign('omg');
    approveVariant(c, 'HF');
    const r = await push(c, 'HF');
    assert.ok(r.htmlLength > 200, 'rendered email should be a real document');
  });
});

await describe('push() — non-dry-run is hard-blocked while stubs throw', async () => {
  await test('actual sendy push throws (stub)', async () => {
    const c = makeCampaign('omg');
    approveVariant(c, 'HF');
    await assert.rejects(
      () => push(c, 'HF', { dryRun: false, platform: 'sendy' }),
      /pushSendy: not yet implemented/,
    );
  });

  await test('actual mautic push throws (stub)', async () => {
    const c = makeCampaign('omg');
    approveVariant(c, 'HF');
    await assert.rejects(
      () => push(c, 'HF', { dryRun: false, platform: 'mautic' }),
      /pushMautic: not yet implemented/,
    );
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Summary
// ──────────────────────────────────────────────────────────────────────────

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('\nFailures:');
  for (const { name, err } of failures) {
    console.log(`  - ${name}`);
    console.log(`    ${err.stack ?? err.message}`);
  }
  process.exit(1);
}
