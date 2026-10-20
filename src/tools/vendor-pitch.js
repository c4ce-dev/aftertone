// src/tools/vendor-pitch.js
//
// Tools tab → 3P Vendor Pitch.
//
// A vendor pitch is the short outreach email we send TO a 3P list vendor,
// proposing they mail a sponsor's creative. Shape (see buildVendorPitch):
//
//   {greeting}
//
//   {blurb}                     ← 2–4 short paragraphs from structured fields
//
//   {note}                      ← optional pitch-voice note
//
//   Thank you,
//   {signoff}
//
// This module is pure (no DOM, no fetch): it pulls the structured fields out of
// a pasted creative and assembles the final text. The blurb itself comes from
// api/pitch-claude.js. Works server-side and client-side.

// ──────────────────────────────────────────────────────────────────────────
// Entity + tag helpers
// ──────────────────────────────────────────────────────────────────────────

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&rsquo;/gi, '’')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rdquo;/gi, '”')
    .replace(/&ldquo;/gi, '“')
    .replace(/&hellip;/gi, '…')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function stripToText(html) {
  return decodeHtmlEntities(
    String(html || '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>(?=\S)/gi, ' ')
      .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
}

// ──────────────────────────────────────────────────────────────────────────
// Field extraction from a pasted creative
// ──────────────────────────────────────────────────────────────────────────

/** Subject line — from <title>. */
export function extractSubject(html) {
  const m = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

/**
 * Preview / preheader text — the hidden inbox-preview div at the top of the
 * body. Matches both SIGNAL's `<div id="pt" …>` and hand-built
 * `<div style="width:0px;height:0px;…">` preheaders. Reads the leading text
 * only (stops at the first hidden spacer <span> or comment).
 */
export function extractPreview(html) {
  const src = String(html || '');
  const re = /<div\b[^>]*(?:id=["']pt["']|(?:width|height|max-height)\s*:\s*0)[^>]*>([\s\S]*?)<\/div>/i;
  const m = src.match(re);
  if (!m) return '';
  // Only the visible lead text, before any hidden spacer span / comment.
  let inner = m[1].split(/<span\b|<!--/i)[0];
  const text = stripToText(inner).replace(/\s+/g, ' ').trim();
  return text.slice(0, 200).trim();
}

/**
 * Sender name — best effort. Tries, in order:
 *   1. an <img alt="… signature"> (name = alt minus "signature")
 *   2. a bold name right after a sign-off phrase (In Truth, In Justice, …)
 * Returns '' if nothing confident is found (the user can type it in).
 */
export function extractSender(html) {
  const src = String(html || '');

  const sigImg = src.match(/<img\b[^>]*\balt\s*=\s*["']([^"']*?)\s*signature["'][^>]*>/i);
  if (sigImg && sigImg[1].trim()) return decodeHtmlEntities(sigImg[1]).trim();

  const SIGNOFFS = [
    'In Truth', 'In Justice', 'In Vigilance', 'Sincerely', 'For Liberty',
    'For the truth', 'For Justice', 'With Respect', 'Best Regards', 'Regards',
    'Standing with you', 'Yours truly', 'Talk Soon',
  ];
  const alt = SIGNOFFS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  // sign-off, then within a short window the first <strong>/<b> name.
  const re = new RegExp(`(?:${alt})[,\\s<][\\s\\S]{0,160}?<(?:strong|b)[^>]*>([^<]{2,60})<\\/(?:strong|b)>`, 'i');
  const m = src.match(re);
  if (m && m[1].trim()) return decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim();

  return '';
}

/** Body copy as plain text (chrome and all) — context for the blurb writer. */
export function extractBodyText(html, { maxChars = 6000 } = {}) {
  const text = stripToText(html);
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** Pull every pitch field we can out of a pasted creative HTML document. */
export function extractPitchFieldsFromHtml(html) {
  return {
    subject: extractSubject(html),
    preview: extractPreview(html),
    sender: extractSender(html),
    bodyText: extractBodyText(html),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Structured campaign → outreach letter
// ──────────────────────────────────────────────────────────────────────────

const DEFAULTS = {
  greeting: 'Hi there,',
  signoff: 'Aftertone',
};

const AUDIENCE_LINE = {
  blogs: 'music blogs',
  playlists: 'playlist curators',
  radio: 'radio programmers',
  custom: 'press and partners',
  all: 'music blogs, playlist curators, and radio programmers',
};

const CTA_LINE = {
  stream: 'Lead with the stream, then the live date if it fits the room.',
  tickets: 'Lead with the live dates, then the stream if they want a listen first.',
  watch: 'Lead with the video, then the live date if it fits the room.',
  merch: 'Lead with the drop, then the stream if it helps the post.',
  presave: 'Lead with the pre-save, then the video if you have the slot.',
  follow: 'A follow and a mention is enough if the full post does not fit.',
};

/** Strip merge tags, xlink tokens, and leftover chrome from pitch copy. */
export function cleanPitchText(s) {
  return String(s || '')
    .replace(/\[FirstName\s*,\s*fallback=[^\]]*\]/gi, '')
    .replace(/xlink-[a-z0-9_-]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPitchProse(p) {
  const t = String(p || '').trim();
  if (t.length < 40) return false;
  if (/fallback=/i.test(t)) return false;
  if (/^hey\b/i.test(t)) return false;
  if (/^out now\b/i.test(t)) return false;
  if (/xlink-/i.test(t)) return false;
  return true;
}

/** lpCopy / sample paragraphs only — never a concatenated featured-email dump. */
export function splitPitchParagraphs(text) {
  return String(text || '')
    .split(/\n{2,}/)
    .map((p) => cleanPitchText(p.replace(/\s+/g, ' ')))
    .filter(isPitchProse)
    .slice(0, 2);
}

function extractPitchParagraphsFromHtml(html) {
  const ps = [];
  const re = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const t = cleanPitchText(stripToText(m[1]));
    if (isPitchProse(t)) ps.push(t);
  }
  return ps.slice(0, 2);
}

/**
 * Pitch fields from one AM campaign. Sender/subject/preview are metadata for
 * the UI; body copy comes from lpCopy or featured <p> prose — not slug,
 * shortName, kicker, or merge-tag greetings mashed into one sentence.
 */
export function pitchContextFromCampaign(campaign, client = {}) {
  if (!campaign) {
    return {
      artistName: '',
      title: '',
      sender: '',
      subject: '',
      preview: '',
      paragraphs: [],
      primaryCta: 'stream',
      lpCopy: '',
    };
  }
  const subjects = campaign.base?.subjects || [];
  const subj = subjects.find((s) => s.id === campaign.base?.defaultSubjectId) || subjects[0];
  const lpCopy = String(campaign.lpConfig?.supportingCopy || '').trim();
  const paragraphs = splitPitchParagraphs(lpCopy).length
    ? splitPitchParagraphs(lpCopy)
    : extractPitchParagraphsFromHtml(campaign.base?.bodyHtml || '');
  return {
    artistName: String(client.displayName || '').trim(),
    title: String(campaign.lpConfig?.headlineOverride || '').trim(),
    sender: String(
      campaign.base?.signatureOverride?.senderName || client.senderName || client.displayName || '',
    ).trim(),
    subject: String(subj?.text || '').trim(),
    preview: String(campaign.base?.previewText || '').trim(),
    paragraphs,
    primaryCta: campaign.base?.primaryCta || 'stream',
    lpCopy,
  };
}

/**
 * Local media-pitch draft so assist still works without an API key.
 * Builds 2–4 short paragraphs from structured fields only.
 */
export function draftMediaPitch({
  artistName = '',
  title = '',
  paragraphs = [],
  lpCopy = '',
  sender = '',
  subject = '',
  preview = '',
  subjectMode = 'single',
  extraNotes = '',
  standingNotes = [],
  feedback = '',
  mode = 'generate',
  audience = 'blogs',
  primaryCta = 'stream',
} = {}) {
  const artist = cleanPitchText(artistName || sender) || 'this artist';
  const release = cleanPitchText(title) || 'new music';
  const audienceLine = AUDIENCE_LINE[audience] || AUDIENCE_LINE.all;
  const whoWhat = `We're offering ${release} from ${artist} to ${audienceLine} this week.`;
  const prose = (Array.isArray(paragraphs) && paragraphs.length
    ? paragraphs.map(cleanPitchText).filter(isPitchProse)
    : splitPitchParagraphs(lpCopy)
  ).slice(0, 2);
  const cta = CTA_LINE[primaryCta] || CTA_LINE.stream;
  const parts = [whoWhat, ...prose, cta];
  if (mode === 'revise' && String(feedback || '').trim()) {
    parts.push(cleanPitchText(feedback));
  }
  const blurb = parts.filter(Boolean).join('\n\n');

  const who = artist;
  const subjectOptions = subjectMode === 'options'
    ? [
      subject || `${who} — new music this week`,
      preview || 'Ready for your evening shift',
      'A track worth the playlist slot',
    ].map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
    : [];

  return { blurb, subjectOptions };
}

/**
 * Assemble the outreach letter. Greeting, 2–4 paragraphs, optional note,
 * Aftertone sign-off. Sender/subject/preview stay in the UI — not the body.
 */
export function buildVendorPitch({
  greeting,
  blurb = '',
  note = '',
  extraNotes = '',
  signoff,
} = {}) {
  const g = (greeting ?? DEFAULTS.greeting).trim();
  const s = (signoff ?? DEFAULTS.signoff).trim();
  const extra = String(note || extraNotes || '').trim();
  const blocks = [];
  if (g) blocks.push(g);
  if (blurb.trim()) blocks.push(blurb.trim());
  if (extra) blocks.push(extra);
  blocks.push(`Thank you,\n${s}`);
  return blocks.join('\n\n');
}

/** Full letter for one campaign (local template, no API). */
export function assembleCampaignPitch(campaign, client, {
  greeting,
  signoff,
  audience = 'blogs',
  extraNotes = '',
} = {}) {
  const ctx = pitchContextFromCampaign(campaign, client);
  const { blurb } = draftMediaPitch({ ...ctx, audience, extraNotes });
  return {
    ...ctx,
    blurb,
    text: buildVendorPitch({ greeting, blurb, extraNotes, signoff }),
  };
}

export { DEFAULTS as VENDOR_PITCH_DEFAULTS };
