// Artist roster — Aftertone Media clients. Each artist owns a house file.
// Adding an artist = add an entry here. Nothing else should hardcode names.

export const PLACEHOLDER_GRAPHIC_URL =
  'https://placehold.co/321x400/1a1a1a/ffffff.png?text=Sidebar';
export const PLACEHOLDER_VIDEO_GRAPHIC_URL =
  'https://placehold.co/600x338/1a1a1a/ffffff.png?text=Roadblock';

// Public Unsplash photos (Unsplash License) — paste/apply as a demo graphic.
// Not treated as “empty placeholder”; they render in the email like a real upload.
export const EXAMPLE_GRAPHIC_URL =
  'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?auto=format&fit=crop&w=321&h=400&q=80';
export const EXAMPLE_VIDEO_GRAPHIC_URL =
  'https://images.unsplash.com/photo-1470229722913-7c0e2dbbafd3?auto=format&fit=crop&w=600&h=338&q=80';

function escapeFooter(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Postal block: organization, address lines, city. Never a "c/o Aftertone Media" line. */
export function mailingAddressLines(organization, city, addressLine1, addressLine2) {
  const org = String(organization || 'Aftertone Media').trim() || 'Aftertone Media';
  const loc = String(city || 'New York, NY 10013').trim() || 'New York, NY 10013';
  const line1 = addressLine1 === undefined ? 'PO Box 2046' : String(addressLine1 || '').trim();
  const line2 = String(addressLine2 || '').trim();
  return [org, line1, line2, loc].filter(Boolean);
}

export function normalizeHexColor(value, fallback = '#6b4e9b') {
  const raw = String(value || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.slice(1).toLowerCase()}`;
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toLowerCase()}`;
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toLowerCase();
  }
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`.toLowerCase();
  }
  return fallback;
}

export function defaultClientUrl(id, domain) {
  const host = String(domain || `${id || 'artist'}.aftertone.demo`)
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  return `https://${host}`;
}

