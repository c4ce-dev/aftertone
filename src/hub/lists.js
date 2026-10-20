// Lists Aftertone can target.
//
//   kind: 'house'    — owned by an artist (their fans)
//   kind: 'prospect' — owned by Aftertone Media (Setlist, B-Side)
//
// Prospect lists get a sponsor bar. Routing labels come from schema.labelFor.

import { buildMailingFooterHtml, mailingAddressLines } from './clients.js';

function houseList(artistId, displayName, shortCode) {
  return {
    id: `${artistId}_hf`,
    displayName,
    shortCode,
    kind: 'house',
    owner: artistId,
    platforms: { sendy: `${artistId}-housefile` },
  };
}

function sponsorBar(listName) {
  return (
    '<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;max-width:600px;width:100%;background:#ffffff;" width="100%"><tbody>' +
    '<tr><td style="padding:14px 4% 8px;text-align:center;font-family:Helvetica,Arial,sans-serif;font-size:22px;letter-spacing:0.12em;font-weight:700;color:#111;">' +
    listName +
    '</td></tr>' +
    '<tr><td style="padding:0 4% 8px;font-family:Georgia,serif;font-size:15px;line-height:20px;color:#2c2c2c;text-align:center;">' +
    '<hr style="margin:8px 0;">Please read the update below from our partner, ${sponsorClientName}.<hr style="margin:8px 0 4px;">' +
    '</td></tr></tbody></table>'
  );
}

function prospectListId(listKey) {
  if (listKey === 'tld') return 'bside';
  if (listKey === 'ic') return 'setlist';
  return listKey;
}

/** Compact Frutiger-Aero orb used in Sponsored destination pills. */
const LIST_MARK_ICON_HTML = {
  setlist:
    '<svg class="list-mark-svg" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true" focusable="false">' +
    '<defs><radialGradient id="at-sl-orb" cx="32%" cy="28%" r="72%">' +
    '<stop offset="0" stop-color="#f4ffff"/><stop offset=".38" stop-color="#7fe0ff"/><stop offset="1" stop-color="#1a78c4"/>' +
    '</radialGradient></defs>' +
    '<circle cx="16" cy="16" r="14.2" fill="url(#at-sl-orb)" stroke="#fff" stroke-width="1.6"/>' +
    '<polygon points="13,10.5 23,16 13,21.5" fill="#fff"/>' +
    '</svg>',
  bside:
    '<svg class="list-mark-svg" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true" focusable="false">' +
    '<defs><radialGradient id="at-bs-orb" cx="34%" cy="26%" r="74%">' +
    '<stop offset="0" stop-color="#f6e9ff"/><stop offset=".4" stop-color="#b48be8"/><stop offset="1" stop-color="#5a3a8a"/>' +
    '</radialGradient></defs>' +
    '<circle cx="16" cy="16" r="14.2" fill="url(#at-bs-orb)" stroke="#fff" stroke-width="1.6"/>' +
    '<circle cx="16" cy="16" r="8.2" fill="none" stroke="rgba(255,255,255,.55)" stroke-width="1.1"/>' +
    '<circle cx="16" cy="16" r="3.1" fill="#f7eefc" stroke="#7a58ad" stroke-width="1"/>' +
    '</svg>',
  backstage:
    '<svg class="list-mark-svg" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true" focusable="false">' +
    '<defs><radialGradient id="at-bk-orb" cx="30%" cy="24%" r="76%">' +
    '<stop offset="0" stop-color="#fff4e4"/><stop offset=".42" stop-color="#ffb070"/><stop offset="1" stop-color="#c45a1a"/>' +
    '</radialGradient></defs>' +
    '<circle cx="16" cy="16" r="14.2" fill="url(#at-bk-orb)" stroke="#fff" stroke-width="1.6"/>' +
    '<path d="M16 8.2 L19.4 14.4 26.2 15.2 21.1 19.8 22.5 26.4 16 23.2 9.5 26.4 10.9 19.8 5.8 15.2 12.6 14.4 Z" fill="#fff8ee"/>' +
    '</svg>',
};

function listHeaderWordmark(word, color, icon) {
  return (
    '<table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center" style="border-collapse:collapse;margin:0 auto;">' +
    '<tr>' +
    '<td valign="middle" style="padding:0 10px 0 0;">' +
    '<div style="width:34px;height:34px;border-radius:17px;background:' + color +
    ';box-shadow:0 0 0 2px #ffffff, 0 6px 14px rgba(20,70,120,0.22);overflow:hidden;">' +
    icon.replace(/width="22" height="22"/, 'width="34" height="34"') +
    '</div></td>' +
    '<td valign="middle" style="font-family:Helvetica,Arial,sans-serif;font-size:18px;letter-spacing:0.16em;font-weight:700;color:' +
    color + ';text-align:left;white-space:nowrap;">' + word + '</td>' +
    '</tr></table>'
  );
}

