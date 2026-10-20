// src/ui/batch-panel.js
//
// Two distinct flows:
//   1. Import — Process word-docs → always creates NEW campaigns (never overwrites)
//   2. Bulk edit — checkboxes scope apply / export on selected rows only

import { CLIENTS } from '../hub/clients.js';
import { buildZip } from '../tools/zip.js';
import { store } from '../lib/store.js';
import { fileToBase64, postJson, postJsonResilient } from './api-client.js';
import { generateUniqueCampaignId } from '../campaign/schema.js';
import {
  DEFAULT_IMPORT_CONCURRENCY,
  buildCampaignFromExtraction,
  inferSourceIdFromPath,
  mapWithConcurrency,
  slugFromFilename,
} from '../campaign/batch-import.js';
import {
  buildBatchExportFiles,
  buildBatchDebugExportFiles,
  buildBatchAiMetadataExportFiles,
  exportManifestSummary,
} from '../campaign/export-variants.js';
import {
  applyBatchDraft,
  buildBatchDraft,
  batchRowStatus,
  mergeGraphicPasteIntoDrafts,
  subjectTextForDraft,
  syncDraftLayoutFromInference,
} from '../campaign/batch-apply.js';
import { persistBatchState, scheduleBatchPersist } from './batch-persist.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escAttr(s = '') { return esc(s); }

function clientOptions(selectedId) {
  return Object.values(CLIENTS)
    .map((c) => `<option value="${escAttr(c.id)}" ${c.id === selectedId ? 'selected' : ''}>${esc(c.shortName)}</option>`)
    .join('');
}

// One Claude extraction per doc. Heavy docs run well past a minute, so the
// per-file ceiling is generous — it exists to unstick a dead socket, not to
// police slow-but-healthy calls.
const EXTRACT_TIMEOUT_MS = 4 * 60 * 1000;

/** Upload-import state. Deliberately NOT persisted — File handles die on reload. */
export function ensureBatchUpload(state) {
  if (!state.batchUpload) {
    state.batchUpload = {
      rows: [],            // { name, relPath, slug, sourceId, status, error, campaignId }
      running: false,
      defaultSourceId: 'mira',
      controller: null,    // AbortController for the in-flight run
    };
  }
  return state.batchUpload;
}

const UPLOAD_STATUS_LABEL = {
  queued: 'queued',
  extracting: 'extracting…',
  done: 'imported',
  failed: 'failed',
  cancelled: 'cancelled',
};

function uploadRowsHtml(up) {
  if (!up.rows.length) return '';
  const done = up.rows.filter((r) => r.status === 'done').length;
  const failed = up.rows.filter((r) => r.status === 'failed').length;
  const active = up.rows.filter((r) => r.status === 'extracting').length;

  const rows = up.rows.map((r) => `
    <div class="batch-up-row ${esc(r.status)}">
      <span class="batch-up-name" title="${escAttr(r.relPath || r.name)}">${esc(r.name)}</span>
      <span class="batch-up-client">${esc(CLIENTS[r.sourceId]?.shortName || r.sourceId)}</span>
      <span class="batch-up-state">${esc(UPLOAD_STATUS_LABEL[r.status] || r.status)}</span>
      ${r.error ? `<span class="batch-up-err" title="${escAttr(r.error)}">${esc(r.error.slice(0, 90))}</span>` : ''}
    </div>`).join('');

  return `
    <div class="batch-up-progress">
      <div class="batch-up-summary">
        <strong>${done}/${up.rows.length}</strong> imported${active ? ` · ${active} running` : ''}${failed ? ` · <span class="batch-up-failct">${failed} failed</span>` : ''}
      </div>
      <div class="batch-up-list">${rows}</div>
    </div>`;
}

function statusChips(st) {
  const dot = (ok, label) =>
    `<span class="batch-dot ${ok ? 'ok' : 'miss'}" title="${esc(label)}">${ok ? '✓' : '·'} ${esc(label)}</span>`;
  const dotOpt = (ok, label) =>
    `<span class="batch-dot opt" title="${esc(label)} (optional)">${ok ? '✓' : '○'} ${esc(label)}</span>`;
  const lint = (st.lintIssues || []).map((i) =>
    `<span class="batch-dot miss batch-lint" title="${esc(i.message)}">⚠ ${esc(i.message)}</span>`,
  ).join('');
  return `<div class="batch-status">${dot(st.hasBody, 'body')}${dot(st.hasSubject, 'subj')}${dot(st.hasButtons, 'btns')}${dot(st.hasYoutube, 'yt')}${dotOpt(st.hasGraphic, 'gfx')}${st.ready ? '<span class="batch-dot ready">html ready</span>' : ''}${lint}</div>`;
}

