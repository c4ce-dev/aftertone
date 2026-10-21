import {
  CLIENTS,
  EXAMPLE_GRAPHIC_URL,
  EXAMPLE_VIDEO_GRAPHIC_URL,
  artist as createArtistRecord,
  normalizeHexColor,
  defaultClientUrl,
  resolveClientUrl,
  rebuildHouseFooterHtml,
} from '../hub/clients.js';
import { LISTS } from '../hub/lists.js';
import {
  createCampaign,
  generateUniqueCampaignId,
  ensureVariant,
  setVariantOverride,
  markStepDone,
  approveVariant,
  approveCampaign,
  applySourceClient,
  getAvailableListCodes,
  THREE_P_CODES,
  WORK_LANES,
  buildTitle,
  isWrittenFor,
  toggleWrittenFor,
} from '../campaign/schema.js';
import {
  render,
  normalizeGreetingFallback,
  resolveCampaignGraphicUrl,
  resolveSignatureBlockLine,
  syncEmbeddedGraphicSrc,
} from '../campaign/render.js';
import {
  applyGraphicToBodyHtml,
  ensureRoadblockInBody,
  isPlaceholderGraphicUrl,
} from '../campaign/graphic-apply.js';
import { push } from '../campaign/push.js';
import { sanitizeCampaignBody, summarizeLinkReport } from '../campaign/sanitize.js';
import { processCampaignBodyHtml } from '../campaign/body-pipeline.js';
import { buildEmailButtonHtml, buildAmountGridHtml, STAMPED_BUTTON_MARKER, rethemeStampedButtons } from '../campaign/button-stamp.js';
import { applyExtractionToCampaign } from '../campaign/extract-apply.js';
import { lpDraftFromCampaign, applyLpDraftToCampaign, renderLandingPageHtml } from '../campaign/lp-page.js';
import { buildZip } from '../tools/zip.js';
import { CAPTION_DEFAULTS } from '../tools/graphic-caption.js';
import { pitchView, captionView, wireToolsPanel, pitchFieldsFromCampaign } from './tools-panel.js';
import { rentalsView, wireDistributionPanel } from './distribution-panel.js';
import {
  buildAmProspectExportFiles,
  buildAllThreePExportFiles,
  buildCampaignAiExportBundle,
} from '../campaign/export-variants.js';
import { store } from '../lib/store.js';
import { seedDemoCampaigns, buildSampleCampaignForClient, hydrateSampleLp } from '../campaign/seed-campaigns.js';
import { isolateHouseCampaigns, isHouseCampaignRecord, isolateSponsoredRentals, mergeExampleSponsoredRentals } from '../campaign/rentals.js';
import {
  SENDY_ENDPOINT,
  allowedSendyListsForCampaign,
  buildSendyDraftPayload,
  needsEmail as sendyNeedsEmail,
} from '../hub/sendy.js';
import { postJson, fileToBase64 } from './api-client.js';
import {
  campaignSubject,
  buildVendorEmail,
  sendyListSlugForVariant,
} from './campaign-ui-helpers.js';
import {
  hydrateBatchState,
  persistBatchState,
  pruneBatchState,
  scheduleBatchPersist,
  clearBatchStateForCampaign,
} from './batch-persist.js';

const _batchHydrated = hydrateBatchState();
seedDemoCampaigns(store);

function applyHubOverrides() {
  const extra = store.meta.get('extraClients') || [];
  for (const rec of extra) {
    if (rec?.id && !CLIENTS[rec.id]) CLIENTS[rec.id] = rec;
  }
  const clientPatches = store.meta.get('clientOverrides') || {};
  for (const [id, patch] of Object.entries(clientPatches)) {
    if (CLIENTS[id] && patch && typeof patch === 'object') Object.assign(CLIENTS[id], patch);
  }
  for (const rec of Object.values(CLIENTS)) {
    if (rec?.brandColor) rec.brandColor = normalizeHexColor(rec.brandColor, rec.brandColor);
    if (!rec.url) rec.url = resolveClientUrl(rec);
    rebuildHouseFooterHtml(rec);
  }
  const listPatches = store.meta.get('listOverrides') || {};
  for (const [id, patch] of Object.entries(listPatches)) {
    if (LISTS[id] && patch && typeof patch === 'object') Object.assign(LISTS[id], patch);
  }
}
applyHubOverrides();

const state = {
  tab: 'home',
  activeCampaignId: store.meta.get('activeCampaignId') || null,
  variantKey: 'HF',
  campaignFilter: 'all',
  campaignSearch: '',
  registryDetail: (() => {
    try { return JSON.parse(sessionStorage.getItem('aftertone.registryDetail') || 'null'); }
    catch { return null; }
  })(),
  regOnboard: false,
  regAddCode: false,
  newSheetOpen: false,
  newSheetClient: store.meta.get('newSheetClient') || 'mira',
  newSheetSlug: '',
  newSheetFileName: '',
  newSheetFile: null, // File object kept across re-renders
  newSheetProcessing: false,
  newSheetProcessingStage: '', // human-readable progress copy
  batchProcessing: false,
  batchProcessingStage: '',
  // Weekly .docx multi-upload — per-file rows, live File handles, and the
  // in-flight AbortController. Never persisted (a File can't survive reload);
  // batch-panel's ensureBatchUpload() builds it on first use.
  batchUpload: null,
  batchDraft: _batchHydrated.batchDraft,
  batchGfxPaste: _batchHydrated.batchGfxPaste,
  batchSelectedIds: _batchHydrated.batchSelectedIds, // Set — bulk edit scope
  campaignSelectedIds: _batchHydrated.campaignSelectedIds, // Set — campaigns tab multi-select
  returnTab: null, // where editor back-nav returns ('campaigns' | 'home')
  // Editor preview cyclers — which sub-destination to render under AM / 3P
  previewAmDestId: 'setlist', // 'setlist' | 'bside'
  previewThreePCode: null,   // one of THREE_P_CODES, lazy-init to first code
  editingTitle: false,       // when true, the title chip swaps to an inline input
  editorAssist: null,        // null | 'pitch' | 'caption' — inline Claude tool in the editor
  assistTab: null,           // 'pitch' | 'caption' | 'lp' — live-preview tab
  editorLp: false,           // unused — Edit LP now jumps to the LP tab
  lpTemplates: null,         // lp/templates.json, fetched once for the LP panel
  lpSaveMsg: '',             // transient "saved" confirmation for the LP panel
  lpRef: 'HF',               // which configured page (HF|AM) to copy 3P content from
  // Campaign-picker sheet (opened from Home quick-action orb tiles).
  // null = closed. When set, holds the pending tile id ('html'|'lp'|'gfx'|'push').
  pickCampaignFor: null,

  // ── Rentals batch state ──────────────────────────────────────────────
  // Saved rentals — array of rental records (createRentalFromFile shape)
  rentals: (() => {
    const isolated = isolateSponsoredRentals(store.meta.get('rentalsV2') || []);
    const raw = store.meta.get('rentalsV2');
    if (Array.isArray(raw) && raw.length !== isolated.length) store.meta.set('rentalsV2', isolated);
    if (isolated.length) return isolated;
    const seeded = mergeExampleSponsoredRentals([], { lists: ['setlist', 'bside', 'backstage'] }).rentals;
    store.meta.set('rentalsV2', seeded);
    return seeded;
  })(),
  // Wizard-style intake state for new rental files (pre-save scratchpad)
  rentalDraft: store.meta.get('rentalDraft') || {
    lists: ['setlist', 'bside', 'backstage'],
  },
  rentalBusy: false,
  rentalLog: '',
  rentalPreviewId: null,
  distReport: null,
  deploySim: null,

  toolsActive: store.meta.get('toolsActive') || 'converter',
  variant: {
    source: 'paste',
    inputHtml: '',
    campaignId: null,
    destIds: ['setlist', 'bside', 'backstage'],
    ...(store.meta.get('variantDraft') || {}),
    results: (() => {
      try { return JSON.parse(sessionStorage.getItem('aftertone.variantResults') || 'null'); }
      catch { return null; }
    })(),
    expandedId: null,
  },
  pitch: {
    ...{
      source: 'paste',
      inputHtml: '',
      campaignId: null,
      audience: 'all',
      projectId: null,
      extraNotes: '',
      greeting: 'Hi there,',
      sender: '',
      subject: '',
      preview: '',
      signoff: 'Aftertone',
      subjectMode: 'single',
      subjectOptions: [],
      blurb: '',
      feedback: '',
    },
    ...(store.meta.get('pitchDraft') || {}),
  },
  pitchBusy: false,
  pitchError: '',
  // Standing change-requests → applied to every generation AND surfaced as a
  // "bake into SIGNAL" reminder backlog. [{ text, at }]
  pitchNotes: store.meta.get('pitchNotes') || [],
  // Graphic Caption (Claude-powered). The pasted creative / picked campaign is
  // the body-copy source; captions are written to a fixed PSD banner box.
  caption: {
    ...{
      source: 'paste',       // 'paste' | 'campaign'
      inputHtml: '',
      campaignId: null,
      projectId: null,
      mustHaves: '',         // non-negotiables the caption must carry
      cta: '',               // real series CTA (line 2), industry — listen / tickets
      tone: 'all',
      imageMode: 'describe',
      imageContext: '',      // which still/frame is being set
      customDraft: '',
      maxChars: CAPTION_DEFAULTS.maxChars,
      maxLines: CAPTION_DEFAULTS.maxLines,
      options: [],
      recommendedIndex: 0,
      rationale: '',
      imageNote: '',
      accuracyFlag: '',
      feedback: '',
    },
    ...(store.meta.get('captionDraft') || {}),
  },
  captionBusy: false,
  captionError: '',
  captionNotes: store.meta.get('captionNotes') || [],
};

// ── LP: open the 12 freshly-clonable 3P pages in Anedot (no Playwright) ──
// Maps a campaign's client to its templates.json key.
function lpClientKey(sourceId) {
  const s = String(sourceId || '').toLowerCase();
  if (s === 'hostem') return 'LG_HOSTEM';
  return s.toUpperCase();
}
// Donation-URL path prefix per client (mirrors render.js donationSlugPrefix).
function lpSlugPrefix(sourceId) {
  return ({
    lg_omg: 'lg-omg-', lg: 'lg-', omg: 'omg-', nclu: 'nclu-',
    alf: 'alf-', mfa: 'mfa-', ll: 'll-', hostem: 'lg-hostem-',
  })[String(sourceId || '').toLowerCase()] || `${String(sourceId || '').toLowerCase()}-`;
}
// Generated-page slug suffix per list code (mirrors render.js donationSlugSuffix).
function lpSlugSuffix(code) {
  const c = String(code).toUpperCase();
  if (c === 'HF') return '-hf';
  if (c === 'AM') return '-am';
  if (c === 'OHF') return '-ohf';
  return `-am-${String(code).toLowerCase()}`; // 3P vendor codes
}
/** Build clone rows for a set of list codes against one client/type template. */
function lpResolveRows(t, type, account, codes, campaign, prefix) {
  return codes.map((code) => {
    const entry = (t[type] && t[type][code]) || null;
    const cloneId = entry?.clone_id || '';
    const url = account && cloneId
      ? `https://anedot.com/accounts/${account}/action_pages/new/edit?cloneFrom=${encodeURIComponent(cloneId)}`
      : '';
    const newSlug = `${prefix}${campaign.slug}${lpSlugSuffix(code)}`;
    // Visit the already-configured page (search the list by its new slug).
    const visitUrl = account ? `https://anedot.com/accounts/${account}/action_pages?q=${encodeURIComponent(newSlug)}` : '';
    return { code, cloneId, newSlug, url, visitUrl, hasClone: !!cloneId };
  });
}
/**
 * Resolve a campaign's clonable Anedot LP targets — the primary house/prospect
 * pages (HF, AM, and OHF for LG-OMG) AND the 3P vendor pages — using the
 * campaign's type (video vs standard, falling back to standard).
 */
function lpPagesForCampaign(c, templates) {
  const key = lpClientKey(c.sourceId);
  const t = templates?.[key];
  if (!t || !t._account_slug) {
    return { key, account: '', type: null, primary: [], threeP: [], missing: true };
  }
  const account = t._account_slug;
  const isVideo = !!(c.lpConfig?.youtubeUrl || c.type === 'video');
  const type = isVideo && t.video && Object.keys(t.video).length ? 'video' : 'standard';
  const prefix = lpSlugPrefix(c.sourceId);
  const primaryCodes = ['HF', 'AM', ...(c.sourceId === 'lg_omg' ? ['OHF'] : [])];
  return {
    key, account, type, missing: false,
    primary: lpResolveRows(t, type, account, primaryCodes, c, prefix),
    threeP: lpResolveRows(t, type, account, activeThreePCodes(), c, prefix),
  };
}

/** Inline editor panel: the 12 3P LP pages to clone + edit by hand in Anedot. */
function editorLpPanel(c) {
  if (!state.editorLp) return '';
  if (!state.lpTemplates) {
    return `<div class="ed-section"><p class="qa-help">Loading LP templates…</p></div>`;
  }
  const { account, type, primary, threeP, missing, key } = lpPagesForCampaign(c, state.lpTemplates);
  if (missing) {
    return `<div class="ed-section" style="border:1px solid #cdd9e8;border-radius:10px;padding:4px 12px 12px">
      <div class="ed-section-h"><h3>LP</h3><button class="qa-tbtn" id="editor-lp-close">Close ✕</button></div>
      <p class="qa-help" style="color:#b00">No LP templates for <strong>${escapeHtml(key)}</strong> in lp/templates.json (or no Anedot account set). Add them in the file, then reload.</p>
    </div>`;
  }
  const row = (r) => `
    <div class="list-item" style="padding:8px 12px;margin-bottom:6px">
      <div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <div style="min-width:0;flex:1 1 auto">
          <strong>${escapeHtml(r.code)}</strong>
          <span class="muted" style="font-size:11px"> → new page: <code>${escapeHtml(r.newSlug)}</code></span>
          <input class="qa-input mono lp-clone-id" data-code="${escapeAttr(r.code)}" value="${escapeAttr(r.cloneId)}"
            placeholder="cloneFrom UUID" style="margin-top:4px;font-size:11px" />
        </div>
        <div class="row" style="gap:6px;flex:0 0 auto">
          ${r.hasClone
            ? `<a class="qa-tbtn" href="${escapeAttr(r.url)}" target="_blank" rel="noopener" title="Create a fresh clone from the base template">Clone + open ↗</a>`
            : '<span class="badge warn">no clone id</span>'}
          ${r.visitUrl ? `<a class="qa-tbtn" href="${escapeAttr(r.visitUrl)}" target="_blank" rel="noopener" title="Open the already-configured page (search by its slug)">Visit ↗</a>` : ''}
        </div>
      </div>
    </div>`;
  const section = (label, rows, openBtnId) => {
    const n = rows.filter((r) => r.hasClone).length;
    return `
      <div class="ed-section-h" style="margin-top:10px">
        <h3 style="font-size:13px">${escapeHtml(label)} <span class="muted" style="font-weight:400">(${n}/${rows.length})</span></h3>
        <button type="button" class="btn ${openBtnId === 'editor-lp-open-primary' ? 'primary' : ''}" id="${openBtnId}" ${n ? '' : 'disabled'}>Clone + open ${escapeHtml(label.includes('Primary') ? 'both' : `all ${n}`)} ↗</button>
      </div>
      ${rows.map(row).join('')}`;
  };
  // "Copy 3P from" reference — pick HF or AM; the button opens that configured
  // page so you can copy its content into each 3P clone.
  const ref = state.lpRef === 'AM' ? 'AM' : 'HF';
  const refRow = primary.find((r) => r.code === ref);
  const refBar = `
    <div class="row" style="gap:6px;margin:8px 0 2px;align-items:center;flex-wrap:wrap">
      <span class="muted" style="font-size:12px">Copy 3P from:</span>
      <button type="button" class="qa-tbtn ${ref === 'HF' ? 'on' : ''}" data-lp-ref="HF">HF</button>
      <button type="button" class="qa-tbtn ${ref === 'AM' ? 'on' : ''}" data-lp-ref="AM">AM</button>
      <a class="btn" id="editor-lp-open-ref" href="${escapeAttr(refRow?.visitUrl || '#')}" target="_blank" rel="noopener">Open ${escapeHtml(ref)} reference ↗</a>
    </div>`;
  return `
    <div class="ed-section" style="border:1px solid #cdd9e8;border-radius:10px;background:rgba(255,255,255,0.5);padding:4px 12px 12px;margin-bottom:10px">
      <div class="ed-section-h">
        <h3>LP <span class="muted" style="font-weight:400;font-size:12px">(${escapeHtml(type)})</span></h3>
        <div class="row" style="gap:8px;align-items:center">
          <button type="button" class="btn" id="editor-lp-save">Save clone IDs</button>
          ${state.lpSaveMsg ? `<span class="muted" style="font-size:12px">${escapeHtml(state.lpSaveMsg)}</span>` : ''}
          <button type="button" class="qa-tbtn" id="editor-lp-close">Close ✕</button>
        </div>
      </div>
      <p class="qa-help"><strong>Clone + open</strong> makes a fresh copy of the base template. <strong>Visit</strong> opens the page you already configured (searched by its slug) so you can copy its content into the 3P clones. Account <code>${escapeHtml(account)}</code> · ${escapeHtml(type)}.</p>
      ${section('Primary (HF / AM' + (c.sourceId === 'lg_omg' ? ' / OHF' : '') + ')', primary, 'editor-lp-open-primary')}
      ${refBar}
      ${section('3P vendor pages', threeP, 'editor-lp-open-3p')}
    </div>`;
}

function applyCaptionAssist(campaignId) {
  const c = campaignId ? store.get(campaignId) : null;
  const prevId = state.caption.campaignId;
  state.editorAssist = 'caption';
  state.assistTab = 'caption';
  state.caption.source = 'campaign';
  state.caption.campaignId = campaignId || null;
  if (c) {
    state.caption.projectId = c.sourceId;
    const subj = (c.base?.subjects || []).find((s) => s.id === c.base?.defaultSubjectId)
      || (c.base?.subjects || [])[0];
    const primary = c.base?.primaryCta;
    const link = (c.base?.links || []).find((l) => l.type === primary)
      || (c.base?.links || []).find((l) => l.url);
    const switched = prevId !== c.id;
    if (switched || !state.caption.mustHaves) state.caption.mustHaves = subj?.text || '';
    if (switched || !state.caption.cta) {
      state.caption.cta = String(link?.text || 'Listen now').replace(/^▶\s*/, '');
    }
    if (switched || !state.caption.imageContext) state.caption.imageContext = c.graphic?.altText || '';
  }
  persistCaptionDraft();
}

/** Toggle an inline Claude tool inside the campaign editor, preloaded with the campaign. */
function openToolForCampaign(tool, campaignId) {
  const c = campaignId ? store.get(campaignId) : null;
  const which = tool === 'caption' ? 'caption' : 'pitch';
  state.editorAssist = state.editorAssist === which ? null : which; // toggle
  state.assistTab = state.editorAssist;
  if (state.editorAssist === 'caption') {
    applyCaptionAssist(campaignId);
  } else if (state.editorAssist === 'pitch') {
    const prevId = state.pitch.campaignId;
    state.pitch.source = 'campaign';
    state.pitch.campaignId = campaignId || null;
    if (c) {
      state.pitch.projectId = c.sourceId;
      Object.assign(state.pitch, pitchFieldsFromCampaign(c));
      if (prevId !== c.id || /fallback=/i.test(state.pitch.blurb || '') || /xlink-/i.test(state.pitch.blurb || '')) {
        state.pitch.blurb = '';
      }
    }
    persistPitchDraft();
  }
  renderApp();
}

/** Home Plan Graphics tile — AM campaign editor with Graphic Captions assist open. */
function openEditorWithCaption(campaignId) {
  const c = campaignId ? store.get(campaignId) : null;
  if (!c || !isHouseCampaignRecord(c)) {
    state.pickCampaignFor = 'gfx';
    renderApp();
    return;
  }
  state.pickCampaignFor = null;
  applyCaptionAssist(campaignId);
  openEditor(campaignId, 'home');
}

function persistCaptionDraft() {
  const { imageDataUrl, editingIndex, ...rest } = state.caption || {};
  store.meta.set('captionDraft', rest);
}

function goToLpForCampaign(campaignId) {
  const id = campaignId || state.activeCampaignId;
  if (id && store.get(id)) {
    state.activeCampaignId = id;
    store.meta.set('activeCampaignId', id);
  }
  state.tab = 'lp';
  state.editorAssist = null;
  state.assistTab = null;
  state.editorLp = false;
  renderApp();
}
function persistCaptionNotes() {
  store.meta.set('captionNotes', state.captionNotes);
}

// ── 3P vendor codes registry — editable, persisted, seeded from schema. ──
function normalizeThreePCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}
/** The live vendor-code list — the user's saved registry, or the schema seed. */
function activeThreePCodes() {
  const saved = store.meta.get('threePCodes');
  if (Array.isArray(saved) && saved.length) return saved.map(normalizeThreePCode).filter(Boolean);
  return THREE_P_CODES;
}
/** Persist a new vendor-code list (normalized, de-duped, non-empty). */
function setThreePCodes(codes) {
  const clean = [...new Set((codes || []).map(normalizeThreePCode).filter(Boolean))];
  store.meta.set('threePCodes', clean);
  return clean;
}
function persistPitchDraft() {
  store.meta.set('pitchDraft', state.pitch);
}

if (pruneBatchState(state)) persistBatchState(state);

function activeCampaign() {
  return state.activeCampaignId ? store.get(state.activeCampaignId) : null;
}

function restampCampaignBrand(c) {
  const theme = CLIENTS[c?.sourceId];
  if (!c?.base || !theme) return c;
  c.base.bodyHtml = rethemeStampedButtons(c.base.bodyHtml, theme);
  c.base.psHtml = rethemeStampedButtons(c.base.psHtml, theme);
  return c;
}

/**
 * Direct-to-localStorage save that bypasses store.subscribe → renderApp.
 * Used for realtime auto-save in the editor so each keystroke persists
 * without blowing away the focused input or iframe selection.
 *
 * Reads / writes the same `signal.campaigns.v1` map that store.js owns —
 * so a subsequent activeCampaign() call (which goes through store.get →
 * readAll → JSON.parse) sees the new value.
 */
function quickSave(c) {
  if (!c?.id) return;
  c.updatedAt = new Date().toISOString();
  try {
    const KEY = 'signal.campaigns.v1';
    const raw = localStorage.getItem(KEY);
    const map = raw ? JSON.parse(raw) : {};
    map[c.id] = c;
    localStorage.setItem(KEY, JSON.stringify(map));
  } catch (err) {
    console.warn('[quickSave] failed:', err);
  }
}

/**
 * Read every editor field into the active campaign object. Used by both
 * the explicit Save button AND the debounced realtime auto-save. Returns
 * the same `c` reference so callers can chain saveCampaign(c) or quickSave(c).
 *
 * Tolerant of missing inputs — only fields the editor view rendered will
 * be picked up.
 */
function commitEditorFields(c) {
  if (!c) return c;
  c.base = c.base || {};
  c.lpConfig = c.lpConfig || {};
  c.graphic = c.graphic || {};

  const srcSel = document.getElementById('ed-source');
  const sourceChanged = !!(srcSel?.value && srcSel.value !== c.sourceId);
  if (sourceChanged) applySourceClient(c, srcSel.value);

  // Slug
  const slugInput = document.getElementById('ed-slug');
  if (slugInput) {
    const next = slugInput.value.trim().toLowerCase().replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
    if (next) c.slug = next;
  }
  // Title override
  const titleOv = document.getElementById('ed-title-override');
  if (titleOv) c.titleOverride = titleOv.value.trim() || null;
  // Greeting (strip commas — merge tag rule)
  const greet = document.getElementById('ed-greeting');
  if (greet) {
    c.base.greeting = normalizeGreetingFallback(greet.value) || 'Friend';
  }
  // Preview text
  const preview = document.getElementById('ed-preview-text');
  if (preview) c.base.previewText = preview.value;
  // Signature override — skip after an artist swap so the previous name
  // / signoff / sig image don't get written back as an override.
  if (!sourceChanged) {
    const so = c.base.signatureOverride = c.base.signatureOverride || {};
    const signoff = document.getElementById('ed-signoff')?.value?.trim() ?? null;
    const sname   = document.getElementById('ed-sender-name')?.value?.trim() ?? null;
    const line1   = document.getElementById('ed-sig-line-1')?.value?.trim() ?? null;
    const line2   = document.getElementById('ed-sig-line-2')?.value?.trim() ?? null;
    const spath   = document.getElementById('ed-signature-path')?.value?.trim() ?? null;
    if (signoff !== null) so.signoffGreeting = signoff;
    if (sname   !== null) so.senderName      = sname;
    if (line1   !== null) so.signatureLine1  = line1;
    if (line2   !== null) so.signatureLine2  = line2;
    if (spath   !== null) so.signaturePath   = spath;
  }
  // LP config
  const yt = document.getElementById('ed-youtube');
  if (yt) c.lpConfig.youtubeUrl = yt.value.trim();
  const hl = document.getElementById('ed-headline');
  if (hl) c.lpConfig.headlineOverride = hl.value;
  const sh = document.getElementById('ed-subhead');
  if (sh) c.lpConfig.subheadOverride = sh.value;
  // Graphic
  const gAlt = document.getElementById('ed-graphic-alt');
  if (gAlt) c.graphic.altText = gAlt.value;
  const gFtp = document.getElementById('ed-graphic-ftp');
  if (gFtp) {
    const v = gFtp.value.trim();
    if (isPlaceholderGraphicUrl(v)) {
      c.graphic.ftpUrl = null;
      c.graphic.isPlaceholder = true;
    } else {
      c.graphic.ftpUrl = v;
      c.graphic.isPlaceholder = false;
    }
  }
  // Hero (only rendered in the DOM when heroLed is on, so these fields simply
  // won't exist otherwise — leaves c.graphic.heroUrl/heroOnly untouched).
  const gHeroUrl = document.getElementById('ed-graphic-hero-url');
  if (gHeroUrl) c.graphic.heroUrl = gHeroUrl.value.trim() || null;
  const gHeroOnly = document.getElementById('ed-graphic-hero-only');
  if (gHeroOnly) c.graphic.heroOnly = !!gHeroOnly.checked;
  // Body + P.S. — pulled from the RTF iframe editors (or their source textareas)
  const edBody = (typeof edBodyEditor !== 'undefined') ? edBodyEditor.readValue() : null;
  const edPs   = (typeof edPsEditor   !== 'undefined') ? edPsEditor.readValue()   : null;
  if (edBody != null && edBody !== '') c.base.bodyHtml = edBody;
  if (edPs   != null && edPs   !== '') c.base.psHtml   = edPs;
  if (sourceChanged) restampCampaignBrand(c);
  commitSubjectPick(c);
  return c;
}

