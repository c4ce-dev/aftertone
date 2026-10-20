// Sponsored tab — partner creatives only (uploads / example HTML). Isolated
// from AM campaigns in store.list(). Simulate ESP Upload locally. Never talks
// to an ESP.

import { store } from '../lib/store.js';
import { buildZip } from '../tools/zip.js';
import {
  createRentalFromFile,
  mergeExampleSponsoredRentals,
  isolateSponsoredRentals,
  subjectForRentalList,
  wrapSponsoredRentalForList,
  DISTRIBUTION_DESTINATIONS,
  processDistributionBatch,
} from '../campaign/rentals.js';
import { sponsoredListMarkIcon } from '../hub/lists.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escAttr(s = '') { return esc(s); }

function persist(state) {
  state.rentals = isolateSponsoredRentals(state.rentals);
  store.meta.set('rentalsV2', state.rentals);
  store.meta.set('rentalDraft', state.rentalDraft);
}

function destMeta(id) {
  return DISTRIBUTION_DESTINATIONS.find((d) => d.id === id) || { id, label: id, full: id, color: '#135ea5' };
}

function pickerItems(state) {
  return isolateSponsoredRentals(state.rentals).map((r) => ({
    id: r.id,
    kind: 'file',
    rental: r,
    title: r.formData?.campaignTitle || r.fileName || 'Creative',
    sub: r.formData?.clientName || 'Partner',
    abbr: String(r.formData?.clientName || 'P').slice(0, 4).toUpperCase(),
    color: r.partnerColor || '#1f8fd8',
  }));
}

function selectedItem(state, items) {
  const id = state.rentalPreviewId;
  if (id) {
    const hit = items.find((it) => it.id === id);
    if (hit) return hit;
  }
  return items[0] || null;
}

function sourceHtmlFor(item) {
  return item?.rental?.html || '';
}

function applySourceHtml(state, item, html) {
  if (!item?.rental) return;
  item.rental.html = html;
  const row = isolateSponsoredRentals(state.rentals).find((r) => r.id === item.id);
  if (row) row.html = html;
  persist(state);
}

function simOverlay(sim) {
  if (!sim?.open) return '';
  const steps = sim.steps || [];
  return `
    <div class="sim-overlay" role="dialog" aria-label="Simulated ESP upload">
      <div class="sim-card">
        <p class="sim-banner">SIMULATED ESP UPLOAD — no ESP connected</p>
        <h2>Sponsored run</h2>
        <ol class="sim-steps">
          ${steps.map((s, i) => `
            <li class="${i < sim.step ? 'done' : i === sim.step ? 'on' : ''}">
              <span class="sim-orb"></span>
              ${esc(s)}
            </li>`).join('')}
        </ol>
        <p class="qa-help">${esc(sim.detail || '')}</p>
        ${sim.step >= steps.length ? '<button class="btn primary" id="dist-sim-close">Close</button>' : ''}
      </div>
    </div>`;
}

function previewStage(item, previewList) {
  if (!item) {
    return `<div class="ws-empty"><strong>Pick a campaign</strong><p>The selected creative previews here with Setlist, B-Side, or Backstage chrome.</p></div>`;
  }
  const dest = destMeta(previewList);
  const subj = subjectForRentalList(item.rental, previewList);
  const destTabs = DISTRIBUTION_DESTINATIONS.map((d) => `
    <button type="button" class="dest-pill dest-pill-mark ${d.id === previewList ? 'on' : ''}" data-preview-list="${d.id}" style="--dest:${d.color}">
      <span class="list-mark">${sponsoredListMarkIcon(d.id)}</span>${esc(d.label)}
    </button>`).join('');
  return `
    <div class="ws-stage-h">
      <h3>${esc(item.title)}</h3>
      <span class="qa-step-chip">${esc(item.sub)}</span>
    </div>
    <div class="row" style="justify-content:space-between;margin-bottom:6px">
      <strong class="dist-preview-label" style="--dest:${dest.color}"><span class="list-mark">${sponsoredListMarkIcon(dest.id)}</span>${esc(dest.full)}</strong>
      <span class="muted">${esc(subj || 'no subject')}</span>
    </div>
    <iframe class="dist-campaign-frame" sandbox="allow-same-origin" title="${escAttr(dest.label)} preview"></iframe>
    <div class="dest-row">${destTabs}</div>
    <label class="qa-flab" style="margin-top:12px"><span class="lab">Source HTML</span></label>
    <textarea id="dist-source-html" class="qa-textarea mono dist-source" spellcheck="false">${esc(sourceHtmlFor(item))}</textarea>`;
}