function exportSummaryLine(c) {
  const m = exportManifestSummary(c);
  const parts = [];
  if (m.house) parts.push(`${m.house} house`);
  if (m.am) parts.push(`${m.am} AM`);
  if (m.threeP) parts.push(`${m.threeP}×3P`);
  return `<span class="batch-export-summary">${m.total} HTML${parts.length ? ` · ${parts.join(' · ')}` : ''}</span>`;
}

function subjectFieldBlock(c, draft) {
  const subjects = c.base?.subjects || [];
  const pickId = draft.defaultSubjectId || subjects[0]?.id || '';
  const variantCount = subjects.length;

  if (variantCount <= 1) {
    return `
      <label class="batch-field batch-field-wide">
        <span class="batch-lab">Subject line</span>
        <input class="qa-input" data-batch-field="subjectText" data-batch-id="${escAttr(c.id)}"
          value="${escAttr(draft.subjectText)}" placeholder="Inbox subject — add or edit">
      </label>`;
  }

  const subjectOpts = subjects.map((s, i) =>
    `<option value="${escAttr(s.id)}" ${s.id === pickId ? 'selected' : ''}>${esc((s.text || `Option ${i + 1}`).slice(0, 72))}${(s.text || '').length > 72 ? '…' : ''}</option>`,
  ).join('');

  return `
    <label class="batch-field">
      <span class="batch-lab">Subject · ${variantCount} variants</span>
      <select class="qa-input batch-subject-pick" data-batch-field="defaultSubjectId" data-batch-id="${escAttr(c.id)}">${subjectOpts}</select>
    </label>
    <label class="batch-field batch-field-wide">
      <span class="batch-lab">Edit selected subject</span>
      <input class="qa-input" data-batch-field="subjectText" data-batch-id="${escAttr(c.id)}"
        value="${escAttr(subjectTextForDraft(c, draft, pickId))}" placeholder="Edit the picked variant">
    </label>`;
}

export function ensureBatchDraft(state) {
  state.batchDraft = state.batchDraft || {};
  for (const c of store.list()) {
    if (!state.batchDraft[c.id]) {
      state.batchDraft[c.id] = buildBatchDraft(c);
    } else {
      const d = state.batchDraft[c.id];
      if (d.layoutManual == null) d.layoutManual = false;
      syncDraftLayoutFromInference(c, d);
      if (!d.subjectEdits) d.subjectEdits = {};
    }
  }
}

/** Bulk-edit scope — explicit selection only; import does not use this. */
function bulkEditCampaigns(state) {
  if (!state.batchSelectedIds?.size) return [];
  return store.list().filter((c) => state.batchSelectedIds.has(c.id));
}

function mergedCampaign(c, draft) {
  const working = JSON.parse(JSON.stringify(c));
  if (draft) applyBatchDraft(working, draft);
  return working;
}