const LIST_HEADER_LOGO_HTML = {
  setlist: listHeaderWordmark('THE SETLIST', '#1f8fd8', LIST_MARK_ICON_HTML.setlist),
  bside: listHeaderWordmark('B-SIDE', '#6b4e9b', LIST_MARK_ICON_HTML.bside),
  backstage: listHeaderWordmark('BACKSTAGE', '#c45a1a', LIST_MARK_ICON_HTML.backstage),
};

/** Email-safe inline wordmark for sponsored wraps (no image paths). */
export function sponsoredListHeaderLogo(listKey) {
  const id = prospectListId(listKey);
  return LIST_HEADER_LOGO_HTML[id] || LIST_HEADER_LOGO_HTML.setlist;
}

/** Compact SVG mark for Sponsored destination pills. */
export function sponsoredListMarkIcon(listKey) {
  const id = prospectListId(listKey);
  return LIST_MARK_ICON_HTML[id] || LIST_MARK_ICON_HTML.setlist;
}

export const LISTS = {
  mira_hf: houseList('mira', 'Mira Vale House File', 'mira-hf'),
  redline_hf: houseList('redline', 'Redline Saints House File', 'redline-hf'),
  glass_hf: houseList('glass', 'Glass Harbor House File', 'glass-hf'),
  nightschool_hf: houseList('nightschool', 'Night School House File', 'ns-hf'),
  lowvolt_hf: houseList('lowvolt', 'Low Voltage House File', 'lv-hf'),

  setlist: {
    id: 'setlist',
    displayName: 'The Setlist',
    shortCode: 'SETLIST',
    kind: 'prospect',
    owner: 'am',
    platforms: { sendy: 'the-setlist' },
    sponsorBarTemplate: 'setlist_sponsored',
    sponsorBarHtml: sponsorBar('THE SETLIST'),
    footerHtml: buildMailingFooterHtml({
      organization: 'The Setlist',
      addressLines: mailingAddressLines('The Setlist', 'New York, NY 10013'),
      notice: 'This message may include paid partner creative. Aftertone does not endorse products mentioned.',
      linkColor: '#1f8fd8',
    }),
    addressFooter: '© 2026 The Setlist · Aftertone Media',
  },
  bside: {
    id: 'bside',
    displayName: 'B-Side',
    shortCode: 'BSIDE',
    kind: 'prospect',
    owner: 'am',
    platforms: { sendy: 'b-side' },
    sponsorBarTemplate: 'bside_sponsored',
    sponsorBarHtml: sponsorBar('B-SIDE'),
    footerHtml: buildMailingFooterHtml({
      organization: 'B-Side',
      addressLines: mailingAddressLines('B-Side', 'New York, NY 10013'),
      notice: 'This message may include paid partner creative. Aftertone does not endorse products mentioned.',
      linkColor: '#6b4e9b',
      background: '#292c34',
      color: '#f3e6d8',
    }),
    addressFooter: '© 2026 B-Side · Aftertone Media',
  },
  backstage: {
    id: 'backstage',
    displayName: 'Backstage',
    shortCode: 'BACKSTAGE',
    kind: 'prospect',
    owner: 'am',
    platforms: { sendy: 'backstage' },
    sponsorBarTemplate: 'backstage_sponsored',
    sponsorBarHtml: sponsorBar('BACKSTAGE'),
    footerHtml: buildMailingFooterHtml({
      organization: 'Backstage',
      addressLines: mailingAddressLines('Backstage', 'New York, NY 10013'),
      notice: 'This message may include paid partner creative. Aftertone does not endorse products mentioned.',
      linkColor: '#ffb070',
      background: '#2a1810',
      color: '#f3e6d8',
    }),
    addressFooter: '© 2026 Backstage · Aftertone Media',
  },
};

export const DISTRIBUTION_DESTINATIONS = ['setlist', 'bside', 'backstage'];

export function getList(id) {
  return LISTS[id];
}

export function allListIds() {
  return Object.keys(LISTS);
}

export function listsByKind(kind) {
  return Object.values(LISTS).filter((l) => l.kind === kind);
}

export function houseListForClient(clientId) {
  return Object.values(LISTS).find((l) => l.kind === 'house' && l.owner === clientId);
}

export function prospectLists() {
  return listsByKind('prospect');
}
