// Demo campaigns for an empty local store — so Home/Campaigns aren't blank.
// Also powers Home → “Use sample doc” (client-specific mock extract).

import { CLIENTS } from '../hub/clients.js';
import { createCampaign, ensureVariant, markStepDone } from './schema.js';
import { buildFeaturedCreativeHtml } from './rentals.js';

function subject(id, text) {
  return { id, text, source: 'extracted' };
}

function fill(c, spec) {
  c.type = spec.type;
  c.base.subjects = spec.subjects;
  c.base.defaultSubjectId = spec.subjects[0].id;
  c.base.greeting = spec.greeting;
  c.base.previewText = spec.previewText;
  c.base.primaryCta = spec.primaryCta;
  c.base.bodyHtml = spec.bodyHtml || featuredBody(c.sourceId, spec);
  c.base.psHtml = spec.psHtml;
  c.base.links = (spec.links || []).map((l) => ({ ...l }));
  c.lpConfig.listCodes = ['HF', 'AM'];
  c.lpConfig.youtubeUrl = spec.youtubeUrl || '';
  c.lpConfig.headlineOverride = spec.lpHeadline || spec.heroTitle || '';
  c.lpConfig.subheadOverride = spec.lpSubhead || '';
  c.lpConfig.supportingCopy = spec.lpCopy || '';
  c.lpConfig.ctaLabel = spec.ctaLabel || '';
  c.lpConfig.ctaUrl = spec.ctaUrl || '';
  c.graphic.format = spec.graphicFormat;
  c.graphic.isPlaceholder = true;
  ensureVariant(c, 'HF');
  ensureVariant(c, 'AM');
  c.writtenFor = { HF: true, AM: true, '3P': false };
  markStepDone(c, 'extract', { source: spec.extractSource || 'demo-seed' });
  markStepDone(c, 'edit_email');
  c.meta = c.meta || {};
  c.meta.sourceDocName = spec.docName || `${spec.slug}-sample.docx`;
  c.meta.sampleDoc = true;
  return c;
}

function featuredBody(sourceId, spec) {
  const client = CLIENTS[sourceId] || {};
  return buildFeaturedCreativeHtml({
    title: spec.heroTitle,
    eyebrow: (client.shortName || sourceId || '').toUpperCase(),
    artist: client.displayName || sourceId,
    kicker: spec.kicker,
    color: client.brandColor || '#1f8fd8',
    greeting: spec.mailGreeting || 'Hey [FirstName,fallback=Friend],',
    paragraphs: spec.paragraphs,
    ctas: spec.ctas,
    note: spec.note || `${client.displayName || 'Artist'} · Aftertone Media`,
  });
}

