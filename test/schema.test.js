// test/schema.test.js
//
// Foundation tests. Run with: node test/schema.test.js
//
// No test framework — just `node:assert` + a tiny describe/it shim. The point
// is to lock in the rules every other file in this app depends on:
//
//   1. labelFor() correctly derives HF/AM/3P/crossover from source × dest
//   2. OHF is exclusive to LG-OMG → OMG (the rule that bit us last time)
//   3. getAvailableListCodes() reflects rule #2
//   4. Variant overrides don't leak into base
//   5. setVariantOverride() flips approval to dirty
//   6. resolveVariant() merges base + overrides correctly
//   7. approveCampaign() lifts the 3P gate

import assert from 'node:assert/strict';
import {
  createCampaign,
  labelFor,
  getAvailableListCodes,
  ensureVariant,
  setVariantOverride,
  approveVariant,
  resolveVariant,
  approveCampaign,
  buildTitle,
  THREE_P_CODES,
  markStepDone,
  generateUniqueCampaignId,
} from '../src/campaign/schema.js';
import {
  CLIENTS,
  artist,
  mailingFooterIsComplete,
  normalizeHexColor,
  resolveClientUrl,
} from '../src/hub/clients.js';
import { LISTS } from '../src/hub/lists.js';

// ──────────────────────────────────────────────────────────────────────────
// Tiny test harness
// ──────────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

function describe(label, fn) {
  console.log(`\n${label}`);
  fn();
}

// ──────────────────────────────────────────────────────────────────────────
// Tests
// ──────────────────────────────────────────────────────────────────────────

describe('createCampaign', () => {
  test('builds a campaign with all required fields', () => {
    const c = createCampaign({
      slug: 'cash-for-sigs',
      sourceId: 'omg',
      sourceKind: 'client',
      type: 'video',
    });
    assert.equal(c.slug, 'cash-for-sigs');
    assert.equal(c.sourceId, 'omg');
    assert.equal(c.sourceKind, 'client');
    assert.equal(c.type, 'video');
    assert.equal(c.base.greeting, 'Friend');
    assert.equal(c.base.defaultDonationAmount, 35);
    assert.deepEqual(c.variants, {});
    assert.ok(c.id.startsWith('cash-for-sigs-'));
    assert.ok(c.createdAt);
    assert.ok(c.phaseState);
  });

  test('defaultDonationAmount comes from the client registry, not a hardcoded 35', () => {
    // Regression: this was hardcoded to 35 regardless of sourceId, so every
    // CLIENTS entry's own defaultDonationAmount field was unread.
    const fw = createCampaign({ slug: 'test', sourceId: 'fw', sourceKind: 'client' });
    assert.equal(fw.base.defaultDonationAmount, 25, 'FW defaults to $25, not the site-wide $35');
    const omg = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
    assert.equal(omg.base.defaultDonationAmount, 35);
  });

  test('rejects missing slug or sourceId', () => {
    assert.throws(() =>
      createCampaign({ sourceId: 'omg', sourceKind: 'client' }),
    );
    assert.throws(() =>
      createCampaign({ slug: 'foo', sourceKind: 'client' }),
    );
  });

  test('rejects invalid sourceKind', () => {
    assert.throws(() =>
      createCampaign({ slug: 'foo', sourceId: 'omg', sourceKind: 'bogus' }),
    );
  });
});

describe('labelFor — source × destination → routing label', () => {
  test('client → own house file = HF', () => {
    assert.equal(labelFor('omg', 'client', 'omg_hf'), 'HF');
    assert.equal(labelFor('alf', 'client', 'alf_hf'), 'HF');
    assert.equal(labelFor('lg_omg', 'client', 'lg_omg_hf'), 'HF');
  });

  test('client → IC or TLD = AM (sponsored prospect)', () => {
    assert.equal(labelFor('omg', 'client', 'ic'), 'AM');
    assert.equal(labelFor('alf', 'client', 'tld'), 'AM');
    assert.equal(labelFor('lg_omg', 'client', 'ic'), 'AM');
  });

  test('LG-OMG → OMG house file = OHF (and ONLY that pair)', () => {
    assert.equal(labelFor('lg_omg', 'client', 'omg_hf'), 'OHF');
  });

  test('any other client → another client house = crossover (NOT OHF)', () => {
    // The OHF bug we have to never let regress: random client→other-house
    // pairs are crossover, not OHF.
    assert.equal(labelFor('omg', 'client', 'lg_hf'), 'crossover');
    assert.equal(labelFor('alf', 'client', 'omg_hf'), 'crossover');
    assert.equal(labelFor('mfa', 'client', 'omg_hf'), 'crossover');
    assert.equal(labelFor('ll', 'client', 'omg_hf'), 'crossover');
    assert.equal(labelFor('nclu', 'client', 'omg_hf'), 'crossover');
  });

  test('broker → prospect = 3P', () => {
    assert.equal(labelFor('donor_bureau', 'broker', 'ic'), '3P');
    assert.equal(labelFor('olympic', 'broker', 'tld'), '3P');
  });

  test('broker → house = crossover (rare)', () => {
    assert.equal(labelFor('donor_bureau', 'broker', 'omg_hf'), 'crossover');
  });

  test('unknown destination = crossover', () => {
    assert.equal(labelFor('omg', 'client', 'does-not-exist'), 'crossover');
  });
});

