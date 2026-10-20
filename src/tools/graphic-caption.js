// src/tools/graphic-caption.js
//
// Tools tab → Graphic Caption.
//
// Captions are burned into a fixed PSD banner box — a hard physical constraint,
// not a style choice. The reference box is BigNoodleTitling, two lines, ~28
// characters per line, hard max. A caption is written as one string with the
// line break marked by " / " (matching how the copy is drafted), e.g.:
//
//   "ONE CITIZEN STOOD UP. / A JUDGE STEPPED DOWN."
//
// The banner text can't reflow, so a line over the limit literally gets clipped
// ("TO FIGHT" fell off the bottom once). This module counts characters per line
// against the template limit and lints for the traps the writer flagged — most
// importantly ambiguous "they/them" (name the actor instead).
//
// Pure (no DOM, no fetch). Works server-side and client-side.

export const CAPTION_DEFAULTS = { maxChars: 28, maxLines: 2 };

/** Split a caption into its display lines. Line break is marked with " / ". */
export function splitCaptionLines(caption) {
  return String(caption || '')
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Per-line stats vs the template's character limit.
 * @returns {Array<{ text: string, len: number, over: boolean }>}
 */
export function captionLineStats(caption, { maxChars = CAPTION_DEFAULTS.maxChars } = {}) {
  return splitCaptionLines(caption).map((text) => ({
    text,
    len: text.length,
    over: text.length > maxChars,
  }));
}

/** "20 / 21" — the per-line character counts, for display next to an option. */
export function captionCountLabel(caption, opts = {}) {
  return captionLineStats(caption, opts).map((l) => l.len).join(' / ');
}

/** Ambiguous third-person pronouns — the writer's hard "never say they" rule. */
const AMBIGUOUS_PRONOUN = /\b(they|them|their|theirs|they're|they've)\b/i;

/**
 * Lint a caption against the template + house rules.
 * @returns {{ ok: boolean, lines: object[], issues: string[] }}
 */
export function lintCaption(caption, {
  maxChars = CAPTION_DEFAULTS.maxChars,
  maxLines = CAPTION_DEFAULTS.maxLines,
} = {}) {
  const lines = captionLineStats(caption, { maxChars });
  const issues = [];
  if (lines.length === 0) issues.push('Empty caption.');
  if (lines.length > maxLines) issues.push(`${lines.length} lines — the box holds ${maxLines}.`);
  const over = lines.filter((l) => l.over);
  for (const l of over) issues.push(`"${l.text}" is ${l.len} chars (max ${maxChars}) — it will clip.`);
  if (AMBIGUOUS_PRONOUN.test(caption)) {
    issues.push('Ambiguous pronoun ("they/them") — name the actor instead.');
  }
  return { ok: issues.length === 0, lines, issues };
}

/** Normalize whatever the model returns into "LINE1 / LINE2" strings. */
function fitLine(text, maxChars) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!raw) return '';
  if (raw.length <= maxChars) return raw;
  return raw.slice(0, maxChars).replace(/\s+\S*$/, '').trim();
}

function firstPhrase(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/[.!?\n·]/)[0] || '';
}

/**
 * Local caption options for album art / social graphics when Claude is offline.
 */
export function draftGraphicCaptions({
  bodyText = '',
  mustHaves = '',
  cta = '',
  imageContext = '',
  tone = 'all',
  maxChars = CAPTION_DEFAULTS.maxChars,
  maxLines = CAPTION_DEFAULTS.maxLines,
  feedback = '',
} = {}) {
  const toneLine = {
    hype: 'TURN IT UP',
    chill: 'TAKE IT SLOW',
    moody: 'AFTER DARK',
    radio: 'ON THE AIR',
    custom: '',
    all: '',
  }[String(tone || 'all')] || '';
  const proof = fitLine(mustHaves.split(/[·\n]/)[0] || firstPhrase(bodyText) || 'OUT THIS FRIDAY', maxChars);
  const scene = fitLine(imageContext || toneLine || 'ON THE COVER', maxChars);
  const action = fitLine(cta || 'LISTEN NOW', maxChars);
  const revised = fitLine(feedback || toneLine || 'NEW MUSIC OUT NOW', maxChars);

  const pairs = [
    [proof, action],
    [revised, action],
    [scene, action],
  ];

  const options = pairs.map((lines) => {
    const kept = lines.filter(Boolean).slice(0, Math.max(1, maxLines));
    if (maxLines === 1) return kept[0] || action;
    return kept.join(' / ');
  });

  return {
    options,
    recommendedIndex: 0,
    rationale: 'Must-have on line 1, CTA on the last line, inside the box.',
    imageNote: imageContext ? 'Let the artwork carry the scene — do not restate it.' : '',
    accuracyFlag: '',
  };
}

export function normalizeCaptionOption(opt) {
  if (opt == null) return '';
  if (typeof opt === 'string') return splitCaptionLines(opt).join(' / ');
  // { line1, line2 } shape
  const parts = [opt.line1, opt.line2, opt.line3]
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  return parts.join(' / ');
}
