// test/rentals.test.js — rental flow logic (Donor Bureau parser, file → rental,
// IC/TLD wrapping, push validation).

import assert from 'node:assert/strict';
import {
  parseDonorBureauPaste,
  extractRentalSubjectOptions,
  addMediaBridgeTracking,
  extractSponsorFromFilename,
  extractPreviewSnippet,
  createRentalFromFile,
  applyParseToRental,
  subjectForRentalList,
  wrapSponsoredRentalForList,
  validateRentalForPush,
} from '../src/campaign/rentals.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}\n      ${err.message}`); }
}
function describe(label, fn) { console.log(`\n${label}`); fn(); }

// ──────────────────────────────────────────────────────────────────────────
// Fixtures
// ──────────────────────────────────────────────────────────────────────────

const SAMPLE_DONOR_BUREAU_PASTE = `
Creative Details for Poll MB-94292

Message Type
Email

Client Name
NCPD

Creative ID
Em-MB94292

Subject/Title
Trump just blasted RINOs again

Preheader
The truth about who's blocking the agenda

From Alias
James Carter

Test Send Status
Approved

Landing Page
https://secure.winred.com/foo/bar?utm_source=ncpd

Creative Message
NCPD-EM-193B.html
`;

const SAMPLE_SPONSORED_BODY = `
<html><body>
<p>Dear Friend,</p>
<p>This is a test of the rental message body.</p>
<p><a href="https://example.com/donate">Donate now</a></p>
</body></html>
`;

// ──────────────────────────────────────────────────────────────────────────

describe('parseDonorBureauPaste', () => {
  test('extracts every labeled field from a sample paste', () => {
    const r = parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE);
    assert.equal(r.errors.length, 0, `unexpected errors: ${r.errors.join(', ')}`);
    assert.equal(r.clientName, 'NCPD');
    assert.equal(r.creativeId, 'Em-MB94292');
    assert.equal(r.subject, 'Trump just blasted RINOs again');
    assert.equal(r.preheader, "The truth about who's blocking the agenda");
    assert.equal(r.fromAlias, 'James Carter');
    assert.equal(r.testSendStatus, 'Approved');
    assert.equal(r.htmlFilename, 'NCPD-EM-193B.html');
    assert.equal(r.messageType, 'Email');
  });

  test('keeps the vendor landing page untouched until destination render', () => {
    const r = parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE);
    assert.equal(r.landingPage, 'https://secure.winred.com/foo/bar?utm_source=ncpd');
  });

  test('preserves an existing vendor utm_term at intake', () => {
    const txt = SAMPLE_DONOR_BUREAU_PASTE.replace(
      'https://secure.winred.com/foo/bar?utm_source=ncpd',
      'https://secure.winred.com/foo/bar?utm_term=existing',
    );
    const r = parseDonorBureauPaste(txt);
    assert.equal(r.landingPage, 'https://secure.winred.com/foo/bar?utm_term=existing');
  });

  test('"None Specified" preheader becomes empty string', () => {
    const txt = SAMPLE_DONOR_BUREAU_PASTE.replace("The truth about who's blocking the agenda", 'None Specified');
    const r = parseDonorBureauPaste(txt);
    assert.equal(r.preheader, '');
  });

  test('returns errors for missing required fields', () => {
    const r = parseDonorBureauPaste('Random text with no labels');
    assert.ok(r.errors.length >= 4, 'should have errors for Client Name / Creative ID / Subject / From Alias / Landing Page');
  });

  test('handles empty input', () => {
    const r = parseDonorBureauPaste('');
    assert.ok(r.errors.includes('Empty paste'));
  });
});

describe('extractRentalSubjectOptions', () => {
  test('collects repeated subject lines in source order', () => {
    const options = extractRentalSubjectOptions(`
Subject Line: First option
Subject Line
Second option
Subject 3 - Third option
`);
    assert.deepEqual(options, ['First option', 'Second option', 'Third option']);
  });
});

describe('addMediaBridgeTracking', () => {
  test('preserves vendor UTMs and fills utm_term when unused', () => {
    const url = 'https://example.com/?utm_campaign=vendor&utm_medium=revshare&utm_source=vendor&utm_content=button10&amount=10';
    assert.equal(
      addMediaBridgeTracking(url),
      url + '&utm_term=mb',
    );
  });

  test('supports destination-specific MB values', () => {
    const url = 'https://example.com/?utm_campaign=vendor&utm_content=button10';
    assert.equal(addMediaBridgeTracking(url, 'mb-ic'), url + '&utm_term=mb-ic');
    assert.equal(addMediaBridgeTracking(url, 'mb-tld'), url + '&utm_term=mb-tld');
  });

  test('uses the next unused slot and never overwrites an occupied slot', () => {
    const url = 'https://example.com/?utm_term=vendor&utm_content=creative&utm_source=vendor';
    assert.equal(addMediaBridgeTracking(url), url + '&utm_medium=mb');
  });

  test('leaves a fully occupied vendor UTM set untouched', () => {
    const url = 'https://example.com/?utm_term=a&utm_content=b&utm_medium=c&utm_source=d&utm_campaign=e';
    assert.equal(addMediaBridgeTracking(url), url);
  });
});

