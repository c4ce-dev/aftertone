// src/hub/clients.js
//
// Client registry — single source of truth for the Media Bridge clients.
// Each entry is the canonical record referenced by campaign.sourceId.
//
// Adding a new client = add an entry here. Nothing else in the app should
// hardcode client info — every other module reads from this registry.
//
// Keys are the UTM slugs used in campaign generated slugs and the home
// "Start new campaign" client picker chips.

// Liberty Guard's mailing address. Shared by `lg` and `lg_omg` (both mail as
// Liberty Guard) and by LG_HOUSE_FOOTER_HTML below — one constant so the
// address can never again be right in one copy and stale in another.
const LG_FOOTER_ADDRESS =
  '&copy; 2026 Liberty Guard, Inc.<br>2120 Powers Ferry Road, Suite 125<br>Atlanta, GA 30339';

/** IC-style house mailing footer (white band, hr, Sendy merge tags). */
const LG_HOUSE_FOOTER_HTML =
  '<table align="center" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
  '<tr><td style="padding:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#ffffff;font-size:12px;line-height:23px;color:#000000;text-align:left;">' +
  '<center><hr><br>' +
  `${LG_FOOTER_ADDRESS}<br><br>` +
  '<strong>To opt-out of marketing emails like these, please unsubscribe below.</strong><br>' +
  '<a href="[unsubscribe]" style="text-decoration:underline;color:#4230fe;">Unsubscribe</a><br>' +
  '<a href="[webversion]" style="text-decoration:underline;color:#4230fe;">View Web Version</a>' +
  '</center></td></tr></tbody></table>';