function bulkEditRow(c, draft, state) {
  const merged = mergedCampaign(c, draft);
  const st = batchRowStatus(merged);
  const isVideo = draft.type === 'video';
  const checked = state.batchSelectedIds?.has(c.id);

  return `
    <div class="batch-row" data-batch-id="${escAttr(c.id)}">
      <div class="batch-row-head">
        <input type="checkbox" class="batch-row-check" data-batch-check="${escAttr(c.id)}" ${checked ? 'checked' : ''}>
        <label class="batch-field batch-field-inline">
          <span class="batch-lab">Client</span>
          <select class="qa-input batch-client" data-batch-field="sourceId" data-batch-id="${escAttr(c.id)}">${clientOptions(draft.sourceId)}</select>
        </label>
        <label class="batch-field batch-field-slug">
          <span class="batch-lab">Slug</span>
          <input class="qa-input mono" data-batch-field="slug" data-batch-id="${escAttr(c.id)}"
            value="${escAttr(draft.slug)}" placeholder="campaign-slug">
        </label>
        <label class="batch-field batch-field-inline">
          <span class="batch-lab">Layout</span>
          <select class="qa-input batch-layout" data-batch-field="type" data-batch-id="${escAttr(c.id)}">
            <option value="video" ${isVideo ? 'selected' : ''}>Video (roadblock)</option>
            <option value="sidebar" ${!isVideo ? 'selected' : ''}>Standard (sidebar)</option>
          </select>
        </label>
        <button type="button" class="btn batch-open" data-batch-open="${escAttr(c.id)}">Open editor</button>
      </div>
      <div class="batch-row-fields">
        ${subjectFieldBlock(c, draft)}
        <label class="batch-field">
          <span class="batch-lab">Greeting fallback</span>
          <input class="qa-input" data-batch-field="greeting" data-batch-id="${escAttr(c.id)}"
            value="${escAttr(draft.greeting)}" placeholder="Patriot" title="First-name fallback only — not “Dear Patriot”">
        </label>
        <label class="batch-field batch-field-wide">
          <span class="batch-lab">YouTube</span>
          <input class="qa-input mono" data-batch-field="youtubeUrl" data-batch-id="${escAttr(c.id)}"
            value="${escAttr(draft.youtubeUrl)}" placeholder="${isVideo ? 'optional — watch CTAs may be enough' : 'optional'}">
        </label>
      </div>
      <details class="batch-gfx-later">
        <summary>Graphics <span class="muted">optional · Step 5</span></summary>
        <div class="batch-row-fields" style="margin-top:8px">
          <label class="batch-field batch-field-wide">
            <span class="batch-lab">Graphic FTP URL</span>
            <input class="qa-input mono" data-batch-field="graphicFtp" data-batch-id="${escAttr(c.id)}"
              value="${escAttr(draft.graphicFtp)}" placeholder="after HTML done">
          </label>
          <label class="batch-field">
            <span class="batch-lab">File name</span>
            <input class="qa-input mono" data-batch-field="graphicFile" data-batch-id="${escAttr(c.id)}"
              value="${escAttr(draft.graphicFile)}" placeholder="hero.png">
          </label>
        </div>
      </details>
      <div class="batch-row-foot">
        ${statusChips(st)}
        ${exportSummaryLine(merged)}
      </div>
    </div>`;
}

function bulkExportTotals(campaigns, draftsById) {
  const merged = campaigns.map((c) => mergedCampaign(c, draftsById[c.id]));
  const files = buildBatchExportFiles(merged);
  const per = campaigns.length ? Math.round(files.length / campaigns.length) : 0;
  return { files: files.length, per, campaigns: campaigns.length };
}