describe('getAvailableListCodes — LP automator picker', () => {
  test('every client gets HF + AM', () => {
    for (const id of ['omg', 'alf', 'lg', 'mfa', 'll', 'nclu']) {
      const codes = getAvailableListCodes(id);
      assert.ok(codes.includes('HF'), `${id} should include HF`);
      assert.ok(codes.includes('AM'), `${id} should include AM`);
      assert.ok(!codes.includes('OHF'), `${id} should NOT include OHF`);
    }
  });

  test('LG-OMG additionally gets OHF', () => {
    const codes = getAvailableListCodes('lg_omg');
    assert.deepEqual(codes, ['HF', 'OHF', 'AM']);
  });

  test('OHF is positioned between HF and AM for LG-OMG', () => {
    const codes = getAvailableListCodes('lg_omg');
    assert.equal(codes.indexOf('OHF'), 1);
  });
});

describe('THREE_P_CODES registry', () => {
  test('contains the current known vendor codes', () => {
    assert.equal(THREE_P_CODES.length, 6);
    for (const code of ['PITCH', 'TAPE', 'NOISE', 'CLUB', 'WIRE', 'ROOM']) {
      assert.ok(THREE_P_CODES.includes(code), `${code} should be in THREE_P_CODES`);
    }
    assert.ok(!THREE_P_CODES.includes('AV'), 'AV should be removed');
  });
});

describe('Variant management', () => {
  test('ensureVariant is idempotent', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    const a = ensureVariant(c, 'HF');
    const b = ensureVariant(c, 'HF');
    assert.equal(a, b);
    assert.equal(a.approved, false);
    assert.deepEqual(a.overrides, {});
  });

  test('setVariantOverride flips approval to dirty', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    approveVariant(c, 'HF');
    assert.equal(c.variants.HF.approved, true);

    setVariantOverride(c, 'HF', { bodyHtml: '<p>edited</p>' });
    assert.equal(c.variants.HF.approved, false);
    assert.ok(c.variants.HF.dirtyAt);
    assert.equal(c.variants.HF.overrides.bodyHtml, '<p>edited</p>');
  });

  test('resolveVariant merges base + overrides without mutating base', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    c.base.bodyHtml = '<p>base</p>';
    c.base.greeting = 'Friend';
    setVariantOverride(c, 'HF', { bodyHtml: '<p>HF override</p>' });

    const hfFields = resolveVariant(c, 'HF');
    assert.equal(hfFields.bodyHtml, '<p>HF override</p>');
    assert.equal(hfFields.greeting, 'Friend');

    // Base is untouched
    assert.equal(c.base.bodyHtml, '<p>base</p>');

    // Variant we never set still resolves to plain base
    const mbFields = resolveVariant(c, 'AM');
    assert.equal(mbFields.bodyHtml, '<p>base</p>');
  });

  test('overriding one variant does not affect the others', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'lg_omg',
      sourceKind: 'client',
    });
    approveVariant(c, 'HF');
    approveVariant(c, 'OHF');
    approveVariant(c, 'AM');

    setVariantOverride(c, 'OHF', { bodyHtml: '<p>OHF only</p>' });

    assert.equal(c.variants.HF.approved, true, 'HF should still be approved');
    assert.equal(c.variants.AM.approved, true, 'AM should still be approved');
    assert.equal(c.variants.OHF.approved, false, 'OHF should be dirty');
  });
});

describe('Phase state', () => {
  test('default phase state has 3P steps gated', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    assert.equal(c.phaseState.steps.three_p_lps.gated, true);
    assert.equal(c.phaseState.steps.three_p_verify.gated, true);
    assert.equal(c.phaseState.steps.three_p_push.gated, true);
  });

  test('approveCampaign lifts all 3P gates', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    approveCampaign(c);
    assert.equal(c.phaseState.steps.three_p_lps.gated, false);
    assert.equal(c.phaseState.steps.three_p_verify.gated, false);
    assert.equal(c.phaseState.steps.three_p_push.gated, false);
    assert.ok(c.phaseState.approvalReceivedAt);
  });

  test('markStepDone stamps timestamp', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    markStepDone(c, 'extract', { source: 'claude' });
    assert.equal(c.phaseState.steps.extract.done, true);
    assert.equal(c.phaseState.steps.extract.source, 'claude');
    assert.ok(c.phaseState.steps.extract.at);
  });

  test('markStepDone throws on unknown step', () => {
    const c = createCampaign({
      slug: 'foo',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    assert.throws(() => markStepDone(c, 'does_not_exist'));
  });
});