export const CLIENTS = {
  omg: {
    id: 'omg',
    displayName: "O'Keefe Media Group",
    shortName: 'OMG',
    brandColor: '#000000',
    brandColorAccent: '#ff6600',
    domain: 'omg.org',
    senderName: "James O'Keefe",
    senderTitle: 'Founder and CEO',
    signatureLine1: "Founder, O'Keefe Media Group",
    signatureLine2: '',
    signoffGreeting: 'In Truth',
    defaultDonationAmount: 35,
    platforms: ['sendy', 'mautic'],
    houseListId: 'omg_hf',
    // Real CDN assets — match the URLs used in mb-cursor's client-hub.js
    logoPath: 'https://eimagesrv.com/email/omg/omg-shadow-header-400px.png',
    logoWidth: '276',
    signaturePath: 'https://eimagesrv.com/email/omg/okeefesignature.png',
    sigImageWidthPct: 38,
    // Branded metallic footer image — sits ABOVE the address footer for HF sends
    metallicFooterImg: 'https://eimagesrv.com/email/omg/omg-metallic-footer.jpg',
    footerAddress: "&copy; 2026 Transparency 1<br>PO Box 2945, 640 Clematis Street<br>West Palm Beach, FL 33401",
    // Full client-house footer (used for HF / OHF) — dark background, white text, unsub
    houseFooterHtml:
      '<table align="center" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
      '<tr><td style="padding:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#292c34;font-size:14px;line-height:23px;color:#ffffff;text-align:center;">' +
      '&copy; 2026 Transparency 1<br>PO Box 2945, 640 Clematis Street<br>West Palm Beach, FL 33401<br><br>' +
      '<a href="[unsubscribe]" style="text-decoration:underline;color:#ffffff;">Unsubscribe</a><br>' +
      '<a href="[webversion]" style="text-decoration:underline;color:#ffffff;">View Web Version</a>' +
      '</td></tr></tbody></table>',
    requiresBoxDisclaimer: false,
    tagline: 'investigative storytelling · rapid reveals',
  },

  alf: {
    id: 'alf',
    displayName: 'American Liberty Fund',
    shortName: 'ALF',
    brandColor: '#d04500',
    domain: 'americanlibertyfund.com',
    senderName: 'Shane Cory',
    senderTitle: 'Founder and President',
    signoffGreeting: 'With Respect and Gratitude',
    defaultDonationAmount: 35,
    platforms: ['sendy'],
    houseListId: 'alf_hf',
    logoPath: 'https://eimagesrv.com/email/alf/ALF-Log-Ret.gif',
    logoWidth: '40%',
    signaturePath: 'https://eimagesrv.com/email/alf/sc-sig.png',
    sigImageWidthPct: 25,
    footerAddress:
      '&copy; 2026 American Liberty Fund<br>11300 Astarita Ave<br>Partlow, VA 22534',
    requiresBoxDisclaimer: true,
    tagline: 'grassroots patriot donors',
  },

  lg: {
    id: 'lg',
    displayName: 'Liberty Guard',
    shortName: 'LG',
    brandColor: '#3aa9e8',
    domain: 'libertyguard.com',
    senderName: 'Bob Barr',
    senderTitle: 'Chairman',
    signoffGreeting: 'For Liberty',
    defaultDonationAmount: 35,
    platforms: ['sendy'],
    houseListId: 'lg_hf',
    logoPath:
      'https://files.anedot.com/account_images/ffd1d648-9dbd-4c3c-af55-20015cb0b167/file/5328a370-562e-410a-8860-e90997728bcd.png',
    logoWidth: '70%',
    signaturePath: 'https://eimagesrv.com/email/omg/okeefesignature.png',
    sigImageWidthPct: 38,
    footerAddress: LG_FOOTER_ADDRESS,
    houseFooterHtml: LG_HOUSE_FOOTER_HTML,
    requiresBoxDisclaimer: false,
    tagline: 'liberties · watchdog content',
  },

  mfa: {
    id: 'mfa',
    displayName: 'Moms for America',
    shortName: 'MFA',
    brandColor: '#6a3a9c',
    domain: 'momsforamerica.us',
    senderName: 'Kimberly Fletcher',
    senderTitle: 'President',
    signoffGreeting: 'For Faith, Family, and Freedom',
    defaultDonationAmount: 35,
    platforms: ['sendy'],
    houseListId: 'mfa_hf',
    logoPath: 'http://eimagesrv.wpengine.com/email/mfa/mfa-logo-long.png',
    logoWidth: '276',
    signaturePath: '',
    sigImageWidthPct: 35,
    footerAddress: '&copy; 2026 Moms for America<br>1440 State Highway 248 Ste Q304<br>Branson, MO 65616',
    requiresBoxDisclaimer: false,
    tagline: 'faith · family · freedom',
  },

  ll: {
    id: 'll',
    displayName: 'Loomered',
    shortName: 'LL',
    brandColor: '#cc0000',
    domain: 'loomered.com',
    senderName: 'Laura Loomer',
    senderTitle: 'Founder',
    signoffGreeting: 'With Vigilance',
    defaultDonationAmount: 35,
    platforms: ['sendy'],
    houseListId: 'll_hf',
    logoPath: 'https://eimagesrv.com/email/loomer/Loomered-ht-logo.png',
    logoWidth: '70%',
    signaturePath: 'https://eimagesrv.com/email/loomer/Loomer-Sig.jpg',
    sigImageWidthPct: 40,
    footerAddress: '&copy; 2026 Loomered',
    requiresBoxDisclaimer: false,
    tagline: 'breaking scoops · heat',
  },

  lg_omg: {
    id: 'lg_omg',
    displayName: 'Liberty Guard — OMG',
    shortName: 'LG-OMG',
    brandColor: '#5cc1f5',
    domain: 'libertyguard.com',
    senderName: "James O'Keefe",
    senderTitle: "Founder and CEO, O'Keefe Media Group", // legacy single-line; new code uses signatureLine1/2
    signatureLine1: 'Founder and CEO',
    signatureLine2: "O'Keefe Media Group",
    signoffGreeting: 'For Liberty',
    defaultDonationAmount: 35,
    platforms: ['sendy'],
    houseListId: 'lg_omg_hf',
    // LG-OMG is the only client that uses OHF (O'Keefe House File =
    // OMG's housefile). Joint creative routes to BOTH the LG-OMG list
    // (HF) and OMG's list (OHF). See getAvailableListCodes() in
    // src/campaign/schema.js for the rule.
    crossHouseListId: 'omg_hf', // OHF target for LG-OMG campaigns
    logoPath:
      'https://files.anedot.com/account_images/ffd1d648-9dbd-4c3c-af55-20015cb0b167/file/5328a370-562e-410a-8860-e90997728bcd.png',
    logoWidth: '70%',
    signaturePath: 'https://eimagesrv.com/email/omg/okeefesignature.png',
    sigImageWidthPct: 38,
    footerAddress: LG_FOOTER_ADDRESS,
    houseFooterHtml: LG_HOUSE_FOOTER_HTML,
    requiresBoxDisclaimer: false,
    headlineSubheadDefault:
      "James O'Keefe's Legal Defense Fund — administered by Liberty Guard",
    nativeVideoTemplates: true,
    tagline: "James's legal defense",
  },

  nclu: {
    id: 'nclu',
    displayName: 'NCLU',
    shortName: 'NCLU',
    brandColor: '#1a1a3a',
    domain: 'nclu.org',
    senderName: 'John M. Pierce',
    senderTitle: "Harvard Law '00, NCLU Founder",
    signoffGreeting: 'For Justice',
    defaultDonationAmount: 35,
    platforms: ['sendy'],
    houseListId: 'nclu_hf',
    logoPath: 'https://eimagesrv.com/email/nclu/nclu-header.png',
    logoWidth: '95%',
    signaturePath: 'https://eimagesrv.com/email/nclu/jmp-sig.png',
    sigImageWidthPct: 46,
    metallicFooterImg: 'https://eimagesrv.com/email/nclu/nclu-metallic-footer.jpg',
    footerAddress: '&copy; 2026 NCLU<br>2909 W. New Haven Ave., PMB # 451<br>West Melbourne, FL 32904',
    houseFooterHtml:
      '<table align="center" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
      '<tr><td style="padding:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#292c34;font-size:14px;line-height:23px;color:#ffffff;text-align:center;">' +
      '&copy; 2026 NCLU<br>2909 W. New Haven Ave., PMB # 451<br>West Melbourne, FL 32904<br><br>' +
      '<a href="[unsubscribe]" style="text-decoration:underline;color:#ffffff;">Unsubscribe</a><br>' +
      '<a href="[webversion]" style="text-decoration:underline;color:#ffffff;">View Web Version</a>' +
      '</td></tr></tbody></table>',
    requiresBoxDisclaimer: false,
    tagline: 'court battles · legal defense',
  },

  hostem: {
    id: 'hostem',
    displayName: 'Project Hostem',
    shortName: 'HOSTEM',
    brandColor: '#2d3e50',         // dark slate navy — pulled from the project-hostem-lg.png header
    brandColorAccent: '#f7cb00',   // gold — the CTA-button yellow used throughout the creative
    domain: 'hostem.org',
    senderName: 'Shane Cory',
    senderTitle: 'Founder of Project Hostem',
    signoffGreeting: 'Sincerely',
    defaultDonationAmount: 35,
    platforms: ['sendy'],
    houseListId: 'hostem_hf',
    logoPath: 'https://eimagesrv.com/email/hostem/project-hostem-lg.png',
    logoWidth: '400',
    signaturePath: 'https://eimagesrv.com/email/hostem/sc-sig.png',
    sigImageWidthPct: 38,
    // Same Partlow VA address as ALF / IC / TLD — Project Hostem is administered
    // by American Liberty Fund so it sits at the same physical address.
    footerAddress:
      '&copy; 2026 Project Hostem<br>11300 Astarita Ave<br>Partlow, VA 22534',
    // Dark #292c34 footer matching the mockup creative exactly.
    houseFooterHtml:
      '<table align="center" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
      '<tr><td style="padding-left:20px;padding-right:20px;padding-top:20px;padding-bottom:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#292c34;font-size:14px;line-height:23px;color:#ffffff;text-align:center;">' +
      '&copy; 2026 Project Hostem<br>11300 Astarita Ave<br>Partlow, VA 22534<br><br>' +
      '<a href="[unsubscribe]" style="text-decoration:underline;color:#ffffff;">Unsubscribe</a><br>' +
      '<a href="[webversion]" style="text-decoration:underline;color:#ffffff;">View Web Version</a>' +
      '</td></tr></tbody></table>',
    requiresBoxDisclaimer: false,
    tagline: 'corruption resistance · veteran-led',
  },

  fw: {
    id: 'fw',
    displayName: 'Freedom Watch',
    shortName: 'FW',
    brandColor: '#f9c83f', // gold/yellow sampled from the seal logo
    domain: 'freedomwatchusa.org',
    senderName: 'Larry Klayman',
    senderTitle: 'Chairman and General Counsel, Freedom Watch, Inc.', // legacy single-line; new code uses signatureLine1/2
    signatureLine1: 'Founder, Judicial Watch and Freedom Watch',
    signatureLine2: 'Chairman and General Counsel, Freedom Watch, Inc.',
    signoffGreeting: 'In Justice',
    defaultDonationAmount: 25, // FW asks for $25 by default, not the $35 everyone else uses
    platforms: ['sendy'],
    houseListId: 'fw_hf',
    // Transparent PNG (background removed from the old FW_RevvLogo.jpeg),
    // halved to its native 150x150 — upload to this exact path on the SFTP
    // before this goes live.
    logoPath: 'https://eimagesrv.com/email/fw/fw-logo-seal.png',
    logoWidth: '150',
    signaturePath: 'https://eimagesrv.com/email/fw/larry_signature.png',
    sigImageWidthPct: 35,
    footerAddress:
      '&copy; 2026 Freedom Watch, Inc.<br>2020 Pennsylvania Ave, NW #345<br>Washington, DC 20006',
    // Dark footer — matches Shane's hand-built "Fauci 111 times" send exactly
    // (background #292c34 / white text / pipe-separated unsub links), not the
    // white-band style used by LG/OMG.
    houseFooterHtml:
      '<table align="center" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;" width="100%"><tbody>' +
      '<tr><td style="padding:20px;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;background-color:#292c34;font-size:13px;line-height:22px;color:#ffffff;text-align:center;">' +
      '&copy; 2026 Freedom Watch, Inc.<br>2020 Pennsylvania Ave, NW #345<br>Washington, DC 20006<br><br>' +
      'Freedom Watch is a 501(c)(3) organization. Gifts are tax-deductible to the extent allowed by law.<br><br>' +
      '<a href="[unsubscribe]" style="color:#ffffff;text-decoration:underline;">Unsubscribe</a>&nbsp;&nbsp;|&nbsp;&nbsp;<a href="[webversion]" style="color:#ffffff;text-decoration:underline;">View Web Version</a>' +
      '</td></tr></tbody></table>',
    // Top-of-email unsubscribe strip copy (see renderUnsubscribeHeader in
    // src/campaign/render.js) — matches Shane's exact copy/style (gray, not
    // the generic blue link).
    unsubHeaderHtml:
      'Not interested in Freedom Watch updates? <a href="[unsubscribe]" style="color:#777777;text-decoration:underline;">Unsubscribe here</a>.',
    // Larry's red-button theme (from Shane's "Fauci 111 times" send) — the
    // default CTA button everywhere else is yellow/black (#f7cb00 / #000,
    // see src/campaign/button-stamp.js). buttonColor/buttonTextColor are
    // read by buildEmailButtonHtml via the `theme` param threaded through
    // the body pipeline. linkColor is the inline-text donate-link color.
    buttonColor: '#c8102e',
    buttonTextColor: '#ffffff',
    linkColor: '#b3121f',
    requiresBoxDisclaimer: false,
    tagline: 'legal watchdog · government accountability',
  },
};

/** Default placeholder graphic for the right-floated SIDEBAR layout (~321×400 portrait). */
export const PLACEHOLDER_GRAPHIC_URL =
  'http://eimagesrv.wpengine.com/email/placeholder.png';

/** Default placeholder graphic for the full-width ROADBLOCK layout (16:9 video still). */
export const PLACEHOLDER_VIDEO_GRAPHIC_URL =
  'http://eimagesrv.wpengine.com/email/placeholder_video.png';

/** Get client by id, or undefined */
export function getClient(id) {
  return CLIENTS[id];
}

/** All client ids (for picker UIs) */
export function allClientIds() {
  return Object.keys(CLIENTS);
}

/** Get display name for an id, falls back to id */
export function clientDisplayName(id) {
  return CLIENTS[id]?.displayName ?? id;
}

/** Get short UTM slug for display chips */
export function clientShortName(id) {
  return CLIENTS[id]?.shortName ?? id.toUpperCase();
}
