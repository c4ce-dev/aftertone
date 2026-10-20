// Campaign editor Claude Assist — Vendor Pitch + Graphic Caption.
// Two-column workspace: numbered controls on the left, live preview on the right.

import { CLIENTS } from '../hub/clients.js';
import { store } from '../lib/store.js';
import { render, resolveCampaignGraphicUrl } from '../campaign/render.js';
import { isolateHouseCampaigns } from '../campaign/rentals.js';
import { lpDraftFromCampaign, renderLandingPageHtml } from '../campaign/lp-page.js';
import { buildZip } from '../tools/zip.js';
import {
  VARIANT_DESTINATIONS,
  convertHtmlForDestinations,
  buildVariantFilename,
  validateVariantHtml,
} from '../tools/variant-converter.js';
import {
  extractBodyText,
  buildVendorPitch,
  draftMediaPitch,
  pitchContextFromCampaign,
  VENDOR_PITCH_DEFAULTS,
} from '../tools/vendor-pitch.js';
import {
  splitCaptionLines,
  captionCountLabel,
  lintCaption,
  CAPTION_DEFAULTS,
  draftGraphicCaptions,
} from '../tools/graphic-caption.js';
import { postJson } from './api-client.js';

function esc(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escAttr(s = '') { return esc(s); }

function persist(key, value) {
  store.meta.set(key, value);
}

function persistCaption(state) {
  const { imageDataUrl, editingIndex, ...rest } = state.caption || {};
  persist('captionDraft', rest);
}

function houseRows() {
  return isolateHouseCampaigns(store.list());
}

function campaignOptions(selectedId, projectId) {
  const rows = houseRows().filter((c) => !projectId || c.sourceId === projectId);
  if (!rows.length) return '<option value="">No campaigns yet</option>';
  return rows.map((c) => {
    const client = CLIENTS[c.sourceId];
    const label = `${(client?.shortName || c.sourceId || '').toUpperCase()} · ${c.slug || c.id}`;
    return `<option value="${escAttr(c.id)}" ${c.id === selectedId ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');
}

function campaignHtml(c) {
  if (!c) return '';
  try {
    return render(c, 'AM', { destId: 'setlist', includeFullDocument: true });
  } catch {
    return c.base?.bodyHtml || '';
  }
}

function pitchFieldsFromCampaign(c) {
  if (!c) return { sender: '', subject: '', preview: '', projectId: null };
  const ctx = pitchContextFromCampaign(c, CLIENTS[c.sourceId] || {});
  return {
    sender: ctx.sender,
    subject: ctx.subject,
    preview: ctx.preview,
    projectId: c.sourceId,
  };
}

function sourceHtml(state) {
  const p = state.variant;
  if (p.source === 'campaign') {
    return `
      <label class="qa-label">Campaign
        <select id="var-campaign" class="qa-input">${campaignOptions(p.campaignId)}</select>
      </label>
      <p class="qa-help">Uses the campaign’s rendered promotional HTML.</p>`;
  }
  return `
    <label class="qa-label">Promotional HTML
      <textarea id="var-input" class="qa-textarea mono" rows="12" placeholder="Paste a complete HTML email…">${esc(p.inputHtml || '')}</textarea>
    </label>
    <p class="qa-help">${(p.inputHtml || '').length.toLocaleString()} chars</p>`;
}

function destPills(selected) {
  const set = new Set(selected || []);
  return VARIANT_DESTINATIONS.map((d) => `
    <button type="button" class="dest-pill ${set.has(d.id) ? 'on' : ''}" data-var-dest="${d.id}" style="--dest:${d.brandColor}">
      <span class="dest-dot"></span>${esc(d.label)}
    </button>`).join('');
}

function converterView(state) {
  const p = state.variant;
  const results = p.results;
  const dests = p.destIds?.length ? p.destIds : VARIANT_DESTINATIONS.map((d) => d.id);
  const expanded = p.expandedId;

  const cards = !results
    ? `<div class="ws-empty">
         <strong>No variants yet</strong>
         <p>Paste HTML or pick a campaign, choose destinations, then generate.</p>
       </div>`
    : dests.map((id) => {
        const dest = VARIANT_DESTINATIONS.find((d) => d.id === id);
        const r = results[id];
        if (!dest || !r) return '';
        const issues = validateVariantHtml(r.html, id);
        const open = expanded === id;
        return `
          <article class="var-card">
            <header>
              <div>
                <strong style="color:${dest.brandColor}">${esc(dest.displayName)}</strong>
                <span class="muted">${(r.html?.length || 0).toLocaleString()} bytes · ${r.report?.rewrittenUrlCount || 0} links</span>
              </div>
              <div class="row" style="gap:6px">
                <span class="status-chip ${issues.length ? 'warn' : 'ok'}">${issues.length ? issues[0] : 'valid'}</span>
                <button class="qa-tbtn" data-var-toggle="${id}">${open ? 'Hide' : 'Preview'}</button>
                <button class="qa-tbtn" data-var-dl="${id}">Download</button>
              </div>
            </header>
            ${open ? `<iframe sandbox srcdoc="${escAttr(r.html || '')}" title="${escAttr(dest.label)} preview"></iframe>` : ''}
          </article>`;
      }).join('');

  return `
    <div class="ws-split">
      <aside class="ws-rail">
        <h3>Input</h3>
        <label class="qa-label">Source
          <select id="var-source" class="qa-input">
            <option value="paste" ${p.source === 'paste' ? 'selected' : ''}>Paste HTML</option>
            <option value="campaign" ${p.source === 'campaign' ? 'selected' : ''}>Aftertone campaign</option>
          </select>
        </label>
        ${sourceHtml(state)}
        <h3>Destinations</h3>
        <div class="dest-row">${destPills(dests)}</div>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:12px">
          <button type="button" class="btn primary" id="var-generate-btn">Generate variants</button>
          <button type="button" class="btn" id="var-clear-btn" ${p.inputHtml || p.campaignId || results ? '' : 'disabled'}>Clear</button>
          ${results ? '<button type="button" class="btn" id="var-zip-btn">Download ZIP</button>' : ''}
        </div>
        <p class="qa-help">Each destination gets its own wordmark, CTA tracking, and footer. No ESP. No vendor codes.</p>
      </aside>
      <section class="ws-stage">
        <div class="ws-stage-h">
          <h3>Variants</h3>
          <span class="qa-step-chip">${results ? `${dests.length} ready` : 'waiting'}</span>
        </div>
        ${cards}
      </section>
    </div>`;
}

function assistCard(n, title, sub, inner) {
  return `
    <div class="assist-card">
      <div class="assist-card-h">
        <span class="assist-n">${n}</span>
        <div>
          <h3>${title}</h3>
          ${sub ? `<p>${sub}</p>` : ''}
        </div>
      </div>
      ${inner}
    </div>`;
}

function captionFieldsFromCampaign(c) {
  const subj = (c.base?.subjects || []).find((s) => s.id === c.base?.defaultSubjectId)
    || (c.base?.subjects || [])[0];
  const primary = c.base?.primaryCta;
  const link = (c.base?.links || []).find((l) => l.type === primary)
    || (c.base?.links || []).find((l) => l.url);
  return {
    mustHaves: subj?.text || '',
    cta: String(link?.text || 'Listen now').replace(/^▶\s*/, ''),
    imageContext: c.graphic?.altText || '',
  };
}

function bindAssistToOpenCampaign(state) {
  const id = state.activeCampaignId || null;
  const prevCaptionId = state.caption.campaignId;
  state.pitch.source = 'campaign';
  state.pitch.campaignId = id;
  state.caption.source = 'campaign';
  state.caption.campaignId = id;
  const c = id ? store.get(id) : null;
  if (!c) return null;
  state.pitch.projectId = c.sourceId;
  state.caption.projectId = c.sourceId;
  Object.assign(state.pitch, pitchFieldsFromCampaign(c));
  if (prevCaptionId !== c.id) Object.assign(state.caption, captionFieldsFromCampaign(c));
  return c;
}

function variantChips(state) {
  return ['HF', 'AM', '3P'].map((v) =>
    `<button type="button" class="tab pick-variant ${state.variantKey === v ? 'on' : ''}" data-v="${v}">${v}</button>`
  ).join('');
}

function assistHead(state, title, sub) {
  return `
    <div class="assist-head">
      <div>
        <h2>Claude Assist · ${title}</h2>
        <p class="assist-sub">${sub}</p>
      </div>
      <div class="assist-head-r">
        <span class="muted" style="font-size:11px">Output Variants</span>
        ${variantChips(state)}
        <button type="button" class="qa-tbtn" id="editor-assist-close">Close ✕</button>
      </div>
    </div>`;
}

function assistTabs(state) {
  const active = state.assistTab || state.editorAssist || 'pitch';
  const tab = (id, label) =>
    `<button type="button" class="assist-tab ${active === id ? 'on' : ''}" data-assist-tab="${id}">${label}</button>`;
  return `<div class="assist-tab-row">
    ${tab('pitch', '✉ Vendor Pitch')}
    ${tab('caption', '▣ Graphic Captions')}
    ${tab('lp', '▤ Landing Page')}
  </div>`;
}

function assistGenerateRow({ genId, genLabel, busy, clearId }) {
  return `<div class="assist-gen-row">
    <button type="button" class="btn assist-gen" id="${genId}" ${busy ? 'disabled' : ''}>✦ ${busy ? 'Writing…' : genLabel}</button>
    <button type="button" class="btn" id="${clearId}">↺ Clear</button>
  </div>`;
}

function assistFoot() {
  return `<div class="assist-foot">
    <button type="button" class="btn" id="assist-copy-btn">Copy</button>
    <button type="button" class="btn" id="assist-dl-btn">Download</button>
    <button type="button" class="btn primary" id="assist-edit-lp-btn">Edit LP →</button>
  </div>`;
}

function includedAssets(campaign) {
  if (!campaign) return '';
  const gfx = resolveCampaignGraphicUrl(campaign);
  const client = CLIENTS[campaign.sourceId];
  const items = [
    { src: gfx, label: `${campaign.slug || 'Cover'} art` },
    client?.logoPath ? { src: client.logoPath, label: 'Artist mark' } : null,
    client?.coverPath ? { src: client.coverPath, label: 'Artist photo' } : null,
  ].filter(Boolean).slice(0, 3);
  return `<div class="assist-assets">
    <h4>Included Assets</h4>
    <div class="assist-asset-row">
      ${items.map((it) => `<figure><img src="${escAttr(it.src)}" alt=""><figcaption>${esc(it.label)}</figcaption></figure>`).join('')}
    </div>
  </div>`;
}

function lpPreviewStage(state) {
  const id = state.pitch?.campaignId || state.caption?.campaignId || state.activeCampaignId;
  const c = id ? store.get(id) : null;
  if (!c) {
    return `<div class="ws-empty"><strong>No campaign</strong><p>Open a campaign in the editor to preview its landing page.</p></div>`;
  }
  try {
    const html = renderLandingPageHtml(lpDraftFromCampaign(c), { preview: true });
    return `<iframe class="assist-lp-frame" sandbox srcdoc="${escAttr(html)}" title="Landing page preview"></iframe>`;
  } catch {
    return `<div class="ws-empty"><strong>Landing page</strong><p>Could not render this campaign’s LP yet.</p></div>`;
  }
}

function assistStageWrap(state, inner) {
  return `
    <section class="assist-stage">
      <div class="assist-stage-h">
        <div>
          <h3><span class="assist-eye">◉</span> Live Preview</h3>
          <p>Review and edit the generated content. Use the tabs below to switch variants.</p>
        </div>
      </div>
      ${assistTabs(state)}
      ${inner}
      ${assistFoot()}
    </section>`;
}

function selectedAssistCampaign(state) {
  const id = state.activeCampaignId;
  return id ? store.get(id) : null;
}

function pitchLetterFromState(state) {
  const c = selectedAssistCampaign(state);
  const p = state.pitch;
  if (!c) return '';
  const ctx = pitchContextFromCampaign(c, CLIENTS[c.sourceId] || {});
  const stored = p.campaignId === c.id ? String(p.blurb || '') : '';
  const storedOk = stored && !/fallback=/i.test(stored) && !/xlink-/i.test(stored);
  const blurb = storedOk
    ? stored
    : draftMediaPitch({
        ...ctx,
        audience: p.audience,
      }).blurb;
  return buildVendorPitch({
    greeting: p.greeting,
    blurb,
    extraNotes: p.extraNotes,
    signoff: p.signoff,
  });
}

function tonePills(selected, attr) {
  return ['all', 'hype', 'chill', 'moody', 'radio', 'custom'].map((id) =>
    `<button type="button" class="dest-pill ${selected === id ? 'on' : ''}" data-${attr}="${id}">${id}</button>`
  ).join('');
}

export function pitchView(state, { embedded = false } = {}) {
  const p = state.pitch;
  const audience = p.audience || 'all';
  const campaign = selectedAssistCampaign(state);
  const fields = pitchFieldsFromCampaign(campaign);
  const assembled = pitchLetterFromState(state);
  const previewTab = state.assistTab || 'pitch';

  const rail = `
    ${assistCard(1, 'Outlet', 'Who we are pitching this campaign to.', `
      <div class="dest-row">
        ${['all', 'blogs', 'playlists', 'radio', 'custom'].map((id) =>
          `<button type="button" class="dest-pill ${audience === id ? 'on' : ''}" data-pitch-aud="${id}">${id}</button>`).join('')}
      </div>`)}
    ${assistCard(2, 'Tone & Details', 'Pitch voice — not campaign metadata.', `
      <div class="assist-duo">
        <label class="qa-label">Greeting
          <input id="pitch-greeting" class="qa-input" value="${escAttr(p.greeting || VENDOR_PITCH_DEFAULTS.greeting)}">
        </label>
        <label class="qa-label">Sign-off
          <input id="pitch-signoff" class="qa-input" value="${escAttr(p.signoff || VENDOR_PITCH_DEFAULTS.signoff)}">
        </label>
      </div>`)}
    ${assistCard(3, 'Additional Notes (Optional)', 'Pitch-only context for this outreach.', `
      <textarea id="pitch-notes" class="qa-textarea" rows="3" placeholder="e.g. venue dates, target outlets, special requests…">${esc(p.extraNotes || '')}</textarea>`)}
    ${state.pitchError ? `<p class="qa-help" style="color:#b00">${esc(state.pitchError)}</p>` : ''}
    ${assistGenerateRow({
      genId: 'pitch-generate-btn',
      genLabel: 'Generate with Claude',
      busy: state.pitchBusy,
      clearId: 'pitch-clear-btn',
    })}`;

  let stageInner;
  if (previewTab === 'lp') {
    stageInner = lpPreviewStage(state);
  } else if (previewTab === 'caption') {
    stageInner = captionStageBody(state);
  } else if (assembled) {
    stageInner = `
      <div class="assist-mail">
        <div class="assist-mail-meta"><strong>To:</strong> [Vendor Name]</div>
        <div class="assist-mail-meta"><strong>Subject:</strong> ${esc(fields.subject || '')}</div>
        <textarea id="pitch-output" class="assist-mail-body">${esc(assembled)}</textarea>
        ${includedAssets(campaign)}
      </div>`;
  } else {
    stageInner = `<div class="ws-empty"><strong>Pitch preview</strong><p>Generate an outreach note for blogs, playlist curators, or radio.</p></div>${includedAssets(campaign)}`;
  }

  const body = `
    <div class="assist-shell">
      ${embedded ? assistHead(state, 'Vendor Pitch', 'Generate outreach copy, graphic captions, and landing page content from your campaign brief.') : ''}
      <div class="assist-cols">
        <aside class="assist-rail">${rail}</aside>
        ${assistStageWrap(state, stageInner)}
      </div>
    </div>`;
  return body;
}

function captionGraphicPreview(state) {
  const p = state.caption;
  const c = p.campaignId ? store.get(p.campaignId) : null;
  const src = p.imageDataUrl || (c ? resolveCampaignGraphicUrl(c) : '');
  return `
    <div class="cap-live">
      ${src
        ? `<img src="${escAttr(src)}" alt="${escAttr(p.imageContext || 'Campaign graphic')}">`
        : '<div class="ws-empty"><strong>No image yet</strong><p>Upload a graphic or pick a campaign with art.</p></div>'}
      <div class="cap-live-meta">
        <strong>Image details</strong>
        <p>${esc(p.imageContext || c?.graphic?.altText || 'Campaign graphic')}</p>
        <label class="qa-tbtn cap-replace">Replace<input type="file" id="cap-image-file" accept="image/*" hidden></label>
      </div>
    </div>`;
}

function captionList(p) {
  const add = `
    <div class="cap-add">
      <input id="cap-custom" class="qa-input" placeholder="Add a custom caption (LINE 1 / LINE 2)" value="${escAttr(p.customDraft || '')}">
      <button type="button" class="btn" id="cap-add-btn">Add caption</button>
    </div>`;
  if (!p.options.length) {
    return `<div class="cap-list"><h4>Generated Captions</h4>
      <div class="ws-empty"><strong>No captions yet</strong><p>Generate with Claude to fill the graphic box, or add your own.</p></div>
      ${add}</div>`;
  }
  return `<div class="cap-list">
    <h4>Generated Captions</h4>
    ${p.options.map((opt, i) => {
      const rec = i === p.recommendedIndex;
      const editing = p.editingIndex === i;
      const counts = captionCountLabel(opt, { maxChars: p.maxChars });
      const lint = lintCaption(opt, { maxChars: p.maxChars, maxLines: p.maxLines });
      const lines = splitCaptionLines(opt).map((l) => esc(l)).join('<br>');
      return `
        <article class="cap-card ${rec ? 'pick' : ''} ${lint.ok ? '' : 'over'}">
          ${editing
            ? `<input class="qa-input" id="cap-edit-input" value="${escAttr(opt)}">`
            : `<div class="cap-lines">${lines}</div>`}
          <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap">
            ${rec ? '<span class="status-chip ok">pick</span>' : `<button type="button" class="qa-tbtn" data-cap-pick="${i}">Pick</button>`}
            <span class="status-chip ${lint.ok ? 'ok' : 'warn'}">${counts}</span>
            <button type="button" class="qa-tbtn" data-cap-copy="${i}">Copy</button>
            <button type="button" class="qa-tbtn" data-cap-edit="${i}">${editing ? 'Save' : 'Edit'}</button>
            <button type="button" class="qa-tbtn" data-cap-del="${i}">Delete</button>
          </div>
          ${lint.ok ? '' : `<p class="qa-help" style="color:#b00">${lint.issues.map(esc).join(' · ')}</p>`}
        </article>`;
    }).join('')}
    ${add}
  </div>`;
}

function captionStageBody(state) {
  return `${captionGraphicPreview(state)}${captionList(state.caption)}`;
}

export function captionView(state, { embedded = false } = {}) {
  const p = state.caption;
  const tone = p.tone || 'all';
  const imageMode = p.imageMode || 'describe';
  const previewTab = state.assistTab || 'caption';

  const rail = `
    ${assistCard(1, 'Brief', 'Key message, CTA, and tone for the graphic box.', `
      <label class="qa-label">Must-haves / key message
        <textarea id="cap-musthaves" class="qa-textarea" rows="2" placeholder="Out Friday · Midnight Static">${esc(p.mustHaves || '')}</textarea>
      </label>
      <label class="qa-label">CTA
        <input id="cap-cta" class="qa-input" value="${escAttr(p.cta || '')}" placeholder="LISTEN NOW">
      </label>
      <div class="dest-row">${tonePills(tone, 'cap-tone')}</div>`)}
    ${assistCard(2, 'Image', 'Upload or describe the artwork this caption sits on.', `
      <div class="dest-row">
        <button type="button" class="dest-pill ${imageMode === 'upload' ? 'on' : ''}" data-cap-imode="upload">Upload</button>
        <button type="button" class="dest-pill ${imageMode === 'describe' ? 'on' : ''}" data-cap-imode="describe">Describe</button>
      </div>
      ${imageMode === 'upload'
        ? `<label class="qa-label">Image file
            <input type="file" id="cap-image-file" class="qa-input" accept="image/*">
          </label>`
        : ''}
      <label class="qa-label">Image description
        <textarea id="cap-image" class="qa-textarea" rows="2" placeholder="Night skyline, gold type, vinyl in frame">${esc(p.imageContext || '')}</textarea>
      </label>`)}
    ${assistCard(3, 'Caption Settings', 'Hard limits for the burned-in type box.', `
      <div class="assist-duo">
        <label class="qa-label">Characters per line
          <input id="cap-maxchars" class="qa-input" type="number" min="8" max="80" value="${p.maxChars}">
        </label>
        <label class="qa-label">Number of lines
          <input id="cap-maxlines" class="qa-input" type="number" min="1" max="4" value="${p.maxLines}">
        </label>
      </div>`)}
    ${state.captionError ? `<p class="qa-help" style="color:#b00">${esc(state.captionError)}</p>` : ''}
    ${assistGenerateRow({
      genId: 'cap-generate-btn',
      genLabel: 'Generate with Claude',
      busy: state.captionBusy,
      clearId: 'cap-clear-btn',
    })}`;

  let stageInner;
  if (previewTab === 'lp') stageInner = lpPreviewStage(state);
  else if (previewTab === 'pitch') {
    const assembled = pitchLetterFromState(state);
    stageInner = assembled
      ? `<div class="assist-mail"><textarea id="pitch-output" class="assist-mail-body">${esc(assembled)}</textarea></div>`
      : `<div class="ws-empty"><strong>Pitch preview</strong><p>Switch to Vendor Pitch and generate outreach copy.</p></div>`;
  } else {
    stageInner = captionStageBody(state);
  }

  return `
    <div class="assist-shell">
      ${embedded ? assistHead(state, 'Graphic Caption', 'Write on-art captions that fit the box — must-haves, CTA, and the image in one pass.') : ''}
      <div class="assist-cols">
        <aside class="assist-rail">${rail}</aside>
        ${assistStageWrap(state, stageInner)}
      </div>
    </div>`;
}

export function toolsView(state) {
  const active = ['pitch', 'caption'].includes(state.toolsActive) ? state.toolsActive : 'converter';
  const tab = (id, label) =>
    `<button class="tab ${active === id ? 'on' : ''} tools-switch" data-tools="${id}">${label}</button>`;
  const body = active === 'pitch' ? pitchView(state) : active === 'caption' ? captionView(state) : converterView(state);
  const chip = active === 'pitch' ? 'outreach' : active === 'caption' ? 'artwork type' : 'HTML variants';
  return `
    <div class="qa-column ws-page">
      <section class="panel qa-panel ws-panel">
        <div class="qa-panel-head">
          <h2>Tools</h2>
          <span class="qa-step-chip">${chip}</span>
        </div>
        <div class="row" style="gap:6px;padding:0 0 10px;flex-wrap:wrap">
          ${tab('converter', 'Variant Converter')}
          ${tab('pitch', 'Media Pitch')}
          ${tab('caption', 'Graphic Caption')}
        </div>
        ${body}
      </section>
    </div>`;
}

function variantInputHtml(state) {
  if (state.variant.source === 'campaign') {
    const c = state.variant.campaignId ? store.get(state.variant.campaignId) : null;
    return campaignHtml(c);
  }
  return state.variant.inputHtml || '';
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 800);
}

function persistVariant(state) {
  persist('variantDraft', {
    source: state.variant.source,
    inputHtml: state.variant.inputHtml,
    campaignId: state.variant.campaignId,
    destIds: state.variant.destIds,
  });
  try {
    if (state.variant.results) sessionStorage.setItem('aftertone.variantResults', JSON.stringify(state.variant.results));
    else sessionStorage.removeItem('aftertone.variantResults');
  } catch { /* quota */ }
}

function pitchCopyForModel(state) {
  const c = selectedAssistCampaign(state);
  if (!c) return '';
  const ctx = pitchContextFromCampaign(c, CLIENTS[c.sourceId] || {});
  return [ctx.title, ctx.artistName, ...(ctx.paragraphs || [])].filter(Boolean).join('\n\n');
}

function captionBodyText(state) {
  const c = selectedAssistCampaign(state);
  if (c) {
    const ctx = pitchContextFromCampaign(c, CLIENTS[c.sourceId] || {});
    if (ctx.paragraphs?.length) return ctx.paragraphs.join('\n\n');
    return ctx.lpCopy || extractBodyText(c.base?.bodyHtml || '');
  }
  return extractBodyText(state.caption.inputHtml || '');
}

function syncPitchDom(state) {
  const map = {
    'pitch-greeting': 'greeting', 'pitch-signoff': 'signoff', 'pitch-feedback': 'feedback',
    'pitch-notes': 'extraNotes', 'pitch-output': null,
  };
  for (const [id, key] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el && key) state.pitch[key] = el.value;
  }
}

function syncCaptionDom(state) {
  const map = {
    'cap-input': 'inputHtml', 'cap-musthaves': 'mustHaves', 'cap-cta': 'cta',
    'cap-image': 'imageContext', 'cap-feedback': 'feedback', 'cap-custom': 'customDraft',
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

function assistDownloadText(state) {
  const tab = state.assistTab || state.editorAssist;
  if (tab === 'lp') {
    const c = selectedAssistCampaign(state);
    if (!c) return;
    const html = renderLandingPageHtml(lpDraftFromCampaign(c));
    downloadBlob(new Blob([html], { type: 'text/html' }), `${c.slug || 'campaign'}-lp.html`);
    return;
  }
  if (tab === 'caption' || (state.editorAssist === 'caption' && tab !== 'pitch')) {
    const c = selectedAssistCampaign(state);
    const text = (state.caption.options || []).join('\n\n');
    downloadBlob(new Blob([text || ''], { type: 'text/plain' }), `${c?.slug || 'campaign'}-captions.txt`);
    return;
  }
  const assembled = pitchLetterFromState(state);
  const c = selectedAssistCampaign(state);
  downloadBlob(new Blob([assembled], { type: 'text/plain' }), `${c?.slug || 'campaign'}-pitch.txt`);
}

async function assistCopyText(state) {
  const tab = state.assistTab || state.editorAssist;
  let text = '';
  if (tab === 'lp') {
    const c = selectedAssistCampaign(state);
    if (c) text = renderLandingPageHtml(lpDraftFromCampaign(c));
  } else if (tab === 'caption' || (state.editorAssist === 'caption' && tab !== 'pitch')) {
    const pick = state.caption.options?.[state.caption.recommendedIndex] || state.caption.options?.[0] || '';
    text = splitCaptionLines(pick).join('\n');
  } else {
    const ta = document.getElementById('pitch-output');
    text = ta?.value || pitchLetterFromState(state);
  }
  if (!text) return;
  try { await navigator.clipboard.writeText(text); } catch { /* noop */ }
}

export function wireToolsPanel(state, { renderApp, openLp } = {}) {
  document.querySelectorAll('.tools-switch').forEach((el) => {
    el.onclick = () => {
      const t = el.dataset.tools;
      state.toolsActive = ['pitch', 'caption'].includes(t) ? t : 'converter';
      persist('toolsActive', state.toolsActive);
      renderApp();
    };
  });

  document.querySelectorAll('[data-assist-tab]').forEach((el) => {
    el.onclick = () => {
      const t = el.dataset.assistTab;
      state.assistTab = t;
      if (t === 'pitch' || t === 'caption') {
        state.editorAssist = t;
        bindAssistToOpenCampaign(state);
      }
      renderApp();
    };
  });

  const assistEditLp = document.getElementById('assist-edit-lp-btn');
  if (assistEditLp) assistEditLp.onclick = () => {
    const id = state.activeCampaignId;
    if (typeof openLp === 'function') openLp(id);
    else {
      state.activeCampaignId = id;
      persist('activeCampaignId', id);
      state.tab = 'lp';
      renderApp();
    }
  };
  const assistCopy = document.getElementById('assist-copy-btn');
  if (assistCopy) assistCopy.onclick = async () => {
    await assistCopyText(state);
    assistCopy.textContent = 'Copied';
    setTimeout(() => { assistCopy.textContent = 'Copy'; }, 1200);
  };
  const assistDl = document.getElementById('assist-dl-btn');
  if (assistDl) assistDl.onclick = () => assistDownloadText(state);

  const varSource = document.getElementById('var-source');
  if (varSource) varSource.onchange = () => {
    state.variant.source = varSource.value === 'campaign' ? 'campaign' : 'paste';
    persistVariant(state);
    renderApp();
  };
  const varInput = document.getElementById('var-input');
  if (varInput) varInput.oninput = () => {
    state.variant.inputHtml = varInput.value;
    persistVariant(state);
  };
  const varCampaign = document.getElementById('var-campaign');
  if (varCampaign) varCampaign.onchange = () => {
    state.variant.campaignId = varCampaign.value || null;
    persistVariant(state);
    renderApp();
  };
  document.querySelectorAll('[data-var-dest]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.varDest;
      const set = new Set(state.variant.destIds || []);
      if (set.has(id)) set.delete(id); else set.add(id);
      state.variant.destIds = VARIANT_DESTINATIONS.map((d) => d.id).filter((x) => set.has(x));
      if (!state.variant.destIds.length) state.variant.destIds = [id];
      persistVariant(state);
      renderApp();
    };
  });
  const varGen = document.getElementById('var-generate-btn');
  if (varGen) varGen.onclick = () => {
    const html = variantInputHtml(state);
    if (!html.trim()) { state.variant.error = 'Paste HTML or pick a campaign first.'; renderApp(); return; }
    const destIds = state.variant.destIds?.length ? state.variant.destIds : VARIANT_DESTINATIONS.map((d) => d.id);
    state.variant.results = convertHtmlForDestinations(html, destIds);
    state.variant.expandedId = null;
    persistVariant(state);
    renderApp();
  };
  const varClear = document.getElementById('var-clear-btn');
  if (varClear) varClear.onclick = () => {
    state.variant.inputHtml = '';
    state.variant.campaignId = null;
    state.variant.results = null;
    state.variant.expandedId = null;
    persistVariant(state);
    renderApp();
  };
  document.querySelectorAll('[data-var-toggle]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.varToggle;
      state.variant.expandedId = state.variant.expandedId === id ? null : id;
      renderApp();
    };
  });
  document.querySelectorAll('[data-var-dl]').forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.varDl;
      const html = state.variant.results?.[id]?.html;
      if (!html) return;
      const c = state.variant.campaignId ? store.get(state.variant.campaignId) : null;
      downloadBlob(new Blob([html], { type: 'text/html' }), buildVariantFilename({ slug: c?.slug || 'campaign', destId: id }));
    };
  });
  const varZip = document.getElementById('var-zip-btn');
  if (varZip) varZip.onclick = () => {
    const results = state.variant.results;
    if (!results) return;
    const c = state.variant.campaignId ? store.get(state.variant.campaignId) : null;
    const date = new Date().toISOString().slice(0, 10);
    const files = Object.keys(results).filter((id) => results[id]?.html).map((id) => ({
      name: buildVariantFilename({ slug: c?.slug || 'campaign', destId: id, dateStr: date }),
      data: results[id].html,
    }));
    downloadBlob(buildZip(files), `${c?.slug || 'campaign'}_variants_${date}.zip`);
  };

  ['pitch-greeting', 'pitch-signoff', 'pitch-notes'].forEach((id) => {
    const el = document.getElementById(id);
    const map = { greeting: 'greeting', signoff: 'signoff', notes: 'extraNotes' };
    const k = map[id.replace('pitch-', '')];
    if (el && k) el.oninput = () => {
      state.pitch[k] = el.value;
      persist('pitchDraft', state.pitch);
    };
  });
  document.querySelectorAll('[data-pitch-aud]').forEach((el) => {
    el.onclick = () => {
      state.pitch.audience = el.dataset.pitchAud;
      state.pitch.blurb = '';
      persist('pitchDraft', state.pitch);
      renderApp();
    };
  });

  async function runPitch(mode) {
    if (state.pitchBusy) return;
    syncPitchDom(state);
    const campaign = bindAssistToOpenCampaign(state);
    if (mode === 'generate' && !campaign) {
      state.pitchError = 'Open a campaign in the editor first.';
      renderApp();
      return;
    }
    state.pitchBusy = true;
    state.pitchError = '';
    renderApp();
    const extra = (state.pitch.extraNotes || '').trim();
    const ctx = pitchContextFromCampaign(campaign, CLIENTS[campaign?.sourceId] || {});
    const payload = {
      mode,
      artistName: ctx.artistName,
      title: ctx.title,
      paragraphs: ctx.paragraphs,
      lpCopy: ctx.lpCopy,
      sender: ctx.sender,
      subject: ctx.subject,
      preview: ctx.preview,
      primaryCta: ctx.primaryCta,
      bodyText: pitchCopyForModel(state),
      subjectMode: state.pitch.subjectMode,
      priorBlurb: mode === 'revise' ? state.pitch.blurb : '',
      feedback: mode === 'revise' ? state.pitch.feedback : extra,
      extraNotes: extra,
      standingNotes: [
        ...(state.pitchNotes || []),
        ...(extra ? [{ text: extra }] : []),
      ],
      audience: state.pitch.audience,
    };
    try {
      const out = await postJson('/api/pitch-claude', payload);
      state.pitch.blurb = out.blurb || state.pitch.blurb;
      if (state.pitch.subjectMode === 'options' && Array.isArray(out.subjectOptions)) {
        state.pitch.subjectOptions = out.subjectOptions;
      }
    } catch {
      const local = draftMediaPitch(payload);
      state.pitch.blurb = local.blurb;
      if (local.subjectOptions.length) state.pitch.subjectOptions = local.subjectOptions;
    } finally {
      state.pitchBusy = false;
      persist('pitchDraft', state.pitch);
      renderApp();
    }
  }
  const pitchGen = document.getElementById('pitch-generate-btn');
  if (pitchGen) pitchGen.onclick = () => runPitch('generate');
  const pitchRev = document.getElementById('pitch-revise-btn');
  if (pitchRev) pitchRev.onclick = () => runPitch('revise');
  const pitchCopy = document.getElementById('pitch-copy-btn');
  if (pitchCopy) pitchCopy.onclick = async () => {
    await assistCopyText(state);
    pitchCopy.textContent = 'Copied';
    setTimeout(() => { pitchCopy.textContent = 'Copy pitch'; }, 1200);
  };
  const pitchClear = document.getElementById('pitch-clear-btn');
  if (pitchClear) pitchClear.onclick = () => {
    state.pitch = {
      source: 'campaign', inputHtml: '', campaignId: state.activeCampaignId, projectId: state.pitch.projectId,
      audience: 'all', extraNotes: '',
      greeting: state.pitch.greeting || VENDOR_PITCH_DEFAULTS.greeting,
      sender: '', subject: '', preview: '',
      signoff: state.pitch.signoff || VENDOR_PITCH_DEFAULTS.signoff,
      subjectMode: state.pitch.subjectMode || 'single',
      subjectOptions: [], blurb: '', feedback: '',
    };
    bindAssistToOpenCampaign(state);
    persist('pitchDraft', state.pitch);
    renderApp();
  };

  ['cap-musthaves', 'cap-cta', 'cap-image', 'cap-custom'].forEach((id) => {
    const el = document.getElementById(id);
    const key = { 'cap-musthaves': 'mustHaves', 'cap-cta': 'cta', 'cap-image': 'imageContext', 'cap-custom': 'customDraft' }[id];
    if (el) el.oninput = () => { state.caption[key] = el.value; persistCaption(state); };
  });
  ['cap-maxchars', 'cap-maxlines'].forEach((id) => {
    const el = document.getElementById(id);
    const key = id === 'cap-maxchars' ? 'maxChars' : 'maxLines';
    if (el) el.oninput = () => {
      if (Number(el.value) > 0) { state.caption[key] = Number(el.value); persistCaption(state); }
    };
  });
  document.querySelectorAll('[data-cap-tone]').forEach((el) => {
    el.onclick = () => { state.caption.tone = el.dataset.capTone; persistCaption(state); renderApp(); };
  });
  document.querySelectorAll('[data-cap-imode]').forEach((el) => {
    el.onclick = () => { state.caption.imageMode = el.dataset.capImode; persistCaption(state); renderApp(); };
  });
  const capFiles = document.querySelectorAll('#cap-image-file');
  capFiles.forEach((capFile) => {
    capFile.onchange = () => {
      const file = capFile.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.caption.imageDataUrl = String(reader.result || '');
        renderApp();
      };
      reader.readAsDataURL(file);
    };
  });

  async function runCaption(mode) {
    if (state.captionBusy) return;
    syncCaptionDom(state);
    bindAssistToOpenCampaign(state);
    const bodyText = captionBodyText(state);
    if (mode === 'generate' && !bodyText.trim() && !state.caption.mustHaves.trim()) {
      state.captionError = 'Open a campaign or add must-haves first.';
      renderApp();
      return;
    }
    state.captionBusy = true;
    state.captionError = '';
    renderApp();
    const payload = {
      mode,
      bodyText,
      mustHaves: state.caption.mustHaves,
      cta: state.caption.cta,
      imageContext: state.caption.imageContext,
      tone: state.caption.tone,
      maxChars: state.caption.maxChars,
      maxLines: state.caption.maxLines,
      priorCaptions: mode === 'revise' ? (state.caption.options || []).join('\n') : '',
      feedback: mode === 'revise' ? state.caption.feedback : '',
      standingNotes: state.captionNotes,
    };
    try {
      const out = await postJson('/api/caption-claude', payload);
      state.caption.options = Array.isArray(out.options) ? out.options : [];
      state.caption.recommendedIndex = Number.isInteger(out.recommendedIndex) ? out.recommendedIndex : 0;
      state.caption.rationale = out.rationale || '';
      state.caption.imageNote = out.imageNote || '';
      state.caption.accuracyFlag = out.accuracyFlag || '';
    } catch {
      const local = draftGraphicCaptions(payload);
      state.caption.options = local.options;
      state.caption.recommendedIndex = local.recommendedIndex;
      state.caption.rationale = local.rationale;
      state.caption.imageNote = local.imageNote;
    } finally {
      state.captionBusy = false;
      persistCaption(state);
      renderApp();
    }
  }
  const capGen = document.getElementById('cap-generate-btn');
  if (capGen) capGen.onclick = () => runCaption('generate');
  const capRev = document.getElementById('cap-revise-btn');
  if (capRev) capRev.onclick = () => runCaption('revise');
  document.querySelectorAll('[data-cap-copy]').forEach((el) => {
    el.onclick = async () => {
      const opt = state.caption.options[Number(el.dataset.capCopy)];
      if (opt == null) return;
      try { await navigator.clipboard.writeText(splitCaptionLines(opt).join('\n')); } catch { /* noop */ }
      el.textContent = 'Copied';
      setTimeout(() => { el.textContent = 'Copy'; }, 1100);
    };
  });
  document.querySelectorAll('[data-cap-pick]').forEach((el) => {
    el.onclick = () => {
      state.caption.recommendedIndex = Number(el.dataset.capPick);
      persistCaption(state);
      renderApp();
    };
  });
  document.querySelectorAll('[data-cap-del]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.capDel);
      state.caption.options.splice(i, 1);
      if (state.caption.recommendedIndex >= state.caption.options.length) {
        state.caption.recommendedIndex = Math.max(0, state.caption.options.length - 1);
      }
      persistCaption(state);
      renderApp();
    };
  });
  document.querySelectorAll('[data-cap-edit]').forEach((el) => {
    el.onclick = () => {
      const i = Number(el.dataset.capEdit);
      if (state.caption.editingIndex === i) {
        const input = document.getElementById('cap-edit-input');
        if (input) state.caption.options[i] = input.value;
        state.caption.editingIndex = null;
      } else {
        state.caption.editingIndex = i;
      }
      persistCaption(state);
      renderApp();
    };
  });
  const capAdd = document.getElementById('cap-add-btn');
  if (capAdd) capAdd.onclick = () => {
    const raw = (document.getElementById('cap-custom')?.value || state.caption.customDraft || '').trim();
    if (!raw) return;
    state.caption.options.push(raw);
    state.caption.customDraft = '';
    persistCaption(state);
    renderApp();
  };
  const capClear = document.getElementById('cap-clear-btn');
  if (capClear) capClear.onclick = () => {
    state.caption = {
      source: 'campaign', inputHtml: '', campaignId: state.caption.campaignId, projectId: state.caption.projectId,
      mustHaves: '', cta: state.caption.cta || '', tone: 'all', imageMode: 'describe',
      imageContext: '', customDraft: '',
      maxChars: state.caption.maxChars || CAPTION_DEFAULTS.maxChars,
      maxLines: state.caption.maxLines || CAPTION_DEFAULTS.maxLines,
      options: [], recommendedIndex: 0, rationale: '', imageNote: '', accuracyFlag: '', feedback: '',
    };
    persistCaption(state);
    renderApp();
  };
}

export { pitchFieldsFromCampaign };