describe('extractSponsorFromFilename', () => {
  test('grabs the leading dash-segment', () => {
    assert.equal(extractSponsorFromFilename('NCPD-EM-193B.html'), 'NCPD');
    assert.equal(extractSponsorFromFilename('TPPAC-OM-2.html'), 'TPPAC');
  });
  test('handles no dash', () => {
    assert.equal(extractSponsorFromFilename('plain.html'), 'plain');
  });
  test('null/empty', () => {
    assert.equal(extractSponsorFromFilename(''), null);
    assert.equal(extractSponsorFromFilename(null), null);
  });
});

describe('extractPreviewSnippet', () => {
  test('strips HTML, skips greeting, returns ~120 chars', () => {
    const s = extractPreviewSnippet('<p>Dear Friend,</p><p>This is the preview text content.</p>');
    assert.match(s, /^This is the preview text content/);
    assert.ok(s.length <= 120);
  });
  test('safe on empty', () => {
    assert.equal(extractPreviewSnippet(''), '');
    assert.equal(extractPreviewSnippet(null), '');
  });
});

describe('createRentalFromFile', () => {
  test('returns a record with sanitized html + filename-derived sponsor', () => {
    const file = { name: 'NCPD-EM-193B.html', size: SAMPLE_SPONSORED_BODY.length };
    const r = createRentalFromFile(file, SAMPLE_SPONSORED_BODY);
    assert.equal(r.fileName, 'NCPD-EM-193B.html');
    assert.equal(r.formData.clientName, 'NCPD');
    assert.equal(r.formData.campaignTitle, null);
    assert.ok(r.html.length > 0);
    assert.ok(r.html.includes('https://example.com/donate'));
    assert.ok(r.id.startsWith('rental-'));
    assert.deepEqual(r.lists, ['ic', 'tld']);
  });
  test('detects NCPD filename as sanitized-eligible', () => {
    const r = createRentalFromFile({ name: 'NCPD-EM-1.html' }, '<p>x</p>');
    assert.equal(r.isNcpd, true);
  });
});

describe('applyParseToRental', () => {
  test('merges parsed fields onto rental.formData', () => {
    const r = createRentalFromFile({ name: 'foo.html' }, '<p>x</p>');
    const parsed = parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE);
    applyParseToRental(r, parsed);
    assert.equal(r.formData.clientName, 'NCPD');
    assert.equal(r.formData.subject, 'Trump just blasted RINOs again');
    assert.equal(r.formData.fromAlias, 'James Carter');
    assert.equal(r.formData.landingPage, 'https://secure.winred.com/foo/bar?utm_source=ncpd');
    assert.equal(r.vendor, 'donorbureau');
    assert.ok(r.rentalParse?.parsedAt);
  });

  test('defaults option 1 to TLD and option 2 to IC', () => {
    const r = createRentalFromFile({ name: 'foo.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, {
      subject: 'First option',
      subjectOptions: ['First option', 'Second option', 'Third option'],
    });
    assert.equal(r.formData.subjectTld, 'First option');
    assert.equal(r.formData.subjectIc, 'Second option');
    assert.equal(r.formData.subject, 'First option');
  });
});

describe('subjectForRentalList', () => {
  test('uses list-specific subjects with a shared fallback', () => {
    const r = createRentalFromFile({ name: 'X.html' }, SAMPLE_SPONSORED_BODY);
    r.formData.subject = 'Default subject';
    r.formData.subjectIc = 'IC test subject';
    r.formData.subjectTld = 'TLD test subject';
    assert.equal(subjectForRentalList(r, 'ic'), 'IC test subject');
    assert.equal(subjectForRentalList(r, 'tld'), 'TLD test subject');
    r.formData.subjectTld = '';
    assert.equal(subjectForRentalList(r, 'tld'), 'IC test subject');
  });

  test('cross-falls back in either direction', () => {
    const r = createRentalFromFile({ name: 'X.html' }, SAMPLE_SPONSORED_BODY);
    r.formData.subjectIc = 'IC only';
    assert.equal(subjectForRentalList(r, 'tld'), 'IC only');
    r.formData.subjectIc = '';
    r.formData.subjectTld = 'TLD only';
    assert.equal(subjectForRentalList(r, 'ic'), 'TLD only');
  });

  test('list-specific subjects can satisfy validation without a default', () => {
    const r = createRentalFromFile({ name: 'X.html' }, SAMPLE_SPONSORED_BODY);
    r.formData.subjectIc = 'IC test subject';
    r.formData.subjectTld = 'TLD test subject';
    r.formData.campaignTitle = 'X ( Test ) [OC] - 09/02/26';
    r.formData.fromAlias = 'Sender';
    assert.equal(validateRentalForPush(r).length, 0);
  });
});

