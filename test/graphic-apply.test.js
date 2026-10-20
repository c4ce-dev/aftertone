import assert from 'node:assert/strict';
import {
  applyGraphicToBodyHtml,
  ensureRoadblockInBody,
  isPlaceholderGraphicUrl,
  repairGraphicAnchors,
} from '../src/campaign/graphic-apply.js';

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

console.log('\ngraphic-apply');

test('isPlaceholderGraphicUrl detects generated gray fallbacks, not real photos', () => {
  assert.equal(isPlaceholderGraphicUrl('https://placehold.co/600x338/1a1a1a/ffffff.png?text=Roadblock'), true);
  assert.equal(isPlaceholderGraphicUrl('https://images.unsplash.com/photo-1470229722913-7c0e2dbbafd3?auto=format&fit=crop&w=600&h=338&q=80'), false);
});

test('applyGraphicToBodyHtml updates img src only, not anchor href', () => {
  const body = '<div class="video-roadblock"><a href="xlink50x"><img src="http://old" alt="Donation Page"></a></div>';
  const out = applyGraphicToBodyHtml(body, {
    ftpUrl: 'https://images.unsplash.com/photo-demo.jpg',
    amount: 50,
  });
  assert.match(out, /src="https:\/\/images\.unsplash\.com\/photo-demo\.jpg"/);
  assert.match(out, /href="xlink-stream"/);
});

test('repairGraphicAnchors fixes image URL used as href', () => {
  const body = '<div class="video-roadblock"><a href="https://images.unsplash.com/photo-demo.jpg"><img src="https://images.unsplash.com/photo-demo.jpg" alt="Donation Page"></a></div>';
  const out = repairGraphicAnchors(body, { amount: 35 });
  assert.match(out, /href="xlink-stream"/);
  assert.match(out, /src="https:\/\/images\.unsplash\.com\/photo-demo\.jpg"/);
});

test('repairGraphicAnchors wraps bare Donation Page img', () => {
  const body = '<p><img src="http://x/y.png" alt="Donation Page" width="582"></p>';
  const out = repairGraphicAnchors(body);
  assert.match(out, /<a href="xlink-stream"[^>]*><img[^>]*alt="Donation Page"/);
});

test('ensureRoadblockInBody inserts after the first paragraph, not before it', () => {
  const out = ensureRoadblockInBody('<p>Hello</p><p>Second line.</p>', {
    ftpUrl: 'http://x/hero.png',
    amount: 35,
  });
  assert.match(out, /video-roadblock/);
  assert.match(out, /href="xlink-stream"/);
  const helloPos = out.indexOf('Hello');
  const roadblockPos = out.indexOf('video-roadblock');
  const secondPos = out.indexOf('Second line');
  assert.ok(helloPos < roadblockPos, 'first paragraph comes before the roadblock');
  assert.ok(roadblockPos < secondPos, 'roadblock sits between the two paragraphs');
});

test('ensureRoadblockInBody falls back to prepending when there is no paragraph to split on', () => {
  const out = ensureRoadblockInBody('Body with no paragraph tags.', {
    ftpUrl: 'http://x/hero.png',
    amount: 35,
  });
  assert.match(out, /video-roadblock/);
  assert.ok(out.indexOf('video-roadblock') < out.indexOf('Body with no paragraph tags'));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