/** Push Graphic panel URL + link into body roadblock and refresh the editor. */
function applyGraphicToBodyFromPanel() {
  const c = activeCampaign();
  if (!c) return;
  if (typeof edBodyEditor !== 'undefined') edBodyEditor.captureToCampaign();
  commitEditorFields(c);

  const ftpUrl = document.getElementById('ed-graphic-ftp')?.value.trim() || '';
  const altText = document.getElementById('ed-graphic-alt')?.value.trim() || null;

  if (isPlaceholderGraphicUrl(ftpUrl)) {
    alert('Paste an image URL first, or click Use example image.');
    return;
  }

  c.graphic = c.graphic || {};
  c.graphic.ftpUrl = ftpUrl;
  c.graphic.isPlaceholder = false;
  if (altText) c.graphic.altText = altText;
  const fileFromUrl = ftpUrl.split('/').pop()?.split('?')[0];
  if (fileFromUrl) c.graphic.file = fileFromUrl;

  const useRoadblock = c.graphic.format === 'roadblock-16-9' || c.type === 'video';
  let body = (typeof edBodyEditor !== 'undefined' ? edBodyEditor.readValue() : null)
    || c.base.bodyHtml
    || '';
  if (useRoadblock) {
    body = ensureRoadblockInBody(body, { ftpUrl, altText: altText || 'Campaign graphic' });
  }
  body = applyGraphicToBodyHtml(body, { ftpUrl, altText });
  c.base.bodyHtml = body;

  saveCampaign(c);
  if (typeof edBodyEditor !== 'undefined') {
    edBodyEditor.writeIframeContent(body, c);
    edBodyEditor.setStatus('Graphic image URL applied to body', 'ok');
  }
  renderApp();
}

/** Persist whichever subject row is marked .picked in QA1 or the editor. */
function commitSubjectPick(c) {
  if (!c?.base) return;
  const picked = document.querySelector('[data-pick-subject].picked');
  if (picked?.dataset?.pickSubject) {
    c.base.defaultSubjectId = picked.dataset.pickSubject;
  }
}

// ── Realtime auto-save for the editor ───────────────────────────────────
// Debounced — collects rapid keystrokes into one localStorage write. Uses
// quickSave so we never rebuild the DOM mid-typing (which would yank focus
// out of the field).
let _editorAutoSaveTimer = null;
let _editorPreviewTimer = null;

/** Live preview — uses iframe body HTML, not last-saved store snapshot. */
function refreshEditorPreview() {
  if (state.tab !== 'editor') return;
  const c = activeCampaign();
  const frame = document.getElementById('preview-frame');
  if (!c || !frame) return;

  const previewOpts = { includeFullDocument: false };
  if (state.variantKey === 'AM') previewOpts.destId = state.previewAmDestId;
  if (state.variantKey === '3P') previewOpts.threePCode = state.previewThreePCode;

  const draft = JSON.parse(JSON.stringify(c));
  if (typeof edBodyEditor !== 'undefined' && edBodyEditor.bodyEl) {
    draft.base.bodyHtml = edBodyEditor.readValue() || draft.base.bodyHtml;
  }
  if (typeof edPsEditor !== 'undefined' && edPsEditor.bodyEl) {
    draft.base.psHtml = edPsEditor.readValue() || draft.base.psHtml;
  }

  const inner = render(draft, state.variantKey, previewOpts);
  frame.srcdoc =
    '<!doctype html><body style="margin:0;padding:0;background:#dddddd;">' +
    '<center style="width:100%;table-layout:fixed;background:#dddddd;">' +
    `${inner}</center></body>`;
}

function scheduleEditorPreviewRefresh() {
  if (state.tab !== 'editor') return;
  if (_editorPreviewTimer) clearTimeout(_editorPreviewTimer);
  _editorPreviewTimer = setTimeout(() => {
    _editorPreviewTimer = null;
    refreshEditorPreview();
  }, 180);
}

function scheduleEditorAutoSave() {
  if (_editorAutoSaveTimer) clearTimeout(_editorAutoSaveTimer);
  _editorAutoSaveTimer = setTimeout(() => {
    _editorAutoSaveTimer = null;
    if (state.tab !== 'editor') return;
    const c = activeCampaign();
    if (!c) return;
    commitEditorFields(c);
    quickSave(c);
    refreshEditorPreview();
  }, 350);
}

function saveCampaign(c) {
  store.save(c);
  state.activeCampaignId = c.id;
  store.meta.set('activeCampaignId', c.id);
}

// Bottom-nav chrome: Home / Campaigns / Sponsored / LP / Clients.
// Everything else (Progress, Editor, Step 1-5, 3P Export) lives inside a
// campaign and is reached by tapping a recent row, a quick-action tile on
// Home, or the step strip on Progress.
function appHtml() {
  const c = activeCampaign();
  return `
  <div class="app-wrap">
    <div class="signal-mark">SIGNAL</div>
    ${state.tab === 'home' ? homeView() : ''}
    ${state.tab === 'campaigns' ? campaignsView() : ''}
    ${state.tab === 'clients' ? clientsView() : ''}
    ${state.tab === 'rentals' ? rentalsView(state) : ''}
    ${state.tab === 'lp' ? lpView() : ''}
    ${state.tab === 'progress' ? progressView(c) : ''}
    ${state.tab === 'editor' ? editorView(c) : ''}
    ${state.tab === 'step1' ? step1View(c) : ''}
    ${state.tab === 'step2' ? step2View(c) : ''}
    ${state.tab === 'step4' ? step4View(c) : ''}
    ${state.tab === 'step5' ? step5View(c) : ''}
    ${state.tab === 'step3p' ? threePView(c) : ''}
    ${state.tab === 'done' ? doneView(c) : ''}
  </div>
  ${(state.newSheetOpen || state.pickCampaignFor || isStepView(state.tab)) ? '' : bottomNav()}`;
}

// Step views have their own qa-bottom-bar — hide the global dock nav
function isStepView(tab) {
  return ['step1', 'step2', 'step4', 'step5', 'editor', 'progress', 'step3p', 'done'].includes(tab);
}

function bottomNav() {
  const items = [
    { key: 'home',      label: 'Home',      icon: '<path d="M12 3l9 8h-3v9h-5v-6h-2v6H6v-9H3z"/>' },
    { key: 'campaigns', label: 'Campaigns', icon: '<rect x="4" y="5" width="16" height="3"/><rect x="4" y="10" width="16" height="3"/><rect x="4" y="15" width="16" height="3"/>' },
    { key: 'rentals',   label: 'Sponsored', icon: '<path d="M12 4a8 8 0 0 0-8 8h2.5a5.5 5.5 0 1 1 1.6 3.9l-1.6 1.6A8 8 0 1 0 12 4zM4 19l4-4H4z"/>' },
    { key: 'lp',        label: 'LP',        icon: '<rect x="4" y="3" width="16" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8" stroke-width="1.5"/><line x1="8" y1="12" x2="16" y2="12" stroke-width="1.5"/><line x1="8" y1="16" x2="13" y2="16" stroke-width="1.5"/>' },
    { key: 'clients',   label: 'Clients',   icon: '<circle cx="9" cy="9" r="3.5"/><circle cx="16" cy="11" r="2.5"/><path d="M3 19c0-3 3-5 6-5s6 2 6 5zm10 0c0-2 2-3.5 4-3.5s4 1.5 4 3.5z"/>' },
  ];
  return `<nav class="bottom-nav"><div class="bottom-nav-inner">${items.map((it) => {
    const active = state.tab === it.key ? 'active' : '';
    return `<button class="nav-tab ${active}" data-tab="${it.key}"><svg viewBox="0 0 24 24">${it.icon}</svg>${it.label}</button>`;
  }).join('')}</div></nav>`;
}

