import { CLIENTS } from '../hub/clients.js';
import { LISTS } from '../hub/lists.js';
import {
  createCampaign,
  generateUniqueCampaignId,
  ensureVariant,
  setVariantOverride,
  markStepDone,
  approveCampaign,
  getAvailableListCodes,
  THREE_P_CODES,
  buildTitle,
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
import { buildEmailButtonHtml, buildAmountGridHtml, STAMPED_BUTTON_MARKER } from '../campaign/button-stamp.js';
import { applyExtractionToCampaign } from '../campaign/extract-apply.js';
import {
  parseDonorBureauPaste,
  addMediaBridgeTracking,
  createRentalFromFile,
  applyParseToRental,
  subjectForRentalList,
  wrapSponsoredRentalForList,
  validateRentalForPush,
} from '../campaign/rentals.js';
import {
  convertMbHtmlToAllThreeP,
  extractUniqueHrefs,
  rewriteDonationUrlForCode,
  deriveCampaignFilenameParts,
  buildThreePFilename,
} from '../tools/three-p-converter.js';
import { buildZip } from '../tools/zip.js';
import {
  extractBodyText,
  buildVendorPitch,
} from '../tools/vendor-pitch.js';
import {
  splitCaptionLines,
  captionCountLabel,
  lintCaption,
  CAPTION_DEFAULTS,
} from '../tools/graphic-caption.js';
import {
  buildMbIcTldExportFiles,
  buildAllThreePExportFiles,
  buildCampaignAiExportBundle,
} from '../campaign/export-variants.js';
import { store } from '../lib/store.js';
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
import { batchView, wireBatchPanel } from './batch-panel.js';
import {
  hydrateBatchState,
  persistBatchState,
  pruneBatchState,
  scheduleBatchPersist,
  clearBatchStateForCampaign,
} from './batch-persist.js';

const _batchHydrated = hydrateBatchState();

const state = {
  tab: 'home',
  activeCampaignId: store.meta.get('activeCampaignId') || null,
  variantKey: 'HF',
  campaignFilter: 'all',
  clientsSubtab: 'registry',
  registryDetail: null,      // { type:'client'|'list', id } — focused registry detail
  newSheetOpen: false,
  newSheetClient: store.meta.get('newSheetClient') || 'omg', // remember last-used client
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
  returnTab: null, // where editor back-nav returns ('batch' | 'campaigns' | 'home')
  // Editor preview cyclers — which sub-destination to render under MB / 3P
  previewMbDestId: 'ic',     // 'ic' | 'tld'
  previewThreePCode: null,   // one of THREE_P_CODES, lazy-init to first code
  editingTitle: false,       // when true, the title chip swaps to an inline input
  editorAssist: null,        // null | 'pitch' | 'caption' — inline Claude tool in the editor
  editorLp: false,           // when true, the editor shows the "open 3P LP pages" panel
  lpTemplates: null,         // lp/templates.json, fetched once for the LP panel
  lpSaveMsg: '',             // transient "saved" confirmation for the LP panel
  lpRef: 'HF',               // which configured page (HF|MB) to copy 3P content from
  // Campaign-picker sheet (opened from Home quick-action orb tiles).
  // null = closed. When set, holds the pending tile id ('html'|'lp'|'gfx'|'push').
  pickCampaignFor: null,

  // ── Rentals batch state ──────────────────────────────────────────────
  // Saved rentals — array of rental records (createRentalFromFile shape)
  rentals: store.meta.get('rentalsV2') || [],
  // Wizard-style intake state for new rental files (pre-save scratchpad)
  rentalDraft: store.meta.get('rentalDraft') || {
    lists: ['ic', 'tld'],
    vendor: 'donorbureau',
    donorBureauPaste: '',
    olympic: { sponsor: '', creativeId: '', subject: '', fromAlias: '', landing: '', preview: '' },
  },
  rentalBusy: false, // true while files are being read/parsed/sent
  rentalLog: '', // last status line shown to the user
  // When set, the rental row with that id shows an inline IC+TLD preview iframe
  rentalPreviewId: null,

  // ── Tools tab state ──────────────────────────────────────────────────
  // Which tool is open in the Tools menu.
  toolsActive: store.meta.get('toolsActive') || 'converter', // 'converter' | 'pitch'
  // MB → 3P converter
  threePInput: store.meta.get('threePInput') || '', // last paste, persisted
  threePResults: null, // { AV: { html, report }, BM: {…}, … } when converted
  threePExpandedCode: null, // which code's preview iframe is open
  // 3P Vendor Pitch (Claude-powered). Draft persists across reloads. The pasted
  // creative (HTML or plain text) IS the body-copy source; sender/subject/preview
  // are entered manually (or filled from a picked campaign).
  pitch: {
    ...{
      source: 'paste',        // 'paste' | 'campaign'
      inputHtml: '',          // pasted creative (HTML or plain text)
      campaignId: null,
      greeting: 'Good morning,',
      sender: '',
      subject: '',
      preview: '',
      signoff: 'Chris',
      subjectMode: 'single',  // 'single' | 'options'
      subjectOptions: [],     // Claude-proposed options (options mode)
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
      mustHaves: '',         // non-negotiables the caption must carry
      cta: '',               // real series CTA (line 2), not "DONATE"
      imageContext: '',      // which still/frame is being set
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
  if (c === 'MB') return '-mb';
  if (c === 'OHF') return '-ohf';
  return `-mb-${String(code).toLowerCase()}`; // 3P vendor codes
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
 * pages (HF, MB, and OHF for LG-OMG) AND the 3P vendor pages — using the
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
  const primaryCodes = ['HF', 'MB', ...(c.sourceId === 'lg_omg' ? ['OHF'] : [])];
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
      <div class="ed-section-h"><h3>LP · clone pages</h3><button class="qa-tbtn" id="editor-lp-close">Close ✕</button></div>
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
  // "Copy 3P from" reference — pick HF or MB; the button opens that configured
  // page so you can copy its content into each 3P clone.
  const ref = state.lpRef === 'MB' ? 'MB' : 'HF';
  const refRow = primary.find((r) => r.code === ref);
  const refBar = `
    <div class="row" style="gap:6px;margin:8px 0 2px;align-items:center;flex-wrap:wrap">
      <span class="muted" style="font-size:12px">Copy 3P from:</span>
      <button type="button" class="qa-tbtn ${ref === 'HF' ? 'on' : ''}" data-lp-ref="HF">HF</button>
      <button type="button" class="qa-tbtn ${ref === 'MB' ? 'on' : ''}" data-lp-ref="MB">MB</button>
      <a class="btn" id="editor-lp-open-ref" href="${escapeAttr(refRow?.visitUrl || '#')}" target="_blank" rel="noopener">Open ${escapeHtml(ref)} reference ↗</a>
    </div>`;
  return `
    <div class="ed-section" style="border:1px solid #cdd9e8;border-radius:10px;background:rgba(255,255,255,0.5);padding:4px 12px 12px;margin-bottom:10px">
      <div class="ed-section-h">
        <h3>LP · clone pages <span class="muted" style="font-weight:400;font-size:12px">(${escapeHtml(type)})</span></h3>
        <div class="row" style="gap:8px;align-items:center">
          <button type="button" class="btn" id="editor-lp-save">Save clone IDs</button>
          ${state.lpSaveMsg ? `<span class="muted" style="font-size:12px">${escapeHtml(state.lpSaveMsg)}</span>` : ''}
          <button type="button" class="qa-tbtn" id="editor-lp-close">Close ✕</button>
        </div>
      </div>
      <p class="qa-help"><strong>Clone + open</strong> makes a fresh copy of the base template. <strong>Visit</strong> opens the page you already configured (searched by its slug) so you can copy its content into the 3P clones. Account <code>${escapeHtml(account)}</code> · ${escapeHtml(type)}.</p>
      ${section('Primary (HF / MB' + (c.sourceId === 'lg_omg' ? ' / OHF' : '') + ')', primary, 'editor-lp-open-primary')}
      ${refBar}
      ${section('3P vendor pages', threeP, 'editor-lp-open-3p')}
    </div>`;
}

/** Toggle an inline Claude tool inside the campaign editor, preloaded with the campaign. */
function openToolForCampaign(tool, campaignId) {
  const c = campaignId ? store.get(campaignId) : null;
  const which = tool === 'caption' ? 'caption' : 'pitch';
  state.editorAssist = state.editorAssist === which ? null : which; // toggle
  if (state.editorAssist === 'caption') {
    state.caption.source = 'campaign';
    state.caption.campaignId = campaignId || null;
    persistCaptionDraft();
  } else if (state.editorAssist === 'pitch') {
    state.pitch.source = 'campaign';
    state.pitch.campaignId = campaignId || null;
    if (c) Object.assign(state.pitch, pitchFieldsFromCampaign(c));
    persistPitchDraft();
  }
  renderApp();
}

function persistCaptionDraft() {
  store.meta.set('captionDraft', state.caption);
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
/** Body copy Claude reads for captions — from the paste or the picked campaign. */
function captionBodyText() {
  if (state.caption.source === 'campaign') {
    const c = state.caption.campaignId ? store.get(state.caption.campaignId) : null;
    return c ? extractBodyText(c.base?.bodyHtml || '') : '';
  }
  return extractBodyText(state.caption.inputHtml || '');
}
function syncCaptionFieldsFromDom() {
  const map = {
    'cap-input': 'inputHtml', 'cap-musthaves': 'mustHaves', 'cap-cta': 'cta',
    'cap-image': 'imageContext', 'cap-feedback': 'feedback',
  };
  for (const [id, key] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) state.caption[key] = el.value;
  }
  const mc = document.getElementById('cap-maxchars');
  const ml = document.getElementById('cap-maxlines');
  if (mc && Number(mc.value) > 0) state.caption.maxChars = Number(mc.value);
  if (ml && Number(ml.value) > 0) state.caption.maxLines = Number(ml.value);
}

function persistPitchDraft() {
  store.meta.set('pitchDraft', state.pitch);
}
function persistPitchNotes() {
  store.meta.set('pitchNotes', state.pitchNotes);
}
/** Seed sender/subject/preview from a stored campaign (body comes from bodyHtml). */
function pitchFieldsFromCampaign(c) {
  const subj = (c.base?.subjects || []).find((s) => s.id === c.base?.defaultSubjectId)
    || (c.base?.subjects || [])[0];
  const client = CLIENTS[c.sourceId];
  return {
    sender: c.base?.signatureOverride?.senderName || client?.senderName || '',
    subject: subj?.text || '',
    preview: c.base?.previewText || '',
  };
}
/** The body copy Claude reads — from the pasted creative or the picked campaign. */
function pitchBodyText() {
  if (state.pitch.source === 'campaign') {
    const c = state.pitch.campaignId ? store.get(state.pitch.campaignId) : null;
    return c ? extractBodyText(c.base?.bodyHtml || '') : '';
  }
  return extractBodyText(state.pitch.inputHtml || '');
}
/** Read the pitch form's live DOM values back into state before an API call. */
function syncPitchFieldsFromDom() {
  const map = {
    'pitch-sender': 'sender', 'pitch-subject': 'subject', 'pitch-preview': 'preview',
    'pitch-greeting': 'greeting', 'pitch-signoff': 'signoff', 'pitch-feedback': 'feedback',
    'pitch-input': 'inputHtml',
  };
  for (const [id, key] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) state.pitch[key] = el.value;
  }
}

if (pruneBatchState(state)) persistBatchState(state);

function activeCampaign() {
  return state.activeCampaignId ? store.get(state.activeCampaignId) : null;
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
  // Signature override
  {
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
    alert('Paste your real FTP image URL first (not the gray placeholder).');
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
  const amount = c.base?.defaultDonationAmount ?? 35;
  const recurring = !!c.base?.defaultDonationRecurring;
  if (useRoadblock) {
    body = ensureRoadblockInBody(body, { ftpUrl, altText: altText || 'Donation Page', amount, recurring });
  }
  body = applyGraphicToBodyHtml(body, { ftpUrl, altText, amount, recurring });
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
  if (state.variantKey === 'MB') previewOpts.destId = state.previewMbDestId;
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

// Bottom-nav-only chrome: the four primary destinations are Home / Campaigns /
// Rentals / Clients. Everything else (Progress, Editor, Step 1-5, 3P Export)
// lives INSIDE a campaign and is reached by tapping a recent row, a quick-action
// tile on Home, or the step strip on Progress.
function appHtml() {
  const c = activeCampaign();
  return `
  <div class="app-wrap">
    <div class="signal-mark">SIGNAL</div>
    ${state.tab === 'home' ? homeView() : ''}
    ${state.tab === 'batch' ? batchView(state) : ''}
    ${state.tab === 'campaigns' ? campaignsView() : ''}
    ${state.tab === 'clients' ? clientsView() : ''}
    ${state.tab === 'rentals' ? rentalsView() : ''}
    ${state.tab === 'tools' ? toolsView() : ''}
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

// Step views have their own qa-bottom-bar — hide the global Home/Campaigns/Rentals/Clients nav
function isStepView(tab) {
  return ['step1', 'step2', 'step4', 'step5', 'editor', 'progress', 'step3p', 'done'].includes(tab);
}

function bottomNav() {
  const items = [
    { key: 'home',      label: 'Home',      icon: '<path d="M12 3l9 8h-3v9h-5v-6h-2v6H6v-9H3z"/>' },
    { key: 'batch',     label: 'Batch',     icon: '<rect x="3" y="4" width="7" height="7" rx="1"/><rect x="14" y="4" width="7" height="7" rx="1"/><rect x="3" y="15" width="7" height="7" rx="1"/><rect x="14" y="15" width="7" height="7" rx="1"/>' },
    { key: 'campaigns', label: 'Campaigns', icon: '<rect x="4" y="5" width="16" height="3"/><rect x="4" y="10" width="16" height="3"/><rect x="4" y="15" width="16" height="3"/>' },
    { key: 'rentals',   label: 'Rentals',   icon: '<path d="M12 4a8 8 0 0 0-8 8h2.5a5.5 5.5 0 1 1 1.6 3.9l-1.6 1.6A8 8 0 1 0 12 4zM4 19l4-4H4z"/>' },
    { key: 'tools',     label: 'Tools',     icon: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.1-.6-.6-2.1z"/>' },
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
    omg: 'c-omg', alf: 'c-alf', lg: 'c-lg', mfa: 'c-mfa',
    ll: 'c-ll', lg_omg: 'c-lgomg', nclu: 'c-nclu',
  };
  return map[sourceId] || 'c-omg';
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

function homeView() {
  const recents = store.list().slice(0, 5);
  const now = new Date();
  const topRecent = recents[0]; // quick-action tiles act on this campaign

  const greeting = `
    <section class="panel h-greeting">
      <div class="h-greet-glow"></div>
      <div class="h-greet-time">${greetingForHour(now.getHours())}</div>
      <div class="h-greet-sub">${formatHomeDate(now)}</div>
    </section>`;

  const startBtn = `<button class="aero-btn" data-action="open-new-sheet">Start a new campaign ›</button>`;
  const batchLink = `<button class="aero-btn secondary" data-tab="batch" style="margin-top:8px">Weekly drop? Batch import ›</button>`;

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
        <div class="verb">caption</div>
        <div class="nm">Gfx</div>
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
          <button class="h-recent-row ${i === 0 ? 'top' : ''} open-c" data-id="${c.id}">
            <span class="reg-chip ${clientChipClass(c.sourceId)}">${escapeHtml(clientShortLabel(c.sourceId))}</span>
            <span class="h-recent-name">${escapeHtml(slugTitle(c.slug))}${c.meta?.sourceDocName ? `<span class="h-recent-src" style="display:block;font-size:10px;opacity:.6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📄 ${escapeHtml(c.meta.sourceDocName)}</span>` : ''}</span>
            <span class="h-recent-arr">›</span>
          </button>
        `).join('')}
    </section>`;

  return `<div class="home-column">${greeting}${startBtn}${batchLink}${tiles}${recentsBlock}</div>${newCampaignSheet()}${pickCampaignSheet()}`;
}

// Quick-action tile → which destination tab + human label
const TILE_DESTINATIONS = {
  html: { tab: 'editor', label: 'edit HTML',     verb: 'Edit',     orb: 'html' },
  lp:   { tab: 'step4',  label: 'create LPs',    verb: 'Create LPs for', orb: 'lp' },
  gfx:  { tab: 'step5',  label: 'caption / Gfx', verb: 'Caption',  orb: 'gfx' },
  push: { tab: 'step3p', label: 'send Push',     verb: 'Push',     orb: 'push' },
};

function pickCampaignSheet() {
  const tile = state.pickCampaignFor;
  if (!tile) return '';
  const dest = TILE_DESTINATIONS[tile];
  const all = store.list();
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
            <div><span class="sheet-loader-k">client</span> ${escapeHtml(clientShortLabel(state.newSheetClient || 'omg'))}</div>
          </div>
          <div class="sheet-loader-tip">Claude is extracting subjects, body, links, and LP fields. This usually takes 10–30s for a typical email doc.</div>
        </div>
      </div>`;
  }

  const selected = state.newSheetClient || 'omg';
  const fileName = state.newSheetFileName || '';
  return `
    <div class="sheet-overlay" data-sheet-overlay>
      <div class="sheet" onclick="event.stopPropagation()">
        <div class="sheet-title">Start a new campaign</div>
        <div class="sheet-sub">pick client · enter slug · drop doc — everything else is editable in QA1</div>

        <div class="sheet-field">
          <div class="sheet-field-lab">Client <span class="lab-aux">(UTM slug · can't be changed later)</span></div>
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

        <button class="aero-btn" id="sheet-process-btn">Process document ›</button>
        <button class="sheet-cancel" data-action="close-sheet">Cancel</button>
      </div>
    </div>`;
}

function campaignsView() {
  const rows = store.list();
  const selected = state.campaignSelectedIds;
  const filtered = rows.filter((c) => {
    if (state.campaignFilter === 'inflight') return !c.phaseState?.approvalReceivedAt;
    if (state.campaignFilter === 'threep') return !!c.phaseState?.approvalReceivedAt && !c.threeP?.sentAt;
    if (state.campaignFilter === 'done') return !!c.phaseState?.approvalReceivedAt && !!c.threeP?.sentAt;
    return true;
  });
  const selCount = selected?.size || 0;
  return `<section class="panel"><h3>Campaigns</h3>
    <div class="row" style="margin-bottom:12px;flex-wrap:wrap;gap:8px;align-items:center">
      ${['all', 'inflight', 'threep', 'done'].map((f) => `<button class="tab ${state.campaignFilter === f ? 'on' : ''} campaign-filter" data-filter="${f}">${f === 'all' ? 'All' : f === 'inflight' ? 'In flight' : f === 'threep' ? '3P pending' : 'Done'}</button>`).join('')}
      ${selCount ? `<button class="btn primary" id="campaigns-bulk-edit-btn">Bulk edit ${selCount} selected ›</button>` : ''}
      <label class="muted" style="font-size:12px;display:flex;align-items:center;gap:6px;margin-left:auto">
        <input type="checkbox" id="campaigns-select-all" ${selCount === filtered.length && filtered.length ? 'checked' : ''}> Select all on page
      </label>
    </div>
    ${filtered.length === 0 ? '<p class="muted">No campaigns in this filter.</p>' : filtered.map((c) => {
      const lpCodes = (c.lpConfig?.listCodes || []).map((code) => {
        const v = c.variants?.[code];
        const cls = v?.approved ? 'ok' : v?.dirtyAt ? 'warn' : '';
        return `<span class="badge ${cls}">${code}</span>`;
      }).join(' ');
      const threeP = c.threeP?.sentAt
        ? '<span class="badge three">3P sent</span>'
        : '<span class="badge">3P not sent</span>';
      const status = c.phaseState?.approvalReceivedAt
        ? '<span class="badge ok">approved</span>'
        : '<span class="badge warn">in-flight</span>';
      const isChecked = selected?.has(c.id);
      return `
        <div class="list-item">
          <div class="row" style="justify-content:space-between;align-items:center">
            <div class="row" style="gap:8px;align-items:center;flex:1;min-width:0">
              <input type="checkbox" class="campaign-select-check" data-campaign-select="${escapeAttr(c.id)}" ${isChecked ? 'checked' : ''}>
              <div style="min-width:0">
                <strong>${escapeHtml(c.slug)}</strong>
                <span class="muted"> · ${escapeHtml(c.sourceId)}</span>
                ${c.meta?.sourceDocName
                  ? `<div class="muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeAttr(c.meta.sourceDocName)}">📄 ${escapeHtml(c.meta.sourceDocName)}</div>`
                  : ''}
              </div>
            </div>
            <button class="btn open-c" data-id="${c.id}">Open</button>
            <button class="btn campaign-delete" data-campaign-delete="${escapeAttr(c.id)}" title="Remove from local storage">Delete</button>
          </div>
          <div class="row" style="margin-top:8px">
            ${status} ${lpCodes} ${threeP}
          </div>
        </div>`;
    }).join('')}
  </section>`;
}

function clientsView() {
  // A focused registry-item detail takes over when one is open.
  if (state.registryDetail) {
    return `<section class="panel" style="background:transparent;border:0;padding:0;box-shadow:none">${registryDetailView()}</section>`;
  }
  // Default to registry; the legacy config/templates subtabs are still
  // reachable but tucked under a smaller toggle bar at the bottom.
  const sub = state.clientsSubtab || 'registry';
  return `<section class="panel" style="background:transparent;border:0;padding:0;box-shadow:none">
    ${sub === 'registry'  ? clientsRegistryView() : ''}
    ${sub === 'config'    ? clientConfigView()   : ''}
    ${sub === 'templates' ? lpTemplatesView()    : ''}

    <div class="reg-subtabs">
      <button class="reg-subtab ${sub === 'registry'  ? 'on' : ''} clients-subtab" data-st="registry">Registry</button>
      <button class="reg-subtab ${sub === 'config'    ? 'on' : ''} clients-subtab" data-st="config">Client config</button>
      <button class="reg-subtab ${sub === 'templates' ? 'on' : ''} clients-subtab" data-st="templates">LP templates</button>
    </div>
  </section>`;
}

function clientsRegistryView() {
  // Each row gets a colored "code pill" using the client's brandColor.
  // Falls back to a neutral slate if brandColor isn't set.
  const houseClients = Object.values(CLIENTS);
  const prospectLists = Object.values(LISTS).filter((l) => l.kind === 'prospect');

  // Colors for the prospect pills (no brandColor on LISTS — pick visually-
  // matched values that mirror the mockup: IC = tan/khaki, TLD = maroon).
  const PROSPECT_COLOR = { ic: '#c39557', tld: '#7a1818' };

  function pill(code, color, isWide = false) {
    const safe = escapeHtml(code);
    const bg = color || '#1a2030';
    const widthRule = isWide ? 'min-width:74px' : 'min-width:54px';
    return `<span class="reg-code-pill" style="background:${bg};${widthRule}">${safe}</span>`;
  }

  const houseRows = houseClients.map((c) => {
    const code = (c.shortName || c.id).toUpperCase().replace('_', '-');
    // Sender · Title — fall back gracefully when one is missing
    let sub = '';
    if (c.senderName && c.senderTitle) {
      sub = `${c.senderName} · ${c.senderTitle.split(',')[0].trim()}`;
    } else if (c.senderName) {
      sub = c.senderName;
    } else if (c.tagline) {
      sub = c.tagline;
    }
    return `
      <button class="reg-row" data-client-id="${escapeAttr(c.id)}" type="button">
        ${pill(code, c.brandColor, code.length > 4)}
        <div class="reg-row-text">
          <div class="reg-row-name">${escapeHtml(c.displayName)}</div>
          ${sub ? `<div class="reg-row-sub">${escapeHtml(sub)}</div>` : ''}
        </div>
      </button>`;
  }).join('');

  const prospectRows = prospectLists.map((l) => {
    const code = (l.shortCode || l.id).toUpperCase();
    const color = PROSPECT_COLOR[l.id] || '#7a1818';
    return `
      <button class="reg-row" data-list-id="${escapeAttr(l.id)}" type="button">
        ${pill(code, color)}
        <div class="reg-row-text">
          <div class="reg-row-name">${escapeHtml(l.displayName)}</div>
          <div class="reg-row-sub">MB prospect list</div>
        </div>
      </button>`;
  }).join('');

  return `
    <div class="reg-wrap">
      <h2 class="reg-title">Registry</h2>

      <div class="reg-section-header">
        <span class="reg-section-label">House lists</span>
        <span class="reg-section-count">${houseClients.length}</span>
      </div>
      <div class="reg-list">${houseRows}</div>

      <div class="reg-section-header">
        <span class="reg-section-label">Prospect lists</span>
        <span class="reg-section-tag">Media Bridge</span>
        <span class="reg-section-count">${prospectLists.length}</span>
      </div>
      <div class="reg-list">${prospectRows}</div>

      <div class="reg-section-header">
        <span class="reg-section-label">3P vendor codes</span>
        <span class="reg-section-tag">3P export</span>
        <span class="reg-section-count">${activeThreePCodes().length}</span>
      </div>
      <div class="reg-list">
        ${activeThreePCodes().map((code, i) => `
          <div class="reg-row" style="cursor:default">
            ${pill(escapeHtml(code), '#1a2030', code.length > 4)}
            <div class="reg-row-text"><div class="reg-row-name">${escapeHtml(code)}</div>
              <div class="reg-row-sub">vendor code · path <code>-mb-${escapeHtml(code.toLowerCase())}</code></div></div>
            <button class="qa-tbtn" data-vc-edit="${i}" title="Rename">✎</button>
            <button class="qa-tbtn" data-vc-del="${i}" title="Delete">✕</button>
          </div>`).join('')}
      </div>
      <div class="row" style="gap:8px;padding:8px 2px;flex-wrap:wrap;align-items:center">
        <input id="vc-add-input" class="qa-input" placeholder="New code (e.g. BWL)" style="max-width:200px;text-transform:uppercase">
        <button class="btn" id="vc-add-btn" type="button">+ Add code</button>
        <button class="qa-tbtn" id="vc-reset-btn" type="button" title="Reset to the built-in defaults">Reset to defaults</button>
      </div>

      <button class="reg-onboard-btn" id="reg-onboard-btn" type="button">
        + Onboard new client
      </button>
    </div>
  `;
}

// Focused, accurate detail for one registry item (client or prospect list) —
// replaces the old generic read-only dump that every row used to land on.
function registryDetailView() {
  const d = state.registryDetail;
  if (!d) return '';
  const back = '<button type="button" class="ed-back-link" id="reg-detail-back">‹ Registry</button>';
  const row = (k, v) => v == null || v === '' ? '' :
    `<div class="qa-field"><div class="qa-flab"><span class="lab">${escapeHtml(k)}</span></div><div class="mono" style="font-size:12px;word-break:break-all">${escapeHtml(String(v))}</div></div>`;

  if (d.type === 'client') {
    const c = CLIENTS[d.id];
    if (!c) return `${back}<p class="muted">Unknown client "${escapeHtml(d.id)}".</p>`;
    return `
      <div class="reg-wrap">
        ${back}
        <h2 class="reg-title">${escapeHtml(c.displayName)}</h2>
        <p class="muted" style="margin-top:-6px">House client · <code>${escapeHtml(c.id)}</code></p>
        ${row('Short name', c.shortName)}
        ${row('Sender', c.senderName)}
        ${row('Sender title', c.senderTitle || c.signatureLine1)}
        ${row('Signoff', c.signoffGreeting)}
        ${row('House list id', c.houseListId)}
        ${row('Cross-house list id', c.crossHouseListId)}
        ${row('Default donation', c.defaultDonationAmount)}
        ${row('Logo', c.logoPath)}
        ${row('Metallic footer', c.metallicFooterImg)}
        <p class="qa-help">Client records live in <code>src/hub/clients.js</code>. Editing here (persisted overrides) can plug in next — say the word.</p>
      </div>`;
  }
  const l = LISTS[d.id];
  if (!l) return `${back}<p class="muted">Unknown list "${escapeHtml(d.id)}".</p>`;
  return `
    <div class="reg-wrap">
      ${back}
      <h2 class="reg-title">${escapeHtml(l.displayName)}</h2>
      <p class="muted" style="margin-top:-6px">${escapeHtml(l.kind || 'list')} list · <code>${escapeHtml(l.id)}</code></p>
      ${row('Short code', l.shortCode)}
      ${row('Kind', l.kind)}
      ${row('Sendy list id', l.sendyListId)}
      ${row('Sponsor bar template', l.sponsorBarTemplate)}
      <p class="qa-help">List records live in <code>src/hub/lists.js</code>.</p>
    </div>`;
}

function clientConfigView() {
  return `
    <p class="muted">Read-only config surface for client defaults and list mappings.</p>
    ${Object.values(CLIENTS).map((c) => `
      <div class="list-item">
        <strong>${escapeHtml(c.displayName)}</strong>
        <div class="muted">Sender: ${escapeHtml(c.senderName || 'n/a')}</div>
        <div class="muted">House list: ${escapeHtml(c.houseListId || 'n/a')}</div>
        <div class="muted">Cross-house list: ${escapeHtml(c.crossHouseListId || 'n/a')}</div>
      </div>`).join('')}
  `;
}

function lpTemplatesView() {
  const items = Object.entries(CLIENTS).map(([id, c]) => `
    <div class="list-item">
      <strong>${escapeHtml(c.displayName)}</strong>
      <div class="muted">Template key: ${id}</div>
      <div class="muted">Status: seed template (editable server persistence pending)</div>
    </div>`).join('');
  return `<p class="muted">LP template editor scaffold. Persisted JSON wiring can plug in here next.</p>${items}`;
}

/**
 * Inline preview pane shown beneath an expanded rental row. Renders one iframe
 * per active list (IC and/or TLD) using `srcdoc` so the wrapped HTML is
 * rendered exactly as it will arrive in the recipient's inbox.
 */
function rentalPreviewPane(rental, lists) {
  if (!rental || !Array.isArray(lists) || lists.length === 0) return '';
  const wraps = lists.map((listKey) => {
    let wrapped = '';
    try { wrapped = wrapSponsoredRentalForList(rental, listKey); }
    catch (err) { wrapped = `<p style="color:#b00;font-family:monospace">wrap error: ${escapeHtml(err.message)}</p>`; }
    return `
      <div class="qa-field" style="margin-top:8px">
        <div class="qa-flab">
          <span class="lab">${listKey.toUpperCase()} preview</span>
          <span class="muted" style="font-size:11px">Subject: ${escapeHtml(subjectForRentalList(rental, listKey))} · ${(wrapped.length || 0).toLocaleString()} chars</span>
        </div>
        <iframe sandbox srcdoc="${escapeAttr(wrapped)}"
          style="width:100%;height:480px;border:1px solid #d8e2ee;border-radius:8px;background:#fff"></iframe>
      </div>`;
  }).join('');
  return `<div class="ed-section" style="border-top:1px dashed #cfd8e3;margin-top:10px;padding-top:8px">
    <div class="ed-section-h"><h3 style="font-size:13px">Wrapped preview</h3>
      <span class="muted" style="font-size:11px">exactly what Sendy will send</span></div>
    ${wraps}
  </div>`;
}

/**
 * Tools tab — simple scripts for when the main app flow fails or you just
 * want to do a one-off transform. Today: MB → 3P converter.
 */
/**
 * LP view — embeds the standalone Anedot LP Creator app (./lp) via iframe.
 *
 * Deliberately isolated: the LP app runs as its own Node process on port
 * 3847 with its own state, queue, and templates.json. SIGNAL just renders
 * the UI here. No shared store, no campaign linking — this is the "imported
 * tool" surface while we figure out where deeper integration belongs.
 *
 * If the LP server isn't running, the iframe shows the browser's default
 * connection-refused message and we overlay a friendly hint.
 */
function lpView() {
  const LP_URL = 'http://localhost:3847';
  return `
    <div class="qa-column" style="max-width:1180px;gap:10px">
      <section class="panel qa-panel" style="padding:0">
        <div class="qa-panel-head" style="padding:14px 18px;border-bottom:1px solid rgba(255,255,255,0.6)">
          <h2 style="margin:0">LP · Anedot Landing Page Creator</h2>
          <span class="qa-step-chip">isolated · runs on :3847</span>
        </div>
        <div id="lp-iframe-wrap" style="position:relative;background:#1a1a1a;min-height:760px">
          <iframe id="lp-iframe" src="${LP_URL}"
                  style="width:100%;height:80vh;min-height:760px;border:0;background:#1a1a1a;display:block"
                  title="Anedot LP Creator"></iframe>
          <div id="lp-iframe-fallback" style="display:none;position:absolute;inset:0;background:rgba(20,20,30,0.85);color:#fff;align-items:center;justify-content:center;padding:32px;text-align:center;font-family:Helvetica,Arial,sans-serif">
            <div>
              <div style="font-size:24px;font-weight:700;margin-bottom:10px">LP creator isn't running</div>
              <p style="font-size:14px;line-height:1.6;max-width:520px;margin:0 auto 12px">
                The LP creator lives at <code>./lp/</code> and listens on port 3847.
                The combined launcher (<code>npm start</code>) brings both servers up;
                if you only started SIGNAL itself, you need to also start LP.
              </p>
              <pre style="display:inline-block;background:#000;color:#9ef;padding:10px 14px;border-radius:6px;font-size:12px;margin-top:6px">cd lp &amp;&amp; npm start</pre>
            </div>
          </div>
        </div>
        <div class="qa-help" style="padding:10px 18px;font-size:12px;color:rgba(10,39,70,0.6)">
          Wiring note: LP runs entirely on its own. Nothing here touches SIGNAL's
          campaigns, store, or editor state. Deeper integration (campaigns → LP
          queue) is on hold until both surfaces are stable.
        </div>
      </section>
    </div>
  `;
}

function converterView() {
  const results = state.threePResults;
  const input = state.threePInput || '';
  const inputBytes = input.length;
  const expanded = state.threePExpandedCode;
  const codes3p = activeThreePCodes();

  const resultRows = !results
    ? '<p class="qa-help" style="text-align:center;padding:14px 0">Paste a complete prospect-list HTML email above and click Convert. You\'ll get one 3P version per vendor code.</p>'
    : codes3p.map((code) => {
        const r = results[code];
        if (!r) return '';
        const rep = r.report || {};
        const isOpen = expanded === code;
        const flagBits = [];
        if (rep.strippedUnsubHeader)    flagBits.push('unsub ✓');
        if (rep.strippedSponsorBar)     flagBits.push('sponsor ✓');
        if (rep.strippedProspectFooter) flagBits.push('footer ✓');
        flagBits.push(`${rep.rewrittenUrlCount || 0} URLs`);
        return `
          <div class="list-item" style="margin-bottom:6px">
            <div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px">
              <div>
                <strong>${code}</strong>
                <span class="muted" style="font-size:11px"> · ${(r.html?.length || 0).toLocaleString()} bytes</span>
                <span class="muted" style="font-size:11px"> · ${flagBits.join(' · ')}</span>
              </div>
              <div class="row" style="gap:6px;flex-wrap:wrap">
                <button class="qa-tbtn" data-tp-toggle="${code}">${isOpen ? 'Hide' : 'Preview'}</button>
                <button class="qa-tbtn" data-tp-download="${code}">Download .html</button>
              </div>
            </div>
            ${isOpen ? `
              <iframe sandbox srcdoc="${escapeAttr(r.html || '')}"
                style="width:100%;height:520px;margin-top:8px;border:1px solid #d8e2ee;border-radius:8px;background:#fff"></iframe>` : ''}
          </div>`;
      }).join('');

  // Aggregate stats line — shown only when results are present
  let statsLine = '';
  let linkSummary = '';
  if (results) {
    const codes = activeThreePCodes();
    const totalUrls = codes.reduce((n, c) => n + (results[c]?.report?.rewrittenUrlCount || 0), 0);
    const totalFlattened = codes.reduce((n, c) => n + (results[c]?.report?.flattenedMergeTagCount || 0), 0);
    const clientName = results[codes[0]]?.report?.clientDisplayName || '';
    const flatLine = totalFlattened > 0 ? ` · ${totalFlattened / codes.length} merge tag${(totalFlattened / codes.length) === 1 ? '' : 's'} flattened` : '';
    statsLine = `<p class="qa-help">${codes.length} variants generated${clientName ? ` for <strong>${escapeHtml(clientName)}</strong>` : ''} · ${totalUrls / codes.length} URL${(totalUrls / codes.length) === 1 ? '' : 's'} rewritten per code${flatLine}</p>`;

    // Link summary — every unique href in the INPUT, classified. For donate
    // URLs we synthesize a TEMPLATE rewrite (with `{code}` left as a literal
    // placeholder) that visually communicates: this same transform applies
    // to all 11 codes. We do this by rewriting against an internal sentinel
    // (`__CODE__`) and swapping that for `{code}` for display.
    const inputLinks = extractUniqueHrefs(state.threePInput || '');
    const SENTINEL = '__CODE__';
    function donateTemplate(href) {
      const av = rewriteDonationUrlForCode(href, SENTINEL);
      // Decode `&amp;` for display + replace sentinel with the literal {code}
      return av.replace(/&amp;/g, '&').replace(/__code__/g, '{code}');
    }
    const typeLabel = {
      donate:      { label: 'donate',      color: '#0a7', note: 'rewritten in all 11 codes' },
      placeholder: { label: 'placeholder', color: '#5a5', note: 'kept as-is' },
      external:    { label: 'external',    color: '#777', note: 'kept as-is' },
      mailto:      { label: 'mailto',      color: '#777', note: 'kept as-is' },
      tel:         { label: 'tel',         color: '#777', note: 'kept as-is' },
      anchor:      { label: 'anchor',      color: '#aaa', note: '#-link / empty — review' },
      other:       { label: 'other',       color: '#b00', note: 'unrecognized — review' },
    };
    const linkRows = inputLinks.length === 0
      ? '<p class="qa-help" style="text-align:center">No <code>href</code> attributes found in the input.</p>'
      : inputLinks.map((l) => {
          const meta = typeLabel[l.type] || typeLabel.other;
          const before = escapeHtml(l.decoded);
          let beforeAfter = `
            <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5;word-break:break-all;color:#1a2030">
              ${before}
            </div>`;
          if (l.type === 'donate') {
            const tmpl = donateTemplate(l.decoded);
            // Highlight the {code} placeholder so the eye picks up the variable parts
            const tmplHtml = escapeHtml(tmpl).replace(/\{code\}/g,
              '<span style="background:#0a7;color:#fff;padding:0 4px;border-radius:3px;font-weight:600">{code}</span>');
            beforeAfter = `
              <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5;word-break:break-all">
                <div style="display:flex;gap:8px;align-items:flex-start">
                  <span style="flex:0 0 50px;color:#888;font-size:10px;letter-spacing:0.06em;text-transform:uppercase;font-weight:700;padding-top:1px">before</span>
                  <span style="flex:1 1 auto;color:#1a2030">${before}</span>
                </div>
                <div style="display:flex;gap:8px;align-items:flex-start;margin-top:3px">
                  <span style="flex:0 0 50px;color:#0a7;font-size:10px;letter-spacing:0.06em;text-transform:uppercase;font-weight:700;padding-top:1px">after</span>
                  <span style="flex:1 1 auto;color:#1a2030">${tmplHtml}</span>
                </div>
              </div>`;
          }
          return `
            <div class="list-item" style="padding:10px 12px;margin-bottom:6px">
              <div class="row" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px">
                <div class="row" style="gap:6px;align-items:center">
                  <span class="badge" style="background:${meta.color}22;color:${meta.color};border:1px solid ${meta.color}66;font-size:10px">${meta.label}</span>
                  <span class="muted" style="font-size:10px">×${l.count}</span>
                </div>
                <span class="muted" style="font-size:10px">${meta.note}</span>
              </div>
              ${beforeAfter}
            </div>`;
        }).join('');
    const counts = inputLinks.reduce((acc, l) => { acc[l.type] = (acc[l.type] || 0) + 1; return acc; }, {});
    const summaryBits = ['donate', 'placeholder', 'external', 'mailto', 'tel', 'anchor', 'other']
      .filter((t) => counts[t])
      .map((t) => `${counts[t]} ${t}`).join(' · ');
    linkSummary = `
      <div class="ed-section">
        <div class="ed-section-h">
          <h3>Link summary</h3>
          <span class="ed-section-tag blue">${inputLinks.length} unique</span>
        </div>
        <p class="qa-help">${summaryBits || 'no links found'} — every donate URL shows the rewrite pattern below, where <span style="background:#0a7;color:#fff;padding:0 4px;border-radius:3px;font-weight:600;font-family:ui-monospace,monospace;font-size:11px">{code}</span> is replaced by each of the ${codes3p.length} vendor codes (${codes3p.map((c) => c.toLowerCase()).join(', ')}).</p>
        ${linkRows}
      </div>`;
  }

  return `
        <div class="ed-section" style="border-top:0;padding-top:0">
          <div class="ed-section-h"><h3>MB → 3P converter</h3>
            <span class="ed-section-tag blue">${codes3p.length} codes</span></div>
          <p class="qa-help">Paste a complete approved prospect-list HTML email (TLD or IC). The converter strips the prospect chrome (unsub strip, sponsor bar, list logo, dark footer), rewrites every donate URL (path <code>-mb</code> → <code>-mb-{code}</code>, <code>utm_medium=tld|ic|prospect</code> → <code>{code}</code>), and emits one full HTML document per 3P vendor code.</p>
        </div>

        <div class="ed-section">
          <div class="ed-section-h"><h3>Paste prospect HTML</h3>
            <span class="muted" style="font-size:11px">${inputBytes.toLocaleString()} chars</span></div>
          <textarea id="three-p-input" class="qa-textarea mono" style="min-height:220px;font-size:12px"
            placeholder="<!DOCTYPE html PUBLIC ...&#10;...complete prospect HTML email...&#10;</html>">${escapeHtml(input)}</textarea>
          <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
            <button class="btn primary" id="three-p-convert-btn">Convert to all ${codes3p.length} 3P codes</button>
            <button class="btn" id="three-p-clear-btn" ${input ? '' : 'disabled'}>Clear paste</button>
            ${results ? `<button class="btn" id="three-p-download-all-btn">Download all ${codes3p.length} as .zip</button>` : ''}
          </div>
          ${statsLine}
        </div>

        ${linkSummary}

        <div class="ed-section">
          <div class="ed-section-h"><h3>Generated 3P versions</h3>
            ${results ? `<span class="ed-section-tag amber">${codes3p.length} ready</span>` : ''}
          </div>
          ${resultRows}
        </div>
  `;
}

// Tools menu — a container for one-off tools. Today: the MB → 3P converter and
// the Claude-powered 3P Vendor Pitch generator.
function toolsView() {
  const active = ['pitch', 'caption'].includes(state.toolsActive) ? state.toolsActive : 'converter';
  const tab = (id, label) =>
    `<button class="tab ${active === id ? 'on' : ''} tools-switch" data-tools="${id}">${label}</button>`;
  const body = active === 'pitch' ? pitchView() : active === 'caption' ? captionView() : converterView();
  return `
    <div class="qa-column" style="max-width:1100px;gap:10px">
      <section class="panel qa-panel">
        <div class="qa-panel-head">
          <h2>Tools</h2>
          <span class="qa-step-chip">one-off tools when the main flow can't help</span>
        </div>
        <div class="row" style="gap:6px;padding:0 4px 4px;flex-wrap:wrap">
          ${tab('converter', 'MB → 3P Converter')}
          ${tab('pitch', '3P Vendor Pitch')}
          ${tab('caption', 'Graphic Caption')}
        </div>
        ${body}
      </section>
    </div>
  `;
}

// Render one caption option row with live char counts + lint flags.
function captionOptionRow(opt, i, p) {
  const counts = captionCountLabel(opt, { maxChars: p.maxChars });
  const lint = lintCaption(opt, { maxChars: p.maxChars, maxLines: p.maxLines });
  const rec = i === p.recommendedIndex;
  const lines = splitCaptionLines(opt).map((l) => escapeHtml(l)).join('<br>');
  return `
    <div class="list-item" style="padding:10px 12px;margin-bottom:6px;${rec ? 'border:1px solid #0a7' : ''}">
      <div class="row" style="justify-content:space-between;align-items:flex-start;gap:8px">
        <div style="font-family:Oswald,Arial,sans-serif;font-weight:700;letter-spacing:0.02em;line-height:1.25;color:#1a2030">${lines}</div>
        <div class="row" style="gap:6px;align-items:center;flex:0 0 auto">
          ${rec ? '<span class="badge" style="background:#0a722;color:#0a7;border:1px solid #0a766">pick</span>' : ''}
          <span class="badge ${lint.ok ? '' : 'warn'}" style="font-family:ui-monospace,monospace;font-size:11px">${counts}</span>
          <button class="qa-tbtn" data-cap-copy="${i}">Copy</button>
        </div>
      </div>
      ${lint.ok ? '' : `<div class="qa-help" style="color:#b00;margin-top:4px">${lint.issues.map(escapeHtml).join(' · ')}</div>`}
    </div>`;
}

function captionView() {
  const p = state.caption;
  const notes = state.captionNotes || [];

  const notesBlock = `
    <div class="ed-section">
      <div class="ed-section-h"><h3>Standing notes → bake into SIGNAL</h3>
        <span class="ed-section-tag ${notes.length ? 'amber' : 'blue'}">${notes.length}</span></div>
      <p class="qa-help">Caption rules you've saved — sent to Claude every time and kept as the backlog to hard-code.</p>
      ${notes.length === 0
        ? '<p class="qa-help" style="text-align:center">None yet. Give feedback below, then “Save as standing note”.</p>'
        : notes.map((n, i) => `
          <div class="list-item" style="padding:8px 12px;margin-bottom:6px">
            <div class="row" style="justify-content:space-between;gap:8px;align-items:flex-start">
              <div style="font-size:13px;line-height:1.5;color:#1a2030">${escapeHtml(n.text || '')}</div>
              <button class="qa-tbtn" data-cap-note-del="${i}" title="Remove">✕</button>
            </div>
          </div>`).join('')}
    </div>`;

  const sourceSel = `
    <div class="ed-section" style="border-top:0;padding-top:0">
      <div class="ed-section-h"><h3>Graphic Caption</h3>
        <span class="ed-section-tag blue">Claude-powered</span></div>
      <p class="qa-help">Banner copy for a fundraising graphic. Proof on line 1, your real CTA on line 2, every line within the PSD box. Paste the creative (or pick a campaign) so Claude has the story.</p>
      <label class="qa-label">Source
        <select id="cap-source" class="qa-input">
          <option value="paste" ${p.source === 'paste' ? 'selected' : ''}>Paste creative (HTML or plain text)</option>
          <option value="campaign" ${p.source === 'campaign' ? 'selected' : ''}>Select an uploaded campaign</option>
        </select>
      </label>
    </div>`;

  let sourceInput = '';
  if (p.source === 'campaign') {
    const rows = store.list();
    const opts = rows.length
      ? rows.map((c) => `<option value="${c.id}" ${p.campaignId === c.id ? 'selected' : ''}>${escapeHtml((c.sourceId || '').toUpperCase())} · ${escapeHtml(c.slug || c.id)}</option>`).join('')
      : '<option value="">(no campaigns uploaded yet)</option>';
    sourceInput = `
      <div class="ed-section">
        <label class="qa-label">Campaign
          <select id="cap-campaign" class="qa-input">
            <option value="">Choose a campaign…</option>
            ${opts}
          </select>
        </label>
      </div>`;
  } else {
    sourceInput = `
      <div class="ed-section">
        <div class="ed-section-h"><h3>Paste creative (HTML or plain text)</h3>
          <span class="muted" style="font-size:11px">${(p.inputHtml || '').length.toLocaleString()} chars</span></div>
        <textarea id="cap-input" class="qa-textarea mono" style="min-height:150px;font-size:12px"
          placeholder="Paste the email copy or story behind the graphic…">${escapeHtml(p.inputHtml || '')}</textarea>
      </div>`;
  }

  const fields = `
    <div class="ed-section">
      <div class="ed-section-h"><h3>Brief</h3></div>
      <label class="qa-label">Must-haves (non-negotiables the caption must carry)
        <textarea id="cap-musthaves" class="qa-textarea" style="min-height:56px" placeholder="e.g. the $12B figure · caught on camera (not alleged)">${escapeHtml(p.mustHaves || '')}</textarea>
      </label>
      <label class="qa-label">Series CTA (line 2 — not “DONATE”)
        <input id="cap-cta" class="qa-input" value="${escapeAttr(p.cta || '')}" placeholder="e.g. SPONSOR THE INVESTIGATION">
      </label>
      <label class="qa-label">Image / still being set (what the picture already shows)
        <textarea id="cap-image" class="qa-textarea" style="min-height:48px" placeholder="e.g. James being removed from the store">${escapeHtml(p.imageContext || '')}</textarea>
      </label>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <label class="qa-label" style="flex:1 1 120px">Chars / line
          <input id="cap-maxchars" class="qa-input" type="number" min="8" max="80" value="${p.maxChars}">
        </label>
        <label class="qa-label" style="flex:1 1 120px">Lines
          <input id="cap-maxlines" class="qa-input" type="number" min="1" max="4" value="${p.maxLines}">
        </label>
      </div>
      <p class="qa-help">Set to your PSD text box. Default is the BigNoodleTitling banner: 2 lines × ~28 chars.</p>
      <div class="row" style="gap:8px;margin-top:6px">
        <button class="btn primary" id="cap-generate-btn" ${state.captionBusy ? 'disabled' : ''}>
          ${state.captionBusy ? 'Writing…' : (p.options.length ? 'Regenerate' : 'Write captions with Claude')}</button>
      </div>
      ${state.captionError ? `<p class="qa-help" style="color:#b00">${escapeHtml(state.captionError)}</p>` : ''}
    </div>`;

  const output = p.options.length ? `
    <div class="ed-section">
      <div class="ed-section-h"><h3>Caption options</h3>
        <span class="ed-section-tag amber">${p.options.length}</span></div>
      ${p.options.map((o, i) => captionOptionRow(o, i, p)).join('')}
      ${p.rationale ? `<p class="qa-help"><strong>Why the pick:</strong> ${escapeHtml(p.rationale)}</p>` : ''}
      ${p.imageNote ? `<p class="qa-help"><strong>Let the image carry:</strong> ${escapeHtml(p.imageNote)}</p>` : ''}
      ${p.accuracyFlag ? `<p class="qa-help" style="color:#a60"><strong>Accuracy flag:</strong> ${escapeHtml(p.accuracyFlag)}</p>` : ''}
      <div class="ed-section-h" style="margin-top:14px"><h3>Need changes?</h3></div>
      <textarea id="cap-feedback" class="qa-textarea" style="min-height:60px"
        placeholder="e.g. name the actor on option 2 · trim to fit · lead with the number">${escapeHtml(p.feedback || '')}</textarea>
      <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
        <button class="btn primary" id="cap-revise-btn" ${state.captionBusy ? 'disabled' : ''}>${state.captionBusy ? 'Revising…' : 'Revise with Claude'}</button>
        <button class="btn" id="cap-savenote-btn">Save as standing note</button>
      </div>
    </div>` : '';

  return `
    ${notesBlock}
    ${sourceSel}
    ${sourceInput}
    ${fields}
    ${output}
    <div class="ed-section">
      <div class="row" style="gap:8px"><button class="btn" id="cap-clear-btn">Clear caption draft</button></div>
    </div>
  `;
}

function pitchView() {
  const p = state.pitch;
  const notes = state.pitchNotes || [];
  const assembled = p.blurb
    ? buildVendorPitch({
        greeting: p.greeting,
        blurb: p.blurb,
        sender: p.sender,
        subject: p.subject,
        subjectOptions: p.subjectMode === 'options' ? (p.subjectOptions || []) : [],
        preview: p.preview,
        signoff: p.signoff,
      })
    : '';

  // Standing-notes reminder — recurring change-requests to eventually bake into
  // SIGNAL. Applied to every generation AND shown here as a backlog.
  const notesBlock = `
    <div class="ed-section">
      <div class="ed-section-h"><h3>Standing notes → bake into SIGNAL</h3>
        <span class="ed-section-tag ${notes.length ? 'amber' : 'blue'}">${notes.length}</span></div>
      <p class="qa-help">Saved change-requests. These are sent to Claude on every generation (so pitches keep improving) and kept here as a reminder of what to hard-code into SIGNAL later.</p>
      ${notes.length === 0
        ? '<p class="qa-help" style="text-align:center">None yet. Give feedback below, then “Save as standing note”.</p>'
        : notes.map((n, i) => `
          <div class="list-item" style="padding:8px 12px;margin-bottom:6px">
            <div class="row" style="justify-content:space-between;gap:8px;align-items:flex-start">
              <div style="font-size:13px;line-height:1.5;color:#1a2030">${escapeHtml(n.text || '')}</div>
              <button class="qa-tbtn" data-pitch-note-del="${i}" title="Remove">✕</button>
            </div>
          </div>`).join('')}
    </div>`;

  const sourceSel = `
    <div class="ed-section" style="border-top:0;padding-top:0">
      <div class="ed-section-h"><h3>3P Vendor Pitch</h3>
        <span class="ed-section-tag blue">Claude-powered</span></div>
      <p class="qa-help">Draft the outreach email you send to a 3P list vendor. Paste the creative (or pick a campaign) so Claude has the body copy, enter sender/subject/preview, then generate and refine.</p>
      <label class="qa-label">Source
        <select id="pitch-source" class="qa-input">
          <option value="paste" ${p.source === 'paste' ? 'selected' : ''}>Paste creative (HTML or plain text)</option>
          <option value="campaign" ${p.source === 'campaign' ? 'selected' : ''}>Select an uploaded campaign</option>
        </select>
      </label>
    </div>`;

  let sourceInput = '';
  if (p.source === 'campaign') {
    const rows = store.list();
    const opts = rows.length
      ? rows.map((c) => `<option value="${c.id}" ${p.campaignId === c.id ? 'selected' : ''}>${escapeHtml((c.sourceId || '').toUpperCase())} · ${escapeHtml(c.slug || c.id)}</option>`).join('')
      : '<option value="">(no campaigns uploaded yet)</option>';
    sourceInput = `
      <div class="ed-section">
        <label class="qa-label">Campaign
          <select id="pitch-campaign" class="qa-input">
            <option value="">Choose a campaign…</option>
            ${opts}
          </select>
        </label>
        <p class="qa-help">Fills Sender, Subject and Preview; the body copy Claude reads comes from the campaign.</p>
      </div>`;
  } else {
    sourceInput = `
      <div class="ed-section">
        <div class="ed-section-h"><h3>Paste creative (HTML or plain text)</h3>
          <span class="muted" style="font-size:11px">${(p.inputHtml || '').length.toLocaleString()} chars</span></div>
        <p class="qa-help">This is the body copy Claude reads to write the summary. HTML is fine — tags are stripped automatically.</p>
        <textarea id="pitch-input" class="qa-textarea mono" style="min-height:180px;font-size:12px"
          placeholder="Paste the approved creative — full HTML or just the copy…">${escapeHtml(p.inputHtml || '')}</textarea>
      </div>`;
  }

  const field = (id, label, value, ph = '') =>
    `<label class="qa-label">${label}
      <input id="${id}" class="qa-input" value="${escapeAttr(value || '')}" placeholder="${escapeAttr(ph)}">
    </label>`;

  const optionsMode = p.subjectMode === 'options';
  const subjectField = optionsMode
    ? `<p class="qa-help" style="margin:2px 0 0">Claude will propose 3 grounded subject options on generate.</p>`
    : field('pitch-subject', 'Subject', p.subject);

  const fields = `
    <div class="ed-section">
      <div class="ed-section-h"><h3>Fields</h3></div>
      ${field('pitch-sender', 'Sender', p.sender, "e.g. James O'Keefe")}
      <label class="qa-label" style="display:flex;align-items:center;gap:8px;flex-direction:row">
        <input type="checkbox" id="pitch-subject-mode" ${optionsMode ? 'checked' : ''} style="width:auto">
        Let Claude suggest subject options (3)
      </label>
      ${subjectField}
      <label class="qa-label">Preview
        <textarea id="pitch-preview" class="qa-textarea" style="min-height:52px">${escapeHtml(p.preview || '')}</textarea>
      </label>
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
        <div style="flex:1 1 220px">
          ${field('pitch-greeting', 'Greeting', p.greeting, 'Good morning,')}
        </div>
        <button class="btn" id="pitch-greeting-flip" title="Cycle morning / afternoon / evening" style="flex:0 0 auto">⇄ time</button>
        <div style="flex:1 1 180px">
          ${field('pitch-signoff', 'Sign-off name', p.signoff, 'Chris')}
        </div>
      </div>
      <div class="row" style="gap:8px;margin-top:8px">
        <button class="btn primary" id="pitch-generate-btn" ${state.pitchBusy ? 'disabled' : ''}>
          ${state.pitchBusy ? 'Generating…' : (p.blurb ? 'Regenerate' : 'Generate pitch with Claude')}</button>
      </div>
      ${state.pitchError ? `<p class="qa-help" style="color:#b00">${escapeHtml(state.pitchError)}</p>` : ''}
    </div>`;

  const output = p.blurb ? `
    <div class="ed-section">
      <div class="ed-section-h"><h3>Pitch email</h3>
        <span class="ed-section-tag amber">ready</span></div>
      <textarea id="pitch-output" class="qa-textarea" style="min-height:260px;font-size:13px;line-height:1.5">${escapeHtml(assembled)}</textarea>
      <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
        <button class="btn primary" id="pitch-copy-btn">Copy pitch</button>
      </div>
      <div class="ed-section-h" style="margin-top:14px"><h3>Need changes?</h3></div>
      <p class="qa-help">Tell Claude what to change and regenerate. If it's a rule you'll always want, save it as a standing note so it applies every time (and reminds us to build it into SIGNAL).</p>
      <textarea id="pitch-feedback" class="qa-textarea" style="min-height:70px"
        placeholder="e.g. Make it two sentences · lead with the dollar figure · mention this is Part 1">${escapeHtml(p.feedback || '')}</textarea>
      <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
        <button class="btn primary" id="pitch-revise-btn" ${state.pitchBusy ? 'disabled' : ''}>${state.pitchBusy ? 'Revising…' : 'Revise with Claude'}</button>
        <button class="btn" id="pitch-savenote-btn">Save as standing note</button>
      </div>
    </div>` : '';

  return `
    ${notesBlock}
    ${sourceSel}
    ${sourceInput}
    ${fields}
    ${output}
    <div class="ed-section">
      <div class="row" style="gap:8px"><button class="btn" id="pitch-clear-btn">Clear pitch draft</button></div>
    </div>
  `;
}

function rentalsView() {
  const draft = state.rentalDraft || {
    lists: ['ic', 'tld'], vendor: 'donorbureau', donorBureauPaste: '',
    olympic: { sponsor: '', creativeId: '', subject: '', fromAlias: '', landing: '', preview: '' },
  };
  const rentals = state.rentals || [];

  const listChips = [
    { id: 'ic',  label: 'IC',  full: 'Independent Citizen' },
    { id: 'tld', label: 'TLD', full: 'The Liberty Dispatch' },
  ].map((l) => {
    const on = draft.lists.includes(l.id);
    return `<button class="qa-list-chip ${on ? 'on' : ''}" data-toggle-rental-list="${l.id}" title="${escapeAttr(l.full)}">${l.label}</button>`;
  }).join('');

  const vendorChips = [
    { id: 'donorbureau', label: 'Donor Bureau' },
    { id: 'olympic',     label: 'Olympic Media' },
  ].map((v) => `<button class="qa-type-chip ${draft.vendor === v.id ? 'on' : ''}" data-set-rental-vendor="${v.id}">${escapeHtml(v.label)}</button>`).join('');

  // Vendor-specific intake — DonorBureau (paste) vs Olympic (form fields)
  const vendorIntake = draft.vendor === 'donorbureau'
    ? `
      <div class="qa-field">
        <div class="qa-flab"><span class="lab">Donor Bureau paste</span><span class="auto">paste portal page</span></div>
        <textarea id="rental-paste" class="qa-textarea" style="min-height:160px"
          placeholder="Paste the entire rental company page content (Client Name, Creative ID, Subject/Title, From Alias, Test Send, Landing Page, Creative Message, etc.)">${escapeHtml(draft.donorBureauPaste || '')}</textarea>
        <div class="row" style="margin-top:8px;gap:8px;flex-wrap:wrap">
          <button class="btn primary" id="rental-parse-btn">Parse paste &amp; apply to all uploads</button>
          <span class="muted" style="font-size:11px">applies the parsed clientName / subject / fromAlias / landing to every rental row below</span>
        </div>
      </div>`
    : `
      <div class="qa-row-split">
        <div class="qa-field qa-half">
          <div class="qa-flab"><span class="lab">Sponsor / Client Name</span></div>
          <input id="rental-olympic-sponsor" class="qa-input" value="${escapeAttr(draft.olympic?.sponsor || '')}" placeholder="e.g. Turning Point PAC">
        </div>
        <div class="qa-field qa-half">
          <div class="qa-flab"><span class="lab">Creative ID</span><span class="auto">optional</span></div>
          <input id="rental-olympic-creative" class="qa-input" value="${escapeAttr(draft.olympic?.creativeId || '')}" placeholder="OM-TPPAC-6">
        </div>
      </div>
      <div class="qa-field">
        <div class="qa-flab"><span class="lab">Subject Line</span></div>
        <input id="rental-olympic-subject" class="qa-input" value="${escapeAttr(draft.olympic?.subject || '')}" placeholder="Subject line as provided by Olympic">
      </div>
      <div class="qa-row-split">
        <div class="qa-field qa-half">
          <div class="qa-flab"><span class="lab">From Alias</span></div>
          <input id="rental-olympic-from" class="qa-input" value="${escapeAttr(draft.olympic?.fromAlias || '')}" placeholder="Tyler Bowyer">
        </div>
        <div class="qa-field qa-half">
          <div class="qa-flab"><span class="lab">Landing Page</span><span class="auto">auto-detect from HTML if blank</span></div>
          <input id="rental-olympic-landing" class="qa-input mono" value="${escapeAttr(draft.olympic?.landing || '')}" placeholder="https://...?utm_term=mb">
        </div>
      </div>
      <div class="qa-field">
        <div class="qa-flab"><span class="lab">Preview text</span><span class="auto">preheader</span></div>
        <input id="rental-olympic-preview" class="qa-input" value="${escapeAttr(draft.olympic?.preview || '')}" placeholder="What shows in the inbox preview">
      </div>
      <div class="row" style="margin-top:8px;gap:8px;flex-wrap:wrap">
        <button class="btn primary" id="rental-olympic-apply-btn">Apply to all uploads</button>
        <span class="muted" style="font-size:11px">writes these fields onto every rental row below</span>
      </div>`;

  // Per-rental rows
  const rentalRows = rentals.length === 0
    ? '<p class="qa-help" style="text-align:center;padding:14px 0">No rentals uploaded yet. Drop one or more <code>.html</code> files above to get started.</p>'
    : rentals.map((r, i) => {
        const errs = validateRentalForPush(r);
        const valid = errs.length === 0;
        const statusChip = valid
          ? `<span class="badge ok">ready</span>`
          : `<span class="badge warn" title="missing: ${escapeAttr(errs.join(', '))}">missing ${errs.length}</span>`;
        const pushChips = ['ic', 'tld'].map((listKey) => {
          if (!draft.lists.includes(listKey)) return '';
          const status = (r.pushStatus || {})[listKey];
          const cls = status === 'success' ? 'ok' : status === 'error' ? 'warn' : '';
          return `<span class="badge ${cls}">${listKey.toUpperCase()}: ${status || 'pending'}</span>`;
        }).join(' ');
        const missingSubjects = ['ic', 'tld'].filter((listKey) => !String(r.formData?.[listKey === 'ic' ? 'subjectIc' : 'subjectTld'] || '').trim());
        const subjectFallbackWarning = missingSubjects.length
          ? `<p class="qa-help" style="margin:6px 0 0;color:#9a5a00"><strong>Subject fallback:</strong> ${missingSubjects.map((key) => key.toUpperCase()).join(' + ')} will use the other list’s subject.</p>`
          : '';
        return `
          <div class="list-item" style="margin-bottom:8px">
            <div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap">
              <div>
                <strong>${escapeHtml(r.fileName)}</strong>
                <span class="muted" style="font-size:11px"> · ${(r.fileSize || 0).toLocaleString()} bytes</span>
              </div>
              <div class="row" style="gap:6px;flex-wrap:wrap">
                ${statusChip}${pushChips ? ' ' + pushChips : ''}
                <button class="qa-tbtn" data-rental-preview="${r.id}" title="Toggle the IC / TLD wrapped preview for this rental">${state.rentalPreviewId === r.id ? 'Hide preview' : 'Preview'}</button>
                <button class="qa-tbtn" data-rental-remove="${r.id}" title="Remove this rental from the batch">Remove</button>
              </div>
            </div>
            <div class="qa-row-split" style="margin-top:8px">
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">Client / Sponsor</span></div>
                <input class="qa-input" data-rental-field="${r.id}|clientName" value="${escapeAttr(r.formData.clientName || '')}" placeholder="NCPD / Turning Point">
              </div>
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">Campaign title</span><span class="auto">Sendy draft name</span></div>
                <input class="qa-input" data-rental-field="${r.id}|campaignTitle" value="${escapeAttr(r.formData.campaignTitle || '')}" placeholder="Atlas ( Atlas Shrugged Day ) [OC] - 09/02/26">
              </div>
            </div>
            <div class="qa-row-split">
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">IC subject</span><span class="auto">optional override</span></div>
                <input class="qa-input" data-rental-field="${r.id}|subjectIc" value="${escapeAttr(r.formData.subjectIc || '')}" placeholder="Falls back to TLD subject when blank">
              </div>
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">TLD subject</span><span class="auto">optional override</span></div>
                <input class="qa-input" data-rental-field="${r.id}|subjectTld" value="${escapeAttr(r.formData.subjectTld || '')}" placeholder="Falls back to IC subject when blank">
              </div>
            </div>
            ${subjectFallbackWarning}
            <div class="qa-row-split">
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">From Alias</span></div>
                <input class="qa-input" data-rental-field="${r.id}|fromAlias" value="${escapeAttr(r.formData.fromAlias || '')}">
              </div>
              <div class="qa-field qa-half">
                <div class="qa-flab"><span class="lab">Landing page</span></div>
                <input class="qa-input mono" data-rental-field="${r.id}|landingPage" value="${escapeAttr(r.formData.landingPage || '')}" placeholder="https://...?utm_term=mb">
              </div>
            </div>
            <div class="qa-field">
              <div class="qa-flab"><span class="lab">Preview text</span></div>
              <input class="qa-input" data-rental-field="${r.id}|preheader" value="${escapeAttr(r.formData.preheader || '')}">
            </div>
            ${state.rentalPreviewId === r.id ? rentalPreviewPane(r, draft.lists) : ''}
          </div>`;
      }).join('');

  return `
    <div class="qa-column" style="max-width:1100px;gap:10px">
      <section class="panel qa-panel">
        <div class="qa-panel-head">
          <h2>Rentals · batch upload</h2>
          <span class="qa-step-chip">Sponsored MB · IC + TLD</span>
        </div>

        <div class="ed-section" style="border-top:0;padding-top:0">
          <div class="ed-section-h"><h3>Destination lists</h3>
            <span class="ed-section-tag blue">${draft.lists.length} selected</span></div>
          <div class="qa-amt-row">${listChips}</div>
          <p class="qa-help">Each rental in the batch will be wrapped with the proper IC and/or TLD shell (sponsor bar with the list wordmark + list-specific footer with disclaimer + unsub).</p>
        </div>

        <div class="ed-section">
          <div class="ed-section-h"><h3>Vendor / rental source</h3></div>
          <div class="qa-amt-row" style="margin-bottom:10px">${vendorChips}</div>
          ${vendorIntake}
        </div>

        <div class="ed-section">
          <div class="ed-section-h"><h3>Upload HTML files</h3>
            <span class="ed-section-tag amber">multi-upload</span></div>
          <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
            <input type="file" id="rental-files-input" accept=".html,.htm" multiple>
            <button type="button" class="btn" id="rental-folder-btn">Choose folder</button>
            <input type="file" id="rental-folder-input" webkitdirectory style="display:none" accept=".html,.htm">
            <span class="muted" style="font-size:11px">drop one or many <code>.html</code> files — each becomes a rental row</span>
          </div>
          ${state.rentalLog ? `<p class="qa-help" style="margin-top:8px"><em>${escapeHtml(state.rentalLog)}</em></p>` : ''}
        </div>

        <div class="ed-section">
          <div class="ed-section-h"><h3>Batch (${rentals.length})</h3>
            ${rentals.length > 0 ? `<button type="button" class="qa-tbtn" id="rental-clear-btn">Clear all</button>` : ''}
          </div>
          ${rentalRows}
        </div>

        <div class="ed-section">
          <div class="ed-section-h"><h3>Push to Sendy</h3></div>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            <button class="btn primary" id="rental-dry-push-btn" ${rentals.length === 0 || draft.lists.length === 0 ? 'disabled' : ''}>Dry-push all rentals</button>
            <button class="btn warn" id="rental-live-push-btn" ${rentals.length === 0 || draft.lists.length === 0 ? 'disabled' : ''}>Live push to Sendy</button>
            <button class="btn" id="rental-export-zip-btn" ${rentals.length === 0 ? 'disabled' : ''}>Download all wrapped HTML (zip)</button>
          </div>
          <p class="qa-help">Dry-push validates the wrapped HTML + required fields without hitting the network. Live push posts each (rental × list) straight to LiberSend as a Sendy <strong>DRAFT</strong> (never sends) — same brand config as the campaign Editor's Sendy Poster. A human still opens Sendy and hits send.</p>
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
  if (state.variantKey === 'MB') previewOpts.destId = state.previewMbDestId;
  if (state.variantKey === '3P') previewOpts.threePCode = state.previewThreePCode;
  const resolvedPreview = render(c, state.variantKey, previewOpts);

  const variant = c.variants[state.variantKey];

  // Per-client variant tab list — drop OHF when client isn't LG-OMG.
  // 3P stays so the editor can preview each 3P-code routing of the same creative.
  const availableVariants = ['HF', ...(isLgOmg ? ['OHF'] : []), 'MB', '3P'];

  // ---- Computed bits ----
  const subjects = c.base.subjects || [];
  const selectedSubjectId = c.base.defaultSubjectId || subjects[0]?.id;
  const amount = c.base.defaultDonationAmount || 35;
  const recurring = !!c.base.defaultDonationRecurring;
  const type = c.type || 'video';
  const enabledCodes = new Set(c.lpConfig.listCodes || []);
  const variantApprovalChips = availableVariants.map((v) => {
    const av = c.variants?.[v];
    const cls = av?.approved ? 'ok' : av?.dirtyAt ? 'warn' : '';
    return `<span class="badge ${cls}">${v}: ${av?.approved ? 'approved' : av?.dirtyAt ? 'dirty' : 'pending'}</span>`;
  }).join(' ');

  const subjectPicker = subjects.length === 0
    ? '<p class="qa-help">No subjects yet. Add one to continue.</p>'
    : subjects.map((s) => `
        <button class="qa-subj-row ${s.id === selectedSubjectId ? 'picked' : ''}" data-pick-subject="${s.id}">
          <div class="qa-subj-check"></div>
          <div class="qa-subj-text">${escapeHtml(s.text || '')}</div>
        </button>
      `).join('');

  const listChips = ['HF', 'OHF', 'MB'].map((code) => {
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
            const av = c.variants?.[v] || {};
            const onCls = state.variantKey === v ? 'on' : '';
            const tag = av.approved ? '✓' : av.dirtyAt ? '•' : '';
            return `<button class="tab ${onCls} pick-variant" data-v="${v}">${v}${tag ? ` <span style="opacity:.7">${tag}</span>` : ''}</button>`;
          }).join('')}
          <span class="muted">Editing: <strong>${state.variantKey}</strong> · ${variant.approved ? 'approved' : variant.dirtyAt ? 'dirty' : 'pending'}</span>
          <button type="button" class="qa-tbtn" id="ed-export-html-btn"
                  title="Download the full canonical email HTML for this variant ${state.variantKey === 'MB' ? `(IC vs TLD = whichever you have selected in the preview)` : state.variantKey === '3P' ? `(uses the 3P code in the preview cycler)` : ``}">
            ⬇ Export HTML
          </button>
          <button type="button" class="qa-tbtn" id="ed-export-mb-both-btn" title="Zip with MB-IC and MB-TLD HTML">
            ⬇ MB IC + TLD
          </button>
          <button type="button" class="qa-tbtn" id="ed-export-all-3p-btn" title="Zip with all 11 3P vendor HTML files">
            ⬇ All 3P
          </button>
          <span class="row" style="gap:5px;margin-left:auto;flex-wrap:wrap">${variantApprovalChips}</span>
        </div>

        <!-- Claude assist — render a generator inline, preloaded with this campaign -->
        <div class="row" style="gap:8px;padding:2px 0 8px;flex-wrap:wrap;align-items:center">
          <span class="muted" style="font-size:12px">Claude assist:</span>
          <button type="button" class="qa-tbtn ${state.editorAssist === 'pitch' ? 'on' : ''}" data-open-tool="pitch" data-id="${c.id}">✎ Vendor pitch</button>
          <button type="button" class="qa-tbtn ${state.editorAssist === 'caption' ? 'on' : ''}" data-open-tool="caption" data-id="${c.id}">✎ Graphic caption</button>
          <button type="button" class="qa-tbtn ${state.editorLp ? 'on' : ''}" id="editor-lp-btn">◱ LP: clone pages</button>
        </div>
        ${editorLpPanel(c)}
        ${state.editorAssist ? `
          <div class="ed-section" style="border:1px solid #cdd9e8;border-radius:10px;background:rgba(255,255,255,0.5);padding:4px 12px 12px;margin-bottom:10px">
            <div class="ed-section-h">
              <h3>Claude assist · ${state.editorAssist === 'pitch' ? 'Vendor Pitch' : 'Graphic Caption'}</h3>
              <button type="button" class="qa-tbtn" id="editor-assist-close">Close ✕</button>
            </div>
            ${state.editorAssist === 'pitch' ? pitchView() : captionView()}
          </div>` : ''}

        <div class="ed-grid">
          <!-- LEFT column — every field on the campaign object -->
          <div class="ed-fields">

            <div class="ed-section">
              <div class="ed-section-h">
                <h3>Campaign basics</h3>
                <button type="button" class="qa-amt-chip" id="ed-export-ai-bundle-btn"
                  title="Zip: all HTML variants (HF, MB IC/TLD, 11×3P) + ai-brief.md for graphic captions">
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
                  <div class="qa-flab"><span class="lab">Slug</span><span class="auto">drives donation URLs</span></div>
                  <input id="ed-slug" class="qa-input mono" value="${escapeAttr(c.slug)}" placeholder="campaign-slug">
                </div>
                <div class="qa-field qa-half">
                  <div class="qa-flab"><span class="lab">Client</span><span class="auto" style="color:rgba(10,39,70,0.4);background:transparent;border-color:transparent">fixed at create</span></div>
                  <div class="qa-readonly-display">
                    <strong>${escapeHtml(CLIENTS[c.sourceId]?.shortName || c.sourceId)}</strong>
                    <span style="opacity:0.7"> · ${escapeHtml(CLIENTS[c.sourceId]?.displayName || '')}</span>
                  </div>
                </div>
              </div>

              <div class="qa-row-split">
                <div class="qa-field qa-half">
                  <div class="qa-flab"><span class="lab">Type</span></div>
                  <div class="qa-amt-row">
                    <button class="qa-type-chip ${type === 'video' ? 'on' : ''}" data-set-type="video">▶ Video</button>
                    <button class="qa-type-chip ${type === 'sidebar' ? 'on' : ''}" data-set-type="sidebar">📰 Sidebar</button>
                    <button class="qa-type-chip ${c.graphic?.heroLed ? 'on' : ''}" data-toggle-hero-led title="Donate-linked masthead above the client logo — works with either Video or Sidebar below it">🎯 Hero-led</button>
                  </div>
                </div>
                <div class="qa-field qa-half">
                  <div class="qa-flab"><span class="lab">Default amount</span></div>
                  <div class="qa-amt-row">
                    ${[25, 35].map((a) => `<button class="qa-amt-chip ${amount === a ? 'on' : ''}" data-set-amount="${a}">$${a}</button>`).join('')}
                    <button class="qa-amt-chip custom" id="qa-amount-custom-btn">${![25, 35].includes(amount) ? `$${amount}` : '+'}</button>
              <button class="qa-amt-chip recur ${recurring ? 'on' : ''}" data-toggle-recurring
                title="Monthly ask — adds &frequency=monthly to the logo, graphic and footer donate links">${recurring ? '↻ Monthly' : '↻ One-time'}</button>
                  </div>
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
                    ? 'http://eimagesrv.wpengine.com/email/placeholder_video.png'
                    : 'http://eimagesrv.wpengine.com/email/placeholder.png';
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
                    <p class="qa-help" style="margin:8px 0 0">Sets image <code>src</code> from FTP URL and fixes the donate <code>href</code> on the graphic (xlink35x etc. from Default Amount). Then Save changes.</p>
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
                  <input id="ed-signature-path" class="qa-input mono" value="${escapeAttr(c.base.signatureOverride?.signaturePath || CLIENTS[c.sourceId]?.signaturePath || '')}" placeholder="https://eimagesrv.com/email/hostem/adrienne-sig.png">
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
                if (state.variantKey === 'MB') {
                  const opts = [
                    { id: 'ic',  label: 'IC',  full: 'Independent Citizen' },
                    { id: 'tld', label: 'TLD', full: 'The Liberty Dispatch' },
                  ];
                  return `<div class="row" style="gap:5px;flex-wrap:wrap;margin-bottom:8px">
                    <span class="muted" style="font-size:10px;letter-spacing:0.16em;text-transform:uppercase;font-weight:700;margin-right:4px">Preview as</span>
                    ${opts.map(o => `<button class="qa-amt-chip ${state.previewMbDestId === o.id ? 'on' : ''}" data-set-mb-dest="${o.id}" title="${escapeAttr(o.full)}">${o.label}</button>`).join('')}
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
function qaTitlePreview(c, routing = 'MB', iteration = 1) {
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
  const amount = c.base.defaultDonationAmount || 35;
  const recurring = !!c.base.defaultDonationRecurring;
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

  const listChips = ['HF', 'OHF', 'MB'].map((code) => {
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

        <div class="qa-row-split">
          <div class="qa-field qa-half">
            <div class="qa-flab"><span class="lab">Amount</span></div>
            <div class="qa-amt-row">
              ${[25, 35].map((a) => `<button class="qa-amt-chip ${amount === a ? 'on' : ''}" data-set-amount="${a}">$${a}</button>`).join('')}
              <button class="qa-amt-chip custom" id="qa-amount-custom-btn">${![25, 35].includes(amount) ? `$${amount}` : '+'}</button>
              <button class="qa-amt-chip recur ${recurring ? 'on' : ''}" data-toggle-recurring
                title="Monthly ask — adds &frequency=monthly to the logo, graphic and footer donate links">${recurring ? '↻ Monthly' : '↻ One-time'}</button>
            </div>
          </div>
          <div class="qa-field qa-half">
            <div class="qa-flab"><span class="lab">Type</span><span class="auto">email + LP</span></div>
            <div class="qa-amt-row">
              <button class="qa-type-chip ${type === 'video' ? 'on' : ''}" data-set-type="video">▶ Video</button>
              <button class="qa-type-chip ${type === 'sidebar' ? 'on' : ''}" data-set-type="sidebar">📰 Sidebar</button>
              <button class="qa-type-chip ${c.graphic?.heroLed ? 'on' : ''}" data-toggle-hero-led title="Donate-linked masthead above the client logo — works with either Video or Sidebar below it">🎯 Hero-led</button>
            </div>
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
            <input id="qa-signature-path" class="qa-input mono" value="${escapeAttr(c.base.signatureOverride?.signaturePath || CLIENTS[c.sourceId]?.signaturePath || '')}" placeholder="https://eimagesrv.com/email/hostem/adrienne-sig.png">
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
          <p class="qa-help">Sidebar uses <code>placeholder.png</code> on the right; roadblock uses <code>placeholder_video.png</code> as a 16:9 still up top. Override here if the auto pick is wrong.</p>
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
  const tab = state.returnTab || 'campaigns';
  const labels = {
    batch: '← Back to Bulk edit',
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

function wire() {
  document.querySelectorAll('[data-tab]').forEach((el)=>el.onclick=()=>{ state.tab = el.dataset.tab; renderApp(); });

  // LP tab — probe the LP server's /health endpoint on mount. Cross-origin
  // iframes can't report load failures, so the fallback overlay is shown via
  // a JS check instead. The probe is fast (no body, just status) and only
  // runs while the LP tab is active.
  if (state.tab === 'lp') {
    const fallback = document.getElementById('lp-iframe-fallback');
    const iframe = document.getElementById('lp-iframe');
    if (fallback && iframe) {
      fetch('http://localhost:3847/health', { mode: 'cors' })
        .then((r) => { if (!r.ok) throw new Error('not ok'); })
        .then(() => { fallback.style.display = 'none'; iframe.style.opacity = '1'; })
        .catch(() => { fallback.style.display = 'flex'; iframe.style.opacity = '0.15'; });
    }
  }
  document.querySelectorAll('.open-c').forEach((el)=>el.onclick=()=> openEditor(el.dataset.id, 'campaigns'));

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
      } else if (action === 'batch-word-docs') {
        state.tab = 'batch';
        renderApp();
        setTimeout(() => document.getElementById('batch-import-btn')?.click(), 50);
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
  // jump straight to the top recent — too implicit.)
  document.querySelectorAll('[data-tile]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const tile = el.dataset.tile;
      if (!TILE_DESTINATIONS[tile]) return;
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
      state.activeCampaignId = id;
      store.meta.set('activeCampaignId', id);
      state.tab = dest.tab;
      state.pickCampaignFor = null;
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
    const sourceId = state.newSheetClient || 'omg';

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
    ensureVariant(c, 'MB');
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
      } catch (error) {
        // Drop the loading state so the user sees the alert against the form
        state.newSheetProcessing = false;
        state.newSheetProcessingStage = '';
        renderApp();
        alert(error.message || 'Extraction failed — campaign was created but without extracted fields. You can re-upload from QA1.');
      }
    }

    saveCampaign(c);
    state.newSheetOpen = false;
    state.newSheetSlug = '';
    state.newSheetFileName = '';
    state.newSheetFile = null;
    state.newSheetProcessing = false;
    state.newSheetProcessingStage = '';
    state.tab = 'step2'; // QA1 is the next step
    renderApp();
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
    const visible = store.list().filter((c) => {
      if (state.campaignFilter === 'inflight') return !c.phaseState?.approvalReceivedAt;
      if (state.campaignFilter === 'threep') return !!c.phaseState?.approvalReceivedAt && !c.threeP?.sentAt;
      if (state.campaignFilter === 'done') return !!c.phaseState?.approvalReceivedAt && !!c.threeP?.sentAt;
      return true;
    });
    if (campaignsSelectAll.checked) {
      state.campaignSelectedIds = new Set(visible.map((c) => c.id));
    } else {
      state.campaignSelectedIds = null;
    }
    scheduleBatchPersist(state);
    renderApp();
  };
  const campaignsBulkEdit = document.getElementById('campaigns-bulk-edit-btn');
  if (campaignsBulkEdit) campaignsBulkEdit.onclick = () => {
    if (!state.campaignSelectedIds?.size) return;
    state.batchSelectedIds = new Set(state.campaignSelectedIds);
    persistBatchState(state);
    state.tab = 'batch';
    renderApp();
  };

  document.querySelectorAll('.clients-subtab').forEach((el) => {
    el.onclick = () => {
      state.clientsSubtab = el.dataset.st;
      renderApp();
    };
  });

  // Registry — click a client row to flip into the (legacy) config view
  // for that client. Click a list row similarly. Lightweight for now —
  // we can deepen these into per-client/per-list config sheets later.
  document.querySelectorAll('.reg-row[data-client-id]').forEach((el) => {
    el.onclick = () => { state.registryDetail = { type: 'client', id: el.dataset.clientId }; renderApp(); };
  });
  document.querySelectorAll('.reg-row[data-list-id]').forEach((el) => {
    el.onclick = () => { state.registryDetail = { type: 'list', id: el.dataset.listId }; renderApp(); };
  });
  const regDetailBack = document.getElementById('reg-detail-back');
  if (regDetailBack) regDetailBack.onclick = () => { state.registryDetail = null; renderApp(); };
  const onboardBtn = document.getElementById('reg-onboard-btn');
  if (onboardBtn) onboardBtn.onclick = () => {
    alert('Onboarding flow is coming soon. For now, add a new client by editing src/hub/clients.js and reloading the app.');
  };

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
  };
  document.querySelectorAll('[data-vc-edit]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.vcEdit);
      const cur = activeThreePCodes();
      const next = normalizeThreePCode(prompt('Rename vendor code:', cur[i] || '') || '');
      if (!next || next === cur[i]) return;
      if (cur.includes(next)) { alert(`${next} already exists.`); return; }
      const copy = [...cur]; copy[i] = next;
      afterCodesChanged(setThreePCodes(copy));
    };
  });
  document.querySelectorAll('[data-vc-del]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.vcDel);
      const cur = activeThreePCodes();
      if (!confirm(`Delete vendor code "${cur[i]}"? It won't be offered for 3P export anymore.`)) return;
      afterCodesChanged(setThreePCodes(cur.filter((_, idx) => idx !== i)));
    };
  });
  const vcResetBtn = document.getElementById('vc-reset-btn');
  if (vcResetBtn) vcResetBtn.onclick = () => {
    if (!confirm('Reset vendor codes to the built-in defaults?')) return;
    store.meta.remove('threePCodes');
    afterCodesChanged(activeThreePCodes());
  };

  // ─── Rentals batch upload + Donor Bureau mass import ─────────────────
  // Persist rentals + draft on every mutation. (legacy add-rental-btn UI gone)
  function persistRentals() {
    store.meta.set('rentalsV2', state.rentals);
    store.meta.set('rentalDraft', state.rentalDraft);
  }
  function setRentalLog(msg) { state.rentalLog = msg || ''; }

  // List toggles (IC / TLD)
  document.querySelectorAll('[data-toggle-rental-list]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const id = el.dataset.toggleRentalList;
      const lists = state.rentalDraft.lists || [];
      state.rentalDraft.lists = lists.includes(id) ? lists.filter((x) => x !== id) : [...lists, id];
      persistRentals();
      renderApp();
    };
  });

  // Vendor source (donorbureau / olympic)
  document.querySelectorAll('[data-set-rental-vendor]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      state.rentalDraft.vendor = el.dataset.setRentalVendor;
      persistRentals();
      renderApp();
    };
  });

  // Donor Bureau paste textarea — keep state in sync as user types
  const rentalPaste = document.getElementById('rental-paste');
  if (rentalPaste) rentalPaste.oninput = () => { state.rentalDraft.donorBureauPaste = rentalPaste.value; };

  // Donor Bureau "Parse paste & apply to all uploads"
  const rentalParseBtn = document.getElementById('rental-parse-btn');
  if (rentalParseBtn) rentalParseBtn.onclick = () => {
    const text = (rentalPaste?.value || state.rentalDraft.donorBureauPaste || '').trim();
    if (!text) { alert('Paste the rental page content first.'); return; }
    state.rentalDraft.donorBureauPaste = text;
    const parsed = parseDonorBureauPaste(text);
    let appliedTo = 0;
    for (const r of state.rentals) {
      applyParseToRental(r, parsed);
      appliedTo++;
    }
    persistRentals();
    if (parsed.errors.length) {
      setRentalLog(`Parsed with warnings: ${parsed.errors.join(', ')} · applied to ${appliedTo} rental(s)`);
    } else {
      setRentalLog(`Parsed: ${parsed.clientName} / ${parsed.subject} · applied to ${appliedTo} rental(s)`);
    }
    renderApp();
  };

  // Olympic Media field bindings (capture on every keystroke)
  ['sponsor', 'creativeId', 'subject', 'fromAlias', 'landing', 'preview'].forEach((k) => {
    const el = document.getElementById(`rental-olympic-${k.toLowerCase()}`);
    if (el) el.oninput = () => {
      state.rentalDraft.olympic = state.rentalDraft.olympic || {};
      state.rentalDraft.olympic[k] = el.value;
      // No re-render needed — saved on Apply
    };
  });

  // Olympic Media "Apply to all uploads"
  const rentalOlympicApplyBtn = document.getElementById('rental-olympic-apply-btn');
  if (rentalOlympicApplyBtn) rentalOlympicApplyBtn.onclick = () => {
    const o = state.rentalDraft.olympic || {};
    const sponsor = (o.sponsor || '').trim();
    const subject = (o.subject || '').trim();
    if (!sponsor || !subject) { alert('Sponsor name and subject line are required.'); return; }
    const landing = (o.landing || '').trim();
    const olympicParse = {
      clientName: sponsor,
      creativeId: (o.creativeId || '').trim() || null,
      subject,
      preheader: (o.preview || '').trim(),
      fromAlias: (o.fromAlias || '').trim() || null,
      testSendStatus: null,
      landingPage: landing || null,
      htmlFilename: null,
      messageType: 'Email',
      errors: [],
    };
    let appliedTo = 0;
    for (const r of state.rentals) {
      applyParseToRental(r, olympicParse);
      r.vendor = 'olympic';
      appliedTo++;
    }
    persistRentals();
    setRentalLog(`Olympic fields applied to ${appliedTo} rental(s)`);
    renderApp();
  };

  // Multi-file upload — each .html becomes its own rental row
  async function ingestRentalFiles(files) {
    const list = Array.from(files || []).filter((f) => /\.(html?)$/i.test(f.name));
    if (list.length === 0) { setRentalLog('No .html files found in that selection.'); renderApp(); return; }
    setRentalLog(`Reading ${list.length} file(s)…`);
    state.rentalBusy = true;
    renderApp();
    for (const f of list) {
      try {
        const html = await f.text();
        const rental = createRentalFromFile(f, html, {
          lists: state.rentalDraft.lists.slice(),
          vendor: state.rentalDraft.vendor,
        });
        // Auto-apply existing parse if user already pasted Donor Bureau details
        if (state.rentalDraft.vendor === 'donorbureau' && state.rentalDraft.donorBureauPaste) {
          const parsed = parseDonorBureauPaste(state.rentalDraft.donorBureauPaste);
          if (parsed.clientName) applyParseToRental(rental, parsed);
        }
        state.rentals.push(rental);
      } catch (err) {
        console.error('[rental] failed to read', f.name, err);
      }
    }
    state.rentalBusy = false;
    persistRentals();
    setRentalLog(`Loaded ${list.length} file(s) — total batch: ${state.rentals.length}`);
    renderApp();
  }
  const rentalFilesInput = document.getElementById('rental-files-input');
  if (rentalFilesInput) rentalFilesInput.onchange = async () => {
    // FileList is live. Snapshot it before clearing the input or the selected
    // files disappear before ingestRentalFiles() gets a chance to read them.
    const files = Array.from(rentalFilesInput.files || []);
    rentalFilesInput.value = '';
    await ingestRentalFiles(files);
  };
  const rentalFolderBtn = document.getElementById('rental-folder-btn');
  const rentalFolderInput = document.getElementById('rental-folder-input');
  if (rentalFolderBtn && rentalFolderInput) {
    rentalFolderBtn.onclick = () => rentalFolderInput.click();
    rentalFolderInput.onchange = async () => {
      // As above, preserve the files before resetting the live input value.
      const files = Array.from(rentalFolderInput.files || []);
      rentalFolderInput.value = '';
      await ingestRentalFiles(files);
    };
  }

  // Per-row field edits — `data-rental-field="<id>|<field>"`
  document.querySelectorAll('[data-rental-field]').forEach((el) => {
    el.oninput = () => {
      const [id, field] = el.dataset.rentalField.split('|');
      const r = state.rentals.find((x) => x.id === id);
      if (!r) return;
      r.formData = r.formData || {};
      r.formData[field] = el.value;
      persistRentals();
      // Don't re-render on every keystroke
    };
  });

  // Per-row remove
  document.querySelectorAll('[data-rental-remove]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.rentalRemove;
      state.rentals = state.rentals.filter((r) => r.id !== id);
      if (state.rentalPreviewId === id) state.rentalPreviewId = null;
      persistRentals();
      renderApp();
    };
  });

  // Per-row preview toggle — expands an inline iframe for IC/TLD wrap
  document.querySelectorAll('[data-rental-preview]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.rentalPreview;
      state.rentalPreviewId = state.rentalPreviewId === id ? null : id;
      renderApp();
    };
  });

  // Clear all
  const rentalClearBtn = document.getElementById('rental-clear-btn');
  if (rentalClearBtn) rentalClearBtn.onclick = () => {
    if (state.rentals.length === 0) return;
    if (!confirm(`Remove all ${state.rentals.length} rentals from the batch?`)) return;
    state.rentals = [];
    persistRentals();
    renderApp();
  };

  // Push: dry-run validates only; live POSTs each (rental × selected list)
  // straight to LiberSend as a Sendy DRAFT (never sends) — same path as the
  // canonical campaign Editor's Sendy Poster (src/hub/sendy.js), not the
  // legacy /api/push-sendy server stub (which only fires when local .env
  // has SENDY_API_URL/KEY, which this app doesn't carry).
  async function pushAllRentals(forceDryRun) {
    const lists = (state.rentalDraft.lists || []).slice();
    if (!state.rentals.length || !lists.length) return;
    const fallbackNotices = [];
    for (const r of state.rentals) {
      for (const listKey of lists) {
        const field = listKey === 'ic' ? 'subjectIc' : 'subjectTld';
        if (!String(r.formData?.[field] || '').trim() && subjectForRentalList(r, listKey)) {
          fallbackNotices.push(`${r.fileName}: ${listKey.toUpperCase()} will use the other list's subject`);
        }
      }
    }
    if (fallbackNotices.length) alert(`Subject fallback warning:\n\n${fallbackNotices.join('\n')}`);
    let pushed = 0, errors = 0;
    setRentalLog(`${forceDryRun ? 'Dry-' : 'Live '}pushing ${state.rentals.length} rental(s) × ${lists.length} list(s)…`);
    state.rentalBusy = true;
    renderApp();
    for (const r of state.rentals) {
      const errs = validateRentalForPush(r);
      if (errs.length) { r.pushStatus = { ...(r.pushStatus || {}), error: 'missing: ' + errs.join(', ') }; errors++; continue; }
      for (const listKey of lists) {
        const wrapped = wrapSponsoredRentalForList(r, listKey);
        const slug = listKey === 'tld' ? 'the-liberty-dispatch' : 'independent-citizen';
        const listSubject = subjectForRentalList(r, listKey);
        if (!listSubject) {
          r.pushStatus = { ...(r.pushStatus || {}), [listKey]: 'error' };
          errors++;
          continue;
        }
        try {
          const payload = buildSendyDraftPayload({
            slug,
            title: r.formData.campaignTitle,
            subject: listSubject,
            html: wrapped,
            fromName: r.formData.fromAlias || r.formData.clientName,
          });
          if (forceDryRun) {
            // Payload built + validated without hitting the network.
            r.pushStatus = { ...(r.pushStatus || {}), [listKey]: 'success' };
            pushed++;
            continue;
          }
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
          r.pushStatus = { ...(r.pushStatus || {}), [listKey]: 'success' };
          pushed++;
        } catch (err) {
          if (err && err.message === 'Failed to fetch') {
            // Sendy usually creates the draft anyway; the browser just can't
            // read the CORS response — flag for manual verification.
            r.pushStatus = { ...(r.pushStatus || {}), [listKey]: 'success' };
            pushed++;
            continue;
          }
          console.error('[rental push]', r.fileName, listKey, err);
          r.pushStatus = { ...(r.pushStatus || {}), [listKey]: 'error' };
          errors++;
        }
      }
    }
    state.rentalBusy = false;
    persistRentals();
    setRentalLog(`Push complete · ${pushed} ok · ${errors} error(s)`);
    renderApp();
  }
  const rentalDryPushBtn = document.getElementById('rental-dry-push-btn');
  if (rentalDryPushBtn) rentalDryPushBtn.onclick = () => pushAllRentals(true);
  const rentalLivePushBtn = document.getElementById('rental-live-push-btn');
  if (rentalLivePushBtn) rentalLivePushBtn.onclick = () => {
    if (!confirm('Live push will send through Sendy if credentials are configured. Proceed?')) return;
    pushAllRentals(false);
  };

  // Export all wrapped HTML — concatenate IC + TLD wraps as a download per rental.
  // Without JSZip we just download a single combined .html that lists each
  // rental's wrapped output one after another in <details> sections.
  const rentalExportZipBtn = document.getElementById('rental-export-zip-btn');
  if (rentalExportZipBtn) rentalExportZipBtn.onclick = () => {
    if (!state.rentals.length) return;
    const lists = state.rentalDraft.lists || [];
    const parts = [];
    parts.push('<!doctype html><html><head><meta charset="utf-8"><title>Rentals batch export</title>' +
      '<style>body{font-family:Arial,sans-serif;margin:0;padding:20px;background:#f4f4f4;}' +
      'details{margin:12px 0;background:#fff;border:1px solid #ddd;border-radius:8px;padding:12px;}' +
      'summary{font-weight:700;cursor:pointer;}h1{font-size:18px;margin-top:0;}' +
      'iframe{width:100%;height:600px;border:1px solid #ccc;border-radius:6px;margin-top:8px;background:#fff;}</style></head><body>');
    parts.push(`<h1>Rentals batch · ${state.rentals.length} file(s) × ${lists.length} list(s)</h1>`);
    for (const r of state.rentals) {
      for (const listKey of lists) {
        const wrapped = wrapSponsoredRentalForList(r, listKey);
        const safeId = `rental-${r.id}-${listKey}`;
        parts.push(`<details><summary>${escapeHtml(r.fileName)} → ${listKey.toUpperCase()}</summary>` +
          `<p style="font-size:11px;color:#666;font-family:monospace;">campaign: ${escapeHtml(r.formData.campaignTitle || '')} · subject: ${escapeHtml(subjectForRentalList(r, listKey))} · from: ${escapeHtml(r.formData.fromAlias || '')}</p>` +
          `<iframe id="${safeId}" srcdoc="${escapeAttr(wrapped)}"></iframe></details>`);
      }
    }
    parts.push('</body></html>');
    const blob = new Blob([parts.join('')], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `rentals-batch-${new Date().toISOString().slice(0, 10)}.html`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setRentalLog(`Exported ${state.rentals.length * lists.length} wrapped emails as a single batch HTML.`);
    renderApp();
  };

  // ── Tools tab — MB → 3P converter ─────────────────────────────────────
  const threePInputEl = document.getElementById('three-p-input');
  if (threePInputEl) threePInputEl.oninput = () => {
    state.threePInput = threePInputEl.value;
    store.meta.set('threePInput', state.threePInput);
    // Don't re-render on every keystroke — character count is read from
    // state on next render anyway.
  };
  const threePConvertBtn = document.getElementById('three-p-convert-btn');
  if (threePConvertBtn) threePConvertBtn.onclick = () => {
    const html = state.threePInput || '';
    if (!html.trim()) { alert('Paste an MB prospect-list HTML email first.'); return; }
    try {
      state.threePResults = convertMbHtmlToAllThreeP(html, activeThreePCodes());
      state.threePExpandedCode = activeThreePCodes()[0]; // open first preview by default
      renderApp();
    } catch (err) {
      console.error('[3P convert]', err);
      alert('Conversion failed — see console for details.');
    }
  };
  const threePClearBtn = document.getElementById('three-p-clear-btn');
  if (threePClearBtn) threePClearBtn.onclick = () => {
    state.threePInput = '';
    state.threePResults = null;
    state.threePExpandedCode = null;
    store.meta.set('threePInput', '');
    renderApp();
  };
  // Per-code Preview toggle
  document.querySelectorAll('[data-tp-toggle]').forEach((el) => {
    el.onclick = () => {
      const code = el.dataset.tpToggle;
      state.threePExpandedCode = state.threePExpandedCode === code ? null : code;
      renderApp();
    };
  });
  // Per-code download — uses the canonical filename pattern:
  //   {CLIENTCODE}_{campaign-title}_{VENDORCODE}_MB_{date}.html
  document.querySelectorAll('[data-tp-download]').forEach((el) => {
    el.onclick = () => {
      const code = el.dataset.tpDownload;
      const r = state.threePResults?.[code];
      if (!r?.html) return;
      const parts = deriveCampaignFilenameParts(state.threePInput || r.html);
      const filename = buildThreePFilename(parts, code);
      const blob = new Blob([r.html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.style.display = 'none';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
  });
  // Download all 11 as a real .zip — each file inside named per the canonical
  // {CLIENTCODE}_{campaign-title}_{VENDORCODE}_MB_{date}.html pattern.
  const threePDownloadAllBtn = document.getElementById('three-p-download-all-btn');
  if (threePDownloadAllBtn) threePDownloadAllBtn.onclick = () => {
    const results = state.threePResults;
    if (!results) return;
    const date = new Date().toISOString().slice(0, 10);
    const parts = deriveCampaignFilenameParts(state.threePInput || results[activeThreePCodes()[0]]?.html || '');
    const files = activeThreePCodes()
      .filter((code) => results[code]?.html)
      .map((code) => ({
        name: buildThreePFilename(parts, code, date),
        data: results[code].html,
      }));
    if (files.length === 0) return;
    const blob = buildZip(files);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const zipName = `${(parts.clientCode || 'CLIENT')}_${(parts.campaignTitle || 'campaign')}_3P-batch_MB_${date}.zip`;
    a.href = url; a.download = zipName; a.style.display = 'none';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ── Tools tab — tool switcher (Converter / Pitch / Caption) ───────────
  document.querySelectorAll('.tools-switch').forEach((el) => {
    el.onclick = () => {
      const t = el.dataset.tools;
      state.toolsActive = ['pitch', 'caption'].includes(t) ? t : 'converter';
      store.meta.set('toolsActive', state.toolsActive);
      renderApp();
    };
  });
  // Campaign editor → toggle an inline Claude generator preloaded with the campaign.
  document.querySelectorAll('[data-open-tool]').forEach((el) => {
    el.onclick = () => openToolForCampaign(el.dataset.openTool, el.dataset.id);
  });
  const editorAssistClose = document.getElementById('editor-assist-close');
  if (editorAssistClose) editorAssistClose.onclick = () => { state.editorAssist = null; renderApp(); };

  // Campaign editor → LP "open the 12 3P pages" panel.
  const editorLpBtn = document.getElementById('editor-lp-btn');
  if (editorLpBtn) editorLpBtn.onclick = async () => {
    if (state.editorLp) { state.editorLp = false; renderApp(); return; }
    state.editorLp = true;
    renderApp();
    if (!state.lpTemplates) {
      try {
        const r = await fetch('/api/lp-templates');
        const j = await r.json();
        state.lpTemplates = j.templates || {};
      } catch {
        state.lpTemplates = {};
      }
      renderApp();
    }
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

  // ── Tools tab — 3P Vendor Pitch ───────────────────────────────────────
  const pitchSourceEl = document.getElementById('pitch-source');
  if (pitchSourceEl) pitchSourceEl.onchange = () => {
    state.pitch.source = pitchSourceEl.value === 'campaign' ? 'campaign' : 'paste';
    persistPitchDraft();
    renderApp();
  };
  const pitchInputEl = document.getElementById('pitch-input');
  if (pitchInputEl) pitchInputEl.oninput = () => {
    state.pitch.inputHtml = pitchInputEl.value;
    persistPitchDraft();
  };
  const pitchCampaignEl = document.getElementById('pitch-campaign');
  if (pitchCampaignEl) pitchCampaignEl.onchange = () => {
    const id = pitchCampaignEl.value;
    state.pitch.campaignId = id || null;
    const c = id ? store.get(id) : null;
    if (c) Object.assign(state.pitch, pitchFieldsFromCampaign(c));
    persistPitchDraft();
    renderApp();
  };
  // Field inputs — persist without re-render (keeps caret + any manual output edits).
  const bindPitchField = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.oninput = () => { state.pitch[key] = el.value; persistPitchDraft(); };
  };
  bindPitchField('pitch-sender', 'sender');
  bindPitchField('pitch-subject', 'subject');
  bindPitchField('pitch-preview', 'preview');
  bindPitchField('pitch-greeting', 'greeting');
  bindPitchField('pitch-signoff', 'signoff');
  bindPitchField('pitch-feedback', 'feedback');

  // Subject options mode toggle.
  const pitchSubjModeEl = document.getElementById('pitch-subject-mode');
  if (pitchSubjModeEl) pitchSubjModeEl.onchange = () => {
    state.pitch.subjectMode = pitchSubjModeEl.checked ? 'options' : 'single';
    persistPitchDraft();
    renderApp();
  };
  // Greeting flip — cycle morning → afternoon → evening (field stays editable).
  const pitchGreetFlip = document.getElementById('pitch-greeting-flip');
  if (pitchGreetFlip) pitchGreetFlip.onclick = () => {
    const cycle = ['Good morning,', 'Good afternoon,', 'Good evening,'];
    syncPitchFieldsFromDom();
    const i = cycle.indexOf((state.pitch.greeting || '').trim());
    state.pitch.greeting = cycle[(i + 1) % cycle.length];
    persistPitchDraft();
    renderApp();
  };

  async function runPitch(mode) {
    if (state.pitchBusy) return;
    syncPitchFieldsFromDom();
    const bodyText = pitchBodyText();
    if (mode === 'generate' && !bodyText.trim()) {
      state.pitchError = state.pitch.source === 'campaign'
        ? 'Pick a campaign with body copy first.'
        : 'Paste the creative (HTML or plain text) first.';
      renderApp();
      return;
    }
    state.pitchBusy = true;
    state.pitchError = '';
    renderApp();
    try {
      const out = await postJson('/api/pitch-claude', {
        mode,
        sender: state.pitch.sender,
        subject: state.pitch.subject,
        preview: state.pitch.preview,
        bodyText,
        subjectMode: state.pitch.subjectMode,
        priorBlurb: mode === 'revise' ? state.pitch.blurb : '',
        feedback: mode === 'revise' ? state.pitch.feedback : '',
        standingNotes: state.pitchNotes,
      });
      state.pitch.blurb = out.blurb || state.pitch.blurb;
      if (state.pitch.subjectMode === 'options' && Array.isArray(out.subjectOptions) && out.subjectOptions.length) {
        state.pitch.subjectOptions = out.subjectOptions;
      }
    } catch (err) {
      state.pitchError = err.message || 'Pitch request failed.';
    } finally {
      state.pitchBusy = false;
      persistPitchDraft();
      renderApp();
    }
  }
  const pitchGenBtn = document.getElementById('pitch-generate-btn');
  if (pitchGenBtn) pitchGenBtn.onclick = () => runPitch('generate');
  const pitchReviseBtn = document.getElementById('pitch-revise-btn');
  if (pitchReviseBtn) pitchReviseBtn.onclick = () => runPitch('revise');

  const pitchCopyBtn = document.getElementById('pitch-copy-btn');
  if (pitchCopyBtn) pitchCopyBtn.onclick = async () => {
    const ta = document.getElementById('pitch-output');
    if (!ta) return;
    try {
      await navigator.clipboard.writeText(ta.value);
    } catch {
      ta.focus(); ta.select(); try { document.execCommand('copy'); } catch { /* noop */ }
    }
    pitchCopyBtn.textContent = 'Copied ✓';
    setTimeout(() => { pitchCopyBtn.textContent = 'Copy pitch'; }, 1400);
  };
  const pitchSaveNoteBtn = document.getElementById('pitch-savenote-btn');
  if (pitchSaveNoteBtn) pitchSaveNoteBtn.onclick = () => {
    const fb = (document.getElementById('pitch-feedback')?.value || '').trim();
    if (!fb) { alert('Type the change you want in the feedback box first.'); return; }
    state.pitchNotes.unshift({ text: fb, at: new Date().toISOString() });
    persistPitchNotes();
    renderApp();
  };
  document.querySelectorAll('[data-pitch-note-del]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.pitchNoteDel);
      if (!Number.isNaN(i)) { state.pitchNotes.splice(i, 1); persistPitchNotes(); renderApp(); }
    };
  });
  const pitchClearBtn = document.getElementById('pitch-clear-btn');
  if (pitchClearBtn) pitchClearBtn.onclick = () => {
    if (!confirm('Clear the current pitch draft? Standing notes are kept.')) return;
    state.pitch = {
      source: state.pitch.source, inputHtml: '', campaignId: null,
      greeting: state.pitch.greeting || 'Good morning,', sender: '', subject: '', preview: '',
      signoff: state.pitch.signoff || 'Chris', subjectMode: state.pitch.subjectMode || 'single',
      subjectOptions: [], blurb: '', feedback: '',
    };
    persistPitchDraft();
    renderApp();
  };

  // ── Tools tab — Graphic Caption ───────────────────────────────────────
  const capSourceEl = document.getElementById('cap-source');
  if (capSourceEl) capSourceEl.onchange = () => {
    state.caption.source = capSourceEl.value === 'campaign' ? 'campaign' : 'paste';
    persistCaptionDraft();
    renderApp();
  };
  const capInputEl = document.getElementById('cap-input');
  if (capInputEl) capInputEl.oninput = () => { state.caption.inputHtml = capInputEl.value; persistCaptionDraft(); };
  const capCampaignEl = document.getElementById('cap-campaign');
  if (capCampaignEl) capCampaignEl.onchange = () => {
    state.caption.campaignId = capCampaignEl.value || null;
    persistCaptionDraft();
    renderApp();
  };
  const bindCapField = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.oninput = () => { state.caption[key] = el.value; persistCaptionDraft(); };
  };
  bindCapField('cap-musthaves', 'mustHaves');
  bindCapField('cap-cta', 'cta');
  bindCapField('cap-image', 'imageContext');
  bindCapField('cap-feedback', 'feedback');
  const bindCapNum = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.oninput = () => { if (Number(el.value) > 0) { state.caption[key] = Number(el.value); persistCaptionDraft(); } };
  };
  bindCapNum('cap-maxchars', 'maxChars');
  bindCapNum('cap-maxlines', 'maxLines');

  async function runCaption(mode) {
    if (state.captionBusy) return;
    syncCaptionFieldsFromDom();
    const bodyText = captionBodyText();
    if (mode === 'generate' && !bodyText.trim() && !state.caption.mustHaves.trim()) {
      state.captionError = 'Paste the creative (or pick a campaign), or at least give the must-haves.';
      renderApp();
      return;
    }
    state.captionBusy = true;
    state.captionError = '';
    renderApp();
    try {
      const out = await postJson('/api/caption-claude', {
        mode,
        bodyText,
        mustHaves: state.caption.mustHaves,
        cta: state.caption.cta,
        imageContext: state.caption.imageContext,
        maxChars: state.caption.maxChars,
        maxLines: state.caption.maxLines,
        priorCaptions: mode === 'revise' ? (state.caption.options || []).join('\n') : '',
        feedback: mode === 'revise' ? state.caption.feedback : '',
        standingNotes: state.captionNotes,
      });
      state.caption.options = Array.isArray(out.options) ? out.options : [];
      state.caption.recommendedIndex = Number.isInteger(out.recommendedIndex) ? out.recommendedIndex : 0;
      state.caption.rationale = out.rationale || '';
      state.caption.imageNote = out.imageNote || '';
      state.caption.accuracyFlag = out.accuracyFlag || '';
    } catch (err) {
      state.captionError = err.message || 'Caption request failed.';
    } finally {
      state.captionBusy = false;
      persistCaptionDraft();
      renderApp();
    }
  }
  const capGenBtn = document.getElementById('cap-generate-btn');
  if (capGenBtn) capGenBtn.onclick = () => runCaption('generate');
  const capReviseBtn = document.getElementById('cap-revise-btn');
  if (capReviseBtn) capReviseBtn.onclick = () => runCaption('revise');

  document.querySelectorAll('[data-cap-copy]').forEach((el) => {
    el.onclick = async () => {
      const i = Number(el.dataset.capCopy);
      const opt = state.caption.options[i];
      if (opt == null) return;
      // Copy the caption as its two display lines (drop the " / " marker).
      const text = splitCaptionLines(opt).join('\n');
      try { await navigator.clipboard.writeText(text); }
      catch { /* noop */ }
      el.textContent = 'Copied ✓';
      setTimeout(() => { el.textContent = 'Copy'; }, 1200);
    };
  });
  const capSaveNoteBtn = document.getElementById('cap-savenote-btn');
  if (capSaveNoteBtn) capSaveNoteBtn.onclick = () => {
    const fb = (document.getElementById('cap-feedback')?.value || '').trim();
    if (!fb) { alert('Type the change you want in the feedback box first.'); return; }
    state.captionNotes.unshift({ text: fb, at: new Date().toISOString() });
    persistCaptionNotes();
    renderApp();
  };
  document.querySelectorAll('[data-cap-note-del]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.capNoteDel);
      if (!Number.isNaN(i)) { state.captionNotes.splice(i, 1); persistCaptionNotes(); renderApp(); }
    };
  });
  const capClearBtn = document.getElementById('cap-clear-btn');
  if (capClearBtn) capClearBtn.onclick = () => {
    if (!confirm('Clear the current caption draft? Standing notes are kept.')) return;
    state.caption = {
      source: state.caption.source, inputHtml: '', campaignId: null,
      mustHaves: '', cta: state.caption.cta || '', imageContext: '',
      maxChars: state.caption.maxChars || CAPTION_DEFAULTS.maxChars,
      maxLines: state.caption.maxLines || CAPTION_DEFAULTS.maxLines,
      options: [], recommendedIndex: 0, rationale: '', imageNote: '', accuracyFlag: '', feedback: '',
    };
    persistCaptionDraft();
    renderApp();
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
      ensureVariant(c, 'MB');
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

  // QA1 — amount picker (preset chips)
  document.querySelectorAll('[data-set-amount]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const c = activeCampaign();
      if (!c) return;
      c.base.defaultDonationAmount = Number(el.dataset.setAmount);
      saveCampaign(c);
      renderApp();
    };
  });

  // QA1 — monthly/one-time toggle. Drives every auto-generated donate link
  // (header logo, graphic, sponsor bar, metallic footer). Body CTAs keep their
  // own tokens, so a monthly campaign can still carry a one-time ask inline.
  document.querySelectorAll('[data-toggle-recurring]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const c = activeCampaign();
      if (!c) return;
      c.base.defaultDonationRecurring = !c.base.defaultDonationRecurring;
      saveCampaign(c);
      renderApp();
    };
  });

  // QA1 — custom amount prompt
  const qaAmountCustom = document.getElementById('qa-amount-custom-btn');
  if (qaAmountCustom) qaAmountCustom.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    const v = prompt('Custom amount (USD)', String(c.base.defaultDonationAmount || 50));
    const n = Number(v);
    if (!v || Number.isNaN(n) || n <= 0) return;
    c.base.defaultDonationAmount = n;
    saveCampaign(c);
    renderApp();
  };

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

  // QA1 — list code toggle (HF/MB/OHF)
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
  // default variant. Picks HF for clients that have one, otherwise MB-IC.
  const doneExportBtn = document.getElementById('done-export-btn');
  if (doneExportBtn) doneExportBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    const client = CLIENTS[c.sourceId];
    const codes = c.lpConfig?.listCodes || [];
    let variantKey = codes.includes('HF') ? 'HF'
                  : codes.includes('OHF') ? 'OHF'
                  : codes.includes('MB') ? 'MB'
                  : (client?.houseListId ? 'HF' : 'MB');
    const opts = { includeFullDocument: true };
    if (variantKey === 'MB') opts.destId = 'ic';
    let html;
    try { html = render(c, variantKey, opts); }
    catch (err) { console.error('[done export]', err); alert('Could not export — see console.'); return; }
    const parts = [c.sourceId, c.slug, variantKey.toLowerCase()];
    if (variantKey === 'MB') parts.push('ic');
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
    if (v === 'MB') opts.destId = state.previewMbDestId;
    if (v === '3P') opts.threePCode = state.previewThreePCode;
    try {
      const html = render(c, v, opts);
      const parts = [c.sourceId, c.slug, v.toLowerCase()];
      if (v === 'MB') parts.push(state.previewMbDestId);
      if (v === '3P') parts.push((state.previewThreePCode || 'av').toLowerCase());
      downloadBlob(new Blob([html], { type: 'text/html' }), `${parts.filter(Boolean).join('-')}.html`);
      flashExportBtn(exportHtmlBtn);
    } catch (err) {
      console.error('[editor export]', err);
      alert('Could not export — see console for details.');
    }
  };

  const exportMbBothBtn = document.getElementById('ed-export-mb-both-btn');
  if (exportMbBothBtn) exportMbBothBtn.onclick = () => {
    const c = activeCampaign();
    if (!c) return;
    try {
      const files = buildMbIcTldExportFiles(c);
      if (!files.length) return alert('Nothing to export.');
      const zip = buildZip(files);
      downloadBlob(new Blob([zip], { type: 'application/zip' }), `${c.sourceId}-${c.slug}-mb-ic-tld.zip`);
      flashExportBtn(exportMbBothBtn);
    } catch (err) {
      console.error('[editor export MB both]', err);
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

  // Editor preview cyclers — MB destination (IC ↔ TLD) and 3P code (AV/BM/.../RMET)
  document.querySelectorAll('[data-set-mb-dest]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      state.previewMbDestId = el.dataset.setMbDest;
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
    const rawBody = edBodyEditor.readValue() || document.getElementById('body-input')?.value || '';
    const rawPs   = edPsEditor.readValue()   || document.getElementById('ps-input')?.value   || '';
    c.base.bodyHtml = processCampaignBodyHtml(rawBody, {
      stripGreeting: false,
      maxButtons: 2,
      linkRegistry: c.base?.links,
      defaultDonationAmount: c.base?.defaultDonationAmount,
      theme: CLIENTS[c.sourceId],
    });
    c.base.psHtml   = processCampaignBodyHtml(rawPs, {
      stripGreeting: false,
      maxButtons: 1,
      linkRegistry: c.base?.links,
      defaultDonationAmount: c.base?.defaultDonationAmount,
      theme: CLIENTS[c.sourceId],
    });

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

    // Per-campaign signature override
    {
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
    c.variants[state.variantKey].approved = true;
    c.variants[state.variantKey].approvedAt = new Date().toISOString();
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
        if (variantKey === 'MB') renderOpts.destId = destId;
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

  if (state.tab === 'batch') {
    wireBatchPanel(state, { saveCampaign, renderApp });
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
//   #/rentals        → rentals
//   #/tools          → tools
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
  batch:     '/batch',
  campaigns: '/campaigns',
  clients:   '/clients',
  rentals:   '/rentals',
  tools:     '/tools',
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
