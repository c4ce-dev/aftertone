// test/sanitize.test.js — body link sanitizer

import assert from 'node:assert/strict';
import { sanitizeBodyLinks, sanitizeCampaignBody, summarizeLinkReport } from '../src/campaign/sanitize.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}\n      ${err.message}`); }
}
function describe(label, fn) { console.log(`\n${label}`); fn(); }

describe('sanitizeBodyLinks — placeholders are preserved', () => {
  test('xlinkx is left alone', () => {
    const { html, report } = sanitizeBodyLinks('<p><a href="xlinkx">give</a></p>');
    assert.match(html, /href="xlinkx"/);
    assert.equal(report.donationLinksConverted, 0);
  });
  test('xlinkNx (e.g. xlink50x) is left alone', () => {
    const { html } = sanitizeBodyLinks('<p><a href="xlink50x">$50</a></p>');
    assert.match(html, /href="xlink50x"/);
  });
  test('# anchor is left alone', () => {
    const { html } = sanitizeBodyLinks('<p><a href="#">jump</a></p>');
    assert.match(html, /href="#"/);
  });
});

describe('sanitizeBodyLinks — donation links → xlinkx', () => {
  test('omg /donate path → xlinkx, preserves text', () => {
    const { html, report } = sanitizeBodyLinks('<p><a href="https://www.okeefemediagroup.com/donate"><strong>RUSH NOW &gt;&gt;</strong></a></p>');
    assert.match(html, /href="xlinkx"/);
    assert.match(html, /RUSH NOW/);
    assert.equal(report.donationLinksConverted, 1);
  });
  test('secure.anedot.com host → xlinkx', () => {
    const { html, report } = sanitizeBodyLinks('<a href="https://secure.anedot.com/okeefemediagroup/omg-foo-hf?amount=50">Donate $50</a>');
    // amount preserved as xlink50x because the source had ?amount=50
    assert.match(html, /href="xlink50x"/);
    assert.equal(report.donationLinksConverted, 1);
  });
  test('winred.com → xlinkx', () => {
    const { html, report } = sanitizeBodyLinks('<a href="https://secure.winred.com/national-constitutional-law-union/foo">Give</a>');
    assert.match(html, /href="xlinkx"/);
    assert.equal(report.donationLinksConverted, 1);
  });
  test('revv.co subdomain → xlinkx', () => {
    const { html, report } = sanitizeBodyLinks('<a href="https://loomered.revv.co/give">Stand</a>');
    assert.match(html, /href="xlinkx"/);
    assert.equal(report.donationLinksConverted, 1);
  });
  test('donate.americanlibertyfund.com → xlinkx', () => {
    const { html, report } = sanitizeBodyLinks('<a href="https://donate.americanlibertyfund.com/x">Stand</a>');
    assert.match(html, /href="xlinkx"/);
    assert.equal(report.donationLinksConverted, 1);
  });
  test('preserves non-href attributes on donation anchors', () => {
    const { html } = sanitizeBodyLinks('<a href="https://www.okeefemediagroup.com/donate" style="color:red" target="_blank">Give</a>');
    assert.match(html, /href="xlinkx"/);
    assert.match(html, /style="color:red"/);
    assert.match(html, /target="_blank"/);
  });
});

describe('sanitizeBodyLinks — YouTube is stripped', () => {
  test('youtube.com link → strip wrapper, keep text', () => {
    const { html, report } = sanitizeBodyLinks('<p>Watch <a href="https://www.youtube.com/watch?v=abc">our investigation</a> now.</p>');
    assert.equal(html, '<p>Watch our investigation now.</p>');
    assert.equal(report.youtubeLinksStripped, 1);
    assert.equal(report.donationLinksConverted, 0);
  });
  test('youtu.be short link → stripped', () => {
    const { html, report } = sanitizeBodyLinks('<a href="https://youtu.be/abc123">video</a>');
    assert.equal(html, 'video');
    assert.equal(report.youtubeLinksStripped, 1);
  });
});

