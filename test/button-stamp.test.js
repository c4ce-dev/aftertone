import assert from 'node:assert/strict';
import {
  buildEmailButtonHtml,
  buildAmountGridHtml,
  findButtonCandidates,
  stampDonateButtons,
  repairLinklessCtaParagraphs,
  countUnstampedXlinks,
  shouldBecomeYellowButton,
  removeEmptyParagraphs,
} from '../src/campaign/button-stamp.js';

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

console.log('\nbutton-stamp');

test('buildEmailButtonHtml uses yellow CTA styling', () => {
  const html = buildEmailButtonHtml('xlink35x', 'Donate $35');
  assert.match(html, /#f7cb00/);
  assert.match(html, /xlink35x/);
  assert.match(html, /Donate \$35/);
});

test('buildEmailButtonHtml honors a client theme override', () => {
  const html = buildEmailButtonHtml('xlinkx', 'Donate', { buttonColor: '#c8102e', buttonTextColor: '#ffffff' });
  assert.match(html, /background-color:#c8102e/);
  assert.match(html, /color:#ffffff/);
  assert.doesNotMatch(html, /#f7cb00/);
});

test('buildAmountGridHtml defaults to $25/$50/$100 + OTHER, yellow theme', () => {
  const html = buildAmountGridHtml();
  assert.match(html, /\$25/);
  assert.match(html, /\$50/);
  assert.match(html, /\$100/);
  assert.match(html, /OTHER/);
  assert.equal((html.match(/#f7cb00/g) || []).length, 3, 'three preset tiles get the theme color');
  assert.match(html, /bgcolor="#292c34"/, 'OTHER tile is always the neutral dark');
  assert.match(html, /href="xlink25x"/);
  assert.match(html, /href="xlink50x"/);
  assert.match(html, /href="xlink100x"/);
  assert.match(html, /href="xlinkx"/, 'OTHER links to a bare xlinkx');
});

test('buildAmountGridHtml uses the client theme for preset tiles, not OTHER', () => {
  const html = buildAmountGridHtml([25, 50, 100], { buttonColor: '#c8102e', buttonTextColor: '#ffffff' });
  assert.equal((html.match(/bgcolor="#c8102e"/g) || []).length, 3, 'only the 3 preset tiles get the red theme');
  assert.equal((html.match(/bgcolor="#292c34"/g) || []).length, 1, 'exactly one OTHER tile stays neutral dark');
});

test('buildAmountGridHtml supports a custom amount list', () => {
  const html = buildAmountGridHtml([10, 20]);
  assert.match(html, /\$10/);
  assert.match(html, /\$20/);
  assert.doesNotMatch(html, /\$25/);
  assert.match(html, /width="33%"/, '2 amounts + OTHER = 3 columns');
});

test('findButtonCandidates detects standalone donate paragraph', () => {
  const html = '<p><a href="xlinkx">▶ DONATE NOW</a></p>';
  const c = findButtonCandidates(html);
  assert.equal(c.length, 1);
  assert.ok(c[0].score >= 3);
});

test('stampDonateButtons converts first ▶ paragraph to button', () => {
  const html = '<p><strong><a href="xlinkx">▶ DONATE NOW</a></strong></p><p>More copy.</p>';
  const { html: out, stamped } = stampDonateButtons(html, { maxButtons: 1 });
  assert.equal(stamped, 1);
  assert.match(out, /#f7cb00/);
  assert.match(out, /DONATE NOW/);
});

test('stampDonateButtons keeps second ▶ as bold inline link', () => {
  const html = [
    '<p><a href="xlinkx"><strong>▶ CLOSE THE GAP</strong></a></p>',
    '<p><a href="xlinkx"><strong>▶ MATCH YOUR GIFT</strong></a></p>',
  ].join('');
  const { html: out, stamped } = stampDonateButtons(html, { maxButtons: 1 });
  assert.equal(stamped, 1);
  assert.equal((out.match(/#f7cb00/g) || []).length, 1);
  assert.match(out, /MATCH YOUR GIFT/);
  assert.match(out, /<a[^>]*href="xlinkx"[^>]*><strong>[\s\S]*MATCH YOUR GIFT/);
});

test('stampDonateButtons handles ▶ prefix outside bold link', () => {
  const html = '<p>▶ <strong><a href="xlinkx">MATCH YOUR GIFT BEFORE MIDNIGHT</a></strong></p>';
  const { html: out, stamped } = stampDonateButtons(html, { maxButtons: 1 });
  assert.equal(stamped, 1);
  assert.match(out, /#f7cb00/);
  assert.match(out, /MATCH YOUR GIFT BEFORE MIDNIGHT/);
});

test('does not stamp narrative match-expires line', () => {
  const html = '<p><a href="xlinkx">Tonight at midnight, the match expires.</a></p>';
  const { html: out, stamped } = stampDonateButtons(html);
  assert.equal(stamped, 0);
  assert.doesNotMatch(out, /#f7cb00/);
});

test('repairLinklessCtaParagraphs wraps ▶ line as inline link not button', () => {
  const html = '<p><strong>▶ CLOSE THE GAP — MATCH ENDS MIDNIGHT SUNDAY</strong></p>';
  const out = repairLinklessCtaParagraphs(html);
  assert.doesNotMatch(out, /#f7cb00/);
  assert.match(out, /href="xlinkx"/);
  assert.match(out, /CLOSE THE GAP/);
});

test('inline CTA inside P.S. prose stays a link not button', () => {
  const html = '<p>P.S. The DOJ used our footage. <a href="xlinkx">▶ MATCH MY GIFT</a></p>';
  const { html: out, stamped } = stampDonateButtons(html);
  assert.equal(stamped, 0);
  assert.doesNotMatch(out, /#f7cb00/);
  assert.match(out, /MATCH MY GIFT/);
});

test('does not stamp inline give now inside prose', () => {
  const html = '<p>Please help. <a href="xlinkx">give now</a></p>';
  const { html: out, stamped } = stampDonateButtons(html);
  assert.equal(stamped, 0);
  assert.doesNotMatch(out, /#f7cb00/);
});

test('does not stamp long narrative P.S. prose as button', () => {
  const html = '<p><strong>P.S.</strong> There is a man sitting at a desk who has no idea about the wire. Help us pay for the release.</p><p><a href="xlinkx"><strong>▶ MATCH MY GIFT</strong></a></p>';
  const { html: out } = stampDonateButtons(repairLinklessCtaParagraphs(html), { maxButtons: 1 });
  const psPara = out.match(/<p><strong>P\.S\.<\/strong>[\s\S]*?<\/p>/)[0];
  assert.doesNotMatch(psPara, /#f7cb00/);
  assert.match(out, /#f7cb00/);
  assert.match(out, /MATCH MY GIFT/);
});

test('pass leaves inline dollar amounts as links not buttons', () => {
  const html = '<p>Give <a href="xlink35x">$35</a> today.</p>';
  const { html: out, stamped } = stampDonateButtons(html);
  assert.equal(stamped, 0);
  assert.match(out, /href="xlink35x">\$35<\/a>/);
});

test('countUnstampedXlinks drops after inline bold wrap', () => {
  const html = '<p><a href="xlinkx"><strong>▶ GIVE NOW</strong></a></p>';
  assert.ok(countUnstampedXlinks(html) === 0);
});

test('shouldBecomeYellowButton rejects prose without ▶', () => {
  assert.equal(shouldBecomeYellowButton({
    plainText: 'Tonight at midnight, the match expires.',
    paragraphOnly: true,
    maxButtons: 2,
  }), false);
});

test('removeEmptyParagraphs strips blanks above and below a button', () => {
  const html = [
    '<p>I stayed up all night.</p>',
    '<p>&nbsp;</p>',
    '<div style="text-align:center;margin:16px 0;"><a href="xlink35x" style="background-color:#f7cb00;">CHIP IN $35</a></div>',
    '<p>&nbsp;</p>',
    '<p>This week...</p>',
  ].join('');
  const out = removeEmptyParagraphs(html);
  assert.equal((out.match(/&nbsp;/g) || []).length, 0);
  assert.match(out, /night\.<\/p><div style="text-align:center/);
  assert.match(out, /<\/div><p>This week/);
});

test('removeEmptyParagraphs handles margin style, <br>, and nested tags', () => {
  const html = [
    '<p style="margin:0 0 1em;">&nbsp;</p>',
    '<p style="margin:0 0 1em;"><br></p>',
    '<p><strong>&nbsp;</strong></p>',
    '<p>   \n  </p>',
    '<p>Real copy.</p>',
  ].join('');
  const out = removeEmptyParagraphs(html);
  assert.equal(out, '<p>Real copy.</p>');
});

test('removeEmptyParagraphs strips every blank, not just ones near buttons', () => {
  const html = '<p>Copy one.</p><p>&nbsp;</p><p>Copy two.</p>';
  assert.equal(removeEmptyParagraphs(html), '<p>Copy one.</p><p>Copy two.</p>');
});

test('removeEmptyParagraphs keeps paragraphs that contain an image', () => {
  const html = '<p><img align="right" alt="Donation Page" src="x.png"></p>';
  assert.equal(removeEmptyParagraphs(html), html);
});

test('removeEmptyParagraphs is idempotent', () => {
  const html = '<p>&nbsp;</p><div style="text-align:center;margin:16px 0;"><a href="xlinkx">GIVE</a></div><p>&nbsp;</p>';
  const once = removeEmptyParagraphs(html);
  const twice = removeEmptyParagraphs(once);
  assert.equal(once, twice);
  assert.doesNotMatch(once, /<p[^>]*>(?:\s|&nbsp;)*<\/p>/i);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