const SAMPLES = {
  mira: {
    slug: 'midnight-static',
    type: 'video',
    graphicFormat: 'roadblock-16-9',
    youtubeUrl: '',
    greeting: 'listener',
    previewText: 'New single out Friday. Stream it, then get tickets.',
    primaryCta: 'stream',
    subjects: [
      subject('s1', 'Midnight Static is out Friday'),
      subject('s2', 'The song we kept in the drawer'),
    ],
    heroTitle: 'Midnight Static',
    kicker: 'New single · out Friday',
    mailGreeting: 'Hey [FirstName,fallback=listener],',
    paragraphs: [
      'I finished this one at 3am with the windows open and the city doing that low hum it does when nobody is asking you for anything.',
      'It is the first thing off the new tape — close-mic’d, a little feral, and louder than the demos you already have.',
      'If you are around in November, get in the room before the dates fill. I want this one loud.',
    ],
    ctas: [
      { href: 'xlink-stream', label: 'Listen to Midnight Static' },
      { href: 'xlink-tickets', label: 'Get tickets' },
    ],
    links: [
      { id: 'l-stream', text: 'Listen to Midnight Static', url: 'https://open.spotify.com/track/7miraMidnightStatic', type: 'stream' },
      { id: 'l-tickets', text: 'Get tickets', url: 'https://mira.aftertone.demo/tour', type: 'tickets' },
      { id: 'l-merch', text: 'Tape merch', url: 'https://mira.aftertone.demo/merch/midnight-static', type: 'merch' },
    ],
    lpHeadline: 'Midnight Static',
    lpSubhead: 'The first single from the late-night tape. Out Friday everywhere.',
    ctaLabel: 'Listen now',
    ctaUrl: 'https://open.spotify.com/track/7miraMidnightStatic',
    lpCopy: `I finished this one at 3am with the windows open and the city doing that low hum it does when nobody is asking you for anything.

Midnight Static is the first thing off the new tape — dream-pop, late-night radio, close-mic’d. The video is up Friday. Stream it, then come through in November.

Friday, Oct 24 — single out everywhere
November 8 — The Echo, Los Angeles
November 9 — The Roxy, West Hollywood
November 12 — Belly Up, Solana Beach

The cassette pressing is limited. If you want the object, grab it with the listen.`,
    psHtml: `<p><a href="xlink-merch">The tape merch drop</a> goes with the single on Friday.</p>`,
  },
  redline: {
    slug: 'garage-nights',
    type: 'sidebar',
    graphicFormat: 'sidebar-321-400',
    greeting: 'friend',
    previewText: 'Detroit dates are up. Bring earplugs or do not.',
    primaryCta: 'tickets',
    subjects: [
      subject('s1', 'Garage Nights: Detroit dates are live'),
      subject('s2', 'Three rooms. No openers we did not pick.'),
    ],
    heroTitle: 'Garage Nights',
    kicker: 'Detroit run · three rooms we actually like',
    mailGreeting: 'Hey [FirstName,fallback=friend],',
    paragraphs: [
      'We booked the rooms we actually like this time. No festival tents, no opening for a band with a lighting plot longer than the set.',
      'The first two Detroit shows already moved. If you want the noise in your headphones first, the new cut is up.',
      'Bring earplugs or do not. We are not the ones who will tell you twice.',
    ],
    ctas: [
      { href: 'xlink-tickets', label: 'Get tickets' },
      { href: 'xlink-stream', label: 'Stream the new cut' },
    ],
    links: [
      { id: 'l-tickets', text: 'Get tickets', url: 'https://redline.aftertone.demo/tickets/garage-nights', type: 'tickets' },
      { id: 'l-stream', text: 'Stream the new cut', url: 'https://open.spotify.com/track/3rdsGarageNights', type: 'stream' },
    ],
    lpHeadline: 'Garage Nights',
    lpSubhead: 'Three Detroit rooms. No openers we did not pick.',
    ctaLabel: 'Get tickets',
    ctaUrl: 'https://redline.aftertone.demo/tickets/garage-nights',
    lpCopy: `We booked the rooms we actually like this time. No festival tents, no opening for a band with a lighting plot longer than the set.

Garage Nights is a three-date Detroit run — small stages, loud PAs, and a new cut in the headphones if you want it before the doors. First two shows already moved. Bring earplugs or do not.

November 14 — El Club, Detroit
November 15 — PJ's Lager House, Detroit
November 16 — The Magic Stick, Detroit
Doors 8pm. 18+.

If you need the guest list, reply to the last Saints mail. We will ignore you in a friendly way.`,
    psHtml: `<p>Reply if you need the guest list. We will ignore you in a friendly way.</p>`,
  },
  glass: {
    slug: 'harbor-light',
    type: 'video',
    graphicFormat: 'roadblock-16-9',
    youtubeUrl: '',
    greeting: 'friend',
    previewText: 'Harbor Light video premieres tonight. Pre-save the EP.',
    primaryCta: 'watch',
    subjects: [
      subject('s1', 'Harbor Light premieres tonight'),
      subject('s2', 'We shot this on the last clear evening'),
    ],
    heroTitle: 'Harbor Light',
    kicker: 'Video premiere tonight · EP pre-save is open',
    mailGreeting: 'Hey [FirstName,fallback=friend],',
    paragraphs: [
      'We shot Harbor Light on the last clear evening before the rain came back. One camera, the water wall, and the take we did not talk ourselves out of.',
      'The premiere is tonight. After you watch it, pre-save the EP so it lands on your phone the morning it comes out.',
      'Tour routing is still being drawn. Stay on the list if you want the rooms before they announce.',
    ],
    ctas: [
      { href: 'xlink-watch', label: 'Watch the premiere' },
      { href: 'xlink-presave', label: 'Pre-save the EP' },
    ],
    links: [
      { id: 'l-watch', text: 'Watch the premiere', url: 'https://glass.aftertone.demo/watch/harbor-light', type: 'watch' },
      { id: 'l-presave', text: 'Pre-save the EP', url: 'https://glass.aftertone.demo/presave/harbor-light', type: 'presave' },
      { id: 'l-follow', text: 'Follow along', url: 'https://glass.aftertone.demo', type: 'follow' },
    ],
    lpHeadline: 'Harbor Light',
    lpSubhead: 'Video premiere tonight. Pre-save the EP before the rain comes back.',
    ctaLabel: 'Watch',
    ctaUrl: 'https://glass.aftertone.demo/watch/harbor-light',
    lpCopy: `We shot Harbor Light on the last clear evening before the rain came back — one camera, the water wall, and the take we did not talk ourselves out of.

The premiere is tonight. Watch it here, then pre-save the EP so it lands on your phone the morning it comes out.

Tonight, 9pm PT — Harbor Light video
EP out Friday — pre-save now
Tour routing follows in the next letter

If you want the coastal dates when they lock, stay on the list. We only write when there is something to play.`,
    psHtml: `<p><a href="xlink-follow">Follow along</a> if you want the tour routing when it lands.</p>`,
  },
  nightschool: {
    slug: 'late-period',
    type: 'sidebar',
    graphicFormat: 'sidebar-321-400',
    greeting: 'classmate',
    previewText: 'Late Period is up. Headphones first, then the room.',
    primaryCta: 'stream',
    subjects: [
      subject('s1', 'Late Period is in your headphones'),
      subject('s2', 'We kept the lights down on purpose'),
    ],
    heroTitle: 'Late Period',
    kicker: 'Headphones first · late set next month',
    mailGreeting: 'Hey [FirstName,fallback=classmate],',
    paragraphs: [
      'This one is for the drive home when the city is still arguing with itself.',
      'We kept the lights down on purpose. Stream Late Period tonight, then get in for the late set if you are in town next month.',
      'We only write when there is something to play.',
    ],
    ctas: [
      { href: 'xlink-stream', label: 'Stream Late Period' },
      { href: 'xlink-tickets', label: 'Get tickets' },
    ],
    links: [
      { id: 'l-stream', text: 'Stream Late Period', url: 'https://open.spotify.com/track/2nsLatePeriod', type: 'stream' },
      { id: 'l-tickets', text: 'Get tickets', url: 'https://nightschool.aftertone.demo/tickets/late-set', type: 'tickets' },
    ],
    lpHeadline: 'Late Period',
    lpSubhead: 'Headphones first. Then the late set.',
    ctaLabel: 'Listen now',
    ctaUrl: 'https://open.spotify.com/track/2nsLatePeriod',
    lpCopy: `This one is for the drive home when the city is still arguing with itself.

Late Period is out tonight — alt-R&B, lights down on purpose. Stream it first. If you are in town next month, the late set is the room version.

Out now — Late Period
Next month — late set in Atlanta. Tickets at the button.

Stay on the list. We only write when there is something to play.`,
    psHtml: `<p><a href="xlink-follow">Stay on the list</a> — we only write when there is something to play.</p>`,
  },
  lowvolt: {
    slug: 'grid-down',
    type: 'video',
    graphicFormat: 'roadblock-16-9',
    youtubeUrl: '',
    greeting: 'friend',
    previewText: 'Grid Down video is up. Warehouse dates posted.',
    primaryCta: 'watch',
    subjects: [
      subject('s1', 'Grid Down just hit'),
      subject('s2', 'The warehouse run is real'),
    ],
    heroTitle: 'Grid Down',
    kicker: 'One-take video · Brooklyn warehouse dates',
    mailGreeting: 'Hey [FirstName,fallback=friend],',
    paragraphs: [
      'We shot Grid Down in one take because the second one always gets polite.',
      'The warehouse run is posted. Watch the video, then grab Brooklyn before the rooms pretend they are exclusive.',
      'Voltage merch drops with the video — same hour, no drip campaign.',
    ],
    ctas: [
      { href: 'xlink-watch', label: 'Watch it' },
      { href: 'xlink-tickets', label: 'Get tickets' },
    ],
    links: [
      { id: 'l-watch', text: 'Watch Grid Down', url: 'https://lowvolt.aftertone.demo/watch/grid-down', type: 'watch' },
      { id: 'l-tickets', text: 'Get tickets', url: 'https://lowvolt.aftertone.demo/tickets/warehouse', type: 'tickets' },
      { id: 'l-merch', text: 'Voltage merch', url: 'https://lowvolt.aftertone.demo/merch', type: 'merch' },
    ],
    lpHeadline: 'Grid Down',
    lpSubhead: 'One take. Then the warehouse run.',
    ctaLabel: 'Watch',
    ctaUrl: 'https://lowvolt.aftertone.demo/watch/grid-down',
    lpCopy: `We shot Grid Down in one take because the second one always gets polite.

The video is up. Watch it, then get in for the Brooklyn warehouse dates — synth, no seats, merch at the back.

Out now — Grid Down video
Nov 21 — Nowadays, Brooklyn
Nov 22 — Public Records, Brooklyn

Voltage merch drops with the video. Stay charged.`,
    psHtml: `<p><a href="xlink-merch">The voltage merch</a> drops with the video.</p>`,
  },
};