export function rentalsView(state) {
  const draft = state.rentalDraft || { lists: ['setlist', 'bside', 'backstage'] };
  if (!draft.lists?.length) draft.lists = ['setlist', 'bside', 'backstage'];
  const previewList = DISTRIBUTION_DESTINATIONS.some((d) => d.id === draft.previewList)
    ? draft.previewList
    : (draft.lists[0] || 'setlist');
  const items = pickerItems(state);
  const sel = selectedItem(state, items);
  if (sel && state.rentalPreviewId !== sel.id) state.rentalPreviewId = sel.id;

  const pickRows = items.length
    ? items.map((it) => `
        <div class="dist-pick ${it.id === sel?.id ? 'on' : ''}">
          <button type="button" class="dist-pick-main" data-pick-sponsored="${escAttr(it.id)}">
            <span class="reg-code-pill" style="background:${escAttr(it.color)}">${esc(it.abbr)}</span>
            <span class="dist-pick-text">
              <span class="dist-pick-name">${esc(it.title)}</span>
              <span class="muted">${esc(it.sub)}</span>
            </span>
          </button>
          <button type="button" class="dist-pick-del" data-del-sponsored="${escAttr(it.id)}" aria-label="Delete ${escAttr(it.title)}">×</button>
        </div>`).join('')
    : `<p class="qa-help">No sponsored creatives yet. Load example creatives or add HTML.</p>`;

  const report = state.distReport;
  const hasSel = !!sel;

  return `
    <div class="qa-column ws-page">
      <section class="panel qa-panel ws-panel">
        <div class="ws-split dist-split">
          <aside class="ws-rail">
            <h2 class="dist-rail-title">Sponsored campaigns</h2>
            <div class="dist-pick-list">${pickRows}</div>
            <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px">
              <button type="button" class="btn" id="dist-example-btn">Load example creatives</button>
              <button type="button" class="btn" id="dist-files-btn">Add HTML</button>
            </div>
            <input type="file" id="rental-files-input" accept=".html,.htm" multiple hidden>
            ${state.rentalLog ? `<p class="qa-help"><em>${esc(state.rentalLog)}</em></p>` : ''}
            <h3>Email Service Provider Upload</h3>
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <button class="btn primary" id="dist-sim-btn" ${hasSel ? '' : 'disabled'}>Simulate ESP Upload</button>
              <button class="btn" id="dist-zip-btn" ${hasSel ? '' : 'disabled'}>Download ZIP</button>
            </div>
            <p class="qa-help">Stamps the selected campaign onto Setlist, B-Side, and Backstage. Local only — nothing is sent.</p>
            ${report ? `<div class="dist-report ${report.failed ? 'warn' : 'ok'}">${report.ok}/${report.total} wrapped files passed</div>` : ''}
          </aside>
          <section class="ws-stage dist-preview-stage">
            ${previewStage(sel, previewList)}
          </section>
        </div>
      </section>
    </div>
    ${simOverlay(state.deploySim)}`;
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 800);
}

function selectedRental(state) {
  return selectedItem(state, pickerItems(state))?.rental || null;
}

async function ingestFiles(state, fileList, { renderApp }) {
  const files = [...fileList].filter((f) => /\.html?$/i.test(f.name));
  if (!files.length) {
    state.rentalLog = 'No .html files in that drop.';
    renderApp();
    return;
  }
  let last = null;
  for (const file of files) {
    const html = await file.text();
    const row = createRentalFromFile(file, html, { lists: ['setlist', 'bside', 'backstage'] });
    if (!row.formData.fromAlias) row.formData.fromAlias = 'Aftertone Media';
    if (!row.formData.subjectIc) row.formData.subjectIc = row.formData.campaignTitle || file.name.replace(/\.html?$/i, '');
    state.rentals.push(row);
    last = row;
  }
  if (last) state.rentalPreviewId = last.id;
  state.rentalLog = `Added ${files.length} creative${files.length === 1 ? '' : 's'} to the picker.`;
  persist(state);
  renderApp();
}

