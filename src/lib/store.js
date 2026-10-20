// src/lib/store.js
//
// Tiny localStorage-backed campaign store.
//
// One reducer-style store the entire UI reads from and writes to. No
// frameworks, no signals — just a key/value map of campaigns + a thin
// pub/sub so views can subscribe to changes.
//
// What it does:
//   - Persist campaigns to localStorage (one row per campaign id)
//   - Provide list/get/save/delete + a single subscribe() for re-renders
//   - Survive page reloads
//
// What it does NOT do:
//   - Sync across browsers / devices (server persistence is a later concern)
//   - Handle conflict resolution (single-user desktop tool)
//   - Validate campaign shape (use schema.js helpers when mutating)
//
// Usage:
//   import { store } from './lib/store.js';
//   const all = store.list();
//   store.save(campaign);
//   store.subscribe(() => render());

const STORAGE_KEY = 'signal.campaigns.v1';
const META_KEY = 'signal.meta.v1';

// ──────────────────────────────────────────────────────────────────────────
// Internal: read/write the whole map
// ──────────────────────────────────────────────────────────────────────────

function readAll() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('[store] failed to parse campaigns from localStorage:', err);
    return {};
  }
}

function writeAll(map) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch (err) {
    console.warn('[store] failed to write campaigns to localStorage:', err);
  }
}

function readMeta() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(META_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeMeta(meta) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch (err) {
    console.warn('[store] failed to write meta to localStorage:', err);
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Pub/sub — subscribers fire on any save/delete/clear
// ──────────────────────────────────────────────────────────────────────────

const subscribers = new Set();

function notify(event) {
  for (const fn of subscribers) {
    try {
      fn(event);
    } catch (err) {
      console.warn('[store] subscriber threw:', err);
    }
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────

export const store = {
  /** Return all campaigns as an array, newest first. */
  list() {
    const map = readAll();
    return Object.values(map).sort((a, b) => {
      const at = a.updatedAt ?? a.createdAt ?? '';
      const bt = b.updatedAt ?? b.createdAt ?? '';
      return bt.localeCompare(at);
    });
  },

  /** Get one campaign by id. Returns undefined if not found. */
  get(id) {
    if (!id) return undefined;
    return readAll()[id];
  },

  /** Persist a campaign. Stamps updatedAt automatically. */
  save(campaign) {
    if (!campaign?.id) throw new Error('store.save: campaign.id required');
    const map = readAll();
    campaign.updatedAt = new Date().toISOString();
    map[campaign.id] = campaign;
    writeAll(map);
    notify({ type: 'save', id: campaign.id });
    return campaign;
  },

  /** Delete a campaign by id. */
  remove(id) {
    if (!id) return false;
    const map = readAll();
    if (!(id in map)) return false;
    delete map[id];
    writeAll(map);
    notify({ type: 'remove', id });
    return true;
  },

  /** Wipe everything. Used by tests and the dev-tools "reset" button. */
  clear() {
    writeAll({});
    notify({ type: 'clear' });
  },

  /** Count campaigns. */
  count() {
    return Object.keys(readAll()).length;
  },

  /** Filter campaigns by source client/broker id. */
  bySource(sourceId) {
    return this.list().filter((c) => c.sourceId === sourceId);
  },

  /** Subscribe to changes. Returns an unsubscribe fn. */
  subscribe(fn) {
    if (typeof fn !== 'function') throw new Error('subscribe: fn required');
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  },

  /** Read app-level metadata (last-opened campaign, ui prefs, etc). */
  meta: {
    get(key) {
      const m = readMeta();
      return key ? m[key] : m;
    },
    set(key, value) {
      const m = readMeta();
      m[key] = value;
      writeMeta(m);
    },
    remove(key) {
      const m = readMeta();
      delete m[key];
      writeMeta(m);
    },
  },
};
