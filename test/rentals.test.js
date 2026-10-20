// test/rentals.test.js — rental flow logic (Donor Bureau parser, file → rental,
// IC/TLD wrapping, push validation).

import assert from 'node:assert/strict';
import {
  parseDonorBureauPaste,
  extractRentalSubjectOptions,
  addAftertoneTracking,
  extractSponsorFromFilename,
  extractPreviewSnippet,
  createRentalFromFile,
  applyParseToRental,
  subjectForRentalList,
  wrapSponsoredRentalForList,
  validateRentalForPush,
  processDistributionBatch,
  createExampleSponsoredRental,
  createExampleSponsoredSet,
  mergeExampleSponsoredRentals,
  EXAMPLE_SPONSORED_PARTNERS,
  buildFeaturedCreativeHtml,
  isolateSponsoredRentals,
  isolateHouseCampaigns,
  SPONSORED_LIST_HEADER_LOGO,
} from '../src/campaign/rentals.js';
import { buildSampleCampaignForClient, buildDemoCampaigns } from '../src/campaign/seed-campaigns.js';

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
Creative Details for Poll AM-94292

Message Type
Email

Client Name
NCPD

Creative ID
Em-AM94292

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
    assert.equal(r.creativeId, 'Em-AM94292');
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

describe('addAftertoneTracking', () => {
  test('preserves vendor UTMs and fills utm_term when unused', () => {
    const url = 'https://example.com/?utm_campaign=vendor&utm_medium=revshare&utm_source=vendor&utm_content=button10&amount=10';
    assert.equal(
      addAftertoneTracking(url),
      url + '&utm_term=am',
    );
  });

  test('supports destination-specific AM values', () => {
    const url = 'https://example.com/?utm_campaign=vendor&utm_content=button10';
    assert.equal(addAftertoneTracking(url, 'am-setlist'), url + '&utm_term=am-setlist');
    assert.equal(addAftertoneTracking(url, 'am-bside'), url + '&utm_term=am-bside');
  });

  test('uses the next unused slot and never overwrites an occupied slot', () => {
    const url = 'https://example.com/?utm_term=vendor&utm_content=creative&utm_source=vendor';
    assert.equal(addAftertoneTracking(url), url + '&utm_medium=am');
  });

  test('leaves a fully occupied vendor UTM set untouched', () => {
    const url = 'https://example.com/?utm_term=a&utm_content=b&utm_medium=c&utm_source=d&utm_campaign=e';
    assert.equal(addAftertoneTracking(url), url);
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
    assert.equal(r.formData.campaignTitle, 'NCPD-EM-193B');
    assert.ok(r.html.length > 0);
    assert.ok(r.html.includes('https://example.com/donate'));
    assert.ok(r.id.startsWith('rental-'));
    assert.deepEqual(r.lists, ['setlist', 'bside', 'backstage']);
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
    assert.equal(subjectForRentalList(r, 'setlist'), 'IC test subject');
    assert.equal(subjectForRentalList(r, 'bside'), 'TLD test subject');
    r.formData.subjectTld = '';
    assert.equal(subjectForRentalList(r, 'bside'), 'IC test subject');
  });

  test('cross-falls back in either direction', () => {
    const r = createRentalFromFile({ name: 'X.html' }, SAMPLE_SPONSORED_BODY);
    r.formData.subjectIc = 'IC only';
    assert.equal(subjectForRentalList(r, 'bside'), 'IC only');
    r.formData.subjectIc = '';
    r.formData.subjectTld = 'TLD only';
    assert.equal(subjectForRentalList(r, 'setlist'), 'TLD only');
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
  test('Setlist wrap includes wordmark + footer + sponsor name', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    const html = wrapSponsoredRentalForList(r, 'setlist');
    assert.match(html, /THE SETLIST/);
    assert.match(html, /<svg /);
    assert.match(html, /<title>The Setlist<\/title>/);
    assert.match(html, /from our sponsor, NCPD/);
    assert.match(html, /padding-top:16px;padding-bottom:8px/);
    assert.match(html, /margin:0 0 10px 0/);
    assert.match(html, /&copy; 2026 The Setlist/);
    assert.match(html, /PO Box 2046/);
    assert.match(html, /href="\[unsubscribe\]"/);
    assert.match(html, /href="\[webversion\]"/);
    assert.match(html, /Don't want these emails\?/);
    const addr = html.indexOf('The Setlist<br>PO Box 2046');
    const copy = html.indexOf('&copy; 2026 The Setlist · Aftertone Media');
    const notice = html.indexOf("You're receiving this because you subscribed to The Setlist updates from Aftertone Media.");
    const web = html.indexOf('href="[webversion]"');
    const unsubFooter = html.lastIndexOf('href="[unsubscribe]"');
    assert.ok(copy > -1 && addr > copy, 'copyright then address');
    assert.ok(notice > addr, 'address then receiving notice');
    assert.ok(web > notice, 'receiving notice then view in browser');
    assert.ok(unsubFooter > web, 'view in browser then unsubscribe');
    assert.doesNotMatch(html, /c\/o Aftertone Media/);
    assert.doesNotMatch(html, /To opt-out of marketing emails like these/);
  });

  test('B-Side wrap includes dark footer', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    const html = wrapSponsoredRentalForList(r, 'bside');
    assert.match(html, /B-SIDE/);
    assert.match(html, /<svg /);
    assert.match(html, /<title>B-Side<\/title>/);
    assert.match(html, /&copy; 2026 B-Side/);
    assert.match(html, /background:#292c34/);
  });

  test('Backstage wrap uses industry branding', () => {
    const r = createRentalFromFile({ name: 'NCPD-1.html' }, SAMPLE_SPONSORED_BODY);
    applyParseToRental(r, parseDonorBureauPaste(SAMPLE_DONOR_BUREAU_PASTE));
    const html = wrapSponsoredRentalForList(r, 'backstage');
    assert.match(html, /BACKSTAGE/);
    assert.match(html, /<svg /);
    assert.match(html, /<title>Backstage<\/title>/);
    assert.match(html, /&copy; 2026 Backstage/);
    assert.match(html, /am-backstage/);
  });

  test('preserves vendor hrefs, adds AM tracking, and preserves system links', () => {
    const html = `<a href="https://elsewhere/path?utm_content=vendor">link</a> <a href="[unsubscribe]">unsub</a>`;
    const r = createRentalFromFile({ name: 'X.html' }, html);
    r.formData.clientName = 'X';
    r.formData.landingPage = 'https://landing.example.com/?utm_term=am';
    const out = wrapSponsoredRentalForList(r, 'setlist');
    assert.match(out, /href="https:\/\/elsewhere\/path\?utm_content=vendor&utm_term=am-setlist"/);
    assert.match(out, /href="\[unsubscribe\]"/);
  });

  test('extracts inner <body> when full doc is uploaded', () => {
    const r = createRentalFromFile({ name: 'X.html' },
      '<html><head><style>body{color:red}</style></head><body><p>BODY-CONTENT-MARKER</p></body></html>');
    r.formData.clientName = 'X';
    const out = wrapSponsoredRentalForList(r, 'setlist');
    // Inner body content shows up
    assert.ok(out.includes('BODY-CONTENT-MARKER'));
  });
});

describe('validateRentalForPush', () => {
  test('flags missing required fields', () => {
    const r = createRentalFromFile({ name: 'X.html' }, SAMPLE_SPONSORED_BODY);
    const errs = validateRentalForPush(r);
    // clientName auto-derived from filename → "X"; missing subject + fromAlias
    assert.ok(errs.includes('Subject'));
    assert.ok(errs.includes('From name'));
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
    const lists = ['setlist', 'bside'];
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

    const ic = wraps.filter((w) => w.list === 'setlist');
    const tld = wraps.filter((w) => w.list === 'bside');
    ic.forEach((w) => {
      assert.match(w.html, /THE SETLIST/);
      assert.match(w.html, /The Setlist/);
    });
    tld.forEach((w) => {
      assert.match(w.html, /B-SIDE/);
      assert.match(w.html, /B-Side/);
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
    assert.deepEqual(Object.keys(r.pushStatus).sort(), ['backstage', 'bside', 'setlist']);
    assert.equal(r.pushStatus.setlist, 'success');
    assert.equal(r.pushStatus.bside, 'success');
  });

  test('non-Donor-Bureau (Olympic) flow — apply formData directly without parse', () => {
    const r = createRentalFromFile(
      { name: 'OLY-1.html' },
      SAMPLE_SPONSORED_BODY,
      { vendor: 'olympic', lists: ['setlist'] },
    );
    // Manually populate as the Olympic intake form would
    r.formData.clientName = 'OlympicSponsor';
    r.formData.campaignTitle = 'OlympicSponsor ( Test ) [OM] - 09/02/26';
    r.formData.subject = 'Sponsor Update';
    r.formData.fromAlias = 'Olympic Media';
    r.formData.landingPage = 'https://landing.example.com/?utm_term=am';
    assert.equal(r.vendor, 'olympic');
    assert.deepEqual(r.lists, ['setlist']);
    assert.equal(validateRentalForPush(r).length, 0);
    const wrapped = wrapSponsoredRentalForList(r, 'setlist');
    assert.match(wrapped, /from our sponsor, OlympicSponsor/);
    assert.match(wrapped, /landing\.example\.com/);
  });
});

describe('processDistributionBatch', () => {
  test('stamps each file for each destination and reports validation', () => {
    const r = createRentalFromFile({ name: 'MIRA-1.html' }, SAMPLE_SPONSORED_BODY);
    r.formData.fromAlias = 'Aftertone';
    r.formData.subjectIc = 'Midnight Static is out';
    r.formData.landingPage = 'https://example.com/listen';
    const report = processDistributionBatch([r], ['setlist', 'bside', 'backstage']);
    assert.equal(report.total, 3);
    assert.equal(report.ok, 3);
    assert.ok(report.items.every((i) => i.html.includes('Unsubscribe') || i.html.includes('unsubscribe')));
    assert.match(report.items.find((i) => i.destId === 'backstage').html, /BACKSTAGE/);
  });
});

describe('AM / sponsored isolation', () => {
  test('sponsored picker drops camp-* wrappers and AM campaign rows', () => {
    const partner = createExampleSponsoredRental();
    const uploaded = createRentalFromFile({ name: 'partner.html' }, SAMPLE_SPONSORED_BODY);
    const wrapped = createRentalFromFile({ name: 'glass-harbor.html' }, SAMPLE_SPONSORED_BODY);
    wrapped.id = 'camp-glass-harbor';
    wrapped.campaignId = 'glass-harbor';
    const mixed = isolateSponsoredRentals([partner, uploaded, wrapped, { id: 'camp-x', campaignId: 'x' }]);
    assert.deepEqual(mixed.map((r) => r.id).sort(), [partner.id, uploaded.id].sort());
  });

  test('house campaign list drops rental-shaped records', () => {
    const am = buildSampleCampaignForClient('glass');
    const rental = createExampleSponsoredRental();
    const rows = isolateHouseCampaigns([am, rental, { id: 'camp-am', slug: 'x', sourceId: 'glass' }]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, am.id);
    assert.ok(am.slug);
    assert.doesNotMatch(String(am.id), /^rental-/);
  });

  test('example creative is a rental, sample doc is an AM campaign', () => {
    const rental = createExampleSponsoredRental();
    const sample = buildSampleCampaignForClient('glass');
    assert.ok(isolateSponsoredRentals([rental]).length === 1);
    assert.equal(isolateSponsoredRentals([sample]).length, 0);
    assert.ok(isolateHouseCampaigns([sample]).length === 1);
    assert.equal(isolateHouseCampaigns([rental]).length, 0);
  });
});

describe('example sponsored creative', () => {
  test('featured builder ships a complete email with hero and CTAs', () => {
    const html = buildFeaturedCreativeHtml({
      title: 'Night Glass',
      artist: 'Glass Harbor',
      kicker: 'Deluxe vinyl',
      paragraphs: ['Body copy here.'],
      ctas: [{ href: 'https://example.com', label: 'Pre-order the vinyl' }],
    });
    assert.match(html, /<!DOCTYPE html>/i);
    assert.match(html, /Night Glass/);
    assert.match(html, /Pre-order the vinyl/);
    assert.match(html, /\[FirstName,fallback=Friend\]/);
  });

  test('is list-ready and stamps with destination wordmarks', () => {
    const r = createExampleSponsoredRental();
    assert.equal(validateRentalForPush(r).length, 0);
    assert.match(r.html, /Harborline Records/i);
    assert.match(r.html, /Pre-order the vinyl/);
    assert.match(r.html, /Night Glass/);
    assert.doesNotMatch(r.html, /Trump|RINO|WinRed|donate/i);
    const setlist = wrapSponsoredRentalForList(r, 'setlist');
    assert.match(setlist, /THE SETLIST/);
    assert.match(setlist, /<svg /);
    assert.match(setlist, /from our sponsor, Harborline Records/);
    assert.match(setlist, /harborlinerecords\.example/);
    assert.match(SPONSORED_LIST_HEADER_LOGO.setlist, /THE SETLIST/);
    assert.match(SPONSORED_LIST_HEADER_LOGO.bside, /B-SIDE/);
    assert.match(SPONSORED_LIST_HEADER_LOGO.backstage, /BACKSTAGE/);
  });

  test('example set is multiple 3P partners, not AM house artists', () => {
    const set = createExampleSponsoredSet();
    assert.ok(set.length >= 4);
    const names = set.map((r) => r.formData.clientName);
    assert.deepEqual(new Set(names).size, names.length);
    assert.ok(names.includes('Harborline Records'));
    assert.ok(names.includes('Northroom Live'));
    assert.ok(names.includes('Coil Press'));
    assert.ok(names.includes('Tidepool Radio'));
    for (const r of set) {
      assert.equal(validateRentalForPush(r).length, 0);
      assert.match(r.html, /padding:42px 24px/);
      assert.match(r.html, /\[FirstName,fallback=/);
      assert.ok(isolateSponsoredRentals([r]).length === 1);
      assert.doesNotMatch(r.html, /Trump|RINO|WinRed|Anedot|donate/i);
    }
    const amIds = /mira|redline|glass harbor|nightschool|lowvolt/i;
    assert.equal(names.filter((n) => amIds.test(n)).length, 0);
    assert.equal(EXAMPLE_SPONSORED_PARTNERS.some((p) => p.id === 'mira'), false);
  });

  test('merge adds missing example partners without duplicating', () => {
    const first = createExampleSponsoredRental();
    const once = mergeExampleSponsoredRentals([first]);
    assert.equal(once.rentals.length, EXAMPLE_SPONSORED_PARTNERS.length);
    assert.equal(once.added.length, EXAMPLE_SPONSORED_PARTNERS.length - 1);
    const twice = mergeExampleSponsoredRentals(once.rentals);
    assert.equal(twice.added.length, 0);
    assert.equal(twice.rentals.length, EXAMPLE_SPONSORED_PARTNERS.length);
  });
});

describe('AM demo campaigns', () => {
  test('buildDemoCampaigns seeds all five house clients', () => {
    const rows = buildDemoCampaigns();
    assert.deepEqual(rows.map((c) => c.sourceId).sort(), ['glass', 'lowvolt', 'mira', 'nightschool', 'redline']);
    for (const c of rows) {
      assert.ok(c.lpConfig.ctaUrl);
      assert.ok((c.lpConfig.supportingCopy || '').length > 180);
      assert.match(c.base.bodyHtml, /padding:42px 24px/);
      assert.equal(isolateHouseCampaigns([c]).length, 1);
      assert.equal(isolateSponsoredRentals([c]).length, 0);
    }
  });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
