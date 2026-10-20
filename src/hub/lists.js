// src/hub/lists.js
//
// Lists registry — every email list the system can target.
//
// Two kinds:
//   kind: 'house'    — owned by a client (their subscribers)
//   kind: 'prospect' — owned by Media Bridge (IC, TLD)
//
// The kind drives downstream behavior:
//   - Push: house lists go to client's platform; prospect to MB's
//   - Editor: prospect lists get a sponsor bar header in the email
//   - Routing: HF/OHF target houses, MB/3P target prospects (typically;
//     anything-anywhere is allowed, see schema.labelFor for the rules)

export const LISTS = {
  // --- House lists (one per client) ---

  omg_hf: {
    id: 'omg_hf',
    displayName: 'OMG House File',
    shortCode: 'omg-hf',
    kind: 'house',
    owner: 'omg',
    platforms: { sendy: 'omg-housefile', mautic: 'omg-housefile' },
    estimatedSize: null, // fill in real numbers when known
  },
  alf_hf: {
    id: 'alf_hf',
    displayName: 'American Liberty Fund House File',
    shortCode: 'alf-hf',
    kind: 'house',
    owner: 'alf',
    platforms: { sendy: 'alf-housefile' },
  },
  lg_hf: {
    id: 'lg_hf',
    displayName: 'Liberty Guard House File',
    shortCode: 'lg-hf',
    kind: 'house',
    owner: 'lg',
    platforms: { sendy: 'liberty-guard-housefile' },
  },
  mfa_hf: {
    id: 'mfa_hf',
    displayName: 'Moms for America House File',
    shortCode: 'mfa-hf',
    kind: 'house',
    owner: 'mfa',
    platforms: { sendy: 'mfa-housefile' },
  },
  ll_hf: {
    id: 'll_hf',
    displayName: 'Loomered House File',
    shortCode: 'll-hf',
    kind: 'house',
    owner: 'll',
    platforms: { sendy: 'loomered-housefile' },
  },
  lg_omg_hf: {
    id: 'lg_omg_hf',
    displayName: 'Liberty Guard — OMG House File',
    shortCode: 'lg-omg-hf',
    kind: 'house',
    owner: 'lg_omg',
    platforms: { sendy: 'lg-omg-housefile' },
  },
  nclu_hf: {
    id: 'nclu_hf',
    displayName: 'NCLU House File',
    shortCode: 'nclu-hf',
    kind: 'house',
    owner: 'nclu',
    platforms: { sendy: 'nclu-housefile' },
  },
  hostem_hf: {
    id: 'hostem_hf',
    displayName: 'Project Hostem House File',
    shortCode: 'hostem-hf',
    kind: 'house',
    owner: 'hostem',
    platforms: { sendy: 'hostem-housefile' },
  },
  fw_hf: {
    id: 'fw_hf',
    displayName: 'Freedom Watch House File',
    shortCode: 'fw-hf',
    kind: 'house',
    owner: 'fw',
    // Verified against LiberSend 2026-08-14 (brand id 10) — see
    // SENDY_LISTS['fw-housefile'] in src/hub/sendy.js.
    platforms: { sendy: 'fw-housefile' },
  },

  // --- Prospect lists (Media Bridge owns) ---

  ic: {
    id: 'ic',
    displayName: 'Independent Citizen',
    shortCode: 'IC',
    kind: 'prospect',
    owner: 'mb',
    platforms: { sendy: 'independent-citizen', mautic: 'independent-citizen' },
    sponsorBarTemplate: 'ic_sponsored',
    // Full sponsor bar HTML (the "list header" — wordmark + "Please read from sponsor X")
    // ${sponsorClientName} placeholder gets swapped at render time with the
    // creative client's display name (e.g. "O'Keefe Media Group").
    sponsorBarHtml:
      '<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;max-width:600px;width:100%;background:#ffffff;" width="100%"><tbody>' +
      '<tr><td style="padding:14px 4% 8px;text-align:center;">' +
      '<a href="${headerHref}"><img alt="Independent Citizen" src="https://eimagesrv.com/email/ic/IC_wordmark-main.png" width="300" style="vertical-align:top;max-width:100%;height:auto;border:0;outline:none;display:inline-block;"></a>' +
      '</td></tr>' +
      '<tr><td style="padding:0 4% 4px;font-family:Palatino,serif;font-size:16px;line-height:20px;color:#2c2c2c;text-align:center;">' +
      '<hr style="margin:8px 0;">Please read the update below from our sponsor, ${sponsorClientName}.<hr style="margin:8px 0 4px;">' +
      '</td></tr></tbody></table>',
    // Full bottom footer HTML for emails sent to IC.
    footerHtml:
      '<table align="center" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
      '<tr><td style="padding:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#ffffff;font-size:12px;line-height:23px;color:#000000;text-align:left;">' +
      '<center><hr><br>' +
      '&copy; 2026 Independent Citizen<br>11300 Astarita Ave<br>Partlow, VA 22534<br>' +
      'Material Connection Disclosure: The sender of this email may receive compensation for the advertising contained in this message. ' +
      'Any products or services offered by sponsors or advertisers have not been evaluated by Independent Citizen and as such no warranty or claims are made.<br><br>' +
      '<strong>To opt-out of marketing emails like these, please unsubscribe below.</strong><br>' +
      '<a href="[unsubscribe]" style="text-decoration:underline;color:#4230fe;">Unsubscribe</a><br>' +
      '<a href="[webversion]" style="text-decoration:underline;color:#4230fe;">View Web Version</a>' +
      '</center></td></tr></tbody></table>',
    addressFooter: '© 2026 Independent Citizen · Partlow, VA',
  },
  tld: {
    id: 'tld',
    displayName: 'The Liberty Dispatch',
    shortCode: 'TLD',
    kind: 'prospect',
    owner: 'mb',
    platforms: { sendy: 'the-liberty-dispatch', mautic: 'the-liberty-dispatch' },
    sponsorBarTemplate: 'tld_sponsored',
    sponsorBarHtml:
      '<table border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;max-width:600px;width:100%;background:#ffffff;" width="100%"><tbody>' +
      '<tr><td style="padding:14px 4% 8px;text-align:center;">' +
      '<a href="${headerHref}"><img alt="The Liberty Dispatch" src="https://eimagesrv.com/email/tld/TLD-Logo-v2.png" width="300" style="vertical-align:top;max-width:100%;height:auto;border:0;outline:none;display:inline-block;"></a>' +
      '</td></tr>' +
      '<tr><td style="padding:0 4% 4px;font-family:Palatino,serif;font-size:16px;line-height:20px;color:#2c2c2c;text-align:center;">' +
      '<hr style="margin:8px 0;">Please read the update below from our sponsor, ${sponsorClientName}.<hr style="margin:8px 0 4px;">' +
      '</td></tr></tbody></table>',
    footerHtml:
      '<table align="center" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
      '<tr><td style="padding:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#292c34;font-size:12px;line-height:23px;color:#ffffff;text-align:left;">' +
      '<center><hr><br>' +
      '&copy; 2026 The Liberty Dispatch<br>11300 Astarita Ave<br>Partlow, VA 22534<br>' +
      'Material Connection Disclosure: The sender of this email may receive compensation for the advertising contained in this message. ' +
      'Any products or services offered by sponsors or advertisers have not been evaluated by The Liberty Dispatch and as such no warranty or claims are made.<br><br>' +
      '<strong>To opt-out of marketing emails like these, please unsubscribe below.</strong><br>' +
      '<a href="[unsubscribe]" style="text-decoration:underline;color:hsl(220,100%,70%);">Unsubscribe</a><br>' +
      '<a href="[webversion]" style="text-decoration:underline;color:hsl(220,100%,70%);">View Web Version</a>' +
      '</center></td></tr></tbody></table>',
    addressFooter: '© 2026 The Liberty Dispatch · Partlow, VA',
  },
};

/** Get list by id */
export function getList(id) {
  return LISTS[id];
}

/** All list ids */
export function allListIds() {
  return Object.keys(LISTS);
}

/** Filter lists by kind */
export function listsByKind(kind) {
  return Object.values(LISTS).filter((l) => l.kind === kind);
}

/** Get the house list for a client */
export function houseListForClient(clientId) {
  return Object.values(LISTS).find(
    (l) => l.kind === 'house' && l.owner === clientId,
  );
}

/** Get all prospect lists (IC, TLD, future) */
export function prospectLists() {
  return listsByKind('prospect');
}
