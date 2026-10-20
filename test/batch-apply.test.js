import assert from 'node:assert/strict';
import { createCampaign } from '../src/campaign/schema.js';
import {
  applyBatchDraft,
  buildBatchDraft,
  batchRowStatus,
  inferCampaignLayout,
  applyLayoutType,
  parseGraphicPaste,
} from '../src/campaign/batch-apply.js';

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

console.log('\nbatch-apply');

test('buildBatchDraft reads subject + graphic fields', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
  c.base.subjects = [{ id: 's1', text: 'A', source: 'extracted' }, { id: 's2', text: 'B', source: 'extracted' }];
  c.base.defaultSubjectId = 's2';
  c.graphic = { ftpUrl: 'https://images.unsplash.com/photo-x.jpg', isPlaceholder: false, file: 'x.png' };
  c.lpConfig.youtubeUrl = 'https://youtu.be/abc';
  const d = buildBatchDraft(c);
  assert.equal(d.defaultSubjectId, 's2');
  assert.equal(d.graphicFtp, 'https://images.unsplash.com/photo-x.jpg');
  assert.equal(d.youtubeUrl, 'https://youtu.be/abc');
});

test('applyBatchDraft persists graphic URL', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
  c.base.subjects = [{ id: 's1', text: 'A', source: 'extracted' }];
  applyBatchDraft(c, {
    graphicFtp: 'https://images.unsplash.com/photo-hero.jpg',
    graphicFile: 'hero.png',
    youtubeUrl: '',
  });
  assert.equal(c.graphic.ftpUrl, 'https://images.unsplash.com/photo-hero.jpg');
  assert.equal(c.graphic.isPlaceholder, false);
});
test('applyBatchDraft updates client, slug, greeting, and subject', () => {
  const c = createCampaign({ slug: 'old-slug', sourceId: 'omg', sourceKind: 'client' });
  c.base.subjects = [{ id: 's1', text: 'Old', source: 'extracted' }];
  applyBatchDraft(c, {
    sourceId: 'lg',
    slug: 'New Slug Here',
    greeting: 'Dear Patriot,',
    subjectText: 'Fresh subject line',
    graphicFtp: '',
    graphicFile: '',
    youtubeUrl: '',
  });
  assert.equal(c.sourceId, 'lg');
  assert.equal(c.slug, 'new-slug-here');
  assert.equal(c.base.greeting, 'Patriot');
  assert.equal(c.base.subjects[0].text, 'Fresh subject line');
});

test('applyBatchDraft creates subject when campaign has none', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
  c.base.subjects = [];
  applyBatchDraft(c, {
    subjectText: 'Brand new subject',
    graphicFtp: '',
    graphicFile: '',
    youtubeUrl: '',
  });
  assert.equal(c.base.subjects.length, 1);
  assert.equal(c.base.subjects[0].text, 'Brand new subject');
});

test('inferCampaignLayout detects video from watch CTAs and YouTube', () => {
  assert.equal(inferCampaignLayout({ youtubeUrl: 'https://youtu.be/abc' }), 'video');
  assert.equal(inferCampaignLayout({
    bodyHtml: '<p><a href="xlinkx">▶ WATCH NOW</a></p><p><a href="xlinkx">WATCH HERE</a></p>',
  }), 'video');
  assert.equal(inferCampaignLayout({
    bodyHtml: '<p>Donate <a href="xlink35x">$35</a> today.</p>',
  }), 'sidebar');
});

test('applyBatchDraft respects layout type over YouTube URL', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
  c.base.subjects = [{ id: 's1', text: 'A', source: 'extracted' }];
  applyBatchDraft(c, {
    type: 'sidebar',
    youtubeUrl: 'https://youtu.be/abc',
    graphicFtp: '',
    graphicFile: '',
  });
  assert.equal(c.type, 'sidebar');
  assert.equal(c.graphic.format, 'sidebar-321-400');
  assert.equal(c.lpConfig.youtubeUrl, 'https://youtu.be/abc');
});

test('applyBatchDraft sets roadblock format for video', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client', type: 'sidebar' });
  c.base.subjects = [{ id: 's1', text: 'A', source: 'extracted' }];
  applyBatchDraft(c, {
    type: 'video',
    youtubeUrl: '',
    graphicFtp: '',
    graphicFile: '',
  });
  assert.equal(c.type, 'video');
  assert.equal(c.graphic.format, 'roadblock-16-9');
});

test('applySubjectDraft updates multiple subject variants', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
  c.base.subjects = [
    { id: 's1', text: 'A', source: 'extracted' },
    { id: 's2', text: 'B', source: 'extracted' },
  ];
  applyBatchDraft(c, {
    defaultSubjectId: 's2',
    subjectText: 'B edited',
    subjectEdits: { s1: 'A edited' },
    graphicFtp: '',
    graphicFile: '',
    youtubeUrl: '',
  });
  assert.equal(c.base.subjects.find((s) => s.id === 's1').text, 'A edited');
  assert.equal(c.base.subjects.find((s) => s.id === 's2').text, 'B edited');
  assert.equal(c.base.defaultSubjectId, 's2');
});

test('buildBatchDraft infers sidebar for donate-only body', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client', type: 'video' });
  c.base.bodyHtml = '<p>Donate <a href="xlink35x">$35</a> today.</p>';
  const d = buildBatchDraft(c);
  assert.equal(d.type, 'sidebar');
});

test('batchRowStatus ready without graphic (gfx is optional)', () => {
  const c = createCampaign({ slug: 'test', sourceId: 'omg', sourceKind: 'client' });
  c.base.subjects = [{ id: 's1', text: 'Subj', source: 'extracted' }];
  c.base.bodyHtml = '<div style="text-align:center"><a href="xlinkx" style="background-color:#f7cb00">Give</a></div><p>hi</p>';
  c.type = 'sidebar';
  const st = batchRowStatus(c);
  assert.equal(st.hasBody, true);
  assert.equal(st.hasGraphic, false);
  assert.equal(st.ready, true);
});

test('parseGraphicPaste assigns URLs in order', () => {
  const campaigns = [
    createCampaign({ slug: 'a', sourceId: 'omg', sourceKind: 'client' }),
    createCampaign({ slug: 'b', sourceId: 'omg', sourceKind: 'client' }),
  ];
  const parsed = parseGraphicPaste(
    'http://x/one.png\nhttp://x/two.png',
    campaigns,
  );
  assert.equal(parsed[campaigns[0].id].graphicFtp, 'http://x/one.png');
  assert.equal(parsed[campaigns[1].id].graphicFtp, 'http://x/two.png');
});

test('parseGraphicPaste matches slug prefix on same line', () => {
  const c = createCampaign({ slug: 'june-e1-match', sourceId: 'omg', sourceKind: 'client' });
  const parsed = parseGraphicPaste('june-e1 http://x/hero.png', [c]);
  assert.equal(parsed[c.id].graphicFtp, 'http://x/hero.png');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
