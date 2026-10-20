// src/ui/batch-persist.js
//
// Persist bulk-edit UI state to localStorage (signal.meta.v1) so refresh
// does not wipe selection, inline drafts, or gfx paste.
// Campaign bodies live in store.save() — this is the batch table chrome only.

import { store } from '../lib/store.js';

function idsToSet(arr) {
  if (!Array.isArray(arr) || !arr.length) return null;
  return new Set(arr);
}

function setToIds(set) {
  if (!set?.size) return null;
  return [...set];
}

/** Restore batch UI state from meta on app boot. */
export function hydrateBatchState() {
  return {
    batchDraft: store.meta.get('batchDraft') || {},
    batchGfxPaste: store.meta.get('batchGfxPaste') || '',
    batchSelectedIds: idsToSet(store.meta.get('batchSelectedIds')),
    campaignSelectedIds: idsToSet(store.meta.get('campaignSelectedIds')),
  };
}

/** Write batch UI state to meta (immediate). */
export function persistBatchState(state) {
  store.meta.set('batchDraft', state.batchDraft || {});
  store.meta.set('batchGfxPaste', state.batchGfxPaste || '');
  store.meta.set('batchSelectedIds', setToIds(state.batchSelectedIds));
  store.meta.set('campaignSelectedIds', setToIds(state.campaignSelectedIds));
}

/** Drop batch rows/selections for campaigns that no longer exist. */
export function pruneBatchState(state) {
  const live = new Set(store.list().map((c) => c.id));
  let changed = false;

  if (state.batchSelectedIds?.size) {
    const next = new Set([...state.batchSelectedIds].filter((id) => live.has(id)));
    if (next.size !== state.batchSelectedIds.size) changed = true;
    state.batchSelectedIds = next.size ? next : null;
  }

  if (state.campaignSelectedIds?.size) {
    const next = new Set([...state.campaignSelectedIds].filter((id) => live.has(id)));
    if (next.size !== state.campaignSelectedIds.size) changed = true;
    state.campaignSelectedIds = next.size ? next : null;
  }

  if (state.batchDraft && typeof state.batchDraft === 'object') {
    const next = {};
    for (const [id, draft] of Object.entries(state.batchDraft)) {
      if (live.has(id)) next[id] = draft;
      else changed = true;
    }
    if (Object.keys(next).length !== Object.keys(state.batchDraft).length) changed = true;
    state.batchDraft = next;
  }

  return changed;
}

/** Called when a campaign is deleted from the store. */
export function clearBatchStateForCampaign(state, campaignId) {
  if (!campaignId) return;
  if (state.batchSelectedIds) {
    state.batchSelectedIds.delete(campaignId);
    if (state.batchSelectedIds.size === 0) state.batchSelectedIds = null;
  }
  if (state.campaignSelectedIds) {
    state.campaignSelectedIds.delete(campaignId);
    if (state.campaignSelectedIds.size === 0) state.campaignSelectedIds = null;
  }
  if (state.batchDraft) delete state.batchDraft[campaignId];
  persistBatchState(state);
}

let _persistTimer = null;

/** Debounced meta write for rapid batch form typing. */
export function scheduleBatchPersist(state) {
  clearTimeout(_persistTimer);
  _persistTimer = setTimeout(() => persistBatchState(state), 250);
}
