// test/render.test.js
//
// Lock down render() — the canonical email render. The whole rebuild is
// premised on having ONE render path. These tests make sure that path
// actually emits what the email needs:
//
//   - email-safe layout (no flex/grid, table-based, max-width 600)
//   - inline styles only
//   - sponsor bar shows up for prospect destinations and ONLY those
//   - variant overrides actually win over base content
//   - placeholders make it through to the output untouched (push.js
//     resolves them at send time, not render time)
//   - LG-OMG OHF routes to OMG's housefile

import assert from 'node:assert/strict';
import { createCampaign, approveVariant, setVariantOverride } from '../src/campaign/schema.js';
import {
  render,
  normalizeGreetingFallback,
  dedupeSignatureLines,
  stripGreetingSignaturePs,
  buildSignatureTextLines,
  resolveEffectiveClientSignature,
  resolveSignatureBlockLine,
  resolveHeaderHref,
  splitBodyAroundRoadblocks,
} from '../src/campaign/render.js';
import { CLIENTS } from '../src/hub/clients.js';

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

function describe(label, fn) {
  console.log(`\n${label}`);
  fn();
}

// ──────────────────────────────────────────────────────────────────────────
// Helpers — build a representative campaign for rendering
// ──────────────────────────────────────────────────────────────────────────

function makeCampaign(overrides = {}) {
  const c = createCampaign({
    slug: 'cash-for-sigs',
    sourceId: 'omg',
    sourceKind: 'client',
    type: 'video',
    ...overrides,
  });
  c.base.subjects = [{ id: 's1', text: 'Subject line one', source: 'extracted' }];
  c.base.defaultSubjectId = 's1';
  c.base.greeting = 'Patriot';
  c.base.bodyHtml = '<p>Hello and welcome.</p><p>Donate <a href="xlink35x">here</a>.</p>';
  c.base.psHtml = "Don't wait — <a href=\"xlink50x\">give now</a>.";
  c.base.previewText = 'Quick preview text';
  return c;
}

// ──────────────────────────────────────────────────────────────────────────
// Tests
// ──────────────────────────────────────────────────────────────────────────

describe('render() — email-safe scaffolding', () => {
  test('emits a full document by default with the approved shell', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    // Approved shell uses XHTML 1.0 Transitional doctype for Outlook + format-detection meta
    assert.ok(/^<!DOCTYPE html\b/i.test(html), 'should start with a doctype');
    assert.ok(html.includes('<html '));
    assert.ok(html.includes('<body'));
    // Required parts of the approved shell
    assert.match(html, /format-detection/);
    assert.match(html, /X-UA-Compatible/);
    assert.match(html, /background-color:#dddddd/);
    // Hidden preheader + center wrapper
    assert.match(html, /id="pt"/);
    assert.match(html, /<center/);
    // Unsubscribe header sits at top of the body
    assert.match(html, /We appreciate your subscription/);
    assert.match(html, /href="\[unsubscribe\]"/);
    // CTA button width-fix CSS
    assert.match(html, /cta-button-wrap/);
  });

  test('embeddable form skips <html><body> wrapper', () => {
    const c = makeCampaign();
    const inner = render(c, 'HF', { includeFullDocument: false });
    assert.ok(!inner.includes('<!DOCTYPE'));
    assert.ok(!inner.includes('<html>'));
    assert.ok(inner.startsWith('<table'));
  });

  test('uses table layout (not flex/grid)', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    assert.ok(html.includes('<table'));
    assert.ok(!html.includes('display:flex'));
    assert.ok(!html.includes('display:grid'));
  });

  test('wraps at 600px max-width', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    assert.match(html, /max-width:600px/);
  });
});

