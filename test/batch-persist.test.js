import assert from 'node:assert/strict';

// In-memory localStorage for Node test runs
if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.localStorage.setItem !== 'function') {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
}

import { store } from '../src/lib/store.js';
import {
  hydrateBatchState,
  persistBatchState,
  pruneBatchState,
  clearBatchStateForCampaign,
} from '../src/ui/batch-persist.js';
import { createCampaign } from '../src/campaign/schema.js';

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

console.log('\nbatch-persist');

test('persist and hydrate batch selection + drafts', () => {
  store.clear();
  store.meta.set('batchDraft', {});
  store.meta.set('batchSelectedIds', null);
  store.meta.set('batchGfxPaste', '');
  store.meta.set('campaignSelectedIds', null);

  const c = createCampaign({ slug: 'x', sourceId: 'omg', sourceKind: 'client' });
  store.save(c);

  const state = {
    batchDraft: { [c.id]: { slug: 'x-edited', greeting: 'Patriot' } },
    batchGfxPaste: 'http://x/g.png',
    batchSelectedIds: new Set([c.id]),
    campaignSelectedIds: new Set([c.id]),
  };
  persistBatchState(state);

  const loaded = hydrateBatchState();
  assert.equal(loaded.batchGfxPaste, 'http://x/g.png');
  assert.ok(loaded.batchSelectedIds?.has(c.id));
  assert.equal(loaded.batchDraft[c.id].slug, 'x-edited');

  store.remove(c.id);
  store.clear();
});

test('pruneBatchState drops stale campaign ids', () => {
  store.clear();
  const c = createCampaign({ slug: 'live', sourceId: 'omg', sourceKind: 'client' });
  store.save(c);

  const state = {
    batchDraft: { [c.id]: { slug: 'live' }, 'gone-id': { slug: 'ghost' } },
    batchSelectedIds: new Set([c.id, 'gone-id']),
    campaignSelectedIds: null,
    batchGfxPaste: '',
  };
  const changed = pruneBatchState(state);
  assert.equal(changed, true);
  assert.equal(state.batchDraft['gone-id'], undefined);
  assert.ok(state.batchSelectedIds.has(c.id));
  assert.equal(state.batchSelectedIds.has('gone-id'), false);

  store.clear();
});

test('clearBatchStateForCampaign removes one row from batch meta', () => {
  store.clear();
  const c = createCampaign({ slug: 'z', sourceId: 'omg', sourceKind: 'client' });
  store.save(c);

  const state = {
    batchDraft: { [c.id]: { slug: 'z' } },
    batchSelectedIds: new Set([c.id]),
    campaignSelectedIds: new Set([c.id]),
    batchGfxPaste: '',
  };
  clearBatchStateForCampaign(state, c.id);
  assert.equal(state.batchDraft[c.id], undefined);
  assert.equal(state.batchSelectedIds, null);

  store.clear();
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