function greetingForHour(h) {
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

// Map a client/broker source id to the .reg-chip color class
function clientChipClass(sourceId) {
  const map = {
    mira: 'c-mira',
    redline: 'c-redline',
    glass: 'c-glass',
    nightschool: 'c-nightschool',
    lowvolt: 'c-lowvolt',
  };
  return map[sourceId] || 'c-mira';
}

// Display the client short name on a recent-row chip
function clientShortLabel(sourceId) {
  const c = CLIENTS[sourceId];
  return c?.shortName || sourceId.toUpperCase();
}

// Date format used in the bubble greeting hero — "Friday · April 28"
function formatHomeDate(d) {
  const wd = d.toLocaleDateString(undefined, { weekday: 'long' });
  const md = d.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
  return `${wd} · ${md}`;
}

function listHouseCampaigns() {
  return isolateHouseCampaigns(store.list());
}

function homeView() {
  const recents = listHouseCampaigns().slice(0, 5);
  const now = new Date();
  const topRecent = recents[0]; // quick-action tiles act on this campaign

  const greeting = `
    <section class="panel h-greeting">
      <div class="h-greet-glow"></div>
      <div class="h-greet-time">${greetingForHour(now.getHours())}</div>
      <div class="h-greet-sub">${formatHomeDate(now)}</div>
    </section>`;

  const startBtn = `<button class="aero-btn" data-action="open-new-sheet">Start a new campaign ›</button>`;

  const tiles = `
    <div class="h-tasks">
      <button class="h-pill" data-tile="html"${topRecent ? ` data-id="${topRecent.id}"` : ''}>
        <div class="orb html"></div>
        <div class="verb">edit</div>
        <div class="nm">HTML</div>
      </button>
      <button class="h-pill" data-tile="lp"${topRecent ? ` data-id="${topRecent.id}"` : ''}>
        <div class="orb lp"></div>
        <div class="verb">create</div>
        <div class="nm">LPs</div>
      </button>
      <button class="h-pill" data-tile="gfx"${topRecent ? ` data-id="${topRecent.id}"` : ''}>
        <div class="orb gfx"></div>
        <div class="verb">plan</div>
        <div class="nm">Graphics</div>
      </button>
      <button class="h-pill" data-tile="push"${topRecent ? ` data-id="${topRecent.id}"` : ''}>
        <div class="orb push"></div>
        <div class="verb">send</div>
        <div class="nm">Push</div>
      </button>
    </div>`;

  const recentsBlock = `
    <section class="h-recent">
      <div class="h-recent-h">Recent · actions above run on top row</div>
      ${recents.length === 0
        ? '<p class="muted" style="font-size:12px">No campaigns yet — tap “Start a new campaign” above.</p>'
        : recents.map((c, i) => `
          <button class="h-recent-row ${i === 0 ? 'top' : ''} open-c" data-id="${c.id}" data-return-tab="home">
            <span class="reg-chip ${clientChipClass(c.sourceId)}">${escapeHtml(clientShortLabel(c.sourceId))}</span>
            <span class="h-recent-name">${escapeHtml(slugTitle(c.slug))}${c.meta?.sourceDocName ? `<span class="h-recent-src" style="display:block;font-size:10px;opacity:.6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📄 ${escapeHtml(c.meta.sourceDocName)}</span>` : ''}</span>
            <span class="h-recent-arr">›</span>
          </button>
        `).join('')}
    </section>`;

  return `<div class="home-column">${greeting}${startBtn}${tiles}${recentsBlock}</div>${newCampaignSheet()}${pickCampaignSheet()}`;
}

// Quick-action tile → which destination tab + human label
const TILE_DESTINATIONS = {
  html: { tab: 'editor', label: 'edit HTML',     verb: 'Edit',     orb: 'html' },
  lp:   { tab: 'step4',  label: 'create LPs',    verb: 'Create LPs for', orb: 'lp' },
  gfx:  { tab: 'editor', assist: 'caption', label: 'plan graphics', verb: 'Plan graphics for', orb: 'gfx' },
  push: { tab: 'step3p', label: 'send Push',     verb: 'Push',     orb: 'push' },
};

function selectedHouseCampaignId() {
  const id = state.activeCampaignId;
  if (!id) return null;
  const c = store.get(id);
  return c && isHouseCampaignRecord(c) ? id : null;
}

function pickCampaignSheet() {
  const tile = state.pickCampaignFor;
  if (!tile) return '';
  const dest = TILE_DESTINATIONS[tile];
  const all = listHouseCampaigns();
  const list = all.length === 0
    ? '<p class="muted" style="text-align:center;padding:18px 0">No campaigns yet — start one from Home first.</p>'
    : all.map((c, i) => `
        <button class="h-recent-row ${i === 0 ? 'top' : ''}" data-pick-campaign-id="${c.id}" type="button">
          <span class="reg-chip ${clientChipClass(c.sourceId)}">${escapeHtml(clientShortLabel(c.sourceId))}</span>
          <span class="h-recent-name">${escapeHtml(slugTitle(c.slug))}</span>
          <span class="h-recent-arr">›</span>
        </button>
      `).join('');
  return `
    <div class="sheet-overlay" data-pick-overlay>
      <div class="sheet" onclick="event.stopPropagation()">
        <div class="sheet-title" style="display:flex;align-items:center;justify-content:center;gap:8px">
          <span class="orb ${escapeAttr(dest.orb)}" style="width:18px;height:18px;border-radius:50%;display:inline-block;
            background:${dest.orb === 'html' ? 'radial-gradient(circle at 30% 25%, #9bd9f5, #2a8fdc 55%, #135ea5 100%)'
                       : dest.orb === 'lp' ? 'radial-gradient(circle at 30% 25%, #c5f0c8, #45ad65 55%, #226a3a 100%)'
                       : dest.orb === 'gfx' ? 'radial-gradient(circle at 30% 25%, #ffe2a3, #e09228 55%, #9d5f0f 100%)'
                       : 'radial-gradient(circle at 30% 25%, #e3cdf6, #8862c8 55%, #533a8c 100%)'};
            box-shadow:inset 0 1px 1px rgba(255,255,255,0.95), inset 0 -2px 3px rgba(0,40,80,0.28);"></span>
          ${escapeHtml(dest.verb)} which campaign?
        </div>
        <div class="sheet-sub">${escapeHtml(dest.label)} — pick one</div>
        <div style="margin-top:8px;max-height:60vh;overflow-y:auto;padding-right:2px">
          ${list}
        </div>
        <button class="sheet-cancel" data-action="close-pick-sheet">Cancel</button>
      </div>
    </div>`;
}

function slugTitle(slug) {
  return slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Derive a URL-safe campaign slug from an uploaded doc filename. */
function slugFromFilename(name) {
  return String(name || '')
    .replace(/\.[^.]+$/, '')       // drop extension
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')   // non-alphanumerics → hyphens
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Normalize a manually-typed slug — no extension-stripping (slugFromFilename
 *  would mangle a deliberate "v2.1-launch" thinking ".1-launch" is a file ext). */
function normalizeTypedSlug(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function newCampaignSheet() {
  if (!state.newSheetOpen) return '';

  // Loading state — shown while Claude extraction is in flight
  if (state.newSheetProcessing) {
    const stage = state.newSheetProcessingStage || 'Working…';
    const fileName = state.newSheetFileName || '';
    const slug = state.newSheetSlug || '';
    return `
      <div class="sheet-overlay">
        <div class="sheet sheet-loading" onclick="event.stopPropagation()">
          <div class="sheet-loader-spinner"></div>
          <div class="sheet-title" style="margin-top:6px">Processing document</div>
          <div class="sheet-sub">${escapeHtml(stage)}</div>
          <div class="sheet-loader-meta">
            ${slug ? `<div><span class="sheet-loader-k">slug</span> ${escapeHtml(slug)}</div>` : ''}
            ${fileName ? `<div><span class="sheet-loader-k">file</span> ${escapeHtml(fileName)}</div>` : ''}
            <div><span class="sheet-loader-k">client</span> ${escapeHtml(clientShortLabel(state.newSheetClient || 'mira'))}</div>
          </div>
          <div class="sheet-loader-tip">Claude is extracting subjects, body, links, and LP fields. This usually takes 10–30s for a typical email doc.</div>
        </div>
      </div>`;
  }

  const selected = state.newSheetClient || 'mira';
  const fileName = state.newSheetFileName || '';
  return `
    <div class="sheet-overlay" data-sheet-overlay>
      <div class="sheet" onclick="event.stopPropagation()">
        <div class="sheet-title">Start a new campaign</div>
        <div class="sheet-sub">pick client · enter slug · drop doc — everything else is editable in the campaign editor</div>

        <div class="sheet-field">
          <div class="sheet-field-lab">Client <span class="lab-aux">(change later in the editor to swap branding)</span></div>
          <div class="client-chips">
            ${Object.values(CLIENTS).map((c) => {
              const cls = clientChipClass(c.id);
              const sel = selected === c.id ? 'selected' : '';
              return `<button type="button" class="client-chip ${cls} ${sel}" data-pick-client="${c.id}">${escapeHtml(c.shortName)}</button>`;
            }).join('')}
          </div>
        </div>

        <div class="sheet-field">
          <div class="sheet-field-lab">Slug <span class="lab-aux">(blank = derived from filename)</span></div>
          <input type="text" id="sheet-slug" class="sheet-input" placeholder="campaign-slug" value="${escapeAttr(state.newSheetSlug || '')}" autocomplete="off" spellcheck="false">
        </div>

        <label class="sheet-dropzone ${fileName ? 'has-file' : ''}">
          <div class="sheet-doc-icon">DOC</div>
          <h3>${fileName ? escapeHtml(fileName) : 'Drop your .docx here'}</h3>
          <div class="browse">${fileName ? 'tap to choose a different file' : 'or tap to browse'}</div>
          <input type="file" id="sheet-docx" accept=".docx" />
        </label>
        <button type="button" class="aero-btn secondary" id="sheet-sample-btn">Use sample doc</button>

        <button class="aero-btn" id="sheet-process-btn">Process document ›</button>
        <button class="sheet-cancel" data-action="close-sheet">Cancel</button>
      </div>
    </div>`;
}

function campaignListOrder(a, b) {
  const ac = a.createdAt || '';
  const bc = b.createdAt || '';
  if (ac !== bc) return ac.localeCompare(bc);
  return String(a.id || '').localeCompare(String(b.id || ''));
}

function campaignMatchesFilter(c, filter) {
  const amOn = isWrittenFor(c, 'AM');
  const threeOn = isWrittenFor(c, '3P');
  const done = !!c.completedAt;
  if (filter === 'done') return done;
  if (filter === 'threep') return amOn && !threeOn && !done;
  if (filter === 'inflight') return !done;
  return true;
}

function campaignSearchHaystack(c) {
  const client = CLIENTS[c.sourceId];
  return [
    c.slug,
    slugTitle(c.slug),
    c.id,
    c.sourceId,
    clientShortLabel(c.sourceId),
    client?.displayName,
    c.meta?.sourceDocName,
  ].filter(Boolean).join(' ').toLowerCase();
}

function campaignMatchesSearch(c, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return true;
  return campaignSearchHaystack(c).includes(needle);
}

function visibleCampaigns() {
  return listHouseCampaigns()
    .slice()
    .sort(campaignListOrder)
    .filter((c) => campaignMatchesFilter(c, state.campaignFilter) && campaignMatchesSearch(c, state.campaignSearch));
}

function campaignWorkChipsHtml(c) {
  if (c.completedAt) {
    const tagged = WORK_LANES.filter((code) => isWrittenFor(c, code));
    if (!tagged.length) return '<span class="badge ok">completed</span>';
    return tagged.map((code) => `<span class="badge ok">${escapeHtml(code)}: approved</span>`).join(' ');
  }
  return WORK_LANES.map((code) => {
    const on = isWrittenFor(c, code);
    return `<button type="button" class="badge ${on ? 'ok' : ''}" data-track-id="${escapeAttr(c.id)}" data-track-code="${code}" title="${on ? 'Clear' : 'Mark as written for'} ${escapeAttr(code)}">${escapeHtml(code)}</button>`;
  }).join(' ');
}

function campaignsView() {
  const selected = state.campaignSelectedIds;
  const filtered = visibleCampaigns();
  const selCount = selected?.size || 0;
  const allSelected = selCount === filtered.length && filtered.length > 0;
  const emptyCopy = listHouseCampaigns().some((c) => campaignMatchesFilter(c, state.campaignFilter))
    ? 'No campaigns match this search.'
    : 'No campaigns in this filter.';
  return `<section class="panel campaigns-page">
    <div class="camp-head">
      <h3>Campaigns</h3>
      <button type="button" class="btn primary camp-new" data-action="open-new-sheet">New Campaign</button>
    </div>
    <div class="camp-filters" role="tablist" aria-label="Campaign filters">
      ${['all', 'inflight', 'threep', 'done'].map((f) => {
        const label = f === 'all' ? 'All' : f === 'inflight' ? 'In flight' : f === 'threep' ? '3P pending' : 'Done';
        return `<button type="button" class="tab ${state.campaignFilter === f ? 'on' : ''} campaign-filter" role="tab" aria-selected="${state.campaignFilter === f}" data-filter="${f}">${label}</button>`;
      }).join('')}
    </div>
    <label class="camp-search-wrap">
      <span class="visually-hidden">Search campaigns</span>
      <input type="search" id="campaigns-search" class="camp-search" placeholder="Search name or client" value="${escapeAttr(state.campaignSearch || '')}" autocomplete="off">
    </label>
    ${selCount ? `<div class="camp-bulk" role="toolbar" aria-label="Bulk campaign actions">
      <span class="camp-bulk-count">${selCount} selected</span>
      <label class="camp-bulk-all"><input type="checkbox" id="campaigns-select-all" ${allSelected ? 'checked' : ''}> Select all</label>
      <button type="button" class="qa-tbtn" id="campaigns-clear-sel">Clear</button>
    </div>` : ''}
    <p class="muted camp-empty" ${filtered.length ? 'hidden' : ''}>${emptyCopy}</p>
    ${filtered.map((c) => {
      const chips = campaignWorkChipsHtml(c);
      const isChecked = selected?.has(c.id);
      const name = slugTitle(c.slug);
      const client = clientShortLabel(c.sourceId);
      const completeLabel = c.completedAt ? 'Reopen' : 'Mark complete';
      return `
        <article class="list-item camp-row" data-search="${escapeAttr(campaignSearchHaystack(c))}">
          <div class="camp-row-main">
            <input type="checkbox" class="campaign-select-check" data-campaign-select="${escapeAttr(c.id)}" ${isChecked ? 'checked' : ''} aria-label="Select ${escapeAttr(name)}">
            <button type="button" class="camp-id open-c" data-id="${c.id}" title="${escapeAttr(`${name} · ${client}`)}">
              <span class="camp-name">${escapeHtml(c.slug)}</span>
              <span class="camp-client">${escapeHtml(client)}${c.meta?.sourceDocName ? ` · ${escapeHtml(c.meta.sourceDocName)}` : ''}</span>
            </button>
            <span class="camp-status ${c.completedAt ? 'done' : 'live'}">${c.completedAt ? 'Done' : 'Open'}</span>
            <button type="button" class="btn camp-open-btn open-c" data-id="${c.id}">Open</button>
            <div class="camp-desktop-actions">
              <button type="button" class="btn ${c.completedAt ? 'green' : ''}" data-campaign-complete="${escapeAttr(c.id)}" title="${c.completedAt ? 'Move out of Done' : 'Move to Done'}">${c.completedAt ? 'Completed' : 'Mark completed'}</button>
              <button type="button" class="btn campaign-delete" data-campaign-delete="${escapeAttr(c.id)}" title="Remove from local storage">Delete</button>
            </div>
          </div>
          <div class="camp-row-meta">
            <div class="camp-lanes">${chips}</div>
            <details class="camp-more">
              <summary class="camp-more-btn" aria-label="More actions for ${escapeAttr(name)}">⋯</summary>
              <div class="camp-more-menu">
                <button type="button" data-campaign-complete="${escapeAttr(c.id)}">${completeLabel}</button>
                <button type="button" class="danger campaign-delete" data-campaign-delete="${escapeAttr(c.id)}">Delete</button>
              </div>
            </details>
          </div>
        </article>`;
    }).join('')}
  </section>`;
}

function clientsView() {
  return `<div class="qa-column ws-page">
    <section class="panel clients-registry">${clientsRegistryView()}</section>
  </div>`;
}

function clientsRegistryView() {
  const houseClients = Object.values(CLIENTS);
  const prospectLists = Object.values(LISTS).filter((l) => l.kind === 'prospect');
  const LIST_COLOR = { setlist: '#1f8fd8', bside: '#6b4e9b', backstage: '#c45a1a' };
  const sel = state.registryDetail;
  const field = (id, label, value, extra = '') =>
    `<label class="qa-label">${label}<input id="${id}" class="qa-input" value="${escapeAttr(value || '')}" ${extra}></label>`;
  const colorField = (id, label, value) => {
    const hex = normalizeHexColor(value);
    return `<label class="qa-label">${label}
      <span class="reg-color-row">
        <input id="${id}" class="qa-input qa-input-color" type="color" value="${escapeAttr(hex)}" aria-label="${escapeAttr(label)} swatch">
        <input id="${id}-hex" class="qa-input mono" value="${escapeAttr(hex)}" maxlength="7" spellcheck="false" aria-label="${escapeAttr(label)} hex">
      </span>
    </label>`;
  };

  function pill(code, color, extra = '') {
    return `<span class="reg-code-pill" style="background:${color || '#1a2030'}" ${extra}>${escapeHtml(code)}</span>`;
  }

  const houseRows = houseClients.map((c) => {
    const on = sel?.type === 'client' && sel.id === c.id;
    return `
      <button class="reg-row ${on ? 'on' : ''}" data-client-id="${escapeAttr(c.id)}" type="button">
        ${pill((c.shortName || c.id).toUpperCase(), c.brandColor)}
        <span class="reg-row-name">${escapeHtml(c.displayName)}</span>
      </button>`;
  }).join('');

  const prospectRows = prospectLists.map((l) => {
    const on = sel?.type === 'list' && sel.id === l.id;
    return `
      <button class="reg-row ${on ? 'on' : ''}" data-list-id="${escapeAttr(l.id)}" type="button">
        ${pill((l.shortCode || l.id).toUpperCase(), LIST_COLOR[l.id] || '#135ea5')}
        <span class="reg-row-name">${escapeHtml(l.displayName)}</span>
      </button>`;
  }).join('');

  const codes = activeThreePCodes();
  const CODE_COLOR = '#1a2030';
  const codeRows = codes.map((code) => {
    const on = sel?.type === 'code' && sel.id === code;
    return `
      <button class="reg-row ${on ? 'on' : ''}" data-code="${escapeAttr(code)}" type="button">
        ${pill(code, CODE_COLOR)}
        <span class="reg-row-name">${escapeHtml(code)}</span>
      </button>`;
  }).join('');

  let editor = `
    <div class="ws-empty" style="padding:28px 16px">
      <strong>Edit branding</strong>
      <p>Pick an artist, prospect list, or 3P code. Changes save as you type.</p>
    </div>`;

  if (state.regOnboard) {
    editor = `
      <h3>Onboard artist</h3>
      ${field('reg-new-name', 'Name', '', 'placeholder="Harbor Kids"')}
      ${field('reg-new-short', 'Short code', '', 'placeholder="HK" maxlength="8"')}
      ${colorField('reg-new-color', 'Brand color', '#2a8fdc')}
      ${field('reg-new-addr1', 'Address line 1', '', 'placeholder="PO Box 2046"')}
      ${field('reg-new-addr2', 'Address line 2', '', 'placeholder="Suite 100"')}
      ${field('reg-new-city', 'City', '', 'placeholder="Austin, TX"')}
      <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
        <button type="button" class="btn primary" id="reg-onboard-save">Add artist</button>
        <button type="button" class="btn" id="reg-onboard-cancel">Cancel</button>
      </div>`;
  } else if (state.regAddCode) {
    editor = `
      <h3>Add 3P code</h3>
      ${field('vc-add-input', 'Code', '', 'placeholder="CODE" maxlength="8" style="text-transform:uppercase"')}
      <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
        <button type="button" class="btn primary" id="vc-add-btn">Add code</button>
        <button type="button" class="qa-tbtn" id="vc-reset-btn">Reset defaults</button>
        <button type="button" class="btn" id="reg-code-cancel">Cancel</button>
      </div>`;
  } else if (sel?.type === 'client' && CLIENTS[sel.id]) {
    const c = CLIENTS[sel.id];
    editor = `
      <div class="reg-edit-head">${pill((c.shortName || c.id).toUpperCase(), c.brandColor)}
        <div><strong>${escapeHtml(c.displayName)}</strong><div class="muted">${escapeHtml(c.id)}</div></div>
      </div>
      ${clientRegistryPreview(c, pill)}
      <div class="reg-edit-grid">
        ${field('reg-display', 'Client name', c.displayName)}
        ${field('reg-short', 'Abbreviation', c.shortName)}
        ${field('reg-url', 'Client URL', c.url || defaultClientUrl(c.id, c.domain))}
        ${field('reg-sender', 'Sender', c.senderName)}
        ${field('reg-signoff', 'Sign-off', c.signoffGreeting)}
        ${field('reg-addr1', 'Address line 1', c.addressLine1 || '')}
        ${field('reg-addr2', 'Address line 2', c.addressLine2 || '')}
        ${field('reg-city', 'City', c.city || String(c.footerAddress || '').replace(/<br>/g, ', ').replace(/<[^>]+>/g, ''))}
        ${colorField('reg-color', 'Brand color', c.brandColor || '#6b4e9b')}
      </div>
      <p class="qa-help">Used across campaigns, LP hero, and buttons. Saved locally.</p>`;
  } else if (sel?.type === 'list' && LISTS[sel.id]) {
    const l = LISTS[sel.id];
    editor = `
      <div class="reg-edit-head">${pill((l.shortCode || l.id).toUpperCase(), LIST_COLOR[l.id] || '#135ea5')}
        <div><strong>${escapeHtml(l.displayName)}</strong><div class="muted">${escapeHtml(l.kind)} · ${escapeHtml(l.id)}</div></div>
      </div>
      ${listRegistryPreview(l, LIST_COLOR[l.id] || '#135ea5', pill)}
      <div class="reg-edit-grid">
        ${field('reg-list-name', 'Display name', l.displayName)}
        ${field('reg-list-code', 'Short code', l.shortCode)}
        ${field('reg-list-footer', 'Footer line', l.addressFooter || '')}
      </div>
      <p class="qa-help">Wordmark and footer copy used when stamping sponsored HTML.</p>`;
  } else if (sel?.type === 'code' && codes.includes(sel.id)) {
    const code = sel.id;
    editor = `
      <div class="reg-edit-head">${pill(code, CODE_COLOR)}
        <div><strong>${escapeHtml(code)}</strong><div class="muted">3P vendor code</div></div>
      </div>
      ${codeRegistryPreview(code, pill, CODE_COLOR)}
      <div class="reg-edit-grid">
        ${field('reg-code', 'Code', code, 'maxlength="8" style="text-transform:uppercase"')}
      </div>
      <p class="qa-help">Export filename suffix. Saved on blur.</p>
      <button type="button" class="btn" id="reg-code-del">Remove code</button>`;
  }

  return `
    <div class="reg-wrap">
      <div class="reg-split">
        <div class="reg-index">
          <h2 class="reg-title">Registry</h2>
          <div class="reg-section-header">
            <span class="reg-section-label">Artists</span>
            <span class="reg-section-count">${houseClients.length}</span>
          </div>
          <div class="reg-list">${houseRows}
            <button class="reg-row reg-row-add ${state.regOnboard ? 'on' : ''}" id="reg-onboard-btn" type="button">
              <span class="reg-code-pill" style="background:#2c8d10">+</span>
              <span class="reg-row-name">Artist</span>
            </button>
          </div>
          <div class="reg-section-header">
            <span class="reg-section-label">Prospect Lists</span>
            <span class="reg-section-count">${prospectLists.length}</span>
          </div>
          <div class="reg-list">${prospectRows}</div>
          <div class="reg-section-header">
            <span class="reg-section-label">3P codes</span>
            <span class="reg-section-count">${codes.length}</span>
          </div>
          <div class="reg-list">${codeRows}
            <button class="reg-row reg-row-add ${state.regAddCode ? 'on' : ''}" id="reg-add-code-btn" type="button">
              <span class="reg-code-pill" style="background:#1a2030">+</span>
              <span class="reg-row-name">Code</span>
            </button>
          </div>
        </div>
        <aside class="reg-editor ws-stage">${editor}</aside>
      </div>
    </div>`;
}

function clientRegistryPreview(c, pill) {
  const color = normalizeHexColor(c.brandColor);
  const short = (c.shortName || c.id || '').toUpperCase();
  const name = c.displayName || '';
  const url = c.url || defaultClientUrl(c.id, c.domain);
  return `
    <div id="reg-preview" class="reg-preview" data-kind="client" aria-live="polite">
      <div class="reg-preview-row">
        ${pill(short, color)}
        <span class="reg-preview-name" data-rp="name">${escapeHtml(name)}</span>
      </div>
      <div class="reg-preview-from">From <strong data-rp="sender">${escapeHtml(c.senderName || '')}</strong></div>
      <div class="reg-preview-signoff" data-rp="signoff">${escapeHtml(c.signoffGreeting || '')}</div>
      <span class="reg-preview-cta" data-rp="cta" style="background:${escapeAttr(color)}">Listen now</span>
      <a class="reg-preview-url" data-rp="url" href="${escapeAttr(url)}">${escapeHtml(url)}</a>
      <div class="reg-preview-foot">
        <div class="reg-preview-copy">&copy; 2026 <span data-rp="org-copy">${escapeHtml(name)}</span> · Aftertone Media</div>
        <div class="reg-preview-addr">
          <div data-rp="org">${escapeHtml(name)}</div>
          <div data-rp="addr1"${c.addressLine1 ? '' : ' hidden'}>${escapeHtml(c.addressLine1 || '')}</div>
          <div data-rp="addr2"${c.addressLine2 ? '' : ' hidden'}>${escapeHtml(c.addressLine2 || '')}</div>
          <div data-rp="city">${escapeHtml(c.city || '')}</div>
        </div>
        <div class="reg-preview-notice">You're receiving this because you subscribed to <span data-rp="org-notice">${escapeHtml(name)}</span> updates from Aftertone Media.</div>
        <div class="reg-preview-links">
          <span>View in browser</span>
          <strong>Unsubscribe</strong>
        </div>
      </div>
    </div>`;
}

function listRegistryPreview(l, color, pill) {
  const code = (l.shortCode || l.id || '').toUpperCase();
  return `
    <div id="reg-preview" class="reg-preview" data-kind="list" aria-live="polite">
      <div class="reg-preview-row">
        ${pill(code, color)}
        <span class="reg-preview-name" data-rp="name">${escapeHtml(l.displayName || '')}</span>
      </div>
      <div class="reg-preview-foot" data-rp="footer">${escapeHtml(l.addressFooter || '')}</div>
    </div>`;
}

function codeRegistryPreview(code, pill, color) {
  return `
    <div id="reg-preview" class="reg-preview" data-kind="code" aria-live="polite">
      <div class="reg-preview-row">
        ${pill(code, color)}
        <span class="reg-preview-path" data-rp="path">-am-${escapeHtml(String(code).toLowerCase())}</span>
      </div>
    </div>`;
}

function refreshRegistryPreview() {
  const root = document.getElementById('reg-preview');
  if (!root) return;
  const setText = (key, text) => {
    const n = root.querySelector(`[data-rp="${key}"]`);
    if (n) n.textContent = text;
  };
  const kind = root.dataset.kind;
  if (kind === 'client') {
    const name = document.getElementById('reg-display')?.value || '';
    const short = (document.getElementById('reg-short')?.value || '').toUpperCase();
    const sender = document.getElementById('reg-sender')?.value || '';
    const signoff = document.getElementById('reg-signoff')?.value || '';
    const city = document.getElementById('reg-city')?.value || '';
    const addr1 = document.getElementById('reg-addr1')?.value || '';
    const addr2 = document.getElementById('reg-addr2')?.value || '';
    const color = normalizeHexColor(
      document.getElementById('reg-color')?.value || document.getElementById('reg-color-hex')?.value,
    );
    const url = document.getElementById('reg-url')?.value || '';
    const pill = root.querySelector('.reg-code-pill');
    if (pill) {
      pill.textContent = short;
      pill.style.background = color;
    }
    setText('name', name);
    setText('sender', sender);
    setText('signoff', signoff);
    setText('org', name);
    setText('org-copy', name);
    setText('org-notice', name);
    setText('addr1', addr1);
    setText('addr2', addr2);
    const addr1El = root.querySelector('[data-rp="addr1"]');
    if (addr1El) addr1El.hidden = !addr1;
    const addr2El = root.querySelector('[data-rp="addr2"]');
    if (addr2El) addr2El.hidden = !addr2;
    setText('city', city);
    setText('url', url);
    const urlEl = root.querySelector('[data-rp="url"]');
    if (urlEl && urlEl.tagName === 'A') urlEl.setAttribute('href', url || '#');
    const cta = root.querySelector('[data-rp="cta"]');
    if (cta) cta.style.background = color;
  } else if (kind === 'list') {
    const name = document.getElementById('reg-list-name')?.value || '';
    const code = (document.getElementById('reg-list-code')?.value || '').toUpperCase();
    const footer = document.getElementById('reg-list-footer')?.value || '';
    setText('name', name);
    const pill = root.querySelector('.reg-code-pill');
    if (pill) pill.textContent = code;
    setText('footer', footer);
  } else if (kind === 'code') {
    const code = (document.getElementById('reg-code')?.value || '').toUpperCase();
    const pill = root.querySelector('.reg-code-pill');
    if (pill) pill.textContent = code;
    setText('path', `-am-${code.toLowerCase()}`);
  }
}

function persistClientPatch(id, patch) {
  const rec = CLIENTS[id];
  if (!rec) return;
  if (patch.brandColor) patch.brandColor = normalizeHexColor(patch.brandColor, rec.brandColor || '#6b4e9b');
  if (patch.url != null) {
    const next = String(patch.url).trim();
    patch.url = next || defaultClientUrl(rec.id, rec.domain);
  }
  Object.assign(rec, patch);
  if (patch.displayName) rec.signatureLine1 = patch.displayName;
  if (patch.brandColor) {
    rec.buttonColor = patch.brandColor;
    rec.linkColor = patch.brandColor;
    rec.logoPath = `https://placehold.co/400x120/${String(patch.brandColor).replace('#', '')}/ffffff.png?text=${encodeURIComponent(rec.shortName || rec.id)}`;
  }
  rebuildHouseFooterHtml(rec);
  const extra = [...(store.meta.get('extraClients') || [])];
  const ei = extra.findIndex((r) => r.id === id);
  if (ei >= 0) extra[ei] = rec;
  if (ei >= 0) store.meta.set('extraClients', extra);
  const ov = { ...(store.meta.get('clientOverrides') || {}) };
  ov[id] = { ...(ov[id] || {}), ...patch };
  store.meta.set('clientOverrides', ov);
}

function persistListPatch(id, patch) {
  const rec = LISTS[id];
  if (!rec) return;
  Object.assign(rec, patch);
  const ov = { ...(store.meta.get('listOverrides') || {}) };
  ov[id] = { ...(ov[id] || {}), ...patch };
  store.meta.set('listOverrides', ov);
}

function commitLpFields(c) {
  if (!c) return c;
  applyLpDraftToCampaign(c, {
    headline: document.getElementById('lp-headline')?.value || '',
    subhead: document.getElementById('lp-subhead')?.value || '',
    supportingCopy: document.getElementById('lp-copy')?.value || '',
    ctaLabel: document.getElementById('lp-cta-label')?.value || '',
    ctaUrl: document.getElementById('lp-cta-url')?.value || '',
  });
  return c;
}

function refreshLpPreview(c, { snapTop = false } = {}) {
  const iframe = document.getElementById('lp-preview');
  if (!iframe || !c) return;
  let y = 0;
  if (!snapTop) {
    try { y = iframe.contentWindow?.scrollY || Number(iframe.dataset.lpScroll || 0); }
    catch { y = Number(iframe.dataset.lpScroll || 0); }
  }
  iframe.dataset.lpScroll = String(y);
  iframe.onload = () => {
    try {
      const win = iframe.contentWindow;
      if (!win) return;
      win.scrollTo(0, snapTop ? 0 : y);
      win.addEventListener('scroll', () => {
        iframe.dataset.lpScroll = String(win.scrollY || 0);
      }, { passive: true });
    } catch { /* unique origin */ }
  };
  iframe.srcdoc = renderLandingPageHtml(lpDraftFromCampaign(c), { preview: true });
}

function lpView() {
  const rows = listHouseCampaigns();
  const c = activeCampaign() || rows[0] || null;
  if (c && state.activeCampaignId !== c.id) state.activeCampaignId = c.id;
  if (!c) {
    return `
    <div class="qa-column" style="max-width:1180px;gap:10px">
      <section class="panel qa-panel">
        <div class="qa-panel-head">
          <h2>LP · Landing page</h2>
          <span class="qa-step-chip">from campaign extract</span>
        </div>
        <p class="qa-help">No campaigns yet. Start one from Home so this tab can reuse the extracted headline, copy, and links.</p>
      </section>
    </div>`;
  }
  hydrateSampleLp(c);
  quickSave(c);
  const draft = lpDraftFromCampaign(c);
  const preview = renderLandingPageHtml(draft, { preview: true });
  const options = rows.map((row) =>
    `<option value="${escapeAttr(row.id)}" ${row.id === c.id ? 'selected' : ''}>${escapeHtml(clientShortLabel(row.sourceId))} · ${escapeHtml(row.slug)}</option>`
  ).join('');
  return `
    <div class="qa-column" style="max-width:1180px;gap:10px">
      <section class="panel qa-panel">
        <div class="qa-panel-head">
          <h2>LP · Landing page</h2>
          <span class="qa-step-chip">one Aftertone template</span>
        </div>
        <p class="qa-help">Fields start from the Word extract already on the campaign. Hero art follows the selected artist. Edit here, preview live, export HTML. Nothing is published.</p>
        <div class="qa-field">
          <div class="qa-flab"><span class="lab">Campaign</span><span class="auto">same object as the editor</span></div>
          <select id="lp-campaign" class="qa-input">${options}</select>
        </div>
        <div class="lp-workspace">
          <div class="lp-form">
            <div class="qa-field">
              <div class="qa-flab"><span class="lab">Headline</span></div>
              <input id="lp-headline" class="qa-input" value="${escapeAttr(draft.headline)}" placeholder="Page headline">
            </div>
            <div class="qa-field">
              <div class="qa-flab"><span class="lab">Subhead</span></div>
              <input id="lp-subhead" class="qa-input" value="${escapeAttr(draft.subhead)}" placeholder="Supporting line">
            </div>
            <div class="qa-field">
              <div class="qa-flab"><span class="lab">Supporting copy</span></div>
              <textarea id="lp-copy" class="qa-input" rows="8" placeholder="Landing page body">${escapeHtml(draft.supportingCopy)}</textarea>
            </div>
            <div class="qa-row-split">
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">CTA label</span></div>
                <input id="lp-cta-label" class="qa-input" value="${escapeAttr(draft.ctaLabel)}" placeholder="Listen now">
              </div>
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">CTA URL</span></div>
                <input id="lp-cta-url" class="qa-input mono" value="${escapeAttr(draft.ctaUrl)}" placeholder="https://…">
              </div>
            </div>
            <div class="row" style="gap:8px;margin-top:8px">
              <button type="button" class="btn primary" id="lp-export-btn">Export HTML</button>
            </div>
          </div>
          <div class="lp-preview-col">
            <div class="qa-flab"><span class="lab">Live preview</span><span class="auto">${escapeHtml(draft.artistName)}</span></div>
            <iframe id="lp-preview" class="lp-preview-frame" sandbox="allow-same-origin" srcdoc="${escapeAttr(preview)}"
              title="Landing page preview"></iframe>
          </div>
        </div>
      </section>
    </div>
  `;
}


function progressView(c) {
  if (!c) return `<section class="panel"><p class="muted">Open a campaign first from Home or Campaigns.</p></section>`;
  const steps = c.phaseState?.steps || {};
  const stepNav = `
    <div class="row" style="margin-bottom:14px;flex-wrap:wrap">
      <button class="tab" data-tab="step1">Step 1 · Upload</button>
      <button class="tab" data-tab="step2">Step 2 · QA1</button>
      <button class="tab" data-tab="editor">Step 3 · Email editor</button>
      <button class="tab" data-tab="step4">Step 4 · LP run</button>
      <button class="tab" data-tab="step5">Step 5 · Graphics &amp; captions</button>
      <button class="tab" data-tab="step3p">3P Export</button>
    </div>`;
  return `<section class="panel"><h3>Progress · ${escapeHtml(c.slug)}</h3>
    ${stepNav}
    ${Object.entries(steps).map(([k,v]) => {
      const status = v.done
        ? '<span class="badge ok">done</span>'
        : v.gated
          ? '<span class="badge">gated</span>'
          : '<span class="badge warn">pending</span>';
      return `<div class="list-item">
        <div class="row" style="justify-content:space-between">
          <div><strong>${k}</strong> ${status}</div>
          <button class="btn mark-step" data-step="${k}" data-done="${v.done ? '1':'0'}">${v.done ? 'Undo':'Mark done'}</button>
        </div>
      </div>`;
    }).join('')}
    <div class="row" style="margin-top:14px">
      <button class="btn green" id="approve-campaign-btn">Approve campaign · lift 3P gates</button>
      <button class="btn primary" id="run-lp-btn">Run LP creation</button>
    </div>
  </section>`;
}

function editorView(c) {
  if (!c) return `<section class="panel"><p class="muted">Open a campaign first from Home or Campaigns.</p></section>`;
  const isLgOmg = c.sourceId === 'lg_omg';

  // Bounce the variantKey off OHF if the current client doesn't allow it
  // (OHF is LG-OMG only). Default to HF.
  if (state.variantKey === 'OHF' && !isLgOmg) state.variantKey = 'HF';

  // Lazy-init the 3P preview code (the editor's 3P tab cycles through these)
  if (!state.previewThreePCode) state.previewThreePCode = activeThreePCodes()[0];

  ensureVariant(c, state.variantKey);

  // Build render opts based on what variant we're showing
  const previewOpts = { includeFullDocument: false };
  if (state.variantKey === 'AM') previewOpts.destId = state.previewAmDestId;
  if (state.variantKey === '3P') previewOpts.threePCode = state.previewThreePCode;
  const resolvedPreview = render(c, state.variantKey, previewOpts);

  // Per-client variant tab list — drop OHF when client isn't LG-OMG.
  // 3P stays so the editor can preview each 3P-code routing of the same creative.
  const availableVariants = ['HF', ...(isLgOmg ? ['OHF'] : []), 'AM', '3P'];

  // ---- Computed bits ----
  const subjects = c.base.subjects || [];
  const selectedSubjectId = c.base.defaultSubjectId || subjects[0]?.id;
  const type = c.type || 'video';
  const enabledCodes = new Set(c.lpConfig.listCodes || []);
  const workChips = campaignWorkChipsHtml(c);

  const subjectPicker = subjects.length === 0
    ? '<p class="qa-help">No subjects yet. Add one to continue.</p>'
    : subjects.map((s) => `
        <button class="qa-subj-row ${s.id === selectedSubjectId ? 'picked' : ''}" data-pick-subject="${s.id}">
          <div class="qa-subj-check"></div>
          <div class="qa-subj-text">${escapeHtml(s.text || '')}</div>
        </button>
      `).join('');

  const listChips = ['HF', 'OHF', 'AM'].map((code) => {
    const ohfDisabled = code === 'OHF' && !isLgOmg;
    const cls = ohfDisabled ? 'disabled' : (enabledCodes.has(code) ? 'on' : '');
    return `<button class="qa-list-chip ${cls}" ${ohfDisabled ? 'disabled' : ''} data-toggle-listcode="${code}">${code}</button>`;
  }).join('');

  const ret = editorReturnContext();

  return `
    <div class="qa-column" style="max-width:1180px;gap:10px">
      <!-- ONE-CARD editor — every section lives inside this single .qa-panel,
           separated by .ed-section dividers + headers (not stacked glass cards).
           Reached from Recents / Campaigns / quick-action tiles. -->

      <section class="panel qa-panel">
        <button type="button" class="ed-back-link" data-tab="${ret.tab}">${escapeHtml(ret.label)}</button>
        <div class="qa-panel-head">
          <h2>Editor · ${escapeHtml(c.slug)}</h2>
          <span class="qa-step-chip">edit campaign object</span>
        </div>

        <!-- Variant selector — compact bar, not its own card -->
        <div class="ed-variant-bar">
          <span class="ed-variant-label">Variant</span>
          ${availableVariants.map(v => {
            const onCls = state.variantKey === v ? 'on' : '';
            return `<button class="tab ${onCls} pick-variant" data-v="${v}">${v}</button>`;
          }).join('')}
          <span class="muted">Previewing <strong>${state.variantKey}</strong></span>
          <button type="button" class="qa-tbtn" id="ed-export-html-btn"
                  title="Download the full canonical email HTML for this variant ${state.variantKey === 'AM' ? `(IC vs TLD = whichever you have selected in the preview)` : state.variantKey === '3P' ? `(uses the 3P code in the preview cycler)` : ``}">
            ⬇ Export HTML
          </button>
          <button type="button" class="qa-tbtn" id="ed-export-am-both-btn" title="Zip with AM-Setlist and AM-B-Side HTML">
            ⬇ AM Setlist + TLD
          </button>
          <button type="button" class="qa-tbtn" id="ed-export-all-3p-btn" title="Zip with all 11 3P vendor HTML files">
            ⬇ All 3P
          </button>
          <span class="row" style="gap:5px;margin-left:auto;flex-wrap:wrap;align-items:center">
            <span class="muted" style="font-size:11px">${c.completedAt ? 'Approved' : 'Written for'}</span>
            ${workChips}
          </span>
        </div>

        <!-- Claude assist — render a generator inline, preloaded with this campaign -->
        <div class="row" style="gap:8px;padding:2px 0 8px;flex-wrap:wrap;align-items:center">
          <span class="muted" style="font-size:12px">Claude assist:</span>
          <button type="button" class="qa-tbtn ${state.editorAssist === 'pitch' ? 'on' : ''}" data-open-tool="pitch" data-id="${c.id}">✎ Vendor pitch</button>
          <button type="button" class="qa-tbtn ${state.editorAssist === 'caption' ? 'on' : ''}" data-open-tool="caption" data-id="${c.id}">✎ Graphic caption</button>
          <button type="button" class="qa-tbtn" id="editor-lp-btn">Edit LP</button>
        </div>
        ${state.editorAssist ? `
          <div class="ed-assist">
            ${state.editorAssist === 'pitch' ? pitchView(state, { embedded: true }) : captionView(state, { embedded: true })}
          </div>` : ''}

        <div class="ed-grid">
          <!-- LEFT column — every field on the campaign object -->
          <div class="ed-fields">

            <div class="ed-section">
              <div class="ed-section-h">
                <h3>Campaign basics</h3>
                <button type="button" class="qa-amt-chip" id="ed-export-ai-bundle-btn"
                  title="Zip: all HTML variants (HF, AM Setlist/TLD, 11×3P) + ai-brief.md for graphic captions">
                  ↓ AI bundle
                </button>
              </div>

              <div class="qa-field">
                <div class="qa-flab">
                  <span class="lab">Title</span>
                  <span class="auto">${c.titleOverride ? 'overridden — ↺ revert' : `click to edit · ${state.variantKey} routing`}</span>
                </div>
                ${state.editingTitle
                  ? `<div class="qa-tp qa-tp-editing">
                      <input id="ed-title-override" class="qa-tp-edit-input"
                             value="${escapeAttr(c.titleOverride || buildTitle(c, state.variantKey))}"
                             placeholder="${escapeAttr(buildTitle(c, state.variantKey))}">
                      <button type="button" class="qa-tbtn primary" id="ed-title-confirm" title="Save (Enter)">✓</button>
                      ${c.titleOverride ? `<button type="button" class="qa-tbtn" id="ed-title-revert" title="Discard override">↺</button>` : ''}
                    </div>`
                  : `<div class="qa-tp" id="ed-title-chip" data-edit-title role="button" tabindex="0"
                         title="Click to edit the title">${qaTitlePreview(c, state.variantKey)}</div>`}
              </div>

              <div class="qa-row-split">
                <div class="qa-field qa-half">
                  <div class="qa-flab"><span class="lab">Slug</span><span class="auto">filename + title</span></div>
                  <input id="ed-slug" class="qa-input mono" value="${escapeAttr(c.slug)}" placeholder="campaign-slug">
                </div>
                <div class="qa-field qa-half">
                  <div class="qa-flab"><span class="lab">Client</span><span class="auto">swaps logo, signature, footer, house list</span></div>
                  <select id="ed-source" class="qa-input">
                    ${Object.values(CLIENTS).map((cl) => `
                      <option value="${escapeAttr(cl.id)}" ${cl.id === c.sourceId ? 'selected' : ''}>${escapeHtml(cl.shortName)} · ${escapeHtml(cl.displayName)}</option>
                    `).join('')}
                  </select>
                </div>
              </div>

              <div class="qa-field">
                <div class="qa-flab"><span class="lab">Type</span></div>
                <div class="qa-amt-row">
                  <button class="qa-type-chip ${type === 'video' ? 'on' : ''}" data-set-type="video">▶ Video</button>
                  <button class="qa-type-chip ${type === 'sidebar' ? 'on' : ''}" data-set-type="sidebar">📰 Sidebar</button>
                  <button class="qa-type-chip ${c.graphic?.heroLed ? 'on' : ''}" data-toggle-hero-led title="CTA-linked masthead above the client logo — works with either Video or Sidebar below it">🎯 Hero-led</button>
                </div>
              </div>

              <div class="qa-row-split">
                <div class="qa-field qa-half">
                  <div class="qa-flab"><span class="lab">Greeting fallback</span><span class="auto">no comma — comma is in the template</span></div>
                  <input id="ed-greeting" class="qa-input" value="${escapeAttr(normalizeGreetingFallback(c.base.greeting) || 'Friend')}" placeholder="Patriot">
                </div>
                <div class="qa-field qa-half">
                  <div class="qa-flab"><span class="lab">Preview text</span><span class="auto">inbox preview</span></div>
                  <input id="ed-preview-text" class="qa-input" value="${escapeAttr(c.base.previewText || '')}" placeholder="First 90 chars of body">
                </div>
              </div>
            </div>

            <details class="ed-section" open>
              <summary class="ed-section-h"><h3>Subjects</h3><span class="ed-section-tag blue">${subjects.length} · pick 1</span><span class="ed-section-chev">▾</span></summary>
              <div class="ed-section-body">
                <div class="qa-subj">
                  ${subjectPicker}
                  <button class="qa-subj-add" id="qa-add-subject-btn">+ Add subject</button>
                </div>
              </div>
            </details>

            <details class="ed-section">
              <summary class="ed-section-h"><h3>Graphic</h3>${(() => {
                const hasGfx = !!(c.graphic?.ftpUrl && !c.graphic?.isPlaceholder);
                if (hasGfx) return '<span class="ed-section-tag">done</span>';
                if (c.graphic?.isPlaceholder) return '<span class="ed-section-tag amber">placeholder</span>';
                return '<span class="ed-section-tag amber">none</span>';
              })()}<span class="ed-section-chev">▾</span></summary>
              <div class="ed-section-body">
                ${(() => {
                  // Type chip up top is the single source of truth — sidebar
                  // (type=sidebar) ⇄ roadblock (type=video). graphic.format
                  // gets sync'd to match in the data-set-type click handler.
                  const explicit = c.graphic?.format;
                  const isVideo = !!(c.lpConfig?.youtubeUrl || c.type === 'video');
                  const effective = explicit || (isVideo ? 'roadblock-16-9' : 'sidebar-321-400');
                  const layoutLabel = effective === 'roadblock-16-9' ? 'Roadblock (16:9 video still)' : 'Sidebar (right-floated portrait)';
                  const hasUpload = !!(c.graphic?.ftpUrl && !c.graphic?.isPlaceholder);
                  const ftpPlaceholder = effective === 'roadblock-16-9'
                    ? EXAMPLE_VIDEO_GRAPHIC_URL
                    : EXAMPLE_GRAPHIC_URL;
                  const heroLed = !!c.graphic?.heroLed;
                  const heroOnly = !!c.graphic?.heroOnly;
                  const ftpLabel = heroLed && !heroOnly
                    ? (heroLed ? `${layoutLabel} body image (below the greeting)` : 'FTP URL')
                    : 'FTP URL';
                  return `
                  <div class="qa-field">
                    <div class="qa-flab"><span class="lab">Layout</span><span class="auto">driven by Type · change above</span></div>
                    <div class="qa-readonly-display"><strong>${escapeHtml(layoutLabel)}</strong></div>
                  </div>
                  <div class="qa-field" ${heroOnly ? 'style="opacity:0.5"' : ''}>
                    <div class="qa-flab">
                      <span class="lab">${escapeHtml(ftpLabel)}</span>
                      <span class="auto">${hasUpload ? 'uploaded' : 'paste URL then Apply'}</span>
                    </div>
                    <input id="ed-graphic-ftp" class="qa-input mono" ${heroOnly ? 'disabled' : ''} value="${escapeAttr(hasUpload ? c.graphic.ftpUrl : '')}" placeholder="${escapeAttr(ftpPlaceholder)}">
                    ${heroOnly ? '<p class="qa-help" style="margin:4px 0 0">Not used — Hero only is on below, so there\'s no separate body image.</p>' : ''}
                  </div>
                  <div class="qa-field">
                    <div class="qa-flab"><span class="lab">Alt text</span><span class="auto">screen readers · usually Donation Page</span></div>
                    <input id="ed-graphic-alt" class="qa-input" value="${escapeAttr(c.graphic?.altText || 'Donation Page')}" placeholder="Donation Page">
                  </div>
                  <div class="qa-field" style="margin-top:10px">
                    <button type="button" class="qa-tbtn primary" id="ed-apply-graphic-btn">Apply graphic to body</button>
                    <button type="button" class="qa-tbtn" id="ed-use-example-graphic">Use example image</button>
                    <p class="qa-help" style="margin:8px 0 0">Paste any hosted image URL, or use the public Unsplash example (free to use in demos). Empty field falls back to a generated gray placeholder — not a client CDN.</p>
                  </div>
                  ${heroLed ? `
                  <div class="qa-field" style="margin-top:16px;padding-top:12px;border-top:1px solid rgba(10,39,70,0.1)">
                    <div class="qa-flab"><span class="lab">Hero image URL</span><span class="auto">optional — donate-linked masthead above the client logo</span></div>
                    <input id="ed-graphic-hero-url" class="qa-input mono" value="${escapeAttr(c.graphic?.heroUrl || '')}" placeholder="leave blank to reuse the ${escapeAttr(ftpLabel.toLowerCase())} above as the hero too">
                    <label class="qa-help" style="display:flex;align-items:center;gap:6px;margin-top:8px;cursor:pointer">
                      <input type="checkbox" id="ed-graphic-hero-only" ${heroOnly ? 'checked' : ''}>
                      Hero only — no separate ${escapeHtml(layoutLabel.split(' ')[0].toLowerCase())} body image
                    </label>
                  </div>` : ''}`;
                })()}
              </div>
            </details>

            <details class="ed-section">
              <summary class="ed-section-h"><h3>Body &amp; P.S.</h3><span class="ed-section-tag">writes to base</span><span class="ed-section-chev">▾</span></summary>
              <div class="ed-section-body">

              <div class="qa-field">
                <div class="qa-flab"><span class="lab">Body</span><span class="auto">${c.base.bodyHtml ? 'extracted' : 'empty'}</span></div>
                <div class="qa-editor-shell" id="ed-body-shell">
                  <div class="qa-editor-toolbar" id="ed-body-toolbar">
                    <button type="button" class="qa-tbtn primary" data-ed-body-action="link">Add link to selection</button>
                    <button type="button" class="qa-tbtn" data-ed-body-action="bold"><span class="tbtn-b">Bold</span></button>
                    <button type="button" class="qa-tbtn" data-ed-body-action="italic"><span class="tbtn-i">Italic</span></button>
                    <button type="button" class="qa-tbtn" data-ed-body-action="list">Make List</button>
                    <button type="button" class="qa-tbtn" data-ed-body-action="editlink">Edit Link</button>
                    <button type="button" class="qa-tbtn" data-ed-body-action="center">Center</button>
                    <button type="button" class="qa-tbtn" data-ed-body-action="roadblock">Insert roadblock here</button>
              <button type="button" class="qa-tbtn" data-ed-body-action="roadblockUp" title="Move roadblock up">Roadblock ↑</button>
              <button type="button" class="qa-tbtn" data-ed-body-action="roadblockDown" title="Move roadblock down">Roadblock ↓</button>
              <button type="button" class="qa-tbtn" data-ed-body-action="button">Replace with email button</button>
              <button type="button" class="qa-tbtn" data-ed-body-action="amountGrid">Insert amount grid</button>
              <button type="button" class="qa-tbtn" data-ed-body-action="unlinkButton">Button → link</button>
              <button type="button" class="qa-tbtn" data-ed-body-action="undo">Undo</button>
                    <button type="button" class="qa-tbtn" data-ed-body-action="source">Source ↔ HTML</button>
                  </div>
                  <iframe id="ed-body-iframe" class="qa-editor-frame" title="Editor body"></iframe>
                  <div class="qa-editor-status" id="ed-body-status">edit body — your changes are kept on view changes; click Save changes to commit</div>
                </div>
                <textarea id="ed-body-source" class="qa-textarea" style="display:none;margin-top:8px">${escapeHtml(c.base.bodyHtml || '')}</textarea>
              </div>

              <div class="qa-field qa-field-stack">
                <div class="qa-flab"><span class="lab">Signature</span><span class="auto">defaults from client; override per campaign</span></div>
                <div class="qa-row-split">
                  <div class="qa-split-cell qa-half">
                    <div class="qa-flab"><span class="lab">Signoff</span></div>
                    <input id="ed-signoff" class="qa-input" value="${escapeAttr(c.base.signatureOverride?.signoffGreeting || CLIENTS[c.sourceId]?.signoffGreeting || '')}" placeholder="In Truth">
                  </div>
                  <div class="qa-split-cell qa-half">
                    <div class="qa-flab"><span class="lab">Sender name</span></div>
                    <input id="ed-sender-name" class="qa-input" value="${escapeAttr(c.base.signatureOverride?.senderName || CLIENTS[c.sourceId]?.senderName || '')}" placeholder="James O'Keefe">
                  </div>
                </div>
                <div class="qa-split-cell">
                  <div class="qa-flab"><span class="lab">Signature block line 1</span></div>
                  <input id="ed-sig-line-1" class="qa-input" value="${escapeAttr(resolveSignatureBlockLine(CLIENTS[c.sourceId], c.base.signatureOverride || {}, 1))}" placeholder="Founder, O'Keefe Media Group">
                </div>
                <div class="qa-split-cell">
                  <div class="qa-flab"><span class="lab">Signature block line 2</span><span class="auto">optional — clear to omit</span></div>
                  <input id="ed-sig-line-2" class="qa-input" value="${escapeAttr(resolveSignatureBlockLine(CLIENTS[c.sourceId], c.base.signatureOverride || {}, 2))}" placeholder="">
                </div>
                <div class="qa-split-cell">
                  <div class="qa-flab"><span class="lab">Signature image URL</span><span class="auto">override for rotating signers</span></div>
                  <input id="ed-signature-path" class="qa-input mono" value="${escapeAttr(c.base.signatureOverride?.signaturePath || CLIENTS[c.sourceId]?.signaturePath || '')}" placeholder="https://placehold.co/180x60/eeeeee/111111.png?text=sig">
                </div>
              </div>

              <div class="qa-field">
                <div class="qa-flab"><span class="lab">P.S.</span><span class="auto">${c.base.psHtml ? 'extracted' : 'empty'}</span></div>
                <div class="qa-editor-shell" id="ed-ps-shell">
                  <div class="qa-editor-toolbar" id="ed-ps-toolbar">
                    <button type="button" class="qa-tbtn primary" data-ed-ps-action="link">Add link to selection</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="bold"><span class="tbtn-b">Bold</span></button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="italic"><span class="tbtn-i">Italic</span></button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="list">Make List</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="editlink">Edit Link</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="center">Center</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="button">Replace with email button</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="amountGrid">Insert amount grid</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="unlinkButton">Button → link</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="undo">Undo</button>
                    <button type="button" class="qa-tbtn" data-ed-ps-action="source">Source ↔ HTML</button>
                  </div>
                  <iframe id="ed-ps-iframe" class="qa-editor-frame" style="min-height:160px" title="Editor P.S."></iframe>
                  <div class="qa-editor-status" id="ed-ps-status">edit P.S. — your changes are kept on view changes; click Save changes to commit</div>
                </div>
                <textarea id="ed-ps-source" class="qa-textarea" style="display:none;margin-top:8px">${escapeHtml(c.base.psHtml || '')}</textarea>
              </div>

              <!-- Hidden hooks the variant-save flow still reads -->
              <textarea id="body-input" style="display:none">${escapeHtml(c.base.bodyHtml || '')}</textarea>
              <textarea id="ps-input" style="display:none">${escapeHtml(c.base.psHtml || '')}</textarea>
              </div>
            </details>

            <details class="ed-section">
              <summary class="ed-section-h"><h3>LP config</h3><span class="ed-section-tag">step 4 reads from here</span><span class="ed-section-chev">▾</span></summary>
              <div class="ed-section-body">
                <div class="qa-field">
                  <div class="qa-flab"><span class="lab">List codes</span><span class="auto">3P added post-approval</span></div>
                  <div class="qa-amt-row">${listChips}</div>
                  <p class="qa-help">OHF (O'Keefe House File) only available for LG-OMG campaigns.</p>
                </div>
                <div class="qa-field">
                  <div class="qa-flab"><span class="lab">YouTube URL</span>${type === 'video' ? '<span class="auto required">video</span>' : ''}</div>
                  <input id="ed-youtube" class="qa-input mono" value="${escapeAttr(c.lpConfig.youtubeUrl || '')}" placeholder="youtu.be/...">
                </div>
                <div class="qa-row-split">
                  <div class="qa-field qa-half">
                    <div class="qa-flab"><span class="lab">LP headline</span></div>
                    <input id="ed-headline" class="qa-input" value="${escapeAttr(c.lpConfig.headlineOverride || '')}" placeholder="extracted · override if needed">
                  </div>
                  <div class="qa-field qa-half">
                    <div class="qa-flab"><span class="lab">LP subhead</span><span class="auto">gray italic line</span></div>
                    <input id="ed-subhead" class="qa-input" value="${escapeAttr(c.lpConfig.subheadOverride || '')}" placeholder="templates.json default">
                  </div>
                </div>
              </div>
            </details>
          </div>

          <!-- RIGHT column — preview + variant actions, also inside the same panel -->
          <div class="ed-preview-col">
            <div class="ed-section" style="border-top:0;padding-top:0">
              <div class="ed-section-h"><h3>Live preview</h3><span class="ed-section-tag blue">${state.variantKey}</span></div>
              ${(() => {
                if (state.variantKey === 'AM') {
                  const opts = [
                    { id: 'setlist',  label: 'Setlist',  full: 'The Setlist' },
                    { id: 'bside', label: 'B-Side',  full: 'B-Side' },
                  ];
                  return `<div class="row" style="gap:5px;flex-wrap:wrap;margin-bottom:8px">
                    <span class="muted" style="font-size:10px;letter-spacing:0.16em;text-transform:uppercase;font-weight:700;margin-right:4px">Preview as</span>
                    ${opts.map(o => `<button class="qa-amt-chip ${state.previewAmDestId === o.id ? 'on' : ''}" data-set-am-dest="${o.id}" title="${escapeAttr(o.full)}">${o.label}</button>`).join('')}
                  </div>`;
                }
                if (state.variantKey === '3P') {
                  return `<div class="row" style="gap:4px;flex-wrap:wrap;margin-bottom:8px">
                    <span class="muted" style="font-size:10px;letter-spacing:0.16em;text-transform:uppercase;font-weight:700;width:100%;margin-bottom:2px">Preview as 3P code</span>
                    ${activeThreePCodes().map(code => `<button class="qa-amt-chip ${state.previewThreePCode === code ? 'on' : ''}" data-three-code="${code}">${code}</button>`).join('')}
                  </div>`;
                }
                if (state.variantKey === 'HF') {
                  return `<div class="muted" style="font-size:11px;margin-bottom:8px">Routing: client house file (<code>${escapeHtml(CLIENTS[c.sourceId]?.houseListId || '—')}</code>)</div>`;
                }
                if (state.variantKey === 'OHF') {
                  return `<div class="muted" style="font-size:11px;margin-bottom:8px">Routing: cross house (<code>${escapeHtml(CLIENTS[c.sourceId]?.crossHouseListId || '—')}</code>) — LG-OMG only</div>`;
                }
                return '';
              })()}
              <iframe id="preview-frame" srcdoc="${escapeAttr(`<!doctype html><body style=\"margin:0;padding:0;background:#dddddd;\"><center style=\"width:100%;table-layout:fixed;background:#dddddd;\">${resolvedPreview}</center></body>`)}" style="height:680px"></iframe>
            </div>

            <div class="ed-section">
              <div class="ed-section-h"><h3>Variant actions</h3></div>
              <div class="ed-actions">
                <button class="btn primary" id="save-variant-btn">Save changes</button>
                <button class="btn green" id="approve-variant-btn">Approve variant</button>
                <button class="btn" id="dry-push-btn">Dry push</button>
                <button class="btn warn" id="sendy-push-btn">Sendy push request</button>
              </div>
              <p class="qa-help">Save commits Body, P.S., signature, graphic, and LP config to the campaign object. The variant chip up top picks which routing the preview renders.</p>
            </div>

            ${sendyPosterSection(c)}
          </div><!-- /.ed-preview-col -->
        </div><!-- /.ed-grid -->
      </section><!-- /.qa-panel (the ONE editor card) -->
    </div><!-- /.qa-column -->
    ${qaBottomBar({ backTab: ret.tab, parkTab: ret.tab, parkLabel: ret.label, nextLabel: 'Save changes', nextId: 'save-variant-btn' })}
  `;
}

// ── Sendy Poster ─────────────────────────────────────────────────────────
// Creates DRAFTS in Sendy (never sends). Every applicable list is shown with
// its full, editable identity (brand, from/reply email, from-name). Nothing
// posts for a list until the operator ticks its "Verified" box — no silent
// defaults, house lists included. Each verified list renders via the canonical
// render() and POSTs one draft to the LiberSend proxy.
function sendyPosterSection(c) {
  if (!c) return '';
  const rows = allowedSendyListsForCampaign(c);
  const subject = escapeAttr(campaignSubject(c));

  if (!rows.length) {
    return `<div class="ed-section"><div class="ed-section-h"><h3>Sendy Poster</h3></div>
      <p class="qa-help">No Sendy lists resolve for <code>${escapeHtml(c.sourceId)}</code>. Check the client's house list + prospect routing.</p></div>`;
  }

  const rowHtml = rows.map((r) => {
    const cfg = r.config;
    const isProspect = cfg.type === 'prospect';
    // Prospect sender changes per creative → prefill with the creative client's
    // sender, not the list name. House lists prefill their verified default.
    const prefillName = isProspect
      ? (CLIENTS[c.sourceId]?.senderName || cfg.defaultFromName || '')
      : (cfg.defaultFromName || '');
    const missingEmail = sendyNeedsEmail(r.slug) && !cfg.fromEmail;
    const flagBits = [];
    if (isProspect) flagBits.push('<span class="ed-section-tag amber">sender set per creative</span>');
    if (missingEmail) flagBits.push('<span class="ed-section-tag" style="background:#ffe0e0;color:#a00">needs send email</span>');
    return `
      <div class="sendy-row" data-slug="${escapeAttr(r.slug)}" data-variant="${escapeAttr(r.variantKey)}" data-dest="${escapeAttr(r.destId)}"
           style="border:1px solid rgba(0,0,0,.12);border-radius:10px;padding:10px 12px;margin-bottom:10px">
        <label class="row" style="gap:8px;align-items:center;cursor:pointer">
          <input type="checkbox" class="sendy-verify" data-slug="${escapeAttr(r.slug)}">
          <strong>${escapeHtml(cfg.label)}</strong>
          <span class="muted" style="font-size:11px">brand ${cfg.brandId} · ${escapeHtml(r.variantKey)} → ${escapeHtml(r.destId)}</span>
          ${flagBits.join(' ')}
        </label>
        <label class="sendy-f" style="display:block;margin-top:8px">draft title
          <input class="qa-input sendy-title" value="${escapeAttr(buildTitle(c, r.variantKey))}">
        </label>
        <div class="sendy-fields" style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px">
          <label class="sendy-f">from name
            <input class="qa-input sendy-from-name" value="${escapeAttr(prefillName)}" placeholder="required">
          </label>
          <label class="sendy-f">subject
            <input class="qa-input sendy-subject" value="${subject}" placeholder="required">
          </label>
          <label class="sendy-f">from email
            <input class="qa-input mono sendy-from-email" value="${escapeAttr(cfg.fromEmail || '')}" placeholder="${missingEmail ? 'enter Project Hostem send address' : 'required'}">
          </label>
          <label class="sendy-f">reply-to
            <input class="qa-input mono sendy-reply-to" value="${escapeAttr(cfg.replyTo || '')}" placeholder="defaults to from email">
          </label>
        </div>
      </div>`;
  }).join('');

  return `
    <div class="ed-section" id="sendy-poster">
      <div class="ed-section-h"><h3>Sendy Poster</h3>
        <span class="ed-section-tag" style="background:#e6f7ec;color:#137a3e">drafts only · human-verified</span></div>
      <p class="qa-help">Creates a <strong>draft</strong> in Sendy for each list you verify — it never sends. Review every field (title follows SIGNAL's convention), tick <em>Verified</em>, then Create Drafts. Unverified lists are skipped.</p>
      ${rowHtml}
      <div class="row" style="gap:8px;align-items:center;margin-top:6px">
        <button class="btn warn" id="sendy-create-drafts-btn">Create Sendy Drafts (verified only)</button>
        <span class="muted" style="font-size:11px">Posts to the LiberSend proxy · brand identities verified 2026-08-04</span>
      </div>
      <div id="sendy-poster-status" style="margin-top:10px;font-size:12px"></div>
    </div>`;
}

function step1View(c) {
  const current = c ? `<p class="muted">Current campaign: <strong>${escapeHtml(c.slug)}</strong></p>` : '<p class="muted">No campaign selected yet.</p>';
  return `<section class="panel">
    <h3>Step 1 · Upload</h3>
    ${current}
    <div class="row" style="margin-top:10px">
      <input id="step1-slug" placeholder="campaign-slug" />
      <select id="step1-source">${Object.values(CLIENTS).map(x=>`<option value="${x.id}">${x.shortName}</option>`).join('')}</select>
    </div>
    <div class="row" style="margin-top:10px">
      <input type="file" id="step1-docx" accept=".docx" />
      <button class="btn primary" id="step1-create-from-doc-btn">Create from doc</button>
    </div>
    <p class="muted" style="margin-top:8px">Preflight checks: .docx extension, non-empty file, zip signature.</p>
  </section>`;
}

// 7-step pipeline — used by every step view's stepper bar
const STEP_PIPELINE = [
  { id: 'step1',   n: 1, name: 'Upload',                 phaseStep: 'doc_received' },
  { id: 'step2',   n: 2, name: 'QA1 · Review extracted', phaseStep: 'edit_email'  },
  { id: 'editor',  n: 3, name: 'Email · Visual editor',  phaseStep: 'save_email'  },
  { id: 'step4',   n: 4, name: 'LP run',                 phaseStep: 'lp_hf'       },
  { id: 'step5',   n: 5, name: 'Graphics & captions',    phaseStep: 'caption'     },
  { id: 'progress',n: 6, name: 'Push',                   phaseStep: 'push_main'   },
  { id: 'step3p',  n: 7, name: '3P export',              phaseStep: 'three_p_push' },
];

function stepperBar(currentStepId, c) {
  const items = STEP_PIPELINE.map((s) => {
    const phaseDone = c?.phaseState?.steps?.[s.phaseStep]?.done;
    let cls = 'pending';
    let label = String(s.n);
    if (s.id === currentStepId) cls = 'active';
    else if (phaseDone) { cls = 'done'; label = '✓'; }
    return `<button class="qa-orb ${cls}" data-tab="${s.id}" title="Step ${s.n} · ${escapeHtml(s.name)}">${label}</button>`;
  }).join('');
  const cur = STEP_PIPELINE.find((s) => s.id === currentStepId);
  const idx = STEP_PIPELINE.findIndex((s) => s.id === currentStepId);
  const prev = STEP_PIPELINE[idx - 1];
  const next = STEP_PIPELINE[idx + 1];
  return `
    <section class="qa-top-bar-c">
      <button class="qa-icon-btn" ${prev ? `data-tab="${prev.id}"` : 'disabled'}>←</button>
      <div class="qa-steps-c">${items}</div>
      <button class="qa-icon-btn next" ${next ? `data-tab="${next.id}"` : 'disabled'}>›</button>
    </section>
    <div class="qa-step-name"><small>Step ${cur?.n} of 7</small>${cur?.name ?? ''}</div>`;
}

function qaBottomBar({ backTab, parkTab = 'campaigns', parkLabel = 'Park', nextTab, nextLabel, nextId } = {}) {
  return `
    <div class="qa-bottom-bar">
      <div class="qa-bottom-actions">
        <button class="qa-bb" ${backTab ? `data-tab="${backTab}"` : 'disabled'}>←</button>
        <button class="qa-bb" data-tab="${parkTab}">${escapeHtml(parkLabel)}</button>
        <button class="qa-bb next" ${nextId ? `id="${nextId}"` : ''} ${nextTab ? `data-tab="${nextTab}"` : ''}>${escapeHtml(nextLabel || 'Continue ›')}</button>
      </div>
    </div>`;
}

// Title-preview builder for the QA1 panel — colored client/slug/route/date
function qaTitlePreview(c, routing = 'AM', iteration = 1) {
  const client = CLIENTS[c.sourceId];
  const clientLabel = client?.shortName || c.sourceId.toUpperCase();
  const slugTitleCase = c.slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const date = new Date(c.createdAt);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const yy = String(date.getFullYear()).slice(2);
  return `
    <span class="tp-c">${escapeHtml(clientLabel)}</span>
    <span class="tp-s">( ${escapeHtml(slugTitleCase)} )</span>
    <span class="tp-t">[${routing}]</span>
    <span class="tp-d">— ${mm}/${dd}/${yy}</span>
    <span class="tp-i">×${iteration}</span>`;
}

/**
 * "HTML done" congratulations screen — shown after QA1 saves. Closes the
 * loop visually before sending the user back to All Campaigns. Mirrors the
 * Frutiger Aero mockup in mb-cursor/signal-app-overview.html (.cong-* CSS).
 */
function doneView(c) {
  if (!c) {
    return `<section class="panel" style="max-width:560px;margin:32px auto"><p class="muted">No active campaign — head back to <a href="#" data-tab="campaigns">all campaigns</a>.</p></section>`;
  }
  const subjectText = (c.base.subjects || []).find((s) => s.id === c.base.defaultSubjectId)?.text
    || (c.base.subjects && c.base.subjects[0]?.text)
    || '(no subject yet)';
  const variants = (c.lpConfig?.listCodes || []).filter(Boolean);
  const variantPills = variants.length
    ? variants.map((v) => `<span class="cong-pill">${escapeHtml(v)}</span>`).join('')
    : '<span class="muted" style="font-size:11px">none selected</span>';
  const savedAt = c.phaseState?.steps?.edit_email?.at
    ? new Date(c.phaseState.steps.edit_email.at)
    : new Date();
  const savedTime = savedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  const startedAt = c.phaseState?.startedAt ? new Date(c.phaseState.startedAt) : null;
  const totalMin = startedAt ? Math.max(1, Math.round((savedAt - startedAt) / 60000)) : null;
  const savedLine = totalMin != null ? `${savedTime} · ${totalMin} min total` : savedTime;
  const title = buildTitle(c);
  const type = c.lpConfig?.youtubeUrl ? '▶ Video' : '📰 Article';

  return `
    <div class="cong-wrap">
      <div class="cong-bubble cong-b1"></div>
      <div class="cong-bubble cong-b2"></div>
      <div class="cong-bubble cong-b3"></div>
      <div class="cong-bubble cong-b4"></div>
      <div class="cong-bubble cong-b5"></div>
      <div class="cong-bubble cong-b6"></div>

      <div class="cong-medal">
        <div class="cong-ring"></div>
        <div class="cong-check">✓</div>
      </div>

      <div class="cong-headline">Congrats!</div>
      <div class="cong-sub">HTML is done<br>Campaign object saved</div>

      <section class="cong-summary">
        <div class="cong-row">
          <span class="cong-k">Title</span>
          <span class="cong-v">${escapeHtml(title)}</span>
        </div>
        <div class="cong-row">
          <span class="cong-k">Type</span>
          <span class="cong-v">${type}</span>
        </div>
        <div class="cong-row">
          <span class="cong-k">Subject</span>
          <span class="cong-v">${escapeHtml(subjectText)}</span>
        </div>
        <div class="cong-row">
          <span class="cong-k">Variants</span>
          <span class="cong-v">${variantPills}</span>
        </div>
        <div class="cong-row">
          <span class="cong-k">Saved</span>
          <span class="cong-v">${escapeHtml(savedLine)}</span>
        </div>
      </section>

      <div class="cong-actions">
        <button class="cong-next" id="done-export-btn">Download HTML &nbsp;⬇</button>
        <button class="cong-secondary" id="done-back-btn">← Back to all campaigns</button>
      </div>
    </div>
  `;
}

function step2View(c) {
  if (!c) return `<section class="panel"><p class="muted">Open a campaign first.</p></section>`;
  const isLgOmg = c.sourceId === 'lg_omg';
  const subjects = c.base.subjects || [];
  const selectedSubjectId = c.base.defaultSubjectId || subjects[0]?.id;
  const type = c.type || 'video';
  const enabledCodes = new Set(c.lpConfig.listCodes || []);
  const youtubeUrl = c.lpConfig.youtubeUrl || '';
  const headline = c.lpConfig.headlineOverride || '';
  const subhead = c.lpConfig.subheadOverride || '';

  const subjectPicker = subjects.length === 0
    ? '<p class="qa-help">No subjects extracted. Add one to continue.</p>'
    : subjects.map((s) => `
        <button class="qa-subj-row ${s.id === selectedSubjectId ? 'picked' : ''}" data-pick-subject="${s.id}">
          <div class="qa-subj-check"></div>
          <div class="qa-subj-text">${escapeHtml(s.text || '')}</div>
        </button>
      `).join('');

  const listChips = ['HF', 'OHF', 'AM'].map((code) => {
    const ohfDisabled = code === 'OHF' && !isLgOmg;
    const cls = ohfDisabled ? 'disabled' : (enabledCodes.has(code) ? 'on' : '');
    return `<button class="qa-list-chip ${cls}" ${ohfDisabled ? 'disabled' : ''} data-toggle-listcode="${code}">${code}</button>`;
  }).join('');

  return `
    <div class="qa-column">
      ${stepperBar('step2', c)}
      <section class="panel qa-panel">
        <div class="qa-panel-head">
          <h2>Campaign details</h2>
          <span class="qa-step-chip">Step 2 · QA1</span>
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">Title preview</span><span class="auto">slug + client upstream</span></div>
          <div class="qa-tp">${qaTitlePreview(c)}</div>
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">Default subject</span><span class="auto">${subjects.length} · pick 1</span></div>
          <div class="qa-subj">
            ${subjectPicker}
            <button class="qa-subj-add" id="qa-add-subject-btn">+ Add subject</button>
          </div>
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">Type</span></div>
          <div class="qa-amt-row">
            <button class="qa-type-chip ${type === 'video' ? 'on' : ''}" data-set-type="video">▶ Video</button>
            <button class="qa-type-chip ${type === 'sidebar' ? 'on' : ''}" data-set-type="sidebar">📰 Sidebar</button>
            <button class="qa-type-chip ${c.graphic?.heroLed ? 'on' : ''}" data-toggle-hero-led title="CTA-linked masthead above the client logo — works with either Video or Sidebar below it">🎯 Hero-led</button>
          </div>
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">Body</span><span class="auto">${c.base.bodyHtml ? 'extracted' : 'empty'}</span></div>
          <div class="qa-editor-shell" id="qa-body-shell">
            <div class="qa-editor-toolbar" id="qa-body-toolbar">
              <button type="button" class="qa-tbtn primary" data-body-action="link">Add link to selection</button>
              <button type="button" class="qa-tbtn" data-body-action="bold"><span class="tbtn-b">Bold</span></button>
              <button type="button" class="qa-tbtn" data-body-action="italic"><span class="tbtn-i">Italic</span></button>
              <button type="button" class="qa-tbtn" data-body-action="list">Make List</button>
              <button type="button" class="qa-tbtn" data-body-action="editlink">Edit Link</button>
              <button type="button" class="qa-tbtn" data-body-action="center">Center</button>
              <button type="button" class="qa-tbtn" data-body-action="roadblock">Insert roadblock here</button>
              <button type="button" class="qa-tbtn" data-body-action="roadblockUp" title="Move roadblock up">Roadblock ↑</button>
              <button type="button" class="qa-tbtn" data-body-action="roadblockDown" title="Move roadblock down">Roadblock ↓</button>
              <button type="button" class="qa-tbtn" data-body-action="button">Replace with email button</button>
              <button type="button" class="qa-tbtn" data-body-action="amountGrid">Insert amount grid</button>
              <button type="button" class="qa-tbtn" data-body-action="unlinkButton">Button → link</button>
              <button type="button" class="qa-tbtn" data-body-action="undo">Undo</button>
              <button type="button" class="qa-tbtn" data-body-action="source">Source ↔ HTML</button>
            </div>
            <iframe id="qa-body-iframe" class="qa-editor-frame" title="QA1 email body editor"></iframe>
            <div class="qa-editor-status" id="qa-body-status">edit body — your changes are kept on view changes; click Process to email to save</div>
          </div>
          <!-- Hidden HTML source view (toggle from toolbar) — also persisted on save -->
          <textarea id="qa-body" class="qa-textarea" style="display:none;margin-top:8px">${escapeHtml(c.base.bodyHtml || '')}</textarea>
        </div>

        <div class="qa-field qa-field-stack">
          <div class="qa-flab"><span class="lab">Signature</span><span class="auto">defaults from client; override per campaign</span></div>
          <div class="qa-row-split">
            <div class="qa-split-cell qa-half">
              <div class="qa-flab"><span class="lab">Signoff</span></div>
              <input id="qa-signoff" class="qa-input" value="${escapeAttr(c.base.signatureOverride?.signoffGreeting || CLIENTS[c.sourceId]?.signoffGreeting || '')}" placeholder="In Truth">
            </div>
            <div class="qa-split-cell qa-half">
              <div class="qa-flab"><span class="lab">Sender name</span></div>
              <input id="qa-sender-name" class="qa-input" value="${escapeAttr(c.base.signatureOverride?.senderName || CLIENTS[c.sourceId]?.senderName || '')}" placeholder="James O'Keefe">
            </div>
          </div>
          <div class="qa-split-cell">
            <div class="qa-flab"><span class="lab">Signature block line 1</span></div>
            <input id="qa-sig-line-1" class="qa-input" value="${escapeAttr(resolveSignatureBlockLine(CLIENTS[c.sourceId], c.base.signatureOverride || {}, 1))}" placeholder="Founder, O'Keefe Media Group">
          </div>
          <div class="qa-split-cell">
            <div class="qa-flab"><span class="lab">Signature block line 2</span><span class="auto">optional — clear to omit</span></div>
            <input id="qa-sig-line-2" class="qa-input" value="${escapeAttr(resolveSignatureBlockLine(CLIENTS[c.sourceId], c.base.signatureOverride || {}, 2))}" placeholder="">
          </div>
          <div class="qa-split-cell">
            <div class="qa-flab"><span class="lab">Signature image URL</span><span class="auto">override for rotating signers</span></div>
            <input id="qa-signature-path" class="qa-input mono" value="${escapeAttr(c.base.signatureOverride?.signaturePath || CLIENTS[c.sourceId]?.signaturePath || '')}" placeholder="https://placehold.co/180x60/eeeeee/111111.png?text=sig">
          </div>
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">P.S.</span><span class="auto">${c.base.psHtml ? 'extracted' : 'empty'}</span></div>
          <div class="qa-editor-shell" id="qa-ps-shell">
            <div class="qa-editor-toolbar" id="qa-ps-toolbar">
              <button type="button" class="qa-tbtn primary" data-ps-action="link">Add link to selection</button>
              <button type="button" class="qa-tbtn" data-ps-action="bold"><span class="tbtn-b">Bold</span></button>
              <button type="button" class="qa-tbtn" data-ps-action="italic"><span class="tbtn-i">Italic</span></button>
              <button type="button" class="qa-tbtn" data-ps-action="list">Make List</button>
              <button type="button" class="qa-tbtn" data-ps-action="editlink">Edit Link</button>
              <button type="button" class="qa-tbtn" data-ps-action="center">Center</button>
              <button type="button" class="qa-tbtn" data-ps-action="button">Replace with email button</button>
              <button type="button" class="qa-tbtn" data-ps-action="amountGrid">Insert amount grid</button>
              <button type="button" class="qa-tbtn" data-ps-action="unlinkButton">Button → link</button>
              <button type="button" class="qa-tbtn" data-ps-action="undo">Undo</button>
              <button type="button" class="qa-tbtn" data-ps-action="source">Source ↔ HTML</button>
            </div>
            <iframe id="qa-ps-iframe" class="qa-editor-frame" style="min-height:160px" title="QA1 P.S. editor"></iframe>
            <div class="qa-editor-status" id="qa-ps-status">edit P.S. — your changes are kept on view changes; click Process to email to save</div>
          </div>
          <textarea id="qa-ps" class="qa-textarea" style="display:none;margin-top:8px">${escapeHtml(c.base.psHtml || '')}</textarea>
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">Greeting fallback</span></div>
          <input id="qa-greeting" class="qa-input" value="${escapeAttr(normalizeGreetingFallback(c.base.greeting) || 'Friend')}" placeholder="Patriot">
        </div>

        ${(() => {
          // Layout toggle: roadblock (16:9) vs sidebar (right-floated portrait).
          // Default reflects auto-detection if user hasn't picked yet.
          const explicit = c.graphic?.format;
          const isVideo = !!(c.lpConfig?.youtubeUrl || c.type === 'video');
          const effective = explicit || (isVideo ? 'roadblock-16-9' : 'sidebar-321-400');
          const opts = [
            { id: 'sidebar-321-400', label: 'Sidebar (portrait)', hint: 'right-floated, body wraps' },
            { id: 'roadblock-16-9',  label: 'Roadblock (16:9)',   hint: 'full-width, body underneath' },
          ];
          const chips = opts.map((o) =>
            `<button type="button" class="qa-amt-chip ${effective === o.id ? 'on' : ''}" data-set-graphic-format="${o.id}" title="${escapeAttr(o.hint)}">${escapeHtml(o.label)}</button>`
          ).join('');
          return `
        <div class="qa-field">
          <div class="qa-flab"><span class="lab">Graphic layout</span><span class="auto">${explicit ? 'manual' : 'auto · ' + (isVideo ? 'video' : 'article')}</span></div>
          <div class="qa-amt-row">${chips}</div>
          <p class="qa-help">Empty campaigns use a generated gray still. Paste a public image URL in the editor Graphic panel, or click Use example image.</p>
        </div>`;
        })()}

        <div class="qa-divider-2"></div>
        <div class="qa-block-h">LP config<span class="qa-block-tag">step 4 reads from here</span></div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">List codes</span><span class="auto">3P added post-approval</span></div>
          <div class="qa-amt-row">${listChips}</div>
          <p class="qa-help">OHF (O'Keefe House File) only available for LG-OMG campaigns</p>
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">YouTube URL</span>${type === 'video' ? '<span class="auto required">video</span>' : ''}</div>
          <input id="qa-youtube" class="qa-input mono" value="${escapeAttr(youtubeUrl)}" placeholder="youtu.be/...">
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">LP headline</span><span class="auto">extracted · override if needed</span></div>
          <input id="qa-headline" class="qa-input" value="${escapeAttr(headline)}" placeholder="Watch: ...">
        </div>

        <div class="qa-field">
          <div class="qa-flab"><span class="lab">LP subhead</span><span class="auto">gray italic line</span></div>
          <input id="qa-subhead" class="qa-input" value="${escapeAttr(subhead)}" placeholder="leave blank for templates.json default">
        </div>
      </section>
    </div>
    ${qaBottomBar({ backTab: 'home', parkLabel: 'Park', nextLabel: 'Process to email ›', nextId: 'qa-save-btn' })}
  `;
}

function step4View(c) {
  if (!c) return `<section class="panel"><p class="muted">Open a campaign first.</p></section>`;
  const codes = c.lpConfig?.listCodes?.length ? c.lpConfig.listCodes : getAvailableListCodes(c.sourceId);
  return `<section class="panel">
    <h3>Step 4 · LP Verify & Run</h3>
    <p class="muted">Run sends each selected list code to the LP runner endpoint.</p>
    <div class="row" style="margin-bottom:12px">${codes.map((code) => {
      const sid = code === 'HF' ? 'lp_hf' : code === 'OHF' ? 'lp_ohf' : 'lp_mb';
      const done = c.phaseState?.steps?.[sid]?.done;
      return `<span class="badge ${done ? 'ok' : 'warn'}">${code}: ${done ? 'done' : 'pending'}</span>`;
    }).join(' ')}</div>
    <div class="row">
      <button class="btn primary" id="step4-run-btn">Run LP creation</button>
      <button class="btn" data-tab="step5">Continue to Step 5 · Graphics &amp; captions</button>
    </div>
  </section>`;
}

function step5View(c) {
  if (!c) return `<section class="panel"><p class="muted">Open a campaign first.</p></section>`;
  return `<section class="panel">
    <h3>Step 5 · Graphics & Captions</h3>
    <div class="row">
      <input id="caption-bias" placeholder="Bias prompt (optional)" style="flex:1" />
      <button class="btn" id="caption-ai-btn">Generate caption</button>
      <button class="btn" id="caption-reroll-btn">Re-roll</button>
    </div>
    <div class="row" style="margin-top:10px">
      <input type="file" id="gfx-file" accept="image/*" />
      <select id="gfx-format"><option value="roadblock-16-9">roadblock-16-9</option><option value="sidebar-321-400">sidebar-321-400</option></select>
      <button class="btn primary" id="save-gfx-btn">Save graphic</button>
    </div>
    <textarea id="caption-edit" class="codebox" style="margin-top:10px" placeholder="Selected caption">${escapeHtml(selectedCaptionText(c))}</textarea>
    <div class="row" style="margin-top:10px">
      <button class="btn" id="save-caption-btn">Save edited caption</button>
      <button class="btn" data-tab="progress">Back to Progress</button>
    </div>
    <div class="list-item" style="margin-top:10px">
      <strong>Caption options</strong>
      ${(c.captions.options || []).map((o) => `<div class="muted">${escapeHtml(o.id)} · ${escapeHtml(o.source)} · ${escapeHtml(o.text)}</div>`).join('') || '<div class="muted">No captions generated yet.</div>'}
    </div>
  </section>`;
}

function threePView(c) {
  if (!c) return `<section class="panel"><p class="muted">Open a campaign first.</p></section>`;
  const codeStatus = c.threeP?.codeStatus || {};
  return `<section class="panel">
    <h3>3P Export · ${escapeHtml(c.slug)}</h3>
    <p class="muted" style="margin-bottom:14px">Requires campaign approval and all enabled code statuses settled before vendor send.</p>
    <div class="row" style="margin-bottom:14px">
      ${activeThreePCodes().map(code=>{
        const status = codeStatus[code];
        const cls = status === 'success' ? 'ok' : status === 'error' ? 'warn' : '';
        const checked = c.threeP.codesEnabled?.includes(code) ? 'checked' : '';
        return `<label class="list-item" style="min-width:110px;cursor:pointer">
          <div class="row" style="justify-content:space-between">
            <span><input type="checkbox" class="pcode" data-code="${code}" ${checked}/> <strong>${code}</strong></span>
            <span class="badge ${cls}">${status || 'pending'}</span>
          </div>
        </label>`;
      }).join('')}
    </div>
    <div class="row">
      <button class="btn primary" id="start-3p-lps-btn">Start LP creation</button>
      <button class="btn warn" id="send-vendors-btn">Send to vendors via Outlook</button>
    </div>
  </section>`;
}

function selectedCaptionText(c) {
  const selected = (c.captions.options || []).find((x) => x.id === c.captions.selectedId);
  return selected?.text || '';
}

function escapeHtml(s='') {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function escapeAttr(s='') { return escapeHtml(s).replace(/"/g, '&quot;'); }

function editorReturnContext() {
  const tab = state.returnTab === 'batch' ? 'campaigns' : (state.returnTab || 'campaigns');
  const labels = {
    campaigns: '← Back to Campaigns',
    home: '← Back to Home',
  };
  return { tab, label: labels[tab] || '← Back' };
}

function openEditor(campaignId, returnTab = 'campaigns') {
  state.activeCampaignId = campaignId;
  store.meta.set('activeCampaignId', campaignId);
  state.returnTab = returnTab;
  state.tab = 'editor';
  renderApp();
}

/** Home create (sample or extract) skips QA1 and opens the campaign editor. */
function landHomeCampaignInEditor(c, { extractSource = 'home-sheet' } = {}) {
  if (!c.phaseState?.steps?.extract?.done) {
    markStepDone(c, 'extract', { source: extractSource });
  }
  if (!c.phaseState?.steps?.edit_email?.done) {
    markStepDone(c, 'edit_email', { source: extractSource });
  }
  saveCampaign(c);
  state.newSheetOpen = false;
  state.newSheetSlug = '';
  state.newSheetFileName = '';
  state.newSheetFile = null;
  state.newSheetProcessing = false;
  state.newSheetProcessingStage = '';
  openEditor(c.id, 'home');
}

function wire() {
  document.querySelectorAll('[data-tab]').forEach((el)=>el.onclick=()=>{ state.tab = el.dataset.tab; renderApp(); });

  if (state.tab === 'lp') {
    const lpCampaign = document.getElementById('lp-campaign');
    if (lpCampaign) lpCampaign.onchange = () => {
      state.activeCampaignId = lpCampaign.value;
      store.meta.set('activeCampaignId', lpCampaign.value);
      renderApp();
    };
    const persistLp = ({ snapTop = false } = {}) => {
      const c = activeCampaign();
      if (!c) return;
      commitLpFields(c);
      quickSave(c);
      refreshLpPreview(c, { snapTop });
    };
    ['lp-headline', 'lp-subhead', 'lp-copy', 'lp-cta-label', 'lp-cta-url'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => persistLp({ snapTop: id === 'lp-copy' }));
    });
    const lpExport = document.getElementById('lp-export-btn');
    if (lpExport) lpExport.onclick = () => {
      const c = activeCampaign();
      if (!c) return;
      commitLpFields(c);
      saveCampaign(c);
      const html = renderLandingPageHtml(lpDraftFromCampaign(c));
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${c.sourceId}-${c.slug}-lp.html`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
  }

  document.querySelectorAll('.open-c').forEach((el)=>el.onclick=()=> openEditor(el.dataset.id, el.dataset.returnTab || 'campaigns'));

  document.querySelectorAll('[data-action]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const action = el.dataset.action;
      if (action === 'open-new-sheet') {
        state.newSheetOpen = true;
        state.newSheetSlug = '';
        state.newSheetFileName = '';
        state.newSheetFile = null;
        renderApp();
      } else if (action === 'close-sheet') {
        state.newSheetOpen = false;
        state.newSheetSlug = '';
        state.newSheetFileName = '';
        state.newSheetFile = null;
        renderApp();
      } else if (action === 'goto-campaigns') {
        state.tab = 'campaigns';
        renderApp();
      } else if (action === 'close-pick-sheet') {
        state.pickCampaignFor = null;
        renderApp();
      }
    };
  });

  // Quick-action tiles on Home — open the campaign picker so the user
  // chooses WHICH campaign to edit/run/caption/push. (Old behavior was to
  // jump straight to the top recent — too implicit.) Plan Graphics is the
  // exception: if an AM campaign is already selected, go straight to the
  // editor with Graphic Captions open.
  document.querySelectorAll('[data-tile]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const tile = el.dataset.tile;
      if (!TILE_DESTINATIONS[tile]) return;
      if (tile === 'gfx') {
        if (listHouseCampaigns().length === 0) {
          alert('No campaigns yet — start one from Home first.');
          return;
        }
        const selected = selectedHouseCampaignId();
        if (selected) {
          openEditorWithCaption(selected);
          return;
        }
        state.pickCampaignFor = 'gfx';
        renderApp();
        return;
      }
      // No campaigns at all → tell the user, don't open an empty picker
      if (store.count() === 0) {
        alert('No campaigns yet — start one from Home first.');
        return;
      }
      state.pickCampaignFor = tile;
      renderApp();
    };
  });

  // Picker — close on overlay click
  const pickOverlay = document.querySelector('[data-pick-overlay]');
  if (pickOverlay) pickOverlay.onclick = () => {
    state.pickCampaignFor = null;
    renderApp();
  };

  // Picker — choose a campaign → route to the tile's destination tab
  document.querySelectorAll('[data-pick-campaign-id]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const id = el.dataset.pickCampaignId;
      const tile = state.pickCampaignFor;
      const dest = TILE_DESTINATIONS[tile];
      if (!id || !dest) { state.pickCampaignFor = null; renderApp(); return; }
      state.pickCampaignFor = null;
      if (tile === 'gfx' || dest.assist === 'caption') {
        openEditorWithCaption(id);
        return;
      }
      if (dest.tab === 'editor') {
        openEditor(id, 'home');
        return;
      }
      state.activeCampaignId = id;
      store.meta.set('activeCampaignId', id);
      state.tab = dest.tab;
      renderApp();
    };
  });

  // Sheet — pick a client chip
  document.querySelectorAll('[data-pick-client]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      state.newSheetClient = el.dataset.pickClient;
      store.meta.set('newSheetClient', state.newSheetClient); // remember for next time
      renderApp();
    };
  });

  // Sheet — close on overlay click (but not when clicking the sheet itself)
  const overlay = document.querySelector('[data-sheet-overlay]');
  if (overlay) overlay.onclick = () => {
    state.newSheetOpen = false;
    state.newSheetSlug = '';
    state.newSheetFileName = '';
    state.newSheetFile = null;
    renderApp();
  };

  // Sheet — manual slug entry. No renderApp() on input (would blow away focus/
  // cursor); state.newSheetSlug just needs to survive re-renders triggered by
  // other sheet interactions (client pick, file pick), which it reads back via
  // the input's value= binding above.
  const sheetSlugInput = document.getElementById('sheet-slug');
  if (sheetSlugInput) sheetSlugInput.oninput = () => {
    state.newSheetSlug = sheetSlugInput.value;
  };

  // Sheet — file picker keeps the File object across re-renders
  // (re-rendering the input would clear its FileList, so we snapshot). If the
  // slug field is left blank, the slug falls back to the filename at process time.
  const sheetDocx = document.getElementById('sheet-docx');
  if (sheetDocx) sheetDocx.onchange = () => {
    const file = sheetDocx.files?.[0] || null;
    state.newSheetFile = file;
    state.newSheetFileName = file?.name || '';
    renderApp();
  };

  const sheetSample = document.getElementById('sheet-sample-btn');
  if (sheetSample) sheetSample.onclick = () => {
    const sourceId = state.newSheetClient || 'mira';
    const typedSlug = normalizeTypedSlug(state.newSheetSlug);
    const c = buildSampleCampaignForClient(sourceId, { slug: typedSlug || undefined });
    c.id = generateUniqueCampaignId(c.slug, new Set(store.list().map((x) => x.id)));
    c.lpConfig.listCodes = getAvailableListCodes(sourceId);
    landHomeCampaignInEditor(c, { extractSource: 'sample-doc' });
  };

  // Sheet — process document
  const sheetProcess = document.getElementById('sheet-process-btn');
  if (sheetProcess) sheetProcess.onclick = async () => {
    // Manual slug wins when typed; otherwise derived from the doc filename
    // (either way it's still editable later in the editor).
    const file0 = state.newSheetFile;
    const typedSlug = normalizeTypedSlug(state.newSheetSlug);
    const slug = typedSlug
      || slugFromFilename(file0?.name)
      || `campaign-${Date.now().toString(36)}`;
    const sourceId = state.newSheetClient || 'mira';

    // Flip into the loading view IMMEDIATELY so the user sees something is happening.
    // (Sheet body re-renders to a spinner card below; renderApp() blows away the
    //  sheet form, so we don't need to disable buttons manually.)
    state.newSheetProcessing = true;
    state.newSheetProcessingStage = state.newSheetFile
      ? 'Reading your .docx…'
      : 'Creating campaign…';
    state.newSheetSlug = slug; // freeze the slug so the loader card can show it
    renderApp();
    // Yield a frame so the browser actually paints the loader before the
    // synchronous campaign-build work runs.
    await new Promise((r) => setTimeout(r, 16));

    const c = createCampaign({ slug, sourceId, sourceKind: 'client' });
    // Every upload becomes its own campaign — guarantee a collision-free id
    // against everything already in the store (same as the batch importer).
    c.id = generateUniqueCampaignId(slug, new Set(store.list().map((x) => x.id)));
    c.lpConfig.listCodes = getAvailableListCodes(sourceId);
    ensureVariant(c, 'HF');
    ensureVariant(c, 'AM');
    if (sourceId === 'lg_omg') ensureVariant(c, 'OHF');

    // Optional doc → Claude extract (read from state — re-renders clear file inputs)
    const file = state.newSheetFile;
    if (file) {
      // Remember which source doc this campaign came from — surfaced in the
      // campaign list + home recent rows so uploads are traceable to their file.
      c.meta = c.meta || {};
      c.meta.sourceDocName = file.name;
      try {
        state.newSheetProcessingStage = 'Reading your .docx…';
        renderApp();
        const b64 = await fileToBase64(file);

        state.newSheetProcessingStage = 'Asking Claude to extract subjects, body, links, and LP fields…';
        renderApp();
        const out = await postJson('/api/extract-claude', { fileData: b64, target: 'all' });

        state.newSheetProcessingStage = 'Saving extracted fields to the campaign…';
        renderApp();
        const { report } = applyExtractionToCampaign(c, out);
        if (report.donationLinksConverted || report.youtubeLinksStripped || report.otherLinksStripped) {
          console.info('[extract sanitize]', summarizeLinkReport(report));
        }
        markStepDone(c, 'extract', { source: 'home-sheet' });
        markStepDone(c, 'edit_email', { source: 'home-sheet' });
      } catch (error) {
        // Drop the loading state so the user sees the alert against the form
        state.newSheetProcessing = false;
        state.newSheetProcessingStage = '';
        renderApp();
        alert(error.message || 'Extraction failed — campaign was created but without extracted fields. You can re-upload from the editor.');
      }
    }

    landHomeCampaignInEditor(c, { extractSource: 'home-sheet' });
  };

  document.querySelectorAll('.campaign-filter').forEach((el) => {
    el.onclick = () => {
      state.campaignFilter = el.dataset.filter;
      renderApp();
    };
  });

  document.querySelectorAll('[data-campaign-select]').forEach((el) => {
    el.onchange = () => {
      state.campaignSelectedIds = state.campaignSelectedIds || new Set();
      if (el.checked) state.campaignSelectedIds.add(el.dataset.campaignSelect);
      else state.campaignSelectedIds.delete(el.dataset.campaignSelect);
      if (state.campaignSelectedIds.size === 0) state.campaignSelectedIds = null;
      scheduleBatchPersist(state);
      renderApp();
    };
  });
  document.querySelectorAll('[data-campaign-complete]').forEach((el) => {
    el.onclick = () => {
      const c = store.get(el.dataset.campaignComplete);
      if (!c) return;
      c.completedAt = c.completedAt ? null : new Date().toISOString();
      store.save(c);
      renderApp();
    };
  });
  document.querySelectorAll('[data-track-code]').forEach((el) => {
    el.onclick = () => {
      const c = store.get(el.dataset.trackId);
      if (!c || c.completedAt) return;
      toggleWrittenFor(c, el.dataset.trackCode);
      store.save(c);
      renderApp();
    };
  });
  document.querySelectorAll('[data-campaign-delete]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.campaignDelete;
      const c = store.get(id);
      if (!c) return;
      if (!confirm(`Delete "${c.slug}" from local storage? This cannot be undone.`)) return;
      if (state.activeCampaignId === id) {
        state.activeCampaignId = null;
        store.meta.remove('activeCampaignId');
      }
      clearBatchStateForCampaign(state, id);
      store.remove(id);
      renderApp();
    };
  });
  const campaignsSelectAll = document.getElementById('campaigns-select-all');
  if (campaignsSelectAll) campaignsSelectAll.onchange = () => {
    const visible = visibleCampaigns();
    if (campaignsSelectAll.checked) {
      state.campaignSelectedIds = new Set(visible.map((c) => c.id));
    } else {
      state.campaignSelectedIds = null;
    }
    scheduleBatchPersist(state);
    renderApp();
  };
  const campaignsClearSel = document.getElementById('campaigns-clear-sel');
  if (campaignsClearSel) campaignsClearSel.onclick = () => {
    state.campaignSelectedIds = null;
    scheduleBatchPersist(state);
    renderApp();
  };
  const campaignsSearch = document.getElementById('campaigns-search');
  if (campaignsSearch) {
    campaignsSearch.oninput = () => {
      state.campaignSearch = campaignsSearch.value;
      const q = state.campaignSearch.trim().toLowerCase();
      let visible = 0;
      document.querySelectorAll('.camp-row').forEach((row) => {
        const hide = !!(q && !(row.dataset.search || '').includes(q));
        row.hidden = hide;
        if (!hide) visible += 1;
      });
      const empty = document.querySelector('.camp-empty');
      if (empty) empty.hidden = visible > 0;
    };
  }
  document.querySelectorAll('.camp-more').forEach((el) => {
    el.addEventListener('toggle', () => {
      if (!el.open) return;
      document.querySelectorAll('.camp-more').forEach((other) => {
        if (other !== el) other.open = false;
      });
    });
  });
  function setRegistryDetail(next) {
    state.regOnboard = false;
    state.regAddCode = false;
    state.registryDetail = next;
    try {
      if (next) sessionStorage.setItem('aftertone.registryDetail', JSON.stringify(next));
      else sessionStorage.removeItem('aftertone.registryDetail');
    } catch { /* ignore */ }
    renderApp();
  }
  document.querySelectorAll('.reg-row[data-client-id]').forEach((el) => {
    el.onclick = () => setRegistryDetail({ type: 'client', id: el.dataset.clientId });
  });
  document.querySelectorAll('.reg-row[data-list-id]').forEach((el) => {
    el.onclick = () => setRegistryDetail({ type: 'list', id: el.dataset.listId });
  });
  document.querySelectorAll('.reg-row[data-code]').forEach((el) => {
    el.onclick = () => setRegistryDetail({ type: 'code', id: el.dataset.code });
  });
  const onboardBtn = document.getElementById('reg-onboard-btn');
  if (onboardBtn) onboardBtn.onclick = () => {
    state.regOnboard = true;
    state.regAddCode = false;
    state.registryDetail = null;
    try { sessionStorage.removeItem('aftertone.registryDetail'); } catch { /* ignore */ }
    renderApp();
  };
  const addCodeBtn = document.getElementById('reg-add-code-btn');
  if (addCodeBtn) addCodeBtn.onclick = () => {
    state.regAddCode = true;
    state.regOnboard = false;
    state.registryDetail = null;
    try { sessionStorage.removeItem('aftertone.registryDetail'); } catch { /* ignore */ }
    renderApp();
  };
  const codeCancel = document.getElementById('reg-code-cancel');
  if (codeCancel) codeCancel.onclick = () => { state.regAddCode = false; renderApp(); };
  const onboardCancel = document.getElementById('reg-onboard-cancel');
  if (onboardCancel) onboardCancel.onclick = () => { state.regOnboard = false; renderApp(); };
  const onboardSave = document.getElementById('reg-onboard-save');
  const newColor = document.getElementById('reg-new-color');
  const newHex = document.getElementById('reg-new-color-hex');
  if (newColor && newHex) {
    newColor.oninput = () => { newHex.value = normalizeHexColor(newColor.value, '#2a8fdc'); };
    newHex.oninput = () => {
      const raw = newHex.value.trim();
      if (/^#?[0-9a-fA-F]{6}$/.test(raw)) newColor.value = normalizeHexColor(raw, '#2a8fdc');
    };
    newHex.onblur = () => {
      const raw = newHex.value.trim();
      if (/^#?[0-9a-fA-F]{3}$/.test(raw) || /^#?[0-9a-fA-F]{6}$/.test(raw)) {
        newColor.value = normalizeHexColor(raw, '#2a8fdc');
        newHex.value = newColor.value;
      }
    };
  }
  if (onboardSave) onboardSave.onclick = () => {
    const displayName = (document.getElementById('reg-new-name')?.value || '').trim();
    if (!displayName) { alert('Name is required.'); return; }
    let id = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'artist';
    if (CLIENTS[id]) {
      let n = 2;
      while (CLIENTS[`${id}_${n}`]) n += 1;
      id = `${id}_${n}`;
    }
    const shortName = ((document.getElementById('reg-new-short')?.value || '').trim() || displayName.slice(0, 4)).toUpperCase();
    const rec = createArtistRecord({
      id,
      displayName,
      shortName,
      brandColor: normalizeHexColor(
        document.getElementById('reg-new-color')?.value
          || document.getElementById('reg-new-color-hex')?.value
          || '#2a8fdc',
        '#2a8fdc',
      ),
      senderName: displayName,
      signoffGreeting: 'Talk soon',
      addressLine1: (document.getElementById('reg-new-addr1')?.value || '').trim() || 'PO Box 2046',
      addressLine2: (document.getElementById('reg-new-addr2')?.value || '').trim(),
      city: (document.getElementById('reg-new-city')?.value || '').trim(),
    });
    rec.city = rec.city || (document.getElementById('reg-new-city')?.value || '').trim();
    rec.url = rec.url || defaultClientUrl(id, rec.domain);
    CLIENTS[id] = rec;
    store.meta.set('extraClients', [...(store.meta.get('extraClients') || []), rec]);
    setRegistryDetail({ type: 'client', id });
  };

  const bindLive = (id, apply) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.oninput = () => {
      apply(el.value);
      refreshRegistryPreview();
    };
  };
  if (state.registryDetail?.type === 'client' && CLIENTS[state.registryDetail.id]) {
    const cid = state.registryDetail.id;
    bindLive('reg-display', (v) => {
      persistClientPatch(cid, { displayName: v });
      const row = document.querySelector(`.reg-row[data-client-id="${CSS.escape(cid)}"] .reg-row-name`);
      if (row) row.textContent = v;
      const head = document.querySelector('.reg-edit-head strong');
      if (head) head.textContent = v;
    });
    bindLive('reg-short', (v) => {
      persistClientPatch(cid, { shortName: v });
      const shown = (v || cid).toUpperCase();
      const pill = document.querySelector(`.reg-row[data-client-id="${CSS.escape(cid)}"] .reg-code-pill`);
      if (pill) pill.textContent = shown;
      const headPill = document.querySelector('.reg-edit-head .reg-code-pill');
      if (headPill) headPill.textContent = shown;
    });
    bindLive('reg-sender', (v) => persistClientPatch(cid, { senderName: v }));
    bindLive('reg-signoff', (v) => persistClientPatch(cid, { signoffGreeting: v }));
    bindLive('reg-addr1', (v) => persistClientPatch(cid, { addressLine1: v }));
    bindLive('reg-addr2', (v) => persistClientPatch(cid, { addressLine2: v }));
    bindLive('reg-city', (v) => persistClientPatch(cid, { city: v }));
    bindLive('reg-url', (v) => persistClientPatch(cid, { url: v }));
    const applyBrandColor = (v) => {
      const hex = normalizeHexColor(v, CLIENTS[cid]?.brandColor || '#6b4e9b');
      persistClientPatch(cid, { brandColor: hex });
      const picker = document.getElementById('reg-color');
      const hexField = document.getElementById('reg-color-hex');
      if (picker) picker.value = hex;
      if (hexField && document.activeElement !== hexField) hexField.value = hex;
      document.querySelectorAll(`.reg-row[data-client-id="${CSS.escape(cid)}"] .reg-code-pill, .reg-edit-head .reg-code-pill`).forEach((p) => {
        p.style.background = hex;
      });
    };
    bindLive('reg-color', applyBrandColor);
    const hexEl = document.getElementById('reg-color-hex');
    if (hexEl) {
      const commitHex = (raw, allowShort) => {
        const t = raw.trim();
        const ok = allowShort
          ? /^#?[0-9a-fA-F]{3}$/.test(t) || /^#?[0-9a-fA-F]{6}$/.test(t)
          : /^#?[0-9a-fA-F]{6}$/.test(t);
        if (ok) applyBrandColor(t);
      };
      hexEl.oninput = () => {
        commitHex(hexEl.value, false);
        refreshRegistryPreview();
      };
      hexEl.onblur = () => commitHex(hexEl.value, true);
    }
  }
  if (state.registryDetail?.type === 'list' && LISTS[state.registryDetail.id]) {
    const lid = state.registryDetail.id;
    bindLive('reg-list-name', (v) => {
      persistListPatch(lid, { displayName: v });
      const row = document.querySelector(`.reg-row[data-list-id="${CSS.escape(lid)}"] .reg-row-name`);
      if (row) row.textContent = v;
      const head = document.querySelector('.reg-edit-head strong');
      if (head) head.textContent = v;
    });
    bindLive('reg-list-code', (v) => {
      persistListPatch(lid, { shortCode: v });
      const shown = (v || lid).toUpperCase();
      const pill = document.querySelector(`.reg-row[data-list-id="${CSS.escape(lid)}"] .reg-code-pill`);
      if (pill) pill.textContent = shown;
      const headPill = document.querySelector('.reg-edit-head .reg-code-pill');
      if (headPill) headPill.textContent = shown;
    });
    bindLive('reg-list-footer', (v) => persistListPatch(lid, { addressFooter: v }));
  }

  // ── 3P vendor code registry — add / rename / delete / reset ───────────
  function afterCodesChanged(codes) {
    // Keep the editor/preview cyclers pointed at a code that still exists.
    if (!codes.includes(state.previewThreePCode)) state.previewThreePCode = codes[0] || null;
    if (!codes.includes(state.threePExpandedCode)) state.threePExpandedCode = null;
    renderApp();
  }
  const vcAddBtn = document.getElementById('vc-add-btn');
  if (vcAddBtn) vcAddBtn.onclick = () => {
    const raw = document.getElementById('vc-add-input')?.value || '';
    const code = normalizeThreePCode(raw);
    if (!code) { alert('Enter a code (letters/numbers, e.g. BWL).'); return; }
    const cur = activeThreePCodes();
    if (cur.includes(code)) { alert(`${code} is already in the list.`); return; }
    afterCodesChanged(setThreePCodes([...cur, code]));
    setRegistryDetail({ type: 'code', id: code });
  };
  if (state.registryDetail?.type === 'code') {
    const oldCode = state.registryDetail.id;
    const codeInput = document.getElementById('reg-code');
    if (codeInput) codeInput.oninput = () => refreshRegistryPreview();
    if (codeInput) codeInput.onchange = () => {
      const next = normalizeThreePCode(codeInput.value);
      const cur = activeThreePCodes();
      if (!next || next === oldCode) return;
      if (cur.includes(next)) { alert(`${next} already exists.`); codeInput.value = oldCode; return; }
      afterCodesChanged(setThreePCodes(cur.map((c) => (c === oldCode ? next : c))));
      setRegistryDetail({ type: 'code', id: next });
    };
    const codeDel = document.getElementById('reg-code-del');
    if (codeDel) codeDel.onclick = () => {
      const cur = activeThreePCodes();
      if (!confirm(`Delete vendor code "${oldCode}"? It won't be offered for 3P export anymore.`)) return;
      afterCodesChanged(setThreePCodes(cur.filter((c) => c !== oldCode)));
      setRegistryDetail(null);
    };
  }
  const vcResetBtn = document.getElementById('vc-reset-btn');
  if (vcResetBtn) vcResetBtn.onclick = () => {
    if (!confirm('Reset vendor codes to the built-in defaults?')) return;
    store.meta.remove('threePCodes');
    afterCodesChanged(activeThreePCodes());
  };

  // Campaign editor → toggle an inline Claude generator preloaded with the campaign.
  document.querySelectorAll('[data-open-tool]').forEach((el) => {
    el.onclick = () => openToolForCampaign(el.dataset.openTool, el.dataset.id);
  });
  const editorAssistClose = document.getElementById('editor-assist-close');
  if (editorAssistClose) editorAssistClose.onclick = () => {
    state.editorAssist = null;
    state.assistTab = null;
    renderApp();
  };

  const editorLpBtn = document.getElementById('editor-lp-btn');
  if (editorLpBtn) editorLpBtn.onclick = () => {
    goToLpForCampaign(state.activeCampaignId);
  };
  const editorLpClose = document.getElementById('editor-lp-close');
  if (editorLpClose) editorLpClose.onclick = () => { state.editorLp = false; renderApp(); };
  const openLpRows = (which) => {
    const c = activeCampaign();
    if (!c || !state.lpTemplates) return;
    const resolved = lpPagesForCampaign(c, state.lpTemplates);
    // Browsers may block popups after the first — that's why per-row links exist too.
    (resolved[which] || []).filter((r) => r.hasClone).forEach((r) => window.open(r.url, '_blank', 'noopener'));
  };
  const editorLpOpenPrimary = document.getElementById('editor-lp-open-primary');
  if (editorLpOpenPrimary) editorLpOpenPrimary.onclick = () => openLpRows('primary');
  const editorLpOpen3p = document.getElementById('editor-lp-open-3p');
  if (editorLpOpen3p) editorLpOpen3p.onclick = () => openLpRows('threeP');
  document.querySelectorAll('[data-lp-ref]').forEach((el) => {
    el.onclick = () => { state.lpRef = el.dataset.lpRef; renderApp(); };
  });
  // Save edited clone IDs back to lp/templates.json (the file the runner reads).
  const editorLpSave = document.getElementById('editor-lp-save');
  if (editorLpSave) editorLpSave.onclick = async () => {
    const c = activeCampaign();
    if (!c || !state.lpTemplates) return;
    const { key, type, missing } = lpPagesForCampaign(c, state.lpTemplates);
    if (missing) { state.lpSaveMsg = 'No template block for this client.'; renderApp(); return; }
    const t = state.lpTemplates[key];
    t[type] = t[type] || {};
    document.querySelectorAll('.lp-clone-id').forEach((el) => {
      const code = el.dataset.code;
      const val = (el.value || '').trim();
      t[type][code] = t[type][code] || {};
      if (val) t[type][code].clone_id = val;
      else delete t[type][code].clone_id;
    });
    try {
      await postJson('/api/lp-templates', { templates: state.lpTemplates });
      state.lpSaveMsg = 'Saved ✓';
    } catch (err) {
      state.lpSaveMsg = `Save failed: ${err.message}`;
    }
    renderApp();
    setTimeout(() => { state.lpSaveMsg = ''; renderApp(); }, 2500);
  };

  // (Old `create-campaign-btn` / `extract-doc-btn` handlers removed —
  //  the sheet's `sheet-process-btn` flow replaces both.)

  const approveCampaignBtn = document.getElementById('approve-campaign-btn');
  if (approveCampaignBtn) approveCampaignBtn.onclick = () => {
    const c = activeCampaign();
    approveCampaign(c);
    saveCampaign(c);
    renderApp();
  };

  const runLpBtn = document.getElementById('run-lp-btn');
  if (runLpBtn) runLpBtn.onclick = async () => {
    const c = activeCampaign();
    const codes = c.lpConfig?.listCodes?.length ? c.lpConfig.listCodes : getAvailableListCodes(c.sourceId);
    for (const code of codes) {
      try {
        const out = await postJson('/api/anedot-lp-runner', { campaignId: c.id, listCode: code });
        if (out.ok) {
          const sid = code === 'HF' ? 'lp_hf' : code === 'OHF' ? 'lp_ohf' : 'lp_mb';
          if (c.phaseState.steps[sid]) markStepDone(c, sid, { source: 'ui-lp-run' });
        }
      } catch (error) {
        alert(`LP run failed for ${code}: ${error.message}`);
        return;
      }
    }
    saveCampaign(c);
    alert('LP run requests completed');
    renderApp();
  };

  const step4RunBtn = document.getElementById('step4-run-btn');
  if (step4RunBtn) step4RunBtn.onclick = async () => {
    const c = activeCampaign();
    const codes = c.lpConfig?.listCodes?.length ? c.lpConfig.listCodes : getAvailableListCodes(c.sourceId);
    for (const code of codes) {
      try {
        const out = await postJson('/api/anedot-lp-runner', { campaignId: c.id, listCode: code });
        if (!out.ok) throw new Error(`Runner returned not ok for ${code}`);
        const sid = code === 'HF' ? 'lp_hf' : code === 'OHF' ? 'lp_ohf' : 'lp_mb';
        if (c.phaseState.steps[sid]) markStepDone(c, sid, { source: 'ui-step4-run' });
      } catch (error) {
        alert(`Step 4 LP run failed for ${code}: ${error.message}`);
        return;
      }
    }
    saveCampaign(c);
    renderApp();
  };

  const step1CreateBtn = document.getElementById('step1-create-from-doc-btn');
  if (step1CreateBtn) step1CreateBtn.onclick = async () => {
    const slug = (document.getElementById('step1-slug').value || '').trim();
    const sourceId = document.getElementById('step1-source').value;
    const input = document.getElementById('step1-docx');
    const file = input?.files?.[0];
    if (!slug) return alert('Slug required');
    if (!file) return alert('Choose a .docx file');
    if (!file.name.toLowerCase().endsWith('.docx')) return alert('File must end in .docx');
    if (file.size <= 0) return alert('File is empty');
    const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (!(header[0] === 0x50 && header[1] === 0x4b)) return alert('Invalid .docx zip signature');

    try {
      const b64 = await fileToBase64(file);
      const out = await postJson('/api/extract-claude', { fileData: b64, target: 'all' });
      const c = createCampaign({ slug, sourceId, sourceKind: 'client' });
      c.lpConfig.listCodes = getAvailableListCodes(sourceId);
      ensureVariant(c, 'HF');
      ensureVariant(c, 'AM');
      if (sourceId === 'lg_omg') ensureVariant(c, 'OHF');
      applyExtractionToCampaign(c, out);
      markStepDone(c, 'extract', { source: 'ui-step1' });
      saveCampaign(c);
      state.tab = 'step2';
      renderApp();
    } catch (error) {
      alert(error.message || 'Step 1 extraction failed');
    }
  };

  // QA1 — subject picker
  document.querySelectorAll('[data-pick-subject]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const c = activeCampaign();
      if (!c) return;
      c.base.defaultSubjectId = el.dataset.pickSubject;
      saveCampaign(c);
      renderApp();
    };
  });

  // QA1 — type picker (Video / Text)
  document.querySelectorAll('[data-set-type]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const c = activeCampaign();
      if (!c) return;
      c.type = el.dataset.setType;
      // Type is the single source of truth for graphic layout. Sync graphic.format
      // so the render-time picker (and any layout-derived UI) stays consistent.
      c.graphic = c.graphic || {};
      c.graphic.format = c.type === 'video' ? 'roadblock-16-9' : 'sidebar-321-400';
      // Capture in-flight edits in either editor lifecycle so we don't lose them
      if (typeof qaBodyEditor !== 'undefined') qaBodyEditor.captureToCampaign();
      if (typeof qaPsEditor   !== 'undefined') qaPsEditor.captureToCampaign();
      if (typeof edBodyEditor !== 'undefined') edBodyEditor.captureToCampaign();
      if (typeof edPsEditor   !== 'undefined') edPsEditor.captureToCampaign();
      saveCampaign(c);
      renderApp();
    };
  });

  // Hero-led toggle — roadblock graphic replaces the client logo header (video only)
  document.querySelectorAll('[data-toggle-hero-led]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const c = activeCampaign();
      if (!c) return;
      c.graphic = c.graphic || {};
      c.graphic.heroLed = !c.graphic.heroLed;
      saveCampaign(c);
      renderApp();
    };
  });

  // QA1 — list code toggle (HF/AM/OHF)
  document.querySelectorAll('[data-toggle-listcode]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      if (el.classList.contains('disabled')) return;
      const c = activeCampaign();
      if (!c) return;
      const code = el.dataset.toggleListcode;
      const list = c.lpConfig.listCodes || [];
      c.lpConfig.listCodes = list.includes(code) ? list.filter((x) => x !== code) : [...list, code];
      saveCampaign(c);
      renderApp();
    };
  });

  // QA1 — add subject
  const qaAddSubject = document.getElementById('qa-add-subject-btn');
  if (qaAddSubject) qaAddSubject.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    const text = prompt('New subject line');
    if (!text || !text.trim()) return;
    const id = `s-${Date.now()}`;
    c.base.subjects = [...(c.base.subjects || []), { id, text: text.trim(), source: 'user' }];
    c.base.defaultSubjectId = id;
    saveCampaign(c);
    renderApp();
  };

  // QA1 — graphic layout toggle (Sidebar / Roadblock)
  document.querySelectorAll('[data-set-graphic-format]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const c = activeCampaign();
      if (!c) return;
      c.graphic = c.graphic || {};
      c.graphic.format = el.dataset.setGraphicFormat;
      // Capture in-flight RTF edits before re-render so the iframes don't reset
      qaBodyEditor.captureToCampaign();
      qaPsEditor.captureToCampaign();
      saveCampaign(c);
      renderApp();
    };
  });

  // QA1 — body RTF toolbar
  document.querySelectorAll('[data-body-action]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      qaBodyEditor.exec(el.dataset.bodyAction);
    };
  });
  // QA1 — P.S. RTF toolbar (same actions, different editor)
  document.querySelectorAll('[data-ps-action]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      qaPsEditor.exec(el.dataset.psAction);
    };
  });
  // Editor — body RTF toolbar
  document.querySelectorAll('[data-ed-body-action]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      edBodyEditor.exec(el.dataset.edBodyAction);
    };
  });
  // Editor — P.S. RTF toolbar
  document.querySelectorAll('[data-ed-ps-action]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      edPsEditor.exec(el.dataset.edPsAction);
    };
  });
  // Keep text selection when clicking editor toolbar (bold/link need it).
  document.querySelectorAll('.qa-editor-toolbar .qa-tbtn').forEach((btn) => {
    btn.onmousedown = (ev) => ev.preventDefault();
  });
  // Editor — strip commas from greeting on type so the merge-tag stays valid
  const edGreetingInput = document.getElementById('ed-greeting');
  if (edGreetingInput) edGreetingInput.addEventListener('input', () => {
    if (edGreetingInput.value.includes(',')) {
      const cursor = edGreetingInput.selectionStart;
      edGreetingInput.value = edGreetingInput.value.replace(/,/g, '');
      try { edGreetingInput.setSelectionRange(cursor - 1, cursor - 1); } catch (_) { /* noop */ }
    }
  });

  // Editor — REALTIME save. Every form input writes through to localStorage
  // (debounced ~350ms) without going through store.subscribe → renderApp,
  // so focus stays put while typing. The Save button still does an explicit
  // saveCampaign for the visible flash + side effects.
  if (state.tab === 'editor') {
    const fieldIds = [
      'ed-slug', 'ed-greeting', 'ed-preview-text',
      'ed-signoff', 'ed-sender-name', 'ed-sig-line-1', 'ed-sig-line-2', 'ed-signature-path',
      'ed-youtube', 'ed-headline', 'ed-subhead',
      'ed-graphic-ftp', 'ed-graphic-alt', 'ed-graphic-hero-url', 'ed-graphic-hero-only',
      'ed-title-override',
    ];
    for (const id of fieldIds) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.addEventListener('input', scheduleEditorAutoSave);
      el.addEventListener('change', scheduleEditorAutoSave);
    }
  }

  // QA1 — Process to email (save fields + advance to Step 3 Editor)
  const qaSaveBtn = document.getElementById('qa-save-btn');
  if (qaSaveBtn) qaSaveBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    c.base.greeting = normalizeGreetingFallback(document.getElementById('qa-greeting').value) || 'Friend';
    // Body + P.S. come from the RTF iframes (or the source textareas if user
    // toggled into HTML view). Read directly into THIS c so saveCampaign(c)
    // below actually persists what's in the editors right now — going through
    // editor.captureToCampaign() would mutate a freshly-deserialized copy.
    c.base.bodyHtml = processCampaignBodyHtml(qaBodyEditor.readValue(), {
      stripGreeting: false,
      maxButtons: 2,
      linkRegistry: c.base?.links,
      theme: CLIENTS[c.sourceId],
    });
    c.base.psHtml   = processCampaignBodyHtml(qaPsEditor.readValue(), {
      stripGreeting: false,
      maxButtons: 1,
      linkRegistry: c.base?.links,
      theme: CLIENTS[c.sourceId],
    });
    c.lpConfig.youtubeUrl = document.getElementById('qa-youtube').value;
    c.lpConfig.headlineOverride = document.getElementById('qa-headline').value;
    c.lpConfig.subheadOverride = document.getElementById('qa-subhead').value;
    // Per-campaign signature override — falls back to CLIENTS[sourceId] in
    // render.js when any field is left blank.
    {
      const so = c.base.signatureOverride = c.base.signatureOverride || {};
      const signoff = document.getElementById('qa-signoff')?.value?.trim() || '';
      const sname   = document.getElementById('qa-sender-name')?.value?.trim() || '';
      const line1   = document.getElementById('qa-sig-line-1')?.value?.trim() ?? '';
      const line2   = document.getElementById('qa-sig-line-2')?.value?.trim() ?? '';
      const spath   = document.getElementById('qa-signature-path')?.value?.trim() || '';
      so.signoffGreeting = signoff;
      so.senderName      = sname;
      so.signatureLine1  = line1;
      so.signatureLine2  = line2;
      so.signaturePath   = spath;
    }
    commitSubjectPick(c);
    markStepDone(c, 'edit_email', { source: 'ui-step2' });
    saveCampaign(c);
    state.tab = 'done'; // → HTML-done congrats screen, then back to all campaigns
    renderApp();
  };

  // Done screen — Download HTML uses the canonical render() with a sensible
  // default variant. Picks HF for clients that have one, otherwise AM-Setlist.
  const doneExportBtn = document.getElementById('done-export-btn');
  if (doneExportBtn) doneExportBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    const client = CLIENTS[c.sourceId];
    const codes = c.lpConfig?.listCodes || [];
    let variantKey = codes.includes('HF') ? 'HF'
                  : codes.includes('OHF') ? 'OHF'
                  : codes.includes('AM') ? 'AM'
                  : (client?.houseListId ? 'HF' : 'AM');
    const opts = { includeFullDocument: true };
    if (variantKey === 'AM') opts.destId = 'setlist';
    let html;
    try { html = render(c, variantKey, opts); }
    catch (err) { console.error('[done export]', err); alert('Could not export — see console.'); return; }
    const parts = [c.sourceId, c.slug, variantKey.toLowerCase()];
    if (variantKey === 'AM') parts.push('setlist');
    const filename = parts.filter(Boolean).join('-') + '.html';
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    // Tiny visual confirm
    const orig = doneExportBtn.textContent;
    doneExportBtn.textContent = '✓ Downloaded';
    setTimeout(() => { doneExportBtn.textContent = orig; }, 1500);
  };
  const doneBackBtn = document.getElementById('done-back-btn');
  if (doneBackBtn) doneBackBtn.onclick = () => {
    state.tab = 'campaigns';
    renderApp();
  };

  document.querySelectorAll('.mark-step').forEach((el) => {
    el.onclick = () => {
      const c = activeCampaign();
      const id = el.dataset.step;
      const done = el.dataset.done === '1';
      if (done) c.phaseState.steps[id] = { ...c.phaseState.steps[id], done: false };
      else markStepDone(c, id, { source: 'ui-toggle' });
      saveCampaign(c);
      renderApp();
    };
  });

  document.querySelectorAll('.pick-variant').forEach((el)=>el.onclick=()=>{ state.variantKey = el.dataset.v; renderApp(); });

  // Editor — download the canonical email HTML for the active variant.
  // Uses the same dest/3P-code the live preview is showing so what you
  // download matches the iframe pixel-for-pixel.
  const applyGraphicBtn = document.getElementById('ed-apply-graphic-btn');
  if (applyGraphicBtn) applyGraphicBtn.onclick = (ev) => {
    ev.stopPropagation();
    applyGraphicToBodyFromPanel();
  };
  const useExampleGraphicBtn = document.getElementById('ed-use-example-graphic');
  if (useExampleGraphicBtn) useExampleGraphicBtn.onclick = (ev) => {
    ev.stopPropagation();
    const c = activeCampaign();
    const input = document.getElementById('ed-graphic-ftp');
    if (!c || !input) return;
    const roadblock = c.graphic?.format === 'roadblock-16-9' || c.type === 'video';
    input.value = roadblock ? EXAMPLE_VIDEO_GRAPHIC_URL : EXAMPLE_GRAPHIC_URL;
    applyGraphicToBodyFromPanel();
  };

  const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const flashExportBtn = (btn, label = '✓ Downloaded') => {
    if (!btn) return;
    const orig = btn.textContent;
    btn.textContent = label;
    setTimeout(() => { btn.textContent = orig; }, 1500);
  };

  const exportHtmlBtn = document.getElementById('ed-export-html-btn');
  if (exportHtmlBtn) exportHtmlBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    const v = state.variantKey;
    const opts = { includeFullDocument: true };
    if (v === 'AM') opts.destId = state.previewAmDestId;
    if (v === '3P') opts.threePCode = state.previewThreePCode;
    try {
      const html = render(c, v, opts);
      const parts = [c.sourceId, c.slug, v.toLowerCase()];
      if (v === 'AM') parts.push(state.previewAmDestId);
      if (v === '3P') parts.push((state.previewThreePCode || 'av').toLowerCase());
      downloadBlob(new Blob([html], { type: 'text/html' }), `${parts.filter(Boolean).join('-')}.html`);
      flashExportBtn(exportHtmlBtn);
    } catch (err) {
      console.error('[editor export]', err);
      alert('Could not export — see console for details.');
    }
  };

  const exportMbBothBtn = document.getElementById('ed-export-am-both-btn');
  if (exportMbBothBtn) exportMbBothBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    try {
      const files = buildAmProspectExportFiles(c);
      if (!files.length) return alert('Nothing to export.');
      const zip = buildZip(files);
      downloadBlob(new Blob([zip], { type: 'application/zip' }), `${c.sourceId}-${c.slug}-am-setlist-bside.zip`);
      flashExportBtn(exportMbBothBtn);
    } catch (err) {
      console.error('[editor export AM both]', err);
      alert('Could not export — see console for details.');
    }
  };

  const exportAiBundleBtn = document.getElementById('ed-export-ai-bundle-btn');
  if (exportAiBundleBtn) exportAiBundleBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    commitEditorFields(c);
    quickSave(c);
    try {
      const files = buildCampaignAiExportBundle(c);
      if (!files.length) return alert('Nothing to export.');
      const zip = buildZip(files);
      downloadBlob(new Blob([zip], { type: 'application/zip' }), `${c.sourceId}-${c.slug}-ai-bundle.zip`);
      flashExportBtn(exportAiBundleBtn, '✓ Zipped');
    } catch (err) {
      console.error('[editor export AI bundle]', err);
      alert('Could not export — see console for details.');
    }
  };

  const exportAll3pBtn = document.getElementById('ed-export-all-3p-btn');
  if (exportAll3pBtn) exportAll3pBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    try {
      const files = buildAllThreePExportFiles(c, { codes: activeThreePCodes() });
      if (!files.length) return alert('Nothing to export.');
      const zip = buildZip(files);
      downloadBlob(new Blob([zip], { type: 'application/zip' }), `${c.sourceId}-${c.slug}-3p-all.zip`);
      flashExportBtn(exportAll3pBtn);
    } catch (err) {
      console.error('[editor export all 3P]', err);
      alert('Could not export — see console for details.');
    }
  };

  // Editor — title chip is click-to-edit. Click swaps the chip for an
  // inline input prefilled with the current title. Enter / blur / ✓ saves.
  const titleChip = document.getElementById('ed-title-chip');
  if (titleChip) {
    const enterEdit = () => {
      state.editingTitle = true;
      renderApp();
      // Focus + select after re-render
      requestAnimationFrame(() => {
        const inp = document.getElementById('ed-title-override');
        if (inp) { inp.focus(); inp.select(); }
      });
    };
    titleChip.onclick = enterEdit;
    titleChip.onkeydown = (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); enterEdit(); }
    };
  }
  const titleInput = document.getElementById('ed-title-override');
  if (titleInput && state.editingTitle) {
    const commitTitleEdit = () => {
      const c = activeCampaign();
      if (!c) { state.editingTitle = false; renderApp(); return; }
      const computed = buildTitle(c, state.variantKey);
      const value = titleInput.value.trim();
      // Empty OR matches computed → no override (revert to computed)
      c.titleOverride = (!value || value === computed) ? null : value;
      state.editingTitle = false;
      saveCampaign(c);
      renderApp();
    };
    const cancelTitleEdit = () => { state.editingTitle = false; renderApp(); };
    titleInput.onblur = commitTitleEdit;
    titleInput.onkeydown = (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); commitTitleEdit(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); cancelTitleEdit(); }
    };
    const confirmBtn = document.getElementById('ed-title-confirm');
    if (confirmBtn) confirmBtn.onmousedown = (ev) => { ev.preventDefault(); commitTitleEdit(); };
  }
  // ↺ revert button (visible in both modes when an override exists)
  const titleRevertBtn = document.getElementById('ed-title-revert');
  if (titleRevertBtn) titleRevertBtn.onmousedown = (ev) => {
    ev.preventDefault();
    const c = activeCampaign();
    if (!c) return;
    c.titleOverride = null;
    state.editingTitle = false;
    saveCampaign(c);
    renderApp();
  };

  const edSource = document.getElementById('ed-source');
  if (edSource) edSource.onchange = () => {
    const c = activeCampaign();
    if (!c || !edSource.value || edSource.value === c.sourceId) return;
    if (_editorAutoSaveTimer) {
      clearTimeout(_editorAutoSaveTimer);
      _editorAutoSaveTimer = null;
    }
    restampCampaignBrand(applySourceClient(c, edSource.value));
    saveCampaign(c);
    renderApp();
  };

  // Editor — greeting fallback: strip commas as the user types so the merge
  // tag `[FirstName,fallback=X,]` never gets broken by extra commas.
  const greetInput = document.getElementById('ed-greeting');
  if (greetInput) {
    greetInput.addEventListener('input', () => {
      if (greetInput.value.includes(',')) {
        const cursor = greetInput.selectionStart;
        const next = greetInput.value.replace(/,/g, '');
        greetInput.value = next;
        try { greetInput.setSelectionRange(cursor - 1, cursor - 1); } catch (_) {}
      }
    });
  }
  // Same protection for the QA1 greeting input.
  const qaGreetInput = document.getElementById('qa-greeting');
  if (qaGreetInput) {
    qaGreetInput.addEventListener('input', () => {
      if (qaGreetInput.value.includes(',')) {
        const cursor = qaGreetInput.selectionStart;
        qaGreetInput.value = qaGreetInput.value.replace(/,/g, '');
        try { qaGreetInput.setSelectionRange(cursor - 1, cursor - 1); } catch (_) {}
      }
    });
  }

  // Editor preview cyclers — AM destination (IC ↔ TLD) and 3P code (AV/BM/.../RMET)
  document.querySelectorAll('[data-set-am-dest]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      state.previewAmDestId = el.dataset.setAmDest;
      renderApp();
    };
  });
  document.querySelectorAll('[data-three-code]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      state.previewThreePCode = el.dataset.threeCode;
      renderApp();
    };
  });

  const saveVariantBtn = document.getElementById('save-variant-btn');
  if (saveVariantBtn) saveVariantBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;

    // Read body + P.S. directly from the RTF editors into THIS c reference.
    // Going through editor.captureToCampaign() would mutate a freshly-deserialized
    // copy (activeCampaign() returns a new object every call). Both fields then
    // run through the sanitizer so sneaky donate URLs / YouTube wrappers /
    // externals are stripped or converted before commit.
    const srcSel = document.getElementById('ed-source');
    const sourceChanged = !!(srcSel?.value && srcSel.value !== c.sourceId);
    if (sourceChanged) applySourceClient(c, srcSel.value);

    const rawBody = edBodyEditor.readValue() || document.getElementById('body-input')?.value || '';
    const rawPs   = edPsEditor.readValue()   || document.getElementById('ps-input')?.value   || '';
    c.base.bodyHtml = processCampaignBodyHtml(rawBody, {
      stripGreeting: false,
      maxButtons: 2,
      linkRegistry: c.base?.links,
      theme: CLIENTS[c.sourceId],
    });
    c.base.psHtml   = processCampaignBodyHtml(rawPs, {
      stripGreeting: false,
      maxButtons: 1,
      linkRegistry: c.base?.links,
      theme: CLIENTS[c.sourceId],
    });
    if (sourceChanged) restampCampaignBrand(c);

    commitSubjectPick(c);

    const slugInput = document.getElementById('ed-slug');
    if (slugInput) {
      const next = slugInput.value.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
      if (next) c.slug = next;
    }

    const titleOv = document.getElementById('ed-title-override');
    if (titleOv) c.titleOverride = titleOv.value.trim() || null;
    const greet = document.getElementById('ed-greeting');
    if (greet) {
      c.base.greeting = normalizeGreetingFallback(greet.value) || 'Friend';
    }
    const preview = document.getElementById('ed-preview-text');
    if (preview) c.base.previewText = preview.value;
    if (!c.base.previewText?.trim()) {
      // Non-blocking — render() now falls back to a hook line pulled from
      // the body copy (never the subject), so this can't ship broken. But a
      // hand-written preview line always beats an auto-picked one, so nudge
      // the user rather than letting it slide silently.
      alert('No preview text set — the inbox snippet will fall back to a line pulled from the body copy. Consider writing one for a stronger hook.');
    }

    // Per-campaign signature override — skip when we just swapped artists so
    // the previous name/signoff/sig image don't stick on the new branding.
    if (!sourceChanged) {
      const so = c.base.signatureOverride = c.base.signatureOverride || {};
      const signoff = document.getElementById('ed-signoff')?.value?.trim() || '';
      const sname   = document.getElementById('ed-sender-name')?.value?.trim() || '';
      const line1   = document.getElementById('ed-sig-line-1')?.value?.trim() ?? '';
      const line2   = document.getElementById('ed-sig-line-2')?.value?.trim() ?? '';
      const spath   = document.getElementById('ed-signature-path')?.value?.trim() || '';
      so.signoffGreeting = signoff;
      so.senderName      = sname;
      so.signatureLine1  = line1;
      so.signatureLine2  = line2;
      so.signaturePath   = spath;
    }

    // LP config
    const yt = document.getElementById('ed-youtube');
    if (yt) c.lpConfig.youtubeUrl = yt.value.trim();
    const hl = document.getElementById('ed-headline');
    if (hl) c.lpConfig.headlineOverride = hl.value;
    const sh = document.getElementById('ed-subhead');
    if (sh) c.lpConfig.subheadOverride = sh.value;

    // Graphic config — file name, alt text, FTP URL. The FTP URL field is
    // pre-populated with the resolved placeholder URL so the user can see
    // what's being used; if they leave it as the placeholder we treat that
    // as "no real upload yet" (isPlaceholder=true, ftpUrl=null) so the
    // render-time placeholder picker keeps doing its thing.
    c.graphic = c.graphic || {};
    const gFtp = document.getElementById('ed-graphic-ftp');
    if (gFtp) {
      const v = gFtp.value.trim();
      if (isPlaceholderGraphicUrl(v)) {
        c.graphic.ftpUrl = null;
        c.graphic.isPlaceholder = true;
      } else {
        c.graphic.ftpUrl = v;
        c.graphic.isPlaceholder = false;
      }
    }
    const gAlt = document.getElementById('ed-graphic-alt');
    if (gAlt) c.graphic.altText = gAlt.value;
    const gHeroUrl = document.getElementById('ed-graphic-hero-url');
    if (gHeroUrl) c.graphic.heroUrl = gHeroUrl.value.trim() || null;
    const gHeroOnly = document.getElementById('ed-graphic-hero-only');
    if (gHeroOnly) c.graphic.heroOnly = !!gHeroOnly.checked;

    markStepDone(c, 'edit_email', { source: 'ui-editor' });
    markStepDone(c, 'save_email', { source: 'ui-editor' });
    saveCampaign(c);
    // Visual confirm
    const orig = saveVariantBtn.textContent;
    saveVariantBtn.textContent = '✓ Saved';
    setTimeout(() => {
      saveVariantBtn.textContent = orig;
      renderApp();
    }, 600);
  };

  const approveVariantBtn = document.getElementById('approve-variant-btn');
  if (approveVariantBtn) approveVariantBtn.onclick = () => {
    const c = activeCampaign();
    ensureVariant(c, state.variantKey);
    approveVariant(c, state.variantKey);
    saveCampaign(c);
    renderApp();
  };

  const dryPushBtn = document.getElementById('dry-push-btn');
  if (dryPushBtn) dryPushBtn.onclick = async () => {
    const c = activeCampaign();
    try {
      const out = await push(c, state.variantKey, { dryRun: true });
      alert(`Dry push ok -> ${out.platform}/${out.listSlug}`);
    } catch (e) {
      alert(e.message);
    }
  };

  const sendyPushBtn = document.getElementById('sendy-push-btn');
  if (sendyPushBtn) sendyPushBtn.onclick = async () => {
    const c = activeCampaign();
    ensureVariant(c, state.variantKey);
    if (!c.variants[state.variantKey].approved) return alert('Approve variant first');
    const html = render(c, state.variantKey, { includeFullDocument: true });
    const subject = campaignSubject(c);
    const listSlug = sendyListSlugForVariant(c.sourceId, state.variantKey);
    if (!listSlug) return alert(`No Sendy list slug for source ${c.sourceId} variant ${state.variantKey}`);
    try {
      const out = await postJson('/api/push-sendy', { subject, html, listSlug });
      if (!out.ok) return alert('Push request failed');
      markStepDone(c, 'qa_wiring', { source: 'ui-sendy' });
      markStepDone(c, 'push_main', { source: 'ui-sendy' });
      saveCampaign(c);
      alert(`Sendy push request OK (${listSlug})`);
      renderApp();
    } catch (error) {
      alert(error.message || 'Push request failed');
    }
  };

  // ── Sendy Poster — verified, draft-only, multi-list ──────────────────────
  const sendyCreateBtn = document.getElementById('sendy-create-drafts-btn');
  if (sendyCreateBtn) sendyCreateBtn.onclick = async () => {
    const c = activeCampaign();
    const statusEl = document.getElementById('sendy-poster-status');
    const append = (line, cls = '') => {
      if (statusEl) statusEl.innerHTML += `<div class="${cls === 'ok' ? 'muted' : ''}" style="${cls === 'error' ? 'color:#c00' : cls === 'ok' ? 'color:#137a3e' : ''}">${escapeHtml(line)}</div>`;
    };

    const rows = [...document.querySelectorAll('.sendy-row')];
    const verified = rows.filter((row) => row.querySelector('.sendy-verify')?.checked);
    if (!verified.length) return alert('Tick "Verified" on at least one list before creating drafts.');

    const labels = verified.map((row) => row.querySelector('strong')?.textContent).join(', ');
    if (!confirm(`Create Sendy DRAFTS (no send) for:\n\n${labels}\n\nEach opens as an unsent draft in Sendy for a human to send.`)) return;

    sendyCreateBtn.disabled = true;
    if (statusEl) statusEl.innerHTML = '';
    let ok = 0, failCount = 0;

    for (const row of verified) {
      const slug = row.dataset.slug;
      const variantKey = row.dataset.variant;
      const destId = row.dataset.dest;
      const label = row.querySelector('strong')?.textContent || slug;
      const fromName = row.querySelector('.sendy-from-name')?.value.trim() || '';
      const subject = row.querySelector('.sendy-subject')?.value.trim() || '';
      const fromEmail = row.querySelector('.sendy-from-email')?.value.trim() || '';
      const replyTo = row.querySelector('.sendy-reply-to')?.value.trim() || '';
      const title = row.querySelector('.sendy-title')?.value.trim() || subject;

      try {
        // Canonical render for this list's variant + destination (the big rule).
        const renderOpts = { includeFullDocument: true };
        if (variantKey === 'AM') renderOpts.destId = destId;
        const html = render(c, variantKey, renderOpts);

        // Throws on any missing required field before we ever hit the network.
        const payload = buildSendyDraftPayload({ slug, title, subject, html, fromName, fromEmail, replyTo });

        append(`Posting draft for ${label}…`);
        const resp = await fetch(SENDY_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: payload,
          mode: 'cors',
        });
        const text = await resp.text();
        const ctype = resp.headers.get('Content-Type') || '';
        if (!resp.ok) throw new Error(text || `Sendy error ${resp.status}`);
        if (ctype.includes('application/json')) {
          let data;
          try { data = JSON.parse(text); } catch { throw new Error('Invalid JSON from Sendy'); }
          if (data && data.success === false) throw new Error(data.message || 'Sendy reported an error');
        } else if (!/campaign created|success/i.test(text)) {
          throw new Error(text.trim() || 'Unexpected Sendy response');
        }
        append(`✓ Draft created for ${label}`, 'ok');
        ok++;
      } catch (err) {
        if (err && err.message === 'Failed to fetch') {
          // Sendy usually creates the draft anyway; the browser just can't read
          // the CORS response. Flag it as likely-created for manual verification.
          append(`✓ Draft likely created for ${label} — browser couldn't confirm, verify in Sendy`, 'ok');
          ok++;
        } else {
          append(`✗ ${label}: ${err.message}`, 'error');
          failCount++;
        }
      }
    }

    if (ok) {
      markStepDone(c, 'push_main', { source: 'ui-sendy-poster' });
      saveCampaign(c);
    }
    append(`Done — ${ok} draft(s) created${failCount ? `, ${failCount} failed` : ''}.`, failCount ? 'error' : 'ok');
    sendyCreateBtn.disabled = false;
  };

  const start3p = document.getElementById('start-3p-lps-btn');
  if (start3p) start3p.onclick = () => {
    const c = activeCampaign();
    const enabled = [...document.querySelectorAll('.pcode:checked')].map((x) => x.dataset.code);
    c.threeP.codesEnabled = enabled;
    enabled.forEach((code) => (c.threeP.codeStatus[code] = 'success'));
    markStepDone(c, 'three_p_lps', { source: 'ui-3p' });
    markStepDone(c, 'three_p_verify', { source: 'ui-3p' });
    saveCampaign(c);
    renderApp();
  };

  const sendVendors = document.getElementById('send-vendors-btn');
  if (sendVendors) sendVendors.onclick = async () => {
    const c = activeCampaign();
    if (!c.phaseState.approvalReceivedAt) return alert('Approve campaign first');
    const enabledCodes = c.threeP.codesEnabled || [];
    if (!enabledCodes.length) return alert('Enable at least one 3P code first');
    const unsettled = enabledCodes.filter((code) => {
      const s = c.threeP.codeStatus?.[code];
      return s !== 'success' && s !== 'error';
    });
    if (unsettled.length) return alert(`3P codes still pending: ${unsettled.join(', ')}`);
    const payload = {
      campaignId: c.id,
      vendorEmail: buildVendorEmail(c),
      recipients: [],
      codes: enabledCodes,
    };
    try {
      const out = await postJson('/api/outlook-vendor-send', payload);
      if (!out.ok) return alert('3P send request failed');
      c.threeP.sentAt = new Date().toISOString();
      markStepDone(c, 'three_p_push', { source: 'ui-3p-send' });
      saveCampaign(c);
      alert('3P send request complete');
      renderApp();
    } catch (error) {
      alert(error.message || '3P send request failed');
    }
  };

  const captionAiBtn = document.getElementById('caption-ai-btn');
  if (captionAiBtn) captionAiBtn.onclick = () => {
    const c = activeCampaign();
    const bias = (document.getElementById('caption-bias').value || '').trim();
    const id = `cap-${Date.now()}`;
    const text = bias
      ? `${bias}: ${c.slug} update and urgent supporter action.`
      : `${c.slug} update with supporter call to action.`;
    c.captions.options.push({
      id,
      text,
      source: 'ai',
      biasUsed: bias || null,
      editedFrom: null,
      savedAt: new Date().toISOString(),
    });
    c.captions.selectedId = id;
    c.captions.biasHistory.push({ text: bias, at: new Date().toISOString() });
    markStepDone(c, 'caption', { source: 'ui-step5' });
    saveCampaign(c);
    renderApp();
  };

  const captionRerollBtn = document.getElementById('caption-reroll-btn');
  if (captionRerollBtn) captionRerollBtn.onclick = () => {
    const c = activeCampaign();
    const bias = (document.getElementById('caption-bias').value || '').trim();
    const id = `cap-${Date.now()}`;
    c.captions.options.push({
      id,
      text: `${c.slug}: alternate caption option ${c.captions.options.length + 1}${bias ? ` (${bias})` : ''}.`,
      source: 'ai',
      biasUsed: bias || null,
      editedFrom: null,
      savedAt: new Date().toISOString(),
    });
    c.captions.selectedId = id;
    markStepDone(c, 'caption', { source: 'ui-step5-reroll' });
    saveCampaign(c);
    renderApp();
  };

  const saveCaptionBtn = document.getElementById('save-caption-btn');
  if (saveCaptionBtn) saveCaptionBtn.onclick = () => {
    const c = activeCampaign();
    const text = (document.getElementById('caption-edit').value || '').trim();
    if (!text) return alert('Caption text required');
    const selected = (c.captions.options || []).find((x) => x.id === c.captions.selectedId);
    const id = `cap-user-${Date.now()}`;
    c.captions.options.push({
      id,
      text,
      source: 'user-edit',
      biasUsed: selected?.biasUsed || null,
      editedFrom: selected?.id || null,
      savedAt: new Date().toISOString(),
    });
    c.captions.selectedId = id;
    markStepDone(c, 'caption', { source: 'ui-step5-user' });
    saveCampaign(c);
    renderApp();
  };

  const saveGfxBtn = document.getElementById('save-gfx-btn');
  if (saveGfxBtn) saveGfxBtn.onclick = () => {
    const c = activeCampaign();
    const fileInput = document.getElementById('gfx-file');
    const format = document.getElementById('gfx-format').value;
    const file = fileInput?.files?.[0];
    if (!file) return alert('Choose a graphic file first');
    c.graphic.file = file.name;
    c.graphic.format = format;
    c.graphic.uploadedAt = new Date().toISOString();
    c.graphic.isPlaceholder = false;
    markStepDone(c, 'photoshop', { source: 'ui-step5' });
    markStepDone(c, 'ftp_upload', { source: 'ui-step5' });
    saveCampaign(c);
    renderApp();
  };

  if (state.editorAssist) {
    wireToolsPanel(state, { renderApp, openLp: goToLpForCampaign });
  }
  if (state.tab === 'rentals') {
    wireDistributionPanel(state, { renderApp });
  }
}