describe('render() — sponsor bar logic', () => {
  test('HF (house dest) does NOT include a sponsor bar', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    // No "from our sponsor" line, no IC/TLD wordmark above the client logo
    assert.ok(!/from our sponsor/i.test(html));
    assert.ok(!html.includes('IC_wordmark-main.png'));
    assert.ok(!html.includes('TLD-Logo-v2.png'));
  });

  test('AM (prospect dest) INCLUDES list-specific sponsor bar with client name', () => {
    const c = makeCampaign();
    const html = render(c, 'AM'); // default dest 'ic'
    // IC's sponsor bar shows the IC wordmark and "Please read… from our sponsor, X"
    assert.ok(html.includes('IC_wordmark-main.png'));
    assert.match(html, /from our sponsor, O'Keefe Media Group/);
  });

  test('explicit destId overrides default routing — TLD sponsor bar shows TLD wordmark', () => {
    const c = makeCampaign();
    // Force HF variant to render against TLD (prospect) — should sponsor-bar with TLD chrome
    const html = render(c, 'HF', { destId: 'tld' });
    assert.ok(html.includes('TLD-Logo-v2.png'));
    assert.match(html, /from our sponsor, O'Keefe Media Group/);
  });

  test('3P variant has NO sponsor bar even with prospect destination', () => {
    const c = makeCampaign();
    const html = render(c, '3P', { threePCode: 'AV' });
    assert.ok(!/from our sponsor/i.test(html), '3P should not show the sponsor bar');
    assert.ok(!html.includes('IC_wordmark-main.png'), 'no IC wordmark on 3P');
    assert.ok(!html.includes('TLD-Logo-v2.png'), 'no TLD wordmark on 3P');
    // But the client logo IS still there.
    assert.ok(html.includes('omg-shadow-header'), 'client logo present on 3P');
  });

  test('house file mailing footer uses Sendy merge tags in the required order', () => {
    const c = makeCampaign({ sourceId: 'lowvolt', slug: 'lv-footer' });
    const html = render(c, 'HF');
    assert.match(html, /href="\[unsubscribe\]"/);
    assert.match(html, /href="\[webversion\]"/);
    assert.ok(!html.includes('href="#"'), 'no placeholder unsubscribe link');
    assert.ok(!html.includes('color:#888'), 'no plain gray fallback footer');
    assert.doesNotMatch(html, /c\/o Aftertone Media/);
    const addr = html.indexOf('Low Voltage<br>PO Box 2046<br>Warehouse 3<br>Brooklyn, NY');
    const copy = html.indexOf('&copy; 2026 Low Voltage · Aftertone Media');
    const notice = html.indexOf("You're receiving this because you subscribed to Low Voltage updates from Aftertone Media.");
    const web = html.indexOf('href="[webversion]"');
    const unsub = html.lastIndexOf('href="[unsubscribe]"');
    assert.ok(copy > -1 && addr > copy, 'copyright then address');
    assert.ok(notice > addr, 'address then receiving notice');
    assert.ok(web > notice, 'receiving notice then view in browser');
    assert.ok(unsub > web, 'view in browser then unsubscribe');
    assert.match(html, /<strong><a href="\[unsubscribe\]"/);
  });

  test('percentage-width client logos are centered (LG house file)', () => {
    const c = makeCampaign({ sourceId: 'lg', slug: 'lg-logo-center' });
    const html = render(c, 'HF');
    const logoIdx = html.indexOf('5328a370');
    assert.ok(logoIdx > -1, 'LG logo asset present');
    const headerChunk = html.slice(logoIdx - 500, logoIdx + 200);
    assert.match(headerChunk, /align="center"/);
    assert.match(headerChunk, /margin:0 auto/);
  });

  test('3P keeps the metallic footer image but drops the address/unsub footer', () => {
    const c = makeCampaign();
    const html = render(c, '3P', { threePCode: 'AV' });
    // Metallic footer is a separate branded image+link component — it rides
    // along on 3P. The ADDRESS/unsub chrome is dropped so the vendor's own
    // template footer doesn't collide with ours.
    assert.ok(html.includes('omg-metallic-footer.jpg'), '3P shows client metallic footer image');
    assert.ok(!html.includes('houseFooterHtml'), 'no raw house footer key leak');
    assert.ok(!html.includes('&copy; 2026 Transparency 1'), 'no OMG house address/unsub block on 3P');
    assert.ok(!html.includes('&copy; 2026 Independent Citizen'), 'no IC list mailing footer on 3P');
  });

  test('3P flattens FirstName merge tag to greeting fallback', () => {
    const c = makeCampaign();
    c.base.greeting = 'Patriot';
    const html = render(c, '3P', { threePCode: 'AV' });
    assert.match(html, /Dear Patriot,/);
    assert.ok(!html.includes('[FirstName'), '3P must not leave merge tags');
  });

  test('3P has no unsubscribe header strip', () => {
    const c = makeCampaign();
    const html = render(c, '3P', { threePCode: 'AV' });
    assert.ok(!/We appreciate your subscription/i.test(html), '3P omits unsub header');
    assert.ok(!html.includes('unsubscribe here'), 'no top unsub link on 3P');
    const hf = render(c, 'HF');
    assert.ok(/We appreciate your subscription/i.test(hf), 'HF still has unsub header');
  });
});

describe('render() — body content', () => {
  test('greeting fallback uses base.greeting (canonical merge-tag format)', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    // Sendy/Mautic format: no space after the first comma, NO trailing comma
    // inside the brackets. The literal sentence comma sits outside: `Dear X,`
    assert.match(html, /Dear \[FirstName,fallback=Patriot\],/);
    // Make sure we didn't regress to the old "[FirstName, fallback=...]" format
    // OR to the wrong "trailing-comma-inside" variant `fallback=X,]`.
    assert.ok(!/\[FirstName, fallback=/.test(html), 'no space after first comma');
    assert.ok(!/fallback=Patriot,\]/.test(html), 'no trailing comma inside brackets');
  });

  test('client linkColor inlines onto body/ps links, in both full-document and preview (includeFullDocument:false) modes', () => {
    const c = makeCampaign({ sourceId: 'fw' });
    c.base.bodyHtml = '<p><a href="xlink35x">Give $35 now</a> to help.</p>';
    c.base.psHtml = '<a href="xlink35x">Give again</a>.';
    for (const opts of [{}, { includeFullDocument: false }]) {
      const html = render(c, 'HF', opts);
      assert.match(html, /<a href="[^"]*"[^>]*style="[^"]*color:#b3121f/, `linkColor inlined (opts=${JSON.stringify(opts)})`);
    }
  });

  test('client linkColor does not override a link that already sets its own color (e.g. a stamped button)', () => {
    const c = makeCampaign({ sourceId: 'fw' });
    c.base.bodyHtml = '<p><a href="xlinkx">▶ CHIP IN NOW</a></p>';
    const html = render(c, 'HF');
    // The stamped button's own white-on-red styling must win, not FW's link color.
    assert.match(html, /background-color:#c8102e[^"]*color:#ffffff/);
  });

  test('clients without linkColor are unaffected (no inline color added, no regression)', () => {
    const c = makeCampaign(); // omg — no linkColor set
    c.base.bodyHtml = '<p><a href="xlink35x">Give $35 now</a> to help.</p>';
    const html = render(c, 'HF');
    assert.doesNotMatch(html, /href="[^"]*"[^>]*style="color:/, 'no inline color injected for a client with no linkColor');
  });

  test('preview text: explicit base.previewText always wins', () => {
    const c = makeCampaign();
    c.base.previewText = 'A hand-written preheader line.';
    c.base.subjects = [{ id: 's1', text: 'Totally different subject line', source: 'extracted' }];
    c.base.defaultSubjectId = 's1';
    const html = render(c, 'HF');
    assert.match(html, /A hand-written preheader line\./);
    // Subject legitimately still appears elsewhere (the <title> tag) — just
    // shouldn't be what's driving the preheader snippet itself.
    const preheader = html.match(/<div id="pt"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
    assert.doesNotMatch(preheader, /Totally different subject line/);
  });

  test('preview text: never falls back to the subject line — pulls from body copy instead', () => {
    const c = makeCampaign();
    c.base.previewText = '';
    c.base.subjects = [{ id: 's1', text: 'The subject line, distinct from body', source: 'extracted' }];
    c.base.defaultSubjectId = 's1';
    c.base.bodyHtml = '<p>An election judge looked me dead in the eye and said <strong>you are the ID</strong>.</p>';
    const html = render(c, 'HF');
    assert.match(html, /you are the ID/, 'pulls from the body\'s bolded hook line');
    // The subject line text should not appear as the preheader content (it's
    // fine if it happens to appear elsewhere, e.g. the <title>, so check the
    // preheader div specifically).
    const preheader = html.match(/<div id="pt"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
    assert.doesNotMatch(preheader, /The subject line, distinct from body/);
  });

  test('preview text: falls back to a generic line only when body is also empty', () => {
    const c = makeCampaign();
    c.base.previewText = '';
    c.base.bodyHtml = '';
    const html = render(c, 'HF');
    assert.match(html, /Support our cause today!/);
  });

  test('preview text: has a generous invisible zero-width-joiner buffer, not repeated &nbsp;', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    assert.doesNotMatch(html, /&nbsp;&nbsp;&nbsp;/, 'old nbsp padding removed');
    assert.ok((html.match(/&zwnj;/g) || []).length >= 100, 'generous zwnj buffer present');
  });

  test('greeting fallback strips Dear prefix and commas', () => {
    assert.equal(normalizeGreetingFallback('Dear Patriot,'), 'Patriot');
    assert.equal(normalizeGreetingFallback('Friend, Patriot'), 'Friend Patriot');
  });

  test('greeting fallback unwraps an already-rendered merge tag instead of mangling it', () => {
    // Regression: an exported [FirstName,fallback=X] tag leaking back into
    // the greeting field used to have its comma stripped, then get wrapped
    // in a second tag by render() — "[FirstName,fallback=[FirstNamefallback=Patriot]]"
    // instead of resolving to a name.
    assert.equal(normalizeGreetingFallback('[FirstName,fallback=Patriot]'), 'Patriot');
    // Already-doubly-nested from before this fix existed still fully unwraps.
    assert.equal(normalizeGreetingFallback('[FirstName,fallback=[FirstNamefallback=Patriot]]'), 'Patriot');
  });

  test('render() never emits a nested merge tag in the greeting', () => {
    const c = makeCampaign();
    c.base.greeting = '[FirstName,fallback=Patriot]';
    const html = render(c, 'HF');
    assert.match(html, /Dear \[FirstName,fallback=Patriot\],/);
    assert.doesNotMatch(html, /fallback=\[FirstName/i, 'no nested merge tag');
  });

  test('P.S. does not double when psHtml already includes P.S. prefix', () => {
    const c = makeCampaign();
    c.base.psHtml = '<p>P.S. Don\'t wait — <a href="xlink50x">give now</a>.</p>';
    const html = render(c, 'HF');
    assert.ok(!html.includes('P.S. P.S.'), 'must not double P.S.');
    assert.match(html, /P\.S\. Don't wait/);
  });

  test('P.S. does not double when psHtml has strong-wrapped prefix', () => {
    const c = makeCampaign();
    c.base.psHtml = '<p><strong>P.S.</strong> Final ask.</p>';
    const html = render(c, 'HF');
    assert.ok(!html.includes('P.S. P.S.'), 'must not double P.S.');
  });

  test('body HTML is included in the output', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    assert.ok(html.includes('Hello and welcome'));
  });

  test('OMG defaults: line 1 is Founder + org, line 2 blank', () => {
    const client = resolveEffectiveClientSignature(CLIENTS.omg, {});
    assert.deepEqual(buildSignatureTextLines(client), [
      "James O'Keefe",
      "Founder, O'Keefe Media Group",
    ]);
    assert.equal(resolveSignatureBlockLine(CLIENTS.omg, {}, 2), '');
  });

  test('signature line 2 stays blank unless explicitly set', () => {
    const client = resolveEffectiveClientSignature(CLIENTS.omg, {
      signatureLine1: "Founder, O'Keefe Media Group",
      signatureLine2: '',
    });
    assert.deepEqual(buildSignatureTextLines(client), [
      "James O'Keefe",
      "Founder, O'Keefe Media Group",
    ]);
  });

  test('stripGreetingSignaturePs removes trailing signature block by sender name', () => {
    const body =
      '<p>Main copy here.</p><p>In Truth,</p><p><img src="sig.png" alt=""></p><p>James O\'Keefe</p><p>Founder, O\'Keefe Media Group</p>';
    const out = stripGreetingSignaturePs(body, { senderName: "James O'Keefe" });
    assert.ok(out.includes('Main copy here'));
    assert.ok(!out.includes('James O\'Keefe'));
  });

  test('dedupeSignatureLines collapses redundant org line', () => {
    const lines = dedupeSignatureLines([
      "James O'Keefe",
      "Founder, O'Keefe Media Group",
      "O'Keefe Media Group",
    ]);
    assert.deepEqual(lines, ["James O'Keefe", "Founder, O'Keefe Media Group"]);
  });

  test('splitBodyAroundRoadblocks keeps mid-body roadblock when wrapper has nested divs', () => {
    const body =
      '<p>Intro</p>' +
      '<div class="video-roadblock" style="text-align:center;">' +
      '<div><a href="x"><img alt="Donation Page" src="x"></a></div></div>' +
      '<p>After</p>';
    const segs = splitBodyAroundRoadblocks(body);
    assert.equal(segs.length, 3);
    assert.equal(segs[0].type, 'html');
    assert.ok(segs[0].content.includes('Intro'));
    assert.equal(segs[1].type, 'roadblock');
    assert.equal(segs[2].type, 'html');
    assert.ok(segs[2].content.includes('After'));
  });

  test('render places roadblock after intro copy, not under greeting only', () => {
    const c = makeCampaign();
    c.base.bodyHtml =
      '<p>Intro paragraph.</p>' +
      '<div class="video-roadblock" style="text-align:center;margin:16px 0;">' +
      '<a href="xlink35x"><img alt="Donation Page" src="https://example.com/x.png" width="582"></a></div>' +
      '<p>More copy.</p>';
    const html = render(c, 'HF');
    const introPos = html.indexOf('Intro paragraph');
    const morePos = html.indexOf('More copy');
    const imgPos = html.indexOf('example.com/x.png');
    assert.ok(introPos > 0 && imgPos > introPos, 'graphic after intro');
    assert.ok(morePos > imgPos, 'copy after graphic');
  });

  test('auto-injected placeholder roadblock (no graphic in body yet) lands after the first paragraph, not before it', () => {
    const c = makeCampaign();
    c.base.bodyHtml = '<p>First hook line.</p><p>Second paragraph of the pitch.</p>';
    const html = render(c, 'HF');
    const greetPos = html.indexOf('Dear ');
    const hookPos = html.indexOf('First hook line');
    const placeholderPos = html.indexOf('alt="Donation Page"');
    const secondPos = html.indexOf('Second paragraph of the pitch');
    assert.ok(greetPos < hookPos, 'greeting comes before body copy');
    assert.ok(hookPos < placeholderPos, 'first paragraph renders before the placeholder graphic');
    assert.ok(placeholderPos < secondPos, 'placeholder graphic sits between the two paragraphs, not after both');
  });

  test('auto-injected placeholder falls back to top-of-body when there is no paragraph to split on', () => {
    const c = makeCampaign();
    c.base.bodyHtml = 'Body with no paragraph tags at all.';
    const html = render(c, 'HF');
    const greetPos = html.indexOf('Dear ');
    const placeholderPos = html.indexOf('alt="Donation Page"');
    const bodyPos = html.indexOf('Body with no paragraph tags');
    assert.ok(greetPos < placeholderPos, 'greeting still comes first');
    assert.ok(placeholderPos < bodyPos, 'falls back to leading the body when there is nothing to split on');
  });

  test('hero-led: default (heroLed unset) still renders the client logo', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    assert.match(html, /omg-shadow-header-400px\.png/, 'client logo still present by default');
  });

  test('hero-led: heroLed=true stacks the client logo below the hero, both before the greeting', () => {
    const c = makeCampaign();
    c.graphic.heroLed = true;
    const html = render(c, 'HF');
    const heroPos = html.indexOf('alt="Donation Page"');
    const logoPos = html.indexOf('omg-shadow-header-400px.png');
    const greetPos = html.indexOf('Dear ');
    assert.ok(heroPos > 0, 'hero graphic present');
    assert.ok(logoPos > 0, 'client logo still present when hero-led');
    assert.ok(heroPos < logoPos, 'hero renders above the logo');
    assert.ok(logoPos < greetPos, 'logo renders before the greeting');
  });

  test('hero-led: an existing body roadblock is promoted to the hero slot, not duplicated', () => {
    const c = makeCampaign();
    c.graphic.heroLed = true;
    c.base.bodyHtml =
      '<p>Intro paragraph.</p>' +
      '<div class="video-roadblock" style="text-align:center;margin:16px 0;">' +
      '<a href="xlink35x"><img alt="Donation Page" src="https://example.com/hero.png" width="582"></a></div>' +
      '<p>More copy.</p>';
    const html = render(c, 'HF');
    assert.equal((html.match(/hero\.png/g) || []).length, 1, 'graphic appears exactly once');
    const heroPos = html.indexOf('hero.png');
    const greetPos = html.indexOf('Dear ');
    const introPos = html.indexOf('Intro paragraph');
    assert.ok(heroPos > 0 && heroPos < greetPos, 'promoted graphic renders before the greeting, not in the body');
    assert.ok(introPos > greetPos, 'body copy still follows the greeting');
  });

  test('hero-led: applies on sidebar layouts too — hero is a header-level choice, not tied to video/roadblock', () => {
    const c = makeCampaign({ type: 'sidebar' });
    c.graphic.heroLed = true;
    const html = render(c, 'HF');
    const heroPos = html.indexOf('alt="Donation Page"');
    const logoPos = html.indexOf('omg-shadow-header-400px.png');
    const greetPos = html.indexOf('Dear ');
    assert.ok(heroPos > 0, 'hero graphic present on a sidebar-type campaign');
    assert.ok(logoPos > 0, 'client logo still present, stacked below the hero');
    assert.ok(heroPos < logoPos && logoPos < greetPos, 'hero, then logo, then greeting');
    assert.doesNotMatch(html, /align="right"/, 'no separate auto-injected sidebar image — the hero already carries the graphic');
  });

  test('hero-led with a distinct graphic.heroUrl: hero AND the body\'s own sidebar image both render', () => {
    const c = makeCampaign({ type: 'sidebar' });
    c.graphic.heroLed = true;
    c.graphic.heroUrl = 'https://example.com/fw-fauci-fifth-hero.png';
    c.graphic.ftpUrl = 'https://example.com/fw-fauci-fifth-stat.png';
    c.graphic.isPlaceholder = false;
    const html = render(c, 'HF');
    const heroPos = html.indexOf('fw-fauci-fifth-hero.png');
    const logoPos = html.indexOf('omg-shadow-header-400px.png');
    const greetPos = html.indexOf('Dear ');
    const sidebarPos = html.indexOf('fw-fauci-fifth-stat.png');
    assert.ok(heroPos > -1, 'distinct hero image present');
    assert.ok(logoPos > heroPos && logoPos < greetPos, 'logo still stacked between hero and greeting');
    assert.ok(sidebarPos > greetPos, 'separate sidebar image still auto-injected into the body, after the greeting');
    assert.match(html, /align="right"[^>]*fw-fauci-fifth-stat\.png|fw-fauci-fifth-stat\.png[^>]*align="right"/, 'body image is right-floated sidebar style');
  });

  test('hero-led with heroUrl on a roadblock (video) campaign: hero AND the body roadblock both render', () => {
    const c = makeCampaign();
    c.graphic.heroLed = true;
    c.graphic.heroUrl = 'https://example.com/fw-fauci-fifth-hero.png';
    c.base.bodyHtml = '<p>First line.</p><p>Second line.</p>';
    const html = render(c, 'HF');
    const heroPos = html.indexOf('fw-fauci-fifth-hero.png');
    const greetPos = html.indexOf('Dear ');
    const firstPos = html.indexOf('First line');
    // The hero and the body roadblock both use the placeholder's standard
    // "Donation Page" alt text, so search for the body's copy specifically —
    // the first one after the greeting, not the hero's (which sits before it).
    const roadblockPos = html.indexOf('alt="Donation Page"', greetPos);
    const secondPos = html.indexOf('Second line');
    assert.equal((html.match(/alt="Donation Page"/g) || []).length, 2, 'both hero and body roadblock present');
    assert.ok(heroPos > -1 && heroPos < greetPos, 'distinct hero renders before the greeting');
    assert.ok(firstPos < roadblockPos && roadblockPos < secondPos, 'body roadblock still auto-injects after the first paragraph');
  });

  test('hero-led with heroOnly: hero renders, body gets no auto-injected image at all', () => {
    const c = makeCampaign();
    c.graphic.heroLed = true;
    c.graphic.heroOnly = true;
    c.graphic.heroUrl = 'https://example.com/fw-fauci-fifth-hero.png';
    c.base.bodyHtml = '<p>First line.</p><p>Second line.</p>';
    const html = render(c, 'HF');
    assert.equal((html.match(/alt="Donation Page"/g) || []).length, 1, 'only the hero image, no body image');
    assert.doesNotMatch(html, /align="right"/, 'no sidebar image either');
    assert.match(html, /fw-fauci-fifth-hero\.png/, 'hero itself still renders');
  });

  test('hero-led: AM variant still shows the list sponsor bar, plus hero and logo stacked below it', () => {
    const c = makeCampaign();
    c.graphic.heroLed = true;
    const html = render(c, 'AM', { destId: 'ic' });
    const sponsorPos = html.indexOf('Independent Citizen');
    const heroPos = html.indexOf('alt="Donation Page"');
    const logoPos = html.indexOf('omg-shadow-header-400px.png');
    assert.ok(sponsorPos > -1, 'IC sponsor bar still present');
    assert.ok(sponsorPos < heroPos, 'sponsor bar renders above the hero');
    assert.ok(heroPos < logoPos, 'hero renders above the logo');
  });

  test('P.S. is rendered inline (no bold, no separator) when psHtml is non-empty', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    // P.S. is plain text inside the same <p>, NOT bolded.
    assert.ok(!html.includes('<strong>P.S.</strong>'), 'P.S. must not be bolded');
    assert.match(html, /P\.S\. /);
    assert.ok(html.includes('give now'));
    // Make sure we didn't keep a horizontal-rule separator above the P.S.
    assert.ok(!/border-top:[^;]*P\.S\./i.test(html), 'no separator line before P.S.');
  });

  test('P.S. block is omitted entirely when psHtml is empty', () => {
    const c = makeCampaign();
    c.base.psHtml = '';
    const html = render(c, 'HF');
    assert.ok(!/P\.S\. /.test(html));
  });

  test('xlink placeholders resolve to real proposed donate URLs', () => {
    const c = makeCampaign();
    const html = render(c, 'HF');
    // Bare xlinkx and xlinkNx should both have been substituted with real URLs.
    assert.ok(!html.includes('xlink35x'), 'xlink35x should be resolved away');
    assert.ok(!html.includes('xlink50x'), 'xlink50x should be resolved away');
    assert.ok(!/href=["']xlinkx["']/.test(html), 'bare xlinkx should be resolved');
    // OMG → Anedot. Body had xlink35x and xlink50x — both should hit the OMG anedot account.
    assert.match(html, /secure\.anedot\.com\/okeefemediagroup\/.+amount=35/);
    assert.match(html, /secure\.anedot\.com\/okeefemediagroup\/.+amount=50/);
    // HF utm bits — house file routing.
    // utm_campaign is ALWAYS 'mb' app-wide for campaigns we generate — the
    // medium carries the routing distinction (hf/ohf/mb/3p), not the campaign.
    assert.match(html, /utm_medium=hf/);
    assert.match(html, /utm_campaign=am/);
    // Slug appears in path with the omg- prefix
    assert.match(html, /omg-cash-for-sigs-hf/);
  });

  test('FW donate URLs point at freedomwatch.revv.co (mid-migration off revv, not anedot)', () => {
    const c = makeCampaign({ sourceId: 'fw', slug: 'remember-the-trucks' });
    const html = render(c, 'HF');
    assert.match(html, /https:\/\/freedomwatch\.revv\.co\/fw-remember-the-trucks-hf/);
    assert.doesNotMatch(html, /secure\.anedot\.com\/fw\//, 'not on the anedot default until FW\'s account is live');
  });

  test('unsub header stays generic on prospect (AM) sends even for a client with unsubHeaderHtml — IC/TLD, never brand-specific', () => {
    const c = makeCampaign({ sourceId: 'fw' });
    const hf = render(c, 'HF');
    const ic = render(c, 'AM', { destId: 'ic' });
    const tld = render(c, 'AM', { destId: 'tld' });
    assert.match(hf, /Not interested in Freedom Watch updates/, 'HF still gets FW\'s own unsub copy');
    assert.match(ic, /We appreciate your subscription to our alerts and updates/, 'IC always gets the generic list copy');
    assert.doesNotMatch(ic, /Freedom Watch updates/, 'no brand-specific text on a prospect send');
    assert.match(tld, /We appreciate your subscription to our alerts and updates/, 'TLD always gets the generic list copy');
    assert.doesNotMatch(tld, /Freedom Watch updates/, 'no brand-specific text on a prospect send');
  });

  test('AM variant URLs use mb routing + IC/TLD destId opt', () => {
    const c = makeCampaign();
    const ic = render(c, 'AM', { destId: 'ic' });
    const tld = render(c, 'AM', { destId: 'tld' });
    // Both render the AM suffix on the donate path
    assert.match(ic, /omg-cash-for-sigs-am/);
    assert.match(tld, /omg-cash-for-sigs-am/);
    assert.match(ic, /utm_campaign=am/);
    assert.match(ic, /utm_medium=ic/);
    assert.match(tld, /utm_medium=tld/);
    // List-specific sponsor bars: IC shows the IC wordmark, TLD shows the TLD logo.
    assert.ok(ic.includes('IC_wordmark-main.png'), 'IC sponsor bar uses IC wordmark');
    assert.ok(tld.includes('TLD-Logo-v2.png'), 'TLD sponsor bar uses TLD logo');
    // List-specific footers: IC has white-bg footer with #4230fe link;
    // TLD has dark-bg footer with hsl(220,100%,70%) link.
    assert.match(ic, /&copy; 2026 Independent Citizen/);
    assert.match(tld, /&copy; 2026 The Liberty Dispatch/);
  });

  test('3P variant URLs include the 3P code in path + utm_medium', () => {
    const c = makeCampaign();
    const html = render(c, '3P', { threePCode: 'BMD' });
    assert.match(html, /omg-cash-for-sigs-am-bmd/);
    assert.match(html, /utm_medium=bmd/);
    assert.match(html, /utm_campaign=am/);
  });
});

describe('render() — variant overrides', () => {
  test('overrides win over base', () => {
    const c = makeCampaign();
    setVariantOverride(c, 'HF', {
      bodyHtml: '<p>HF-specific copy</p>',
    });
    approveVariant(c, 'HF');

    const hfHtml = render(c, 'HF');
    assert.ok(hfHtml.includes('HF-specific copy'));
    assert.ok(!hfHtml.includes('Hello and welcome'));

    // AM still gets base content
    const mbHtml = render(c, 'AM');
    assert.ok(mbHtml.includes('Hello and welcome'));
    assert.ok(!mbHtml.includes('HF-specific copy'));
  });

  test('greeting override is reflected in rendered greeting line', () => {
    const c = makeCampaign();
    setVariantOverride(c, 'AM', { greeting: 'Friend' });
    const html = render(c, 'AM');
    assert.match(html, /\[FirstName,fallback=Friend\]/);
  });
});

describe('render() — LG-OMG OHF routing', () => {
  test('body paragraphs get inline margin styles for email-client parity', () => {
    const c = makeCampaign();
    c.base.bodyHtml = '<p>First</p><p>Second</p>';
    const html = render(c, 'HF');
    assert.match(html, /margin:0 0 1em/);
    assert.match(html, /margin-top:0/);
  });

  test('OHF variant on LG-OMG renders against OMG house file', () => {
    const c = createCampaign({
      slug: 'big-flight',
      sourceId: 'lg_omg',
      sourceKind: 'client',
      type: 'video',
    });
    c.base.subjects = [{ id: 's1', text: 'Test', source: 'extracted' }];
    c.base.bodyHtml = '<p>OHF body</p>';

    // OHF should resolve through cross-house path (omg_hf is a HOUSE list,
    // so no list sponsor bar should appear).
    const html = render(c, 'OHF');
    assert.ok(!/from our sponsor/i.test(html), 'OHF target is house, no sponsor bar');
    assert.ok(!html.includes('IC_wordmark-main.png'));
    assert.ok(!html.includes('TLD-Logo-v2.png'));
    assert.ok(html.includes('OHF body'));
  });

  // The house footer is COMPLIANCE chrome: it must name whoever owns the list
  // being mailed. OHF mails OMG's house file, so an LG-OMG creative sent there
  // has to carry OMG's postal address — not Liberty Guard's. These two ran with
  // Liberty Guard's address on both variants until the destList.owner fix.
  const lgOmgCampaign = () => {
    const c = createCampaign({ slug: 'joint-flight', sourceId: 'lg_omg', sourceKind: 'client' });
    c.base.subjects = [{ id: 's1', text: 'Test', source: 'extracted' }];
    c.base.bodyHtml = '<p>Joint body</p>';
    return c;
  };

  test('OHF carries OMG address, HF carries Liberty Guard address', () => {
    const c = lgOmgCampaign();

    const ohf = render(c, 'OHF');
    assert.ok(ohf.includes('Transparency 1'), 'OHF shows OMG entity');
    assert.ok(ohf.includes('West Palm Beach, FL 33401'), 'OHF shows OMG address');
    assert.ok(!ohf.includes('Liberty Guard, Inc.'), 'OHF must not show the LG address');

    const hf = render(c, 'HF');
    assert.ok(hf.includes('Liberty Guard, Inc.'), 'HF shows LG entity');
    assert.ok(hf.includes('Atlanta, GA 30339'), 'HF shows LG address');
    assert.ok(!hf.includes('Transparency 1'), 'HF must not show the OMG address');
  });

  test('OHF keeps the LG-OMG creative branding — only the address swaps', () => {
    const ohf = render(lgOmgCampaign(), 'OHF');
    // Brand chrome follows the creative's client, not the destination list.
    assert.ok(ohf.includes('ffd1d648-9dbd-4c3c-af55'), 'LG-OMG header logo stays');
    assert.ok(!ohf.includes('omg-shadow-header'), 'does not swap in the OMG logo');
    assert.ok(!ohf.includes('omg-metallic-footer'), 'does not swap in the OMG metallic banner');
  });

  test("a plain client's HF is unaffected by the house-owner lookup", () => {
    const omg = createCampaign({ slug: 'solo', sourceId: 'omg', sourceKind: 'client' });
    omg.base.bodyHtml = '<p>b</p>';
    assert.ok(render(omg, 'HF').includes('Transparency 1'));

    const lg = createCampaign({ slug: 'solo', sourceId: 'lg', sourceKind: 'client' });
    lg.base.bodyHtml = '<p>b</p>';
    const lgHtml = render(lg, 'HF');
    assert.ok(lgHtml.includes('Liberty Guard, Inc.'));
    assert.ok(lgHtml.includes('2120 Powers Ferry Road, Suite 125'));
  });

  test('the Liberty Guard address is current in every place it renders', () => {
    // It used to live in three hand-copied strings; a stale one shipped.
    for (const [sourceId, variant] of [['lg', 'HF'], ['lg_omg', 'HF']]) {
      const c = createCampaign({ slug: 'addr', sourceId, sourceKind: 'client' });
      c.base.bodyHtml = '<p>b</p>';
      const html = render(c, variant);
      assert.ok(!/PO Box 70006|Marietta/.test(html), `${sourceId} ${variant} still has the old LG address`);
    }
  });
});

describe('render() — recurring (monthly) xlink tokens', () => {
  const c = () => {
    const x = createCampaign({ slug: 'monthly', sourceId: 'omg', sourceKind: 'client' });
    x.base.subjects = [{ id: 's1', text: 'T', source: 'extracted' }];
    return x;
  };
  const urlFor = (bodyHtml, label) => {
    const x = c();
    x.base.bodyHtml = bodyHtml;
    const html = render(x, 'HF', { includeFullDocument: false });
    const re = new RegExp('href="(https://secure[^"]+)"[^>]*>(?:<[^>]+>)*\\s*' + label, 'i');
    const m = html.match(re);
    assert.ok(m, `no resolved link found for ${label}`);
    return new URL(m[1].replace(/&amp;/g, '&'));
  };

  test('xlinkxrecurring adds frequency=monthly at the default amount', () => {
    const u = urlFor('<p><a href="xlinkxrecurring">Give monthly</a></p>', 'Give monthly');
    assert.equal(u.searchParams.get('frequency'), 'monthly');
    assert.equal(u.searchParams.get('amount'), '35');
  });

  test('xlinkNxrecurring keeps BOTH the amount and the monthly frequency', () => {
    // The stamping pipeline used to re-derive the href from the label and drop
    // the recurring marker, quietly turning a monthly ask into a one-time gift.
    const u = urlFor('<p><a href="xlink25xrecurring">$25 a month</a></p>', '\\$25 a month');
    assert.equal(u.searchParams.get('amount'), '25');
    assert.equal(u.searchParams.get('frequency'), 'monthly');
  });

  test('one-time tokens never get a frequency param', () => {
    for (const [body, label] of [
      ['<p><a href="xlinkx">Chip in now</a></p>', 'Chip in now'],
      ['<p><a href="xlink50x">Give $50</a></p>', 'Give \\$50'],
    ]) {
      assert.equal(urlFor(body, label).searchParams.get('frequency'), null, label);
    }
  });

  test('a recurring token leaves no literal text behind in the output', () => {
    const x = c();
    x.base.bodyHtml = '<p><a href="xlinkxrecurring">Monthly</a></p>';
    const html = render(x, 'HF', { includeFullDocument: false });
    // Strip resolved URLs, then nothing xlink-ish may remain.
    const withoutUrls = html.replace(/https:\/\/[^"']+/g, '');
    assert.ok(!/xlink/i.test(withoutUrls), 'unresolved xlink token left in output');
    assert.ok(!/recurring/i.test(withoutUrls), 'stranded "recurring" suffix left in output');
  });

  test('recurring survives sanitize + the full body pipeline', () => {
    const x = c();
    x.base.bodyHtml = '<p><a href="xlink25xrecurring"><strong>DONATE $25 MONTHLY</strong></a></p>';
    const html = render(x, 'HF', { includeFullDocument: false });
    assert.ok(/frequency=monthly/.test(html), 'sanitize/stamping dropped the recurring token');
    assert.ok(/amount=25/.test(html));
  });
});

describe('render() — client URL + rebuilt house footer', () => {
  test('logo href falls back to the artist Client URL when the CTA is still an xlink', () => {
    assert.equal(resolveHeaderHref('xlink-stream', CLIENTS.mira), 'https://mira.aftertone.demo');
    assert.equal(
      resolveHeaderHref('https://go.aftertone.demo/mira-show-hf?cta=stream', CLIENTS.mira),
      'https://go.aftertone.demo/mira-show-hf?cta=stream',
    );
  });

  test('rebuilds mailing footer when houseFooterHtml is missing or stale', () => {
    const saved = CLIENTS.mira.houseFooterHtml;
    CLIENTS.mira.houseFooterHtml = '';
    try {
      const c = createCampaign({ slug: 'mira-footer', sourceId: 'mira', sourceKind: 'client' });
      c.base.bodyHtml = '<p>Hello from the road.</p>';
      const html = render(c, 'HF', { includeFullDocument: false });
      assert.match(html, /Mira Vale<br>PO Box 2046<br>Studio 4<br>Los Angeles, CA/);
      assert.match(html, /&copy; 2026 Mira Vale · Aftertone Media/);
      assert.match(html, /You're receiving this because you subscribed to Mira Vale updates from Aftertone Media/);
      assert.match(html, /href="\[webversion\]"/);
      assert.match(html, /<strong><a href="\[unsubscribe\]"/);
      assert.doesNotMatch(html, /c\/o Aftertone Media/);
    } finally {
      CLIENTS.mira.houseFooterHtml = saved;
    }
  });
});

describe('render() — error handling', () => {
  test('throws on unknown sourceId', () => {
    const c = makeCampaign();
    c.sourceId = 'bogus_client';
    assert.throws(() => render(c, 'HF'), /unknown sourceId/);
  });
});

// ──────────────────────────────────────────────────────────────────────────
// Summary
// ──────────────────────────────────────────────────────────────────────────

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  console.log('\nFailures:');
  for (const { name, err } of failures) {
    console.log(`  - ${name}`);
    console.log(`    ${err.stack ?? err.message}`);
  }
  process.exit(1);
}