export function sampleSpecForClient(sourceId) {
  const id = CLIENTS[sourceId] ? sourceId : 'mira';
  return { id, ...(SAMPLES[id] || SAMPLES.mira) };
}

function specForCampaign(campaign) {
  if (!campaign) return null;
  const sourceId = campaign.sourceId;
  const bySource = SAMPLES[sourceId] || null;
  if (bySource && bySource.slug === campaign.slug) return { id: sourceId, ...bySource };
  const hit = Object.entries(SAMPLES).find(([, spec]) => spec.slug === campaign.slug);
  if (hit) return { id: hit[0], ...hit[1] };
  if (campaign.meta?.sampleDoc && bySource) return { id: sourceId, ...bySource };
  return null;
}

/** Upgrade thin sample-doc bodies to full featured creatives. */
export function hydrateSampleCreative(campaign) {
  if (!campaign?.meta?.sampleDoc) return campaign;
  const html = campaign.base?.bodyHtml || '';
  if (/<!doctype html>/i.test(html) && /padding:42px 24px/.test(html)) return campaign;
  const spec = sampleSpecForClient(campaign.sourceId);
  campaign.base = campaign.base || {};
  campaign.base.bodyHtml = featuredBody(campaign.sourceId, spec);
  return campaign;
}

/** Fill blank LP fields on demo / sample-shaped campaigns already in local store. */
export function hydrateSampleLp(campaign) {
  const spec = specForCampaign(campaign);
  if (!spec) return campaign;
  campaign.lpConfig = campaign.lpConfig || {};
  campaign.base = campaign.base || {};
  if (!campaign.lpConfig.headlineOverride && spec.lpHeadline) campaign.lpConfig.headlineOverride = spec.lpHeadline;
  if (!campaign.lpConfig.subheadOverride && spec.lpSubhead) campaign.lpConfig.subheadOverride = spec.lpSubhead;
  const copy = String(campaign.lpConfig.supportingCopy || '');
  const thinCopy = !copy || /xlink-/i.test(copy) || (spec.lpCopy && copy.length < 180);
  if (thinCopy && spec.lpCopy) campaign.lpConfig.supportingCopy = spec.lpCopy;
  if (!campaign.lpConfig.ctaLabel && spec.ctaLabel) campaign.lpConfig.ctaLabel = spec.ctaLabel;
  if (!campaign.lpConfig.ctaUrl && spec.ctaUrl) campaign.lpConfig.ctaUrl = spec.ctaUrl;
  if (!(campaign.base.links || []).some((l) => l.url) && spec.links?.length) {
    campaign.base.links = spec.links.map((l) => ({ ...l }));
  }
  return campaign;
}