// ──────────────────────────────────────────────────────────────────────
// QA1 body RTF editor (ported from signal-end-game.html — iframe with a
// contenteditable region + toolbar that drives execCommand). Kept in sync
// with state.activeCampaignId.base.bodyHtml.
// ──────────────────────────────────────────────────────────────────────
/**
 * Factory for the iframe-based contenteditable WYSIWYG editor used in QA1.
 * Both the Body and P.S. fields use the same editor — they just point at
 * different DOM ids and write to different campaign fields.
 *
 * @param {object} cfg
 * @param {string} cfg.iframeId   — id of the <iframe>
 * @param {string} cfg.shellId    — id of the .qa-editor-shell wrapping the iframe + status
 * @param {string} cfg.sourceId   — id of the hidden <textarea> used for HTML-source view
 * @param {string} cfg.statusId   — id of the status line below the iframe
 * @param {string} cfg.field      — campaign.base[field] this editor writes to ('bodyHtml' | 'psHtml')
 * @param {string} cfg.placeholder — placeholder when the field is empty
 * @param {number} [cfg.minHeight=260] — px min-height for source view
 */
function createQaRtfEditor(cfg) {
  return {
    cfg,
    mountedFor: null,        // `${campaignId}::step2` while mounted
    iframe: null,
    bodyEl: null,            // <div id="qa-…-body" contenteditable>
    source: false,           // true when user is in HTML/source view
    dirty: false,            // true when the user has typed since last load/commit
    ensureMounted() {
      const targetTab = cfg.tab || 'step2';
      if (state.tab !== targetTab) return;
      const c = activeCampaign();
      if (!c) return;
      const key = `${c.id}::${targetTab}::${cfg.field}`;
      const iframe = document.getElementById(cfg.iframeId);
      if (!iframe) return;
      if (this.mountedFor === key && this.iframe === iframe) return;
      this.iframe = iframe;
      this.mountedFor = key;
      this.source = false;
      this.writeIframeContent(c.base[cfg.field] || '', c);
      const ta = document.getElementById(cfg.sourceId);
      if (ta) ta.style.display = 'none';
    },
    writeIframeContent(html, campaign = null) {
      if (!this.iframe) return;
      let displayHtml = html || '';
      if (campaign && cfg.field === 'bodyHtml' && displayHtml) {
        const hasCustom = !!(campaign.graphic?.ftpUrl && !campaign.graphic?.isPlaceholder);
        displayHtml = syncEmbeddedGraphicSrc(displayHtml, resolveCampaignGraphicUrl(campaign), hasCustom);
      }
      const safeHtml = displayHtml || `<p style="color:#9ca3af;font-style:italic;">${cfg.placeholder || 'Type here…'}</p>`;
      const tryWrite = (retryLeft) => {
        const doc = this.iframe?.contentDocument;
        if (!doc) {
          if (retryLeft > 0) {
            requestAnimationFrame(() => tryWrite(retryLeft - 1));
          } else {
            this.setStatus('iframe failed to initialize — refresh the page', 'warn');
          }
          return;
        }
        const ceId = `${cfg.iframeId}-ce`;
        doc.open();
        doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>
          body{margin:0;padding:14px 16px;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#111;}
          #${ceId} p{margin:0 0 1em;}
          #${ceId} p:last-child{margin-bottom:0;}
          img{max-width:100%;height:auto;}
          a{color:#1d4ed8;text-decoration:underline;}
          strong,b{font-weight:700;}
          #${ceId}:focus{outline:2px solid rgba(63,160,235,0.45);outline-offset:-2px;}
          .video-roadblock{outline:2px dashed rgba(63,160,235,0.35);outline-offset:4px;margin:16px 0;}
          .video-roadblock:hover{outline-color:rgba(63,160,235,0.6);}
        </style></head><body><div id="${ceId}" contenteditable="true" spellcheck="true">${safeHtml}</div></body></html>`);
        doc.close();
        const bodyEl = doc.getElementById(ceId);
        this.bodyEl = bodyEl || null;
        if (bodyEl) {
          bodyEl.addEventListener('input', () => this.markDirty());
        }
        this.dirty = false; // freshly loaded from stored content
        this.setStatus('clean — typing here is preserved across other clicks', '');
      };
      tryWrite(3);
    },
    markDirty() {
      this.dirty = true;
      this.setStatus('unsaved edits — Process to email or Save QA1 to commit', 'warn');
      if (cfg.tab === 'editor' && (cfg.field === 'bodyHtml' || cfg.field === 'psHtml')) {
        scheduleEditorPreviewRefresh();
      }
    },
    setStatus(msg, tone) {
      const el = document.getElementById(cfg.statusId);
      if (!el) return;
      el.textContent = msg;
      el.classList.remove('warn', 'ok');
      if (tone) el.classList.add(tone);
    },
    readValue() {
      if (this.source) {
        const ta = document.getElementById(cfg.sourceId);
        return ta ? ta.value : '';
      }
      if (this.bodyEl) return this.bodyEl.innerHTML || '';
      const ta = document.getElementById(cfg.sourceId);
      return ta ? ta.value : '';
    },
    /**
     * Persist the current iframe HTML to the active campaign + localStorage.
     * NOTE: activeCampaign() returns a freshly-deserialized object each call,
     * so a bare `c.base[cfg.field] = …` mutation is on a throwaway copy. We
     * MUST round-trip through saveCampaign() to actually persist. The
     * equal-value short-circuit prevents the save→subscribe→renderApp→
     * captureToCampaign loop from going infinite.
     */
    captureToCampaign() {
      if (this.mountedFor == null) return;
      const c = activeCampaign();
      if (!c) return;
      const v = this.readValue();
      if ((c.base[cfg.field] || '') === (v || '')) { this.dirty = false; return; }
      c.base[cfg.field] = v;
      saveCampaign(c);
      this.dirty = false; // now consistent with what's persisted in localStorage
    },
    toggleSource() {
      const ta = document.getElementById(cfg.sourceId);
      if (!ta) return;
      if (!this.source) {
        const html = this.bodyEl ? this.bodyEl.innerHTML : '';
        ta.value = html;
        this.iframe && (this.iframe.style.display = 'none');
        ta.style.display = 'block';
        ta.style.minHeight = (cfg.minHeight || 260) + 'px';
        this.source = true;
        ta.oninput = () => this.markDirty(); // raw-HTML edits count as unsaved too
        this.setStatus('HTML source view — toggle off to return to WYSIWYG', '');
      } else {
        this.source = false;
        this.iframe && (this.iframe.style.display = 'block');
        ta.style.display = 'none';
        const c = activeCampaign();
        this.writeIframeContent(ta.value, c);
      }
    },
    // Run an action against the iframe contenteditable
    exec(action) {
      if (this.source) {
        return;
      }
      if (!this.iframe || !this.iframe.contentDocument) return;
      const doc = this.iframe.contentDocument;
      const sel = doc.getSelection();
      const focusBody = () => { if (this.bodyEl) this.bodyEl.focus(); };
      const finish = () => { this.markDirty(); };

    // Recognizes any stamped CTA button regardless of theme color (yellow,
    // FW's red, etc.) via the STAMPED_BUTTON_MARKER attribute; falls back to
    // the legacy yellow-only check for buttons stamped before that marker existed.
    const findYellowButtonAnchor = (startNode) => {
      let node = startNode;
      while (node && node !== doc.body) {
        if (node.nodeType === 1 && node.nodeName === 'A') {
          if (node.hasAttribute?.(STAMPED_BUTTON_MARKER)) return node;
          const style = node.getAttribute('style') || '';
          if (/background-color\s*:\s*#f7cb00/i.test(style)) return node;
        }
        if (node.nodeType === 1 && node.nodeName === 'DIV') {
          const inner = node.querySelector?.(`a[${STAMPED_BUTTON_MARKER}], a[style*="f7cb00"], a[style*="F7CB00"]`);
          if (inner) return inner;
        }
        node = node.parentNode;
      }
      return null;
    };

    const wrapInLink = (href) => {
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        alert('Select text in the editor first, then click Add link.');
        return false;
      }
      const range = sel.getRangeAt(0);
      try {
        const strong = doc.createElement('strong');
        const a = doc.createElement('a');
        a.setAttribute('href', href);
        a.appendChild(range.extractContents());
        strong.appendChild(a);
        range.insertNode(strong);
        sel.removeAllRanges();
        return true;
      } catch (err) {
        console.warn('[qa-body] link wrap failed:', err);
        try { doc.execCommand('createLink', false, href); return true; } catch (_) { return false; }
      }
    };

    const toggleWrap = (tag) => {
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        alert(`Select text first, then click ${tag === 'strong' ? 'Bold' : 'Italic'}.`);
        return;
      }
      const range = sel.getRangeAt(0);
      try {
        const el = doc.createElement(tag);
        el.appendChild(range.extractContents());
        range.insertNode(el);
        sel.removeAllRanges();
      } catch {
        doc.execCommand(tag === 'strong' ? 'bold' : 'italic');
      }
    };

    switch (action) {
      case 'bold':   focusBody(); toggleWrap('strong'); finish(); return;
      case 'italic': focusBody(); toggleWrap('em'); finish(); return;
      case 'list':   focusBody(); doc.execCommand('insertUnorderedList'); finish(); return;
      case 'center': focusBody(); doc.execCommand('justifyCenter'); finish(); return;
      case 'undo':   focusBody(); doc.execCommand('undo'); finish(); return;
      case 'source': this.toggleSource(); return;
      case 'link': {
        const raw = prompt('Donation amount for this link (e.g. 35, 50, 100). Leave blank for default:', '');
        if (raw === null) return;
        const n = raw.trim() !== '' ? parseInt(raw.trim(), 10) : NaN;
        const href = (n > 0 && !Number.isNaN(n)) ? `xlink${n}x` : 'xlinkx';
        if (wrapInLink(href)) finish();
        return;
      }
      case 'editlink': {
        let node = sel && sel.anchorNode;
        while (node && node !== doc.body && node.nodeName !== 'A') node = node.parentNode;
        if (!node || node.nodeName !== 'A') { alert('Click inside an existing link first.'); return; }
        const newUrl = prompt('Edit link URL:', node.getAttribute('href') || '');
        if (newUrl == null) return;
        node.setAttribute('href', newUrl);
        finish();
        return;
      }
      case 'roadblockUp':
      case 'roadblockDown': {
        if (!this.bodyEl) return;
        const block = this.bodyEl.querySelector('.video-roadblock')
          || [...this.bodyEl.querySelectorAll('img[alt="Donation Page"]')]
            .map((img) => img.closest('.video-roadblock, div, p'))
            .find(Boolean);
        if (!block) {
          alert('No roadblock image in the body — use Insert roadblock here first.');
          return;
        }
        const up = action === 'roadblockUp';
        const nextBlockSibling = (el, backward) => {
          let s = backward ? el.previousElementSibling : el.nextElementSibling;
          while (s && s.nodeType !== 1) {
            s = backward ? s.previousElementSibling : s.nextElementSibling;
          }
          return s;
        };
        const sib = nextBlockSibling(block, up);
        if (!sib) {
          alert(up ? 'Roadblock is already at the top.' : 'Roadblock is already at the bottom.');
          return;
        }
        if (up) block.parentNode.insertBefore(block, sib);
        else block.parentNode.insertBefore(sib, block);
        this.bodyEl.querySelectorAll('p').forEach((p) => {
          if (!p.textContent.trim() && !p.querySelector('img,div,table')) p.remove();
        });
        finish();
        return;
      }
      case 'roadblock': {
        if (!this.bodyEl) return;
        const c = activeCampaign();
        const isVideoCampaign = !!(c?.lpConfig?.youtubeUrl || c?.type === 'video');
        const explicit = c?.graphic?.format;
        const useRoadblock = explicit === 'roadblock-16-9' || (!explicit && isVideoCampaign);
        const imgSrc = c ? resolveCampaignGraphicUrl(c) : 'xgraphicx';

        const insertRoadblockAtCursor = (blockEl) => {
          focusBody();
          const marker = `<span data-roadblock-insert="\u200b"></span>`;
          let ok = false;
          try {
            ok = doc.execCommand('insertHTML', false, marker + blockEl.outerHTML + '<p><br></p>');
          } catch {
            ok = false;
          }
          if (!ok && sel?.rangeCount) {
            const range = sel.getRangeAt(0);
            range.collapse(false);
            range.insertNode(blockEl);
            const tail = doc.createElement('p');
            tail.innerHTML = '<br>';
            if (blockEl.parentNode) blockEl.parentNode.insertBefore(tail, blockEl.nextSibling);
          } else {
            const mark = this.bodyEl.querySelector('[data-roadblock-insert]');
            if (mark) {
              mark.replaceWith(blockEl);
            }
          }
        };

        const existing = this.bodyEl.querySelector('.video-roadblock');
        if (existing) {
          const img = existing.querySelector('img[alt="Donation Page"]');
          if (img && c) img.setAttribute('src', imgSrc);
          insertRoadblockAtCursor(existing);
          finish();
          return;
        }

        const wrap = doc.createElement('div');
        wrap.className = 'video-roadblock';
        wrap.setAttribute('style', 'text-align:center;margin:16px 0;');
        const a = doc.createElement('a');
        a.setAttribute('href', 'xlinkx');
        a.setAttribute('style', 'text-decoration:none;');
        const img = doc.createElement('img');
        img.setAttribute('src', imgSrc);
        img.setAttribute('alt', 'Donation Page');
        img.setAttribute('width', '582');
        img.setAttribute('style', 'border:0;outline:none;max-width:97%;height:auto;display:block;margin:0 auto;');
        a.appendChild(img);
        wrap.appendChild(a);
        insertRoadblockAtCursor(wrap);

        if (c) {
          c.graphic = c.graphic || {};
          c.graphic.format = useRoadblock ? 'roadblock-16-9' : 'sidebar-321-400';
          saveCampaign(c);
        }
        sel.removeAllRanges();
        finish();
        return;
      }
      case 'button': {
        if (!sel || sel.rangeCount === 0 || sel.isCollapsed) { alert('Select the button label text first.'); return; }
        const txt = sel.toString().trim();
        if (!txt) { alert('Selected text was empty.'); return; }
        const raw = prompt('Donation amount for this button (e.g. 35, 50). Leave blank for default:', '');
        if (raw === null) return;
        const n = raw.trim() !== '' ? parseInt(raw.trim(), 10) : NaN;
        const href = (n > 0 && !Number.isNaN(n)) ? `xlink${n}x` : 'xlinkx';
        // Themed per client (e.g. Freedom Watch's red/white) — falls back to
        // the default yellow/black when the client has no override. Escape
        // the label since buildEmailButtonHtml interpolates it into raw HTML
        // (unlike the old textContent-based build, which escaped implicitly).
        const escapedTxt = txt.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const container = doc.createElement('div');
        container.innerHTML = buildEmailButtonHtml(href, escapedTxt, CLIENTS[activeCampaign()?.sourceId]);
        const wrap = container.firstElementChild;
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(wrap);
        sel.removeAllRanges();
        finish();
        return;
      }
      case 'amountGrid': {
        // Shane-style $25/$50/$100 + OTHER tile row — themed per client the
        // same way the single button is (buildAmountGridHtml in button-stamp.js).
        // Inserts at the cursor; no text selection required.
        const raw = prompt('Amounts for this grid (comma-separated, e.g. 25,50,100). Leave blank for default:', '');
        if (raw === null) return;
        const amounts = raw.trim()
          ? raw.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => n > 0)
          : undefined;
        const gridHtml = buildAmountGridHtml(amounts, CLIENTS[activeCampaign()?.sourceId]);
        const container = doc.createElement('div');
        container.innerHTML = `${gridHtml}<p><br></p>`;
        const frag = doc.createDocumentFragment();
        while (container.firstChild) frag.appendChild(container.firstChild);
        if (sel && sel.rangeCount) {
          const range = sel.getRangeAt(0);
          range.collapse(false);
          range.insertNode(frag);
        } else if (this.bodyEl) {
          this.bodyEl.appendChild(frag);
        }
        sel?.removeAllRanges?.();
        finish();
        return;
      }
      case 'unlinkButton': {
        const btnA = findYellowButtonAnchor(sel?.anchorNode);
        if (!btnA) {
          alert('Click inside a yellow email button (or select it), then click Button → link.');
          return;
        }
        const href = btnA.getAttribute('href') || 'xlinkx';
        const label = (btnA.textContent || '').trim() || 'Donate';
        const p = doc.createElement('p');
        const strong = doc.createElement('strong');
        const a = doc.createElement('a');
        a.setAttribute('href', href);
        a.textContent = label;
        strong.appendChild(a);
        p.appendChild(strong);
        const block = btnA.closest('div[style*="text-align"]') || btnA.parentNode;
        if (block?.parentNode) block.parentNode.replaceChild(p, block);
        else btnA.parentNode?.replaceChild(p, btnA);
        sel.removeAllRanges();
        finish();
        return;
      }
    }
    },
  };
}

// Four instances — same code, different DOM ids + target campaign field.
// Two for QA1 (step2), two for the campaign editor (state.tab === 'editor').
const qaBodyEditor = createQaRtfEditor({
  iframeId: 'qa-body-iframe',
  shellId:  'qa-body-shell',
  sourceId: 'qa-body',
  statusId: 'qa-body-status',
  tab:      'step2',
  field:    'bodyHtml',
  placeholder: 'Click here and start typing the body…',
  minHeight: 260,
});
const qaPsEditor = createQaRtfEditor({
  iframeId: 'qa-ps-iframe',
  shellId:  'qa-ps-shell',
  sourceId: 'qa-ps',
  statusId: 'qa-ps-status',
  tab:      'step2',
  field:    'psHtml',
  placeholder: 'Click here and start typing the P.S.…',
  minHeight: 120,
});
const edBodyEditor = createQaRtfEditor({
  iframeId: 'ed-body-iframe',
  shellId:  'ed-body-shell',
  sourceId: 'ed-body-source',
  statusId: 'ed-body-status',
  tab:      'editor',
  field:    'bodyHtml',
  placeholder: 'Click here and start typing the body…',
  minHeight: 260,
});
const edPsEditor = createQaRtfEditor({
  iframeId: 'ed-ps-iframe',
  shellId:  'ed-ps-shell',
  sourceId: 'ed-ps-source',
  statusId: 'ed-ps-status',
  tab:      'editor',
  field:    'psHtml',
  placeholder: 'Click here and start typing the P.S.…',
  minHeight: 120,
});
const QA_RTF_EDITORS = [qaBodyEditor, qaPsEditor, edBodyEditor, edPsEditor];

// Live-reload safety hook. The dev server's auto-refresh calls this before
// reloading the page; if it returns true, the browser shows a confirm modal
// instead of discarding on-screen edits. "Unsaved" = the user has typed in a
// body/P.S. editor since it was last loaded or committed to localStorage.
// (Textareas like the 3P paste and rentals persist to localStorage on input,
// so they survive a reload and are intentionally not counted here.)
window.__signalHasUnsavedChanges = function () {
  try {
    const el = document.activeElement;
    const tag = (el?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) return true;
    return QA_RTF_EDITORS.some((ed) => ed && ed.mountedFor != null && ed.dirty === true);
  } catch {
    return false;
  }
};

function renderApp() {
  // Capture in-flight RTF edits BEFORE we blow away the DOM, so we don't
  // lose typing when the user clicks something else (subject pick, amount, etc.)
  for (const ed of QA_RTF_EDITORS) {
    if (ed.mountedFor && state.tab === (ed.cfg.tab || 'step2')) {
      ed.captureToCampaign();
    }
  }
  // Reset mount tracking — the iframe elements will be recreated by innerHTML
  for (const ed of QA_RTF_EDITORS) {
    ed.mountedFor = null;
    ed.iframe = null;
    ed.bodyEl = null;
  }

  document.getElementById('app').innerHTML = appHtml();
  wire();

  // After re-render, re-mount any editor whose tab is now active
  for (const ed of QA_RTF_EDITORS) {
    if (state.tab === (ed.cfg.tab || 'step2')) ed.ensureMounted();
  }
  if (state.tab === 'editor') {
    requestAnimationFrame(() => refreshEditorPreview());
  }
}

// ──────────────────────────────────────────────────────────────────────
// Hash router
// ──────────────────────────────────────────────────────────────────────
//
// Map URL hash ↔ { tab, activeCampaignId }. Sub-pages that reference a
// specific campaign carry the id as a path segment, e.g. #/edit/c-1234.
// Tab-only pages stay short, e.g. #/campaigns.
//
//   #/               → home
//   #/campaigns      → campaigns
//   #/clients        → clients
//   #/rentals        → rentals (Sponsored)
//   #/upload         → step1
//   #/qa1/<id>       → step2 (QA1 editor)
//   #/edit/<id>      → editor (full campaign editor with previewer)
//   #/lp/<id>        → step4
//   #/gfx/<id>       → step5
//   #/3p/<id>        → step3p (3P export)
//   #/progress/<id>  → progress
//   #/done           → done (HTML-done congrats)
//
// We use hash-based routing because the app is served from a static dev
// server with no history-API support — refreshing on a path-routed URL
// would 404. Hash routes work everywhere and survive bookmarks.

const TAB_TO_ROUTE = {
  home:      '/',
  campaigns: '/campaigns',
  clients:   '/clients',
  rentals:   '/rentals',
  step1:     '/upload',
  step2:     '/qa1',
  editor:    '/edit',
  step4:     '/lp',
  step5:     '/gfx',
  step3p:    '/3p',
  progress:  '/progress',
  done:      '/done',
  lp:        '/lp',
};
const ROUTE_TO_TAB = Object.fromEntries(
  Object.entries(TAB_TO_ROUTE).map(([tab, route]) => [route, tab]),
);

// Tabs that take an :id segment after their route prefix
const ID_BEARING_TABS = new Set(['step2', 'editor', 'step4', 'step5', 'step3p', 'progress']);

function parseHash(hash) {
  const raw = (hash || '').replace(/^#/, '').trim();
  if (!raw || raw === '/' || raw === '') return { tab: 'home', campaignId: null };
  // Normalize: ensure leading slash
  const path = raw.startsWith('/') ? raw : ('/' + raw);
  // Split on /. e.g. "/edit/c-1234" → ["", "edit", "c-1234"]
  const parts = path.split('/').filter(Boolean);
  const head = '/' + (parts[0] || '');
  // Retired routes (e.g. #/tools, #/batch) fall back to Home.
  const tab = ROUTE_TO_TAB[head];
  if (!tab) return { tab: 'home', campaignId: null };
  const campaignId = parts[1] || null;
  return { tab, campaignId };
}

function formatHash(tab, campaignId) {
  const route = TAB_TO_ROUTE[tab];
  if (!route) return '#/';
  if (ID_BEARING_TABS.has(tab) && campaignId) {
    return '#' + route + '/' + campaignId;
  }
  return '#' + route;
}

let isApplyingHash = false;
function applyHashToState() {
  isApplyingHash = true;
  try {
    const { tab, campaignId } = parseHash(window.location.hash);
    state.tab = tab;
    if (campaignId && store.get(campaignId)) {
      state.activeCampaignId = campaignId;
      store.meta.set('activeCampaignId', campaignId);
    }
  } finally {
    isApplyingHash = false;
  }
}
function syncHashFromState() {
  if (isApplyingHash) return;
  const next = formatHash(state.tab, state.activeCampaignId);
  // Compare normalized — avoid a self-firing hashchange when nothing changed
  const current = window.location.hash || '#/';
  if (current === next) return;
  // replaceState avoids polluting history with no-op redirects on first load,
  // but we want navigations to push so back/forward works.
  if (current === '#/' || current === '') {
    history.replaceState(null, '', next);
  } else {
    history.pushState(null, '', next);
  }
}

window.addEventListener('hashchange', () => {
  applyHashToState();
  renderApp();
});

// Wrap renderApp so every render also syncs the hash. Cheaper than auditing
// every place that mutates state.tab.
const _origRenderApp = renderApp;
renderApp = function patchedRenderApp() {     // eslint-disable-line no-func-assign
  _origRenderApp();
  syncHashFromState();
};

store.subscribe((event) => {
  if (event?.type === 'remove' && event.id) {
    clearBatchStateForCampaign(state, event.id);
  }
  if (!activeCampaign() && store.count() > 0) {
    state.activeCampaignId = store.list()[0].id;
  }
  renderApp();
});

// On initial mount, read the URL first so deep links work.
applyHashToState();
renderApp();