export function resolveClientUrl(client) {
  const direct = String(client?.url || client?.website || '').trim();
  if (/^https?:\/\//i.test(direct)) return direct;
  if (client?.domain || client?.id) return defaultClientUrl(client.id, client.domain);
  return '';
}

export function mailingFooterIsComplete(html) {
  const s = String(html || '');
  return /(?:&copy;|©)\s*2026/.test(s) && /\[unsubscribe\]/.test(s) && /\[webversion\]/.test(s);
}

/** Rebuild derived mailing chrome after overrides / extraClients hydrate. */
export function rebuildHouseFooterHtml(rec) {
  if (!rec) return rec;
  rec.houseFooterHtml = buildMailingFooterHtml({
    organization: rec.displayName,
    addressLines: mailingAddressLines(rec.displayName, rec.city, rec.addressLine1, rec.addressLine2),
    linkColor: rec.brandColor || rec.linkColor || '#111111',
  });
  rec.footerAddress = `&copy; 2026 ${rec.displayName}<br>${rec.city || ''}`.replace(/<br>$/, '');
  return rec;
}

/**
 * CAN-SPAM-style mailing footer for house and prospect sends.
 * Merge tags stay Sendy-shaped: [unsubscribe] and [webversion].
 *
 * Order: copyright → address → subscription notice → View in browser → Unsubscribe.
 */
export function buildMailingFooterHtml({
  organization,
  addressLines = [],
  notice = '',
  linkColor = '#111111',
  background = '#f4f4f4',
  color = '#333333',
} = {}) {
  const org = escapeFooter(organization || 'Aftertone Media');
  const href = (c) => `style="font-weight:700;text-decoration:underline;color:${c};"`;
  const lines = (addressLines || []).map((l) => String(l || '').trim()).filter(Boolean).map(escapeFooter);
  const address = lines.length ? `${lines.join('<br>')}` : '';
  const noticeHtml = notice
    ? `<div style="margin:10px 0 0;font-size:11px;line-height:16px;color:${color};opacity:0.85;">${escapeFooter(notice)}</div>`
    : '';
  return (
    '<table align="center" border="0" cellpadding="0" cellspacing="0" role="presentation" width="100%" style="border-collapse:collapse;width:100%;background:' + background + ';">' +
      '<tbody><tr><td align="center" style="padding:22px 20px 24px;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:20px;color:' + color + ';text-align:center;">' +
        '<div style="margin:0 0 10px;">&copy; 2026 ' + org + ' · Aftertone Media</div>' +
        (address ? `<div style="margin:0 0 16px;">${address}</div>` : '') +
        '<div style="margin:0 0 10px;">You\'re receiving this because you subscribed to ' + org + ' updates from Aftertone Media.</div>' +
        noticeHtml +
        '<div style="margin:12px 0 8px;"><a href="[webversion]" ' + href(linkColor) + '>View in browser</a></div>' +
        '<div style="margin:0;"><strong><a href="[unsubscribe]" ' + href(linkColor) + '>Unsubscribe</a></strong></div>' +
      '</td></tr></tbody>' +
    '</table>'
  );
}

export const UNSUBSCRIBE_FOOTER_HTML = buildMailingFooterHtml({
  organization: 'Aftertone Media',
  addressLines: mailingAddressLines('Aftertone Media', 'New York, NY 10013'),
});

export function artist({
  id, displayName, shortName, brandColor, senderName, signoffGreeting,
  city, addressLine1 = 'PO Box 2046', addressLine2 = '', coverPath = '', url,
}) {
  const color = normalizeHexColor(brandColor);
  const domain = `${id}.aftertone.demo`;
  const mailingLines = mailingAddressLines(displayName, city, addressLine1, addressLine2);
  return {
    id,
    displayName,
    shortName,
    brandColor: color,
    domain,
    url: String(url || '').trim() || defaultClientUrl(id, domain),
    senderName,
    senderTitle: 'Artist',
    signatureLine1: displayName,
    signatureLine2: 'Aftertone Media',
    signoffGreeting,
    platforms: ['sendy'],
    houseListId: `${id}_hf`,
    logoPath: `https://placehold.co/400x120/${color.replace('#', '')}/ffffff.png?text=${encodeURIComponent(shortName)}`,
    logoWidth: '240',
    signaturePath: `https://placehold.co/180x60/eeeeee/111111.png?text=sig`,
    sigImageWidthPct: 32,
    city,
    addressLine1,
    addressLine2,
    footerAddress: `&copy; 2026 ${displayName}<br>${city}`,
    houseFooterHtml: buildMailingFooterHtml({
      organization: displayName,
      addressLines: mailingLines,
      linkColor: color,
    }),
    buttonColor: color,
    buttonTextColor: '#ffffff',
    linkColor: color,
    requiresBoxDisclaimer: false,
    coverPath,
  };
}

export const CLIENTS = {
  mira: artist({
    id: 'mira',
    displayName: 'Mira Vale',
    shortName: 'MIRA',
    brandColor: '#6b4e9b',
    senderName: 'Mira Vale',
    signoffGreeting: 'See you out there',
    addressLine1: 'PO Box 2046',
    addressLine2: 'Studio 4',
    city: 'Los Angeles, CA',
  }),
  redline: artist({
    id: 'redline',
    displayName: 'Redline Saints',
    shortName: 'RDS',
    brandColor: '#c0392b',
    senderName: 'The Saints',
    signoffGreeting: 'Keep it loud',
    addressLine1: 'PO Box 2046',
    addressLine2: 'Garage B',
    city: 'Detroit, MI',
  }),
  glass: artist({
    id: 'glass',
    displayName: 'Glass Harbor',
    shortName: 'GLASS',
    brandColor: '#1f6f8b',
    senderName: 'Glass Harbor',
    signoffGreeting: 'Until the next tide',
    addressLine1: 'PO Box 2046',
    addressLine2: 'Pier 7',
    city: 'Portland, OR',
  }),
  nightschool: artist({
    id: 'nightschool',
    displayName: 'Night School',
    shortName: 'NS',
    brandColor: '#2c3e50',
    senderName: 'Night School',
    signoffGreeting: 'Class dismissed',
    addressLine1: 'PO Box 2046',
    addressLine2: 'Unit 12',
    city: 'Atlanta, GA',
  }),
  lowvolt: artist({
    id: 'lowvolt',
    displayName: 'Low Voltage',
    shortName: 'LV',
    brandColor: '#d4a017',
    senderName: 'Low Voltage',
    signoffGreeting: 'Stay charged',
    addressLine1: 'PO Box 2046',
    addressLine2: 'Warehouse 3',
    city: 'Brooklyn, NY',
  }),
};

export function getClient(id) {
  return CLIENTS[id];
}

export function allClientIds() {
  return Object.keys(CLIENTS);
}

export function clientDisplayName(id) {
  return CLIENTS[id]?.displayName ?? id;
}

export function clientShortName(id) {
  return CLIENTS[id]?.shortName ?? id.toUpperCase();
}
