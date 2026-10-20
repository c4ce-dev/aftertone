// src/campaign/mammoth-body.js
//
// Slice the email-body region out of a mammoth-produced HTML document and
// return it ready for the campaign editor.
//
// Why this exists: Claude is great at extracting structured metadata
// (subjects, sender, links, PS, LP fields) but it tends to paraphrase the
// body and silently drop inline <strong> emphasis. Mammoth preserves every
// bold the Word doc had — the trick is identifying which slice of that
// HTML is the actual *email body* (not the "Send date:", "Subject Line
// Options:", etc. doc-instruction metadata above it).
//
// Heuristic boundaries:
//   • START:  first paragraph that begins with a greeting ("Dear ...,",
//             "Hello ...,"), OR an explicit "EMAIL BODY" label / "Body:"
//             heading followed by the next paragraph.
//   • END:    first paragraph that looks like a sign-off line
//             ("Sincerely,", "In Truth,", "For Justice,", etc.) OR a
//             "P.S." paragraph — whichever comes first.
//
// Anything between START and END is returned as-is — bolds, links,
// paragraph structure preserved. The greeting itself is dropped (render
// scaffolds its own); the signature and P.S. are also dropped (handled
// separately).

const SIGNOFFS = [
  'For the truth', 'For truth', 'In Truth', 'In Vigilance',
  'Sincerely', 'Talk Soon',
  'With Respect and Gratitude', 'With Respect', 'For Justice',
  'For Liberty', 'Best Regards', 'Best', 'Regards', 'Yours truly',
  'Standing with you', 'With Vigilance', 'For Faith, Family, and Freedom',
];

function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

const SIGNOFF_RE = new RegExp(
  `^(?:\\s*(?:<(?:strong|em|b|i|span|u)[^>]*>\\s*)*)(?:${SIGNOFFS.map(escRe).join('|')})\\b`,
  'i',
);
const PS_RE = /^(?:\s*(?:<(?:strong|em|b|i|span|u)[^>]*>\s*)*)P\.?\s*S\.?\b/i;
const GREETING_RE = /^(?:\s*(?:<(?:strong|em|b|i|span|u)[^>]*>\s*)*)(?:Dear|Hello|Hi|Hey)\b/i;
const BODY_LABEL_RE = /^(?:\s*(?:<(?:strong|em|b|i|span|u)[^>]*>\s*)*)(?:EMAIL\s+BODY|BODY|Email Body)\b/i;
// "— James", "—Bob", "- James O'Keefe" — common signature opener when there's
// no formal "Sincerely," line.
const EMDASH_NAME_RE = /^\s*[—–-]\s*[A-Z][a-zA-Z'’.\-]+/;
// Standalone short signature line: 1–6 words, starts with a capital, no
// trailing period (real prose almost always ends in punctuation). Used as a
// secondary cue when paired with another short line below (typical
// name + title pattern: "James O'Keefe" / "Founder, O'Keefe Media Group").
function looksLikeSignatureLine(text) {
  if (!text) return false;
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length === 0 || t.length > 80) return false;
  const words = t.split(' ');
  if (words.length > 8) return false;
  // First word starts with a capital letter
  if (!/^[A-Z]/.test(t)) return false;
  // Looks like a name OR a job-title line (e.g. "Founder, OMG")
  return true;
}

// Markers that identify doc-instruction labels we should skip. Mammoth often
// emits these as the FIRST <strong>…</strong> tag of a paragraph followed by
// a colon — e.g. "<strong>Send date: </strong>Monday, June 1, 2026".
const INSTRUCTION_LABEL_RE = /^(?:Send date|Anchor story|Match window|SUBJECT|Subject Line|PREVIEW TEXT|Preview Text|FUNDRAISING EMAIL|Headline|Subhead|YouTube|EMAIL CREATIVE|From|To)\b/i;

/**
 * Split mammoth HTML into the rough document blocks we can reason about.
 * Each block is a single root-level paragraph, list, or heading.
 */
function splitBlocks(html) {
  if (!html) return [];
  // Mammoth output is generally a flat sequence of <h1>/<h2>/<p>/<ul>/<ol>
  // blocks at the top level. Use a simple regex split rather than a full DOM
  // parser since we don't want a heavy dep here.
  const re = /<(h[1-6]|p|ul|ol|table|blockquote|div)\b[^>]*>[\s\S]*?<\/\1>/gi;
  const blocks = html.match(re) || [];
  return blocks;
}