describe('wrapSponsoredRentalForList', () => {
  test('IC wrap includes IC wordmark + IC footer + sponsor name', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    const html = wrapSponsoredRentalForList(r, 'ic');
    assert.match(html, /IC_wordmark-main\.png/);
    assert.match(html, /<title>Independent Citizen<\/title>/);
    assert.match(html, /from our sponsor, NCPD/);
    assert.match(html, /padding-top:16px;padding-bottom:8px/);
    assert.match(html, /margin:0 0 10px 0/);
    assert.match(html, /&copy; 2026 Independent Citizen/);
    assert.match(html, /href="\[unsubscribe\]"/);
    assert.match(html, /margin:2px 0 0.*To be removed from this list/);
    assert.ok(!/TLD-Logo-v2\.png/.test(html));
  });

  test('TLD wrap includes TLD logo + dark footer', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    const html = wrapSponsoredRentalForList(r, 'tld');
    assert.match(html, /TLD-Logo-v2\.png/);
    assert.match(html, /<title>The Liberty Dispatch<\/title>/);
    assert.match(html, /&copy; 2026 The Liberty Dispatch/);
    assert.match(html, /background-color:#292c34/);
    assert.ok(!/IC_wordmark-main\.png/.test(html));
  });

  test('preserves vendor hrefs, adds MB tracking, and preserves system links', () => {
    const html = `<a href="https://elsewhere/path?utm_content=vendor">link</a> <a href="[unsubscribe]">unsub</a>`;
    const r = createRentalFromFile({ name: 'X.html' }, html);
    r.formData.clientName = 'X';
    r.formData.landingPage = 'https://landing.example.com/?utm_term=mb';
    const out = wrapSponsoredRentalForList(r, 'ic');
    assert.match(out, /href="https:\/\/elsewhere\/path\?utm_content=vendor&utm_term=mb-ic"/);
    assert.match(out, /href="\[unsubscribe\]"/);
  });

  test('extracts inner <body> when full doc is uploaded', () => {
    const r = createRentalFromFile({ name: 'X.html' },
      '<html><head><style>body{color:red}</style></head><body><p>BODY-CONTENT-MARKER</p></body></html>');
    r.formData.clientName = 'X';
    const out = wrapSponsoredRentalForList(r, 'ic');
    // Inner body content shows up
    assert.ok(out.includes('BODY-CONTENT-MARKER'));
  });
});

describe('validateRentalForPush', () => {
  test('flags missing required fields', () => {
    const r = createRentalFromFile({ name: 'X.html' }, SAMPLE_SPONSORED_BODY);
    const errs = validateRentalForPush(r);
    // clientName auto-derived from filename → "X"; missing subject + fromAlias
    assert.ok(errs.includes('IC or TLD subject'));
    assert.ok(errs.includes('From Alias'));
  });

  test('returns empty when all required fields filled', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    r.formData.campaignTitle = 'NCPD ( Test ) [DB] - 09/02/26';
    assert.equal(validateRentalForPush(r).length, 0);
  });

  test('flags missing/short HTML', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, '<p>tiny</p>');
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    r.formData.campaignTitle = 'NCPD ( Test ) [DB] - 09/02/26';
    assert.ok(validateRentalForPush(r).includes('HTML body'));
  });
});

// ──────────────────────────────────────────────────────────────────────────
// End-to-end batch flow — multi-file ingest, vendor apply, multi-list push
// ──────────────────────────────────────────────────────────────────────────

const SNEAKY_BODY = `
<html><body>
<p>Dear Friend,</p>
<p>Sponsor copy with a <a href="https://www.okeefemediagroup.com/donate?amount=50">sneaky donate link</a>
and a <a href="https://www.youtube.com/watch?v=abc">youtube wrapper</a> in it.</p>
<p>Click <a href="https://example.com/anywhere">here</a>.</p>
</body></html>
`;