describe('sanitizeBodyLinks — random external + dangerous schemes', () => {
  test('random external link → strip wrapper, keep text', () => {
    const { html, report } = sanitizeBodyLinks('<p>See <a href="https://nytimes.com/article">this story</a>.</p>');
    assert.equal(html, '<p>See this story.</p>');
    assert.equal(report.otherLinksStripped, 1);
  });
  test('mailto: is stripped', () => {
    const { html, report } = sanitizeBodyLinks('<a href="mailto:james@example.com">email me</a>');
    assert.equal(html, 'email me');
    assert.equal(report.otherLinksStripped, 1);
  });
  test('javascript: is stripped', () => {
    const { html, report } = sanitizeBodyLinks('<a href="javascript:alert(1)">click</a>');
    assert.equal(html, 'click');
    assert.equal(report.otherLinksStripped, 1);
  });
  test('malformed url is stripped', () => {
    const { html, report } = sanitizeBodyLinks('<a href="ht!tp://broken">x</a>');
    assert.equal(html, 'x');
    // could land in malformed or other depending on URL parser tolerance
    assert.ok(report.malformedStripped + report.otherLinksStripped >= 1);
  });
  test('<a> with no href is stripped', () => {
    const { html, report } = sanitizeBodyLinks('<a>no href</a>');
    assert.equal(html, 'no href');
    assert.equal(report.malformedStripped, 1);
  });
});

describe('sanitizeBodyLinks — full FOX-TEST3 body sample', () => {
  test('catches all 4 sneaky donate links + leaves prose intact', () => {
    const body = `
      <p>I need you to see something.</p>
      <p><a href="https://www.okeefemediagroup.com/donate"><strong>RUSH A GIFT NOW &gt;&gt;</strong></a></p>
      <p>more text</p>
      <p><a href="https://www.okeefemediagroup.com/donate"><strong>DONATE NOW &gt;&gt;</strong></a></p>
      <p>more text</p>
      <p><a href="https://www.okeefemediagroup.com/donate"><strong>STAND WITH OMG &gt;&gt;</strong></a></p>
      <p><a href="https://www.okeefemediagroup.com/donate"><strong>YES, I WANT TO FUND &gt;&gt;</strong></a></p>
    `;
    const { html, report } = sanitizeBodyLinks(body);
    // Four donation hrefs collapsed to xlinkx
    const matches = html.match(/href="xlinkx"/g) || [];
    assert.equal(matches.length, 4);
    // Real URL is gone
    assert.ok(!html.includes('okeefemediagroup.com'));
    // CTA text intact
    assert.match(html, /RUSH A GIFT NOW/);
    assert.match(html, /YES, I WANT TO FUND/);
    assert.equal(report.donationLinksConverted, 4);
    assert.equal(report.youtubeLinksStripped, 0);
  });
});

describe('sanitizeCampaignBody — body + ps merged report', () => {
  test('sanitizes both fields and merges counts', () => {
    const out = sanitizeCampaignBody({
      bodyHtml: '<a href="https://www.okeefemediagroup.com/donate">give</a> <a href="https://youtu.be/x">v</a>',
      psHtml: '<p><a href="https://nytimes.com/x">read</a></p>',
    });
    assert.match(out.bodyHtml, /href="xlinkx"/);
    assert.ok(!out.bodyHtml.includes('youtu.be'));
    assert.ok(!out.psHtml.includes('nytimes.com'));
    assert.equal(out.report.donationLinksConverted, 1);
    assert.equal(out.report.youtubeLinksStripped, 1);
    assert.equal(out.report.otherLinksStripped, 1);
  });
});

describe('summarizeLinkReport', () => {
  test('produces a readable line', () => {
    const s = summarizeLinkReport({ donationLinksConverted: 4, youtubeLinksStripped: 1, otherLinksStripped: 0, malformedStripped: 0 });
    assert.match(s, /4 donation links → xlinkx/);
    assert.match(s, /1 YouTube link stripped/);
  });
  test('no issues message when all zero', () => {
    const s = summarizeLinkReport({ donationLinksConverted: 0, youtubeLinksStripped: 0, otherLinksStripped: 0, malformedStripped: 0 });
    assert.equal(s, 'no link issues found');
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