export function batchView(state) {
  ensureBatchDraft(state);
  ensureBatchUpload(state);
  const selected = bulkEditCampaigns(state);
  const selCount = state.batchSelectedIds?.size || 0;
  const readyCount = selected.filter((c) => {
    const d = state.batchDraft[c.id] || buildBatchDraft(c);
    return batchRowStatus(mergedCampaign(c, d)).ready;
  }).length;

  const totals = selCount ? bulkExportTotals(selected, state.batchDraft) : null;

  const up = state.batchUpload;
  const busy = up.running || state.batchProcessing;
  // Anything that didn't land — failed OR cancelled — is resumable, and the
  // retry handler treats them the same, so the button has to offer both.
  const unfinished = up.rows.filter((r) => r.status === 'failed' || r.status === 'cancelled');

  const uploadBlock = `
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center">
      <input type="file" id="batch-docx-input" accept=".docx" multiple ${busy ? 'disabled' : ''}>
      <button type="button" class="btn" id="batch-folder-btn" ${busy ? 'disabled' : ''}>Choose folder</button>
      <input type="file" id="batch-folder-input" webkitdirectory style="display:none" accept=".docx">
      <label class="batch-field batch-field-inline">
        <span class="batch-lab">Client if folder is unclear</span>
        <select class="qa-input" id="batch-upload-client" ${busy ? 'disabled' : ''}>${clientOptions(up.defaultSourceId)}</select>
      </label>
    </div>
    <p class="qa-help" style="margin-top:6px">
      Pick the whole weekly drop at once — every <code>.docx</code> becomes its own new campaign.
      ${DEFAULT_IMPORT_CONCURRENCY} extract in parallel, each on its own request, so a slow doc can't time out the rest.
      Folder names containing <code>LG</code>, <code>OMG</code>, or <code>LG-OMG</code> set the client automatically.
    </p>
    ${up.running ? `<button class="btn warn" type="button" id="batch-upload-cancel">Cancel import</button>` : ''}
    ${!up.running && unfinished.length ? `<button class="btn" type="button" id="batch-upload-retry">Retry ${unfinished.length} unfinished</button>` : ''}
    ${!up.running && up.rows.length ? `<button class="btn" type="button" id="batch-upload-clear">Clear list</button>` : ''}
    ${uploadRowsHtml(up)}`;

  const extractBlock = state.batchProcessing
    ? `<button class="btn" disabled>${esc(state.batchProcessingStage || 'Importing…')}</button>`
    : `<button class="btn" type="button" id="batch-import-btn" ${busy ? 'disabled' : ''}>Import from server word-docs/ folder</button>`;

  const bulkDisabled = selCount === 0 ? 'disabled' : '';

  const rows = selCount === 0
    ? '<p class="qa-help">Nothing selected for bulk edit. Import word-docs above (creates new campaigns), or pick rows on the <strong>Campaigns</strong> tab → Bulk edit selected.</p>'
    : selected.map((c) => bulkEditRow(c, state.batchDraft[c.id] || buildBatchDraft(c), state)).join('');

  const exportSummary = totals
    ? `<p class="batch-bulk-summary">${totals.files} HTML files across ${totals.campaigns} campaign(s) (~${totals.per} each: HF + AM IC/TLD + 11×3P${selected.some((c) => {
      const m = mergedCampaign(c, state.batchDraft[c.id]);
      return exportManifestSummary(m).house > 1;
    }) ? ' + OHF where applicable' : ''})</p>`
    : '';

  return `
    <div class="batch-column">
      <section class="panel qa-panel batch-import-panel">
        <div class="qa-panel-head">
          <h2>Import</h2>
          <span class="qa-step-chip">.docx → new campaigns</span>
        </div>
        <p class="qa-help">Always creates <strong>new</strong> campaigns — never overwrites an old import, even same slug same day.</p>
        ${uploadBlock}
        <details class="batch-server-import" style="margin-top:12px">
          <summary class="muted" style="cursor:pointer;font-weight:600">Or import from the server's word-docs/ folder</summary>
          <p class="qa-help" style="margin-top:8px">Reads every <code>.docx</code> already sitting in <code>word-docs/{LG, OMG House, OMG Prospect}</code> on the machine running SIGNAL. Same result as uploading — just no file picker.</p>
          ${extractBlock}
        </details>
      </section>

      <section class="panel qa-panel">
        <div class="qa-panel-head">
          <h2>Bulk edit</h2>
          <span class="qa-step-chip">${selCount} selected · ${readyCount} html ready</span>
        </div>
        <p class="qa-help">Edit client, slug, subject, and greeting inline. Donate buttons stamp automatically on import. Click <strong>Apply changes</strong>, then export HTML or an <strong>AI bundle</strong> (subjects, preview text, plain body/P.S. — no HTML).</p>
        ${exportSummary}

        <div class="batch-actions-top">
          <button class="btn primary" type="button" id="batch-apply-btn" ${bulkDisabled}>Apply changes</button>
          <button class="btn" type="button" id="batch-export-btn" ${bulkDisabled}>Export HTML zip</button>
          <button class="btn" type="button" id="batch-ai-bundle-btn" ${bulkDisabled}
            title="Zip: ai-brief.md + campaign.json per selected row (subjects, preview, plain text — no HTML)">Export AI bundle</button>
          <button class="btn batch-debug-btn" type="button" id="batch-debug-export-btn" ${bulkDisabled}
            title="Temporary — HF + OHF + AM IC/TLD + 1×3P + debug.json per selected campaign">Debug sample zip</button>
          ${selCount ? `<button class="btn" type="button" id="batch-clear-sel-btn">Clear selection</button>` : ''}
        </div>

        <section class="batch-table-panel">
          <div class="ed-section-h">
            <h3>Selected campaigns</h3>
            ${selCount ? `<label class="batch-select-all"><input type="checkbox" id="batch-check-all" checked> All ${selCount} selected</label>` : ''}
          </div>
          ${rows}
        </section>

        <details class="batch-gfx-panel" style="margin-top:12px">
          <summary class="muted" style="cursor:pointer;font-weight:600">Later: paste graphic URLs (optional)</summary>
          <textarea id="batch-gfx-paste" class="qa-textarea mono" style="min-height:72px;font-size:12px;margin-top:8px"
            placeholder="One URL per line — fills selected rows only">${esc(state.batchGfxPaste || '')}</textarea>
          <button class="btn" type="button" id="batch-gfx-fill-btn" style="margin-top:8px" ${bulkDisabled}>Fill into selected</button>
        </details>
      </section>
    </div>`;
}