export function wireDistributionPanel(state, { renderApp }) {
  if (!state.rentalDraft) {
    state.rentalDraft = { lists: ['setlist', 'bside', 'backstage'] };
  }
  state.rentalDraft.lists = (state.rentalDraft.lists || [])
    .map((id) => (id === 'ic' ? 'setlist' : id === 'tld' ? 'bside' : id))
    .filter((id) => DISTRIBUTION_DESTINATIONS.some((d) => d.id === id));
  if (!state.rentalDraft.lists.length) state.rentalDraft.lists = ['setlist', 'bside', 'backstage'];
  if (!DISTRIBUTION_DESTINATIONS.some((d) => d.id === state.rentalDraft.previewList)) {
    state.rentalDraft.previewList = state.rentalDraft.lists[0] || 'setlist';
  }

  const frame = document.querySelector('.dist-campaign-frame');
  if (frame) {
    const item = selectedItem(state, pickerItems(state));
    const list = state.rentalDraft.previewList || 'setlist';
    if (item?.rental) {
      try { frame.srcdoc = wrapSponsoredRentalForList(item.rental, list); }
      catch (err) { frame.srcdoc = `<p>${esc(err.message)}</p>`; }
    }
  }

  document.querySelectorAll('[data-pick-sponsored]').forEach((el) => {
    el.onclick = () => {
      state.rentalPreviewId = el.dataset.pickSponsored;
      persist(state);
      renderApp();
    };
  });
  document.querySelectorAll('[data-del-sponsored]').forEach((el) => {
    el.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const id = el.dataset.delSponsored;
      const item = pickerItems(state).find((it) => it.id === id);
      const label = item?.title || 'this campaign';
      if (!confirm(`Delete “${label}”? This cannot be undone.`)) return;
      state.rentals = isolateSponsoredRentals(state.rentals).filter((r) => r.id !== id);
      if (state.rentalPreviewId === id) {
        const next = pickerItems(state)[0];
        state.rentalPreviewId = next?.id || null;
      }
      persist(state);
      renderApp();
    };
  });
  const sourceTa = document.getElementById('dist-source-html');
  if (sourceTa) {
    sourceTa.addEventListener('input', () => {
      const item = selectedItem(state, pickerItems(state));
      applySourceHtml(state, item, sourceTa.value);
      const list = state.rentalDraft.previewList || 'setlist';
      const live = selectedItem(state, pickerItems(state));
      if (frame && live?.rental) {
        try { frame.srcdoc = wrapSponsoredRentalForList(live.rental, list); }
        catch (err) { frame.srcdoc = `<p>${esc(err.message)}</p>`; }
      }
    });
  }
  document.querySelectorAll('[data-preview-list]').forEach((el) => {
    el.onclick = () => {
      state.rentalDraft.previewList = el.dataset.previewList;
      persist(state);
      renderApp();
    };
  });

  const filesInput = document.getElementById('rental-files-input');
  const filesBtn = document.getElementById('dist-files-btn');
  if (filesBtn && filesInput) filesBtn.onclick = () => filesInput.click();
  if (filesInput) filesInput.onchange = () => ingestFiles(state, filesInput.files, { renderApp });

  const exampleBtn = document.getElementById('dist-example-btn');
  if (exampleBtn) exampleBtn.onclick = () => {
    const { rentals, added } = mergeExampleSponsoredRentals(state.rentals, {
      lists: ['setlist', 'bside', 'backstage'],
    });
    state.rentals = rentals;
    if (added[0]) state.rentalPreviewId = added[0].id;
    state.rentalLog = added.length
      ? `Loaded ${added.length} example partner creative${added.length === 1 ? '' : 's'}.`
      : 'Example partner creatives are already in the picker.';
    persist(state);
    renderApp();
  };

  const zipBtn = document.getElementById('dist-zip-btn');
  if (zipBtn) zipBtn.onclick = () => {
    const rental = selectedRental(state);
    if (!rental) return;
    const destIds = DISTRIBUTION_DESTINATIONS.map((d) => d.id);
    const date = new Date().toISOString().slice(0, 10);
    const files = destIds.map((id) => ({
      name: `${String(rental.fileName || 'file').replace(/\.html?$/i, '')}_${id}.html`,
      data: wrapSponsoredRentalForList(rental, id),
    }));
    downloadBlob(buildZip(files), `sponsored_${date}.zip`);
    state.rentalLog = `Downloaded ${files.length} stamped HTML files.`;
    renderApp();
  };

  const simBtn = document.getElementById('dist-sim-btn');
  if (simBtn) simBtn.onclick = () => {
    const rental = selectedRental(state);
    if (!rental) return;
    const destIds = DISTRIBUTION_DESTINATIONS.map((d) => d.id);
    const report = processDistributionBatch([rental], destIds);
    state.distReport = report;
    const steps = [
      'Preparing creative',
      'Applying destination branding',
      'Validating output',
      'Simulated upload',
      'Complete — not sent',
    ];
    state.deploySim = { open: true, step: 0, steps, detail: `${rental.formData?.campaignTitle || rental.fileName} × ${destIds.length} lists` };
    persist(state);
    renderApp();
    let step = 0;
    const tick = () => {
      if (!state.deploySim?.open) return;
      step += 1;
      state.deploySim = { ...state.deploySim, step };
      if (step === 3) {
        rental.pushStatus = { ...(rental.pushStatus || {}) };
        for (const id of destIds) rental.pushStatus[id] = 'simulated';
        persist(state);
      }
      renderApp();
      if (step < steps.length) setTimeout(tick, 700);
    };
    setTimeout(tick, 600);
  };
  const simClose = document.getElementById('dist-sim-close');
  if (simClose) simClose.onclick = () => {
    state.deploySim = null;
    state.rentalLog = 'Simulation finished. Nothing was uploaded.';
    renderApp();
  };
}
