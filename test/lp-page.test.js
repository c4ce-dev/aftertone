import assert from 'node:assert/strict';
import { createCampaign } from '../src/campaign/schema.js';
import {
  lpDraftFromCampaign,
  applyLpDraftToCampaign,
  renderLandingPageHtml,
  youtubeEmbedSrc,
  buildLandingFooterHtml,
} from '../src/campaign/lp-page.js';
import { buildSampleCampaignForClient } from '../src/campaign/seed-campaigns.js';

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

console.log('\nlp-page');

test('youtubeEmbedSrc turns watch and short links into embed URLs', () => {
  assert.equal(youtubeEmbedSrc('https://youtu.be/dQw4w9WgXcQ'), 'https://www.youtube.com/embed/dQw4w9WgXcQ');
  assert.equal(youtubeEmbedSrc('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'https://www.youtube.com/embed/dQw4w9WgXcQ');
  assert.equal(youtubeEmbedSrc(''), '');
});

test('lpDraftFromCampaign uses extracted subject, preview, body, and LP fields', () => {
  const c = createCampaign({ slug: 'midnight-static', sourceId: 'mira', sourceKind: 'client' });
  c.base.subjects = [{ id: 's1', text: 'Midnight Static is out Friday', source: 'extracted' }];
  c.base.defaultSubjectId = 's1';
  c.base.previewText = 'New single out Friday.';
  c.base.bodyHtml = '<p>I finished this one at 3am.</p><p><a href="xlink-stream">Listen</a></p>';
  c.base.primaryCta = 'stream';
  c.base.links = [{ text: 'Listen', url: 'https://open.spotify.com/track/demo', type: 'stream' }];
  c.lpConfig.youtubeUrl = 'https://youtu.be/dQw4w9WgXcQ';
  const d = lpDraftFromCampaign(c);
  assert.equal(d.headline, 'Midnight Static is out Friday');
  assert.equal(d.subhead, 'New single out Friday.');
  assert.match(d.supportingCopy, /I finished this one at 3am/);
  assert.equal(d.ctaUrl, 'https://open.spotify.com/track/demo');
  assert.equal(d.artistName, 'Mira Vale');
  assert.equal(d.youtubeUrl, 'https://youtu.be/dQw4w9WgXcQ');
});

test('applyLpDraftToCampaign writes back onto lpConfig for the email editor', () => {
  const c = createCampaign({ slug: 'x', sourceId: 'redline', sourceKind: 'client' });
  applyLpDraftToCampaign(c, {
    headline: 'Garage Nights',
    subhead: 'Detroit dates',
    supportingCopy: 'We booked the rooms.',
    ctaLabel: 'Get tickets',
    ctaUrl: 'https://example.com/tickets',
    youtubeUrl: '',
  });
  assert.equal(c.lpConfig.headlineOverride, 'Garage Nights');
  assert.equal(c.lpConfig.ctaUrl, 'https://example.com/tickets');
  const d = lpDraftFromCampaign(c);
  assert.equal(d.headline, 'Garage Nights');
  assert.equal(d.ctaLabel, 'Get tickets');
});

test('renderLandingPageHtml is a standalone Aftertone page with a web footer', () => {
  const html = renderLandingPageHtml({
    headline: 'Harbor Light',
    subhead: 'Premiere tonight',
    supportingCopy: 'We shot this on the last clear evening.',
    ctaLabel: 'Watch',
    ctaUrl: 'https://example.com/watch',
    artistName: 'Glass Harbor',
    artistShort: 'GLASS',
    brandColor: '#1f6f8b',
    city: 'Portland, OR',
    siteUrl: 'https://glass.aftertone.demo',
  });
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /Harbor Light/);
  assert.match(html, /Premiere tonight/);
  assert.match(html, /Watch/);
  assert.match(html, /GLASS/);
  assert.match(html, /#1f6f8b/);
  assert.match(html, /https:\/\/example\.com\/watch/);
  assert.match(html, /Official site/);
  assert.match(html, /Site by Aftertone Media/);
  assert.match(html, /Portland, OR/);
  assert.doesNotMatch(html, /\[unsubscribe\]/);
  assert.doesNotMatch(html, /\[webversion\]/);
  assert.doesNotMatch(html, /You're receiving this because you subscribed/);
  assert.doesNotMatch(html, /PO Box 2046/);
  assert.doesNotMatch(html, /View in browser/);
  assert.doesNotMatch(html, /anedot/i);
  assert.doesNotMatch(html, /youtube/i);
  assert.doesNotMatch(html, /<iframe/i);
});

test('landing footer is site chrome, not the mailing block', () => {
  const foot = buildLandingFooterHtml({
    artistName: 'Low Voltage',
    city: 'Brooklyn, NY',
    siteUrl: 'https://lowvolt.aftertone.demo',
    brandColor: '#d4a017',
  });
  assert.match(foot, /<footer class="lp-foot">/);
  assert.match(foot, /Low Voltage/);
  assert.match(foot, /Brooklyn, NY/);
  assert.match(foot, /Official site/);
  assert.match(foot, /Privacy/);
  assert.doesNotMatch(foot, /\[unsubscribe\]/);
  assert.doesNotMatch(foot, /PO Box/);
});

test('sample campaigns ship LP copy and a filled CTA URL', () => {
  const c = buildSampleCampaignForClient('mira');
  const d = lpDraftFromCampaign(c);
  assert.equal(d.ctaUrl, 'https://open.spotify.com/track/7miraMidnightStatic');
  assert.equal(d.ctaLabel, 'Listen now');
  assert.match(d.supportingCopy, /The Echo, Los Angeles/);
  assert.match(d.headline, /Midnight Static/);
  assert.match(d.ctaUrl, /^https:\/\//);
});

test('empty CTA URL falls back to the artist site plus slug', () => {
  const c = createCampaign({ slug: 'harbor-light', sourceId: 'glass', sourceKind: 'client' });
  const d = lpDraftFromCampaign(c);
  assert.equal(d.ctaUrl, 'https://glass.aftertone.demo/harbor-light');
});

test('hero mock follows the campaign artist color and short name', () => {
  const mira = createCampaign({ slug: 'a', sourceId: 'mira', sourceKind: 'client' });
  const lv = createCampaign({ slug: 'b', sourceId: 'lowvolt', sourceKind: 'client' });
  const miraHtml = renderLandingPageHtml(lpDraftFromCampaign(mira));
  const lvHtml = renderLandingPageHtml(lpDraftFromCampaign(lv));
  assert.match(miraHtml, /MIRA/);
  assert.match(miraHtml, /#6b4e9b/);
  assert.match(miraHtml, /Los Angeles, CA/);
  assert.match(lvHtml, /LV/);
  assert.match(lvHtml, /#d4a017/);
  assert.match(lvHtml, /Brooklyn, NY/);
  assert.doesNotMatch(miraHtml, /dream-pop/);
  assert.doesNotMatch(lvHtml, /warehouse shows/);
  assert.doesNotMatch(miraHtml, /i\.ytimg\.com/);
  assert.doesNotMatch(lvHtml, /i\.ytimg\.com/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