export function wireBatchPanel(state, { saveCampaign, renderApp }) {
  const up = ensureBatchUpload(state);

  // ── Multi-file upload import ────────────────────────────────────────────
  // Each doc gets its own request to /api/extract-claude, N in flight at a
  // time. One request per doc (rather than one request for the whole drop) is
  // what keeps a long extraction from taking the batch down with it: a failure
  // is scoped to its row and retryable on its own.
  async function runUploadImport(rows) {
    if (!rows.length) return;
    up.running = true;
    up.controller = new AbortController();
    const { signal } = up.controller;
    for (const r of rows) { r.status = 'queued'; r.error = ''; }
    renderApp();

    const takenIds = new Set(store.list().map((c) => c.id));
    const importedIds = new Set(state.batchSelectedIds || []);

    await mapWithConcurrency(rows, DEFAULT_IMPORT_CONCURRENCY, async (row) => {
      if (signal.aborted) { row.status = 'cancelled'; return; }
      row.status = 'extracting';
      renderApp();
      try {
        const b64 = await fileToBase64(row.file);
        const extraction = await postJsonResilient(
          '/api/extract-claude',
          { fileData: b64, target: 'all' },
          { timeoutMs: EXTRACT_TIMEOUT_MS, retries: 1, signal },
        );
        const { campaign } = buildCampaignFromExtraction({
          slug: row.slug,
          sourceId: row.sourceId,
          extraction,
          takenIds,
          sourceDocName: row.name,
          importSource: 'batch-upload',
        });
        saveCampaign(campaign);
        state.batchDraft[campaign.id] = buildBatchDraft(campaign);
        importedIds.add(campaign.id);
        row.campaignId = campaign.id;
        row.status = 'done';
      } catch (err) {
        row.status = signal.aborted ? 'cancelled' : 'failed';
        row.error = err?.message || 'Extraction failed';
        console.warn('[batch upload]', row.name, err);
      }
      // Persist as we go — a mid-run refresh keeps everything already imported.
      if (importedIds.size) state.batchSelectedIds = new Set(importedIds);
      persistBatchState(state);
      renderApp();
    });

    up.running = false;
    up.controller = null;
    if (importedIds.size) state.batchSelectedIds = new Set(importedIds);
    persistBatchState(state);
    renderApp();

    const done = rows.filter((r) => r.status === 'done').length;
    const failed = rows.filter((r) => r.status === 'failed').length;
    const cancelled = rows.filter((r) => r.status === 'cancelled').length;
    alert(
      `Imported ${done} campaign(s).` +
      (failed ? ` ${failed} failed — hit “Retry failed” or re-upload just those.` : '') +
      (cancelled ? ` ${cancelled} cancelled.` : ''),
    );
  }

  function ingestDocxFiles(files) {
    const list = Array.from(files || []).filter((f) => /\.docx$/i.test(f.name));
    if (!list.length) { alert('No .docx files in that selection.'); return; }
    const fallback = document.getElementById('batch-upload-client')?.value || up.defaultSourceId;
    up.defaultSourceId = fallback;
    const rows = list.map((f) => {
      const relPath = f.webkitRelativePath || f.name;
      return {
        file: f,
        name: f.name,
        relPath,
        slug: slugFromFilename(f.name),
        sourceId: inferSourceIdFromPath(relPath, fallback),
        status: 'queued',
        error: '',
        campaignId: null,
      };
    });
    up.rows = rows;
    runUploadImport(rows);
  }

  const docxInput = document.getElementById('batch-docx-input');
  if (docxInput) docxInput.onchange = () => {
    // FileList is live — snapshot before clearing the input, or the selection
    // vanishes before the async import reads it.
    const files = Array.from(docxInput.files || []);
    docxInput.value = '';
    ingestDocxFiles(files);
  };

  const folderBtn = document.getElementById('batch-folder-btn');
  const folderInput = document.getElementById('batch-folder-input');
  if (folderBtn && folderInput) {
    folderBtn.onclick = () => folderInput.click();
    folderInput.onchange = () => {
      const files = Array.from(folderInput.files || []);
      folderInput.value = '';
      ingestDocxFiles(files);
    };
  }

  const uploadClient = document.getElementById('batch-upload-client');
  if (uploadClient) uploadClient.onchange = () => { up.defaultSourceId = uploadClient.value; };

  const cancelBtn = document.getElementById('batch-upload-cancel');
  if (cancelBtn) cancelBtn.onclick = () => {
    up.controller?.abort(new DOMException('Import cancelled', 'AbortError'));
    for (const r of up.rows) if (r.status === 'queued') r.status = 'cancelled';
    renderApp();
  };

  const retryBtn = document.getElementById('batch-upload-retry');
  if (retryBtn) retryBtn.onclick = () => {
    const failed = up.rows.filter((r) => r.status === 'failed' || r.status === 'cancelled');
    if (failed.length) runUploadImport(failed);
  };

  const clearUploadBtn = document.getElementById('batch-upload-clear');
  if (clearUploadBtn) clearUploadBtn.onclick = () => { up.rows = []; renderApp(); };

  const importBtn = document.getElementById('batch-import-btn');
  if (importBtn) {
    importBtn.onclick = async () => {
      if (state.batchProcessing) return;
      if (!confirm('Import all .docx files from word-docs/? Creates NEW campaigns (does not overwrite existing).')) return;
      state.batchProcessing = true;
      state.batchProcessingStage = 'Importing…';
      renderApp();
      try {
        const payload = await postJson('/api/batch-word-docs', {});
        const takenIds = new Set(store.list().map((c) => c.id));
        const newIds = new Set();
        for (const c of payload.campaigns || []) {
          c.id = generateUniqueCampaignId(c.slug, takenIds);
          takenIds.add(c.id);
          saveCampaign(c);
          state.batchDraft[c.id] = buildBatchDraft(c);
          newIds.add(c.id);
        }
        state.batchSelectedIds = newIds;
        persistBatchState(state);
        state.batchProcessing = false;
        state.batchProcessingStage = '';
        if (payload.errors?.length) console.warn('[batch import]', payload.errors);
        const fail = payload.errors?.length ? ` (${payload.errors.length} failed)` : '';
        alert(`Imported ${newIds.size} new campaign(s)${fail}. Selected for bulk edit below.`);
        renderApp();
      } catch (err) {
        state.batchProcessing = false;
        state.batchProcessingStage = '';
        renderApp();
        alert(err.message || 'Import failed');
      }
    };
  }

  document.querySelectorAll('[data-batch-field]').forEach((el) => {
    const handler = () => {
      const id = el.dataset.batchId;
      const field = el.dataset.batchField;
      if (!id || !field) return;
      state.batchDraft = state.batchDraft || {};
      state.batchDraft[id] = state.batchDraft[id] || {};
      const draft = state.batchDraft[id];
      draft[field] = el.value;

      if (field === 'subjectText') {
        draft.subjectEdits = draft.subjectEdits || {};
        const pickId = draft.defaultSubjectId;
        if (pickId) draft.subjectEdits[pickId] = el.value;
      }
      scheduleBatchPersist(state);
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', () => {
      const id = el.dataset.batchId;
      const field = el.dataset.batchField;
      handler();
      if (field === 'type') {
        state.batchDraft[id].layoutManual = true;
        persistBatchState(state);
        renderApp();
      } else if (field === 'sourceId') {
        persistBatchState(state);
        renderApp();
      } else if (field === 'defaultSubjectId') {
        const c = store.get(id);
        const draft = state.batchDraft[id];
        draft.subjectText = subjectTextForDraft(c, draft, el.value);
        scheduleBatchPersist(state);
        renderApp();
      } else if (field === 'youtubeUrl') {
        const c = store.get(id);
        const draft = state.batchDraft[id];
        if (!draft.layoutManual) {
          syncDraftLayoutFromInference(c, draft);
          scheduleBatchPersist(state);
          renderApp();
        }
      } else {
        scheduleBatchPersist(state);
      }
    });
  });

  document.querySelectorAll('[data-batch-check]').forEach((el) => {
    el.onchange = () => {
      state.batchSelectedIds = state.batchSelectedIds || new Set();
      if (el.checked) state.batchSelectedIds.add(el.dataset.batchCheck);
      else state.batchSelectedIds.delete(el.dataset.batchCheck);
      if (state.batchSelectedIds.size === 0) state.batchSelectedIds = null;
      persistBatchState(state);
      renderApp();
    };
  });

  const checkAll = document.getElementById('batch-check-all');
  if (checkAll) checkAll.onchange = () => {
    if (!checkAll.checked) {
      state.batchSelectedIds = null;
      persistBatchState(state);
      renderApp();
    }
  };

  const clearSel = document.getElementById('batch-clear-sel-btn');
  if (clearSel) clearSel.onclick = () => {
    state.batchSelectedIds = null;
    persistBatchState(state);
    renderApp();
  };

  document.querySelectorAll('[data-batch-open]').forEach((el) => {
    el.onclick = () => {
      state.activeCampaignId = el.dataset.batchOpen;
      store.meta.set('activeCampaignId', state.activeCampaignId);
      state.returnTab = 'batch';
      state.tab = 'editor';
      renderApp();
    };
  });

  const gfxTa = document.getElementById('batch-gfx-paste');
  if (gfxTa) gfxTa.oninput = () => {
    state.batchGfxPaste = gfxTa.value;
    scheduleBatchPersist(state);
  };

  const gfxFill = document.getElementById('batch-gfx-fill-btn');
  if (gfxFill) gfxFill.onclick = () => {
    const list = bulkEditCampaigns(state);
    if (!list.length) return alert('Select campaigns first.');
    const text = document.getElementById('batch-gfx-paste')?.value || '';
    state.batchDraft = mergeGraphicPasteIntoDrafts(state.batchDraft || {}, list, text);
    persistBatchState(state);
    renderApp();
  };

  const applyBtn = document.getElementById('batch-apply-btn');
  if (applyBtn) applyBtn.onclick = () => {
    const list = bulkEditCampaigns(state);
    if (!list.length) return alert('Select campaigns first.');
    ensureBatchDraft(state);
    let n = 0;
    for (const c of list) {
      const draft = state.batchDraft[c.id];
      if (!draft) continue;
      const layoutManual = !!draft.layoutManual;
      applyBatchDraft(c, draft);
      saveCampaign(c);
      state.batchDraft[c.id] = buildBatchDraft(c, { layoutManual });
      n += 1;
    }
    persistBatchState(state);
    alert(`Applied edits to ${n} campaign(s).`);
    renderApp();
  };

  const aiBundleBtn = document.getElementById('batch-ai-bundle-btn');
  if (aiBundleBtn) aiBundleBtn.onclick = () => {
    const list = bulkEditCampaigns(state);
    if (!list.length) return alert('Select campaigns first.');
    ensureBatchDraft(state);
    const campaigns = list.map((c) => mergedCampaign(c, state.batchDraft[c.id]));
    const files = buildBatchAiMetadataExportFiles(campaigns);
    if (!files.length) return alert('Nothing to export.');
    const blob = buildZip(files);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `signal-ai-bundle-${new Date().toISOString().slice(0, 10)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    const per = campaigns.length * 2 + (campaigns.length > 1 ? 1 : 0);
    alert(`Exported ${files.length} file(s) (${per} items) from ${campaigns.length} campaign(s) — metadata only, no HTML.`);
  };

  const exportBtn = document.getElementById('batch-export-btn');
  if (exportBtn) exportBtn.onclick = () => {
    const list = bulkEditCampaigns(state);
    if (!list.length) return alert('Select campaigns first.');
    ensureBatchDraft(state);
    const campaigns = list.map((c) => mergedCampaign(c, state.batchDraft[c.id]));
    const files = buildBatchExportFiles(campaigns);
    if (!files.length) return alert('Nothing to export.');
    const blob = buildZip(files);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `signal-batch-${new Date().toISOString().slice(0, 10)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    const detail = campaigns.length === 1 ? exportManifestSummary(campaigns[0]) : null;
    alert(`Exported ${files.length} HTML file(s) from ${campaigns.length} campaign(s)${detail ? ` (${detail.total} per campaign)` : ''}.`);
  };

  const debugExportBtn = document.getElementById('batch-debug-export-btn');
  if (debugExportBtn) debugExportBtn.onclick = () => {
    const list = bulkEditCampaigns(state);
    if (!list.length) return alert('Select campaigns first.');
    ensureBatchDraft(state);
    const campaigns = list.map((c) => mergedCampaign(c, state.batchDraft[c.id]));
    const files = buildBatchDebugExportFiles(campaigns);
    if (!files.length) return alert('Nothing to export.');
    const blob = buildZip(files);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `signal-debug-${new Date().toISOString().slice(0, 10)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    alert(`Debug zip: ${files.length} file(s) from ${campaigns.length} campaign(s) (1× each variant + debug.json).`);
  };
}
