import assert from 'node:assert/strict';
import {
  lintCaption,
  splitCaptionLines,
  draftGraphicCaptions,
  CAPTION_DEFAULTS,
} from '../src/tools/graphic-caption.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}\n      ${err.message}`); }
}
function describe(label, fn) { console.log(`\n${label}`); fn(); }

describe('lintCaption', () => {
  test('flags a line over the character limit', () => {
    const r = lintCaption('THIS LINE IS WAY TOO LONG FOR THE BOX / LISTEN NOW', { maxChars: 12, maxLines: 2 });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => /clip/.test(i)));
  });
  test('accepts a fitting two-line caption', () => {
    const r = lintCaption('OUT FRIDAY / LISTEN NOW', { maxChars: 28, maxLines: 2 });
    assert.equal(r.ok, true);
  });
});

describe('draftGraphicCaptions', () => {
  test('respects max lines and puts CTA last', () => {
    const out = draftGraphicCaptions({
      mustHaves: 'Midnight Static',
      cta: 'Listen now',
      maxChars: CAPTION_DEFAULTS.maxChars,
      maxLines: 2,
    });
    assert.equal(out.options.length, 3);
    const lines = splitCaptionLines(out.options[0]);
    assert.ok(lines.length <= 2);
    assert.match(lines.at(-1), /LISTEN NOW/);
    assert.equal(lintCaption(out.options[0]).ok, true);
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
