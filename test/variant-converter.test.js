import assert from 'node:assert/strict';
import {
  VARIANT_DESTINATIONS,
  convertHtmlForDestination,
  convertHtmlForDestinations,
  validateVariantHtml,
  buildVariantFilename,
} from '../src/tools/variant-converter.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}\n      ${err.message}`); }
}
function describe(label, fn) { console.log(`\n${label}`); fn(); }

const SAMPLE = `<!DOCTYPE html><html><head><title>Support Mira</title></head>
<body>
<p>Please read the update below from our sponsor, Mira Vale.</p>
<p>Midnight Static is out Friday. <a href="https://mira.aftertone.demo/listen?utm_campaign=am&utm_medium=setlist">Listen</a></p>
<a href="[unsubscribe]">unsub</a>
</body></html>`;

describe('variant destinations', () => {
  test('three music publications', () => {
    assert.deepEqual(VARIANT_DESTINATIONS.map((d) => d.id), ['setlist', 'bside', 'backstage']);
  });
});

describe('convertHtmlForDestination', () => {
  test('stamps Backstage branding, footer, and tracking', () => {
    const { html, report } = convertHtmlForDestination(SAMPLE, 'backstage');
    assert.match(html, /BACKSTAGE/);
    assert.match(html, /Unsubscribe/);
    assert.match(html, /utm_medium=backstage/);
    assert.equal(report.destId, 'backstage');
    assert.equal(validateVariantHtml(html, 'backstage').length, 0);
  });

  test('Setlist and B-Side variants differ', () => {
    const all = convertHtmlForDestinations(SAMPLE);
    assert.match(all.setlist.html, /THE SETLIST/);
    assert.match(all.bside.html, /B-SIDE/);
    assert.notEqual(all.setlist.html, all.bside.html);
  });
});

describe('buildVariantFilename', () => {
  test('uses slug + dest + date', () => {
    assert.equal(buildVariantFilename({ slug: 'Midnight-Static', destId: 'setlist', dateStr: '2026-10-20' }), 'midnight-static_setlist_2026-10-20.html');
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