/** Strip leading/trailing whitespace inside the visible content of a block. */
function blockText(block) {
  return block.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Pull the email body region out of `mammothHtml`. Returns '' if no
 * reasonable boundary can be found (caller falls back to Claude's output).
 *
 * The greeting paragraph is dropped from the start (render.js scaffolds
 * its own). The signature and P.S. are dropped from the end.
 *
 * @param {string} mammothHtml — the full HTML mammoth produced from the doc
 * @returns {string} — body region HTML (bolds intact), or '' if not found
 */
export function extractBodyFromMammoth(mammothHtml) {
  if (!mammothHtml || typeof mammothHtml !== 'string') return '';
  const blocks = splitBlocks(mammothHtml);
  if (blocks.length === 0) return '';

  // 1. Find START: greeting line, OR a paragraph immediately after a "BODY" label.
  let startIdx = -1;
  for (let i = 0; i < blocks.length; i++) {
    const text = blockText(blocks[i]);
    if (BODY_LABEL_RE.test(text)) {
      // The label itself is a header — body starts at the next block
      startIdx = i + 1;
      break;
    }
    if (GREETING_RE.test(text)) {
      // The greeting block is part of the body region but we'll drop it as
      // a separate step (so render.js doesn't double-stamp the greeting).
      startIdx = i;
      break;
    }
  }
  if (startIdx === -1) return '';

  // 2. Find END: first sign-off, P.S., or em-dash signature line.
  let endIdx = blocks.length;
  for (let i = startIdx + 1; i < blocks.length; i++) {
    const text = blockText(blocks[i]);
    // Standard "Sincerely," / "P.S. …"
    if (SIGNOFF_RE.test(text) || PS_RE.test(text)) {
      endIdx = i;
      break;
    }
    // "— James O'Keefe" style: signature line that opens with an em-dash
    // (no "Sincerely," before it).
    if (EMDASH_NAME_RE.test(text)) {
      endIdx = i;
      break;
    }
    // Trailing name + title pair: two consecutive short capitalized lines
    // at the end of the doc with no period at the end of the first one.
    // Catches "James O'Keefe" followed by "Founder, OMG" — even if there's
    // no em-dash or "Sincerely" line.
    if (looksLikeSignatureLine(text)) {
      // Confirm the run continues to the end (signatures are at the end —
      // a random short line in the middle of prose shouldn't end the body).
      const tailLooksLikeSig = blocks.slice(i).every((b) => {
        const bt = blockText(b);
        if (!bt) return true; // empty
        return looksLikeSignatureLine(bt) || EMDASH_NAME_RE.test(bt) || PS_RE.test(bt);
      });
      if (tailLooksLikeSig) {
        endIdx = i;
        break;
      }
    }
  }

  // 3. Drop the greeting block at the very start (if present). Render
  //    builds its own "Dear [FirstName,fallback=X]," scaffold.
  let firstContentIdx = startIdx;
  if (GREETING_RE.test(blockText(blocks[firstContentIdx] || ''))) {
    firstContentIdx += 1;
  }

  // 4. Drop any leading doc-instruction labels we might have crossed.
  while (
    firstContentIdx < endIdx &&
    INSTRUCTION_LABEL_RE.test(blockText(blocks[firstContentIdx] || ''))
  ) {
    firstContentIdx += 1;
  }

  if (firstContentIdx >= endIdx) return '';
  return blocks.slice(firstContentIdx, endIdx).join('\n');
}

/**
 * Pull a P.S. block out of `mammothHtml`. Returns '' when no P.S.
 * paragraph is present. Strips the "P.S." prefix so render.js can scaffold
 * its own.
 */
export function extractPsFromMammoth(mammothHtml) {
  if (!mammothHtml) return '';
  const blocks = splitBlocks(mammothHtml);
  for (let i = 0; i < blocks.length; i++) {
    const text = blockText(blocks[i]);
    if (PS_RE.test(text)) {
      // Strip the "P.S." prefix inside the block while keeping its tags.
      return blocks[i].replace(
        /^(\s*<p[^>]*>\s*(?:<(?:strong|em|b|i|span|u)[^>]*>\s*)*)P\.?\s*S\.?[:.\s —–-]+/i,
        '$1',
      );
    }
  }
  return '';
}

/**
 * Count how many <strong> tags appear inside the body region. Used by the
 * caller to decide whether Claude's body is reliable (matches mammoth's
 * bold density) or worth replacing with the mammoth slice.
 */
export function countStrongTags(html) {
  if (!html) return 0;
  return (html.match(/<strong\b/gi) || []).length;
}