/** Build a filled campaign as if a client-specific .docx had been extracted. */
export function buildSampleCampaignForClient(sourceId, { slug } = {}) {
  const spec = sampleSpecForClient(sourceId);
  const campaign = fill(
    createCampaign({
      slug: slug || spec.slug,
      sourceId: spec.id,
      sourceKind: 'client',
      type: spec.type,
    }),
    { ...spec, extractSource: 'sample-doc' },
  );
  return campaign;
}

export function buildDemoCampaigns() {
  return Object.keys(SAMPLES).map((id) => buildSampleCampaignForClient(id));
}

function sampleAlreadyPresent(rows, sourceId, slug) {
  return (rows || []).some((c) => c.sourceId === sourceId && c.slug === slug);
}

/** Load demo AM campaigns when empty, and fill any missing sample clients. Never writes rentals. */
export function seedDemoCampaigns(store) {
  let seeded = false;
  let ids = [];
  if (typeof store?.list === 'function') {
    const existing = store.list();
    const wasEmpty = existing.length === 0;
    for (const id of Object.keys(SAMPLES)) {
      const spec = SAMPLES[id];
      if (sampleAlreadyPresent(existing, id, spec.slug)) continue;
      const c = buildSampleCampaignForClient(id);
      store.save(c);
      existing.push(c);
      ids.push(c.id);
      seeded = true;
    }
    if (wasEmpty && store.meta && ids[0]) store.meta.set('activeCampaignId', ids[0]);
    for (const c of store.list()) {
      const beforeHtml = c.base?.bodyHtml || '';
      const beforeLp = JSON.stringify(c.lpConfig || {});
      hydrateSampleCreative(c);
      hydrateSampleLp(c);
      if ((c.base?.bodyHtml || '') !== beforeHtml || JSON.stringify(c.lpConfig || {}) !== beforeLp) {
        store.save(c);
      }
    }
  }
  return { seeded, ids };
}