describe('batch flow — multi-file ingest + Donor Bureau apply + push wrap', () => {
  test('ingests multiple files, applies one Donor Bureau parse to all, validates all', () => {
    const files = [
      { name: 'NCPD-EM-1.html', size: SAMPLE_SPONSORED_BODY.length },
      { name: 'NCPD-EM-2.html', size: SAMPLE_SPONSORED_BODY.length },
      { name: 'NCPD-EM-3.html', size: SAMPLE_SPONSORED_BODY.length },
    ];
    const rentals = files.map((f) => createRentalFromFile(f, SAMPLE_SPONSORED_BODY));
    assert.equal(rentals.length, 3);
    rentals.forEach((r) => assert.ok(r.id.startsWith('rental-')));

    const parsed = parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE);
    rentals.forEach((r) => applyParseToRental(r, parsed));
    rentals.forEach((r) => { r.formData.campaignTitle = 'NCPD ( Test ) [DB] - 09/02/26'; });

    rentals.forEach((r) => {
      assert.equal(r.formData.subject, 'Trump just blasted RINOs again');
      assert.equal(r.formData.fromAlias, 'James Carter');
      assert.equal(r.formData.landingPage, 'https://secure.winred.com/foo/bar?utm_source=ncpd');
      assert.equal(r.vendor, 'donorbureau');
      assert.equal(validateRentalForPush(r).length, 0);
    });
  });

  test('preserves vendor links so their query parameters survive rental wrapping', () => {
    const r = createRentalFromFile({ name: 'NCPD-X.html' }, SNEAKY_BODY);
    assert.ok(r.html.includes('https://www.okeefemediagroup.com/donate?amount=50'));
    assert.ok(r.html.includes('youtube.com'));
    assert.ok(r.html.includes('example.com/anywhere'));
    assert.equal(r.sanitizeReport, null);
  });

  test('dry-run push: iterates N rentals × M lists → produces N×M wrapped emails', () => {
    const lists = ['ic', 'tld'];
    const files = [
      { name: 'NCPD-EM-1.html' },
      { name: 'NCPD-EM-2.html' },
    ];
    const rentals = files.map((f) => createRentalFromFile(f, SAMPLE_SPONSORED_BODY));
    rentals.forEach((r) => applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE)));
    rentals.forEach((r) => { r.formData.campaignTitle = 'NCPD ( Test ) [DB] - 09/02/26'; });

    const wraps = [];
    for (const r of rentals) {
      for (const list of lists) {
        wraps.push({ rental: r, list, html: wrapSponsoredRentalForList(r, list) });
      }
    }
    assert.equal(wraps.length, files.length * lists.length);

    const ic = wraps.filter((w) => w.list === 'ic');
    const tld = wraps.filter((w) => w.list === 'tld');
    ic.forEach((w) => {
      assert.match(w.html, /IC_wordmark-main\.png/);
      assert.match(w.html, /Independent Citizen/);
      assert.ok(!/TLD-Logo-v2\.png/.test(w.html));
    });
    tld.forEach((w) => {
      assert.match(w.html, /TLD-Logo-v2\.png/);
      assert.match(w.html, /The Liberty Dispatch/);
      assert.ok(!/IC_wordmark-main\.png/.test(w.html));
    });
    // Every wrapped doc starts with a proper doctype + has unsubscribe placeholder
    wraps.forEach((w) => {
      assert.match(w.html, /^<!DOCTYPE html>/);
      assert.match(w.html, /href="\[unsubscribe\]"/);
    });
  });

  test('push status tracking shape — every list key present after a simulated dry-run', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    // Simulate the loop pushAllRentals does: mark each list 'queued' then 'success'
    for (const list of r.lists) {
      r.pushStatus[list] = 'queued';
    }
    for (const list of r.lists) {
      const wrapped = wrapSponsoredRentalForList(r, list);
      assert.ok(wrapped.length > 100);
      r.pushStatus[list] = 'success';
    }
    assert.deepEqual(Object.keys(r.pushStatus).sort(), ['ic', 'tld']);
    assert.equal(r.pushStatus.ic, 'success');
    assert.equal(r.pushStatus.tld, 'success');
  });

  test('non-Donor-Bureau (Olympic) flow — apply formData directly without parse', () => {
    const r = createRentalFromFile(
      { name: 'OLY-1.html' },
      SAMPLE_SPONSORED_BODY,
      { vendor: 'olympic', lists: ['ic'] },
    );
    // Manually populate as the Olympic intake form would
    r.formData.clientName = 'OlympicSponsor';
    r.formData.campaignTitle = 'OlympicSponsor ( Test ) [OM] - 09/02/26';
    r.formData.subject = 'Sponsor Update';
    r.formData.fromAlias = 'Olympic Media';
    r.formData.landingPage = 'https://landing.example.com/?utm_term=mb';
    assert.equal(r.vendor, 'olympic');
    assert.deepEqual(r.lists, ['ic']);
    assert.equal(validateRentalForPush(r).length, 0);
    const wrapped = wrapSponsoredRentalForList(r, 'ic');
    assert.match(wrapped, /from our sponsor, OlympicSponsor/);
    assert.match(wrapped, /landing\.example\.com/);
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