describe('buildTitle', () => {
  test('builds canonical title with date and iteration', () => {
    const c = createCampaign({
      slug: 'cash-for-sigs',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    const title = buildTitle(c, 'HF', 1);
    assert.match(title, /\(\s*Cash For Sigs\s*\)/);
    assert.match(title, /\[HF\]/);
    assert.match(title, /×1/);
  });

  test('respects titleOverride when set', () => {
    const c = createCampaign({
      slug: 'cash-for-sigs',
      sourceId: 'omg',
      sourceKind: 'client',
    });
    c.titleOverride = 'My Custom Title';
    assert.equal(buildTitle(c, 'HF', 1), 'My Custom Title');
  });
});

describe('Registry consistency', () => {
  test('every client has a corresponding house list', () => {
    for (const id of Object.keys(CLIENTS)) {
      const houseId = CLIENTS[id].houseListId;
      assert.ok(
        LISTS[houseId],
        `client ${id} → houseListId "${houseId}" not in LISTS`,
      );
      assert.equal(LISTS[houseId].owner, id);
    }
  });

  test('LG-OMG is the only client with crossHouseListId', () => {
    for (const id of Object.keys(CLIENTS)) {
      if (id === 'lg_omg') {
        assert.equal(CLIENTS[id].crossHouseListId, 'omg_hf');
      } else {
        assert.ok(
          !CLIENTS[id].crossHouseListId,
          `only LG-OMG should have crossHouseListId, but ${id} has ${CLIENTS[id].crossHouseListId}`,
        );
      }
    }
  });

  test('all prospect lists have a sponsorBarTemplate', () => {
    for (const list of Object.values(LISTS)) {
      if (list.kind === 'prospect') {
        assert.ok(list.sponsorBarTemplate, `${list.id} missing sponsorBarTemplate`);
      }
    }
  });
});

describe('artist registry records', () => {
  test('mira has a default Client URL and a complete house footer', () => {
    assert.equal(CLIENTS.mira.url, 'https://mira.aftertone.demo');
    assert.equal(CLIENTS.mira.domain, 'mira.aftertone.demo');
    assert.equal(CLIENTS.mira.brandColor, '#6b4e9b');
    assert.equal(CLIENTS.mira.addressLine1, 'PO Box 2046');
    assert.equal(CLIENTS.mira.addressLine2, 'Studio 4');
    assert.ok(mailingFooterIsComplete(CLIENTS.mira.houseFooterHtml));
    assert.match(CLIENTS.mira.houseFooterHtml, /Mira Vale<br>PO Box 2046<br>Studio 4<br>Los Angeles, CA/);
    assert.doesNotMatch(CLIENTS.mira.houseFooterHtml, /c\/o Aftertone Media/);
  });

  test('normalizeHexColor and resolveClientUrl accept overrides', () => {
    assert.equal(normalizeHexColor('6B4E9B'), '#6b4e9b');
    assert.equal(normalizeHexColor('#abc'), '#aabbcc');
    const rec = artist({
      id: 'harbor',
      displayName: 'Harbor Kids',
      shortName: 'HK',
      brandColor: '2a8fdc',
      senderName: 'Harbor Kids',
      signoffGreeting: 'Soon',
      addressLine1: 'PO Box 2046',
      addressLine2: 'Suite 9',
      city: 'Austin, TX',
      url: 'https://harborkids.example',
    });
    assert.equal(rec.brandColor, '#2a8fdc');
    assert.equal(resolveClientUrl(rec), 'https://harborkids.example');
    assert.ok(mailingFooterIsComplete(rec.houseFooterHtml));
    assert.match(rec.houseFooterHtml, /Harbor Kids<br>PO Box 2046<br>Suite 9<br>Austin, TX/);
  });
});

describe('generateUniqueCampaignId', () => {
  test('avoids collisions same day', () => {
    const today = new Date().toISOString().slice(0, 10); // matches the code's date stamp
    const base = `fox-${today}`;
    const taken = new Set([base]);
    assert.equal(generateUniqueCampaignId('fox', taken), `${base}-2`);
    taken.add(`${base}-2`);
    assert.equal(generateUniqueCampaignId('fox', taken), `${base}-3`);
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
