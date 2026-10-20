const SIGN_OFFS = [
  'See you out there', 'Keep it loud', 'Until the next tide', 'Class dismissed',
  'Stay charged', 'Sincerely', 'Talk Soon', 'Best', 'Regards',
];

function signOffAlt() {
  return SIGN_OFFS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
}

export function stripGreetingSignaturePs(bodyHtml, hints = {}) {
  if (!bodyHtml) return '';
  let s = bodyHtml;

  s = s.replace(
    /^(\s*(?:<br\s*\/?>\s*)*)<(p|div|span|strong|em|u)[^>]*>\s*(?:Dear|Hello|Hi|Hey)\s+(?:FNAME|\[FirstName[^\]]*\]|[^,<]{1,60}),\s*<\/\2>\s*(?:<br\s*\/?>\s*)*/i,
    '$1',
  );
  s = s.replace(
    /^(\s*(?:<br\s*\/?>\s*)*)(?:Dear|Hello|Hi|Hey)\s+(?:FNAME|\[FirstName[^\]]*\]|[^,<\n]{1,60}),\s*(?:<br\s*\/?>\s*)*/i,
    '$1',
  );
  s = s.replace(
    /(<p[^>]*>\s*(?:<[^>]+>\s*)*P\.?\s*S\.?\b[\s\S]*?<\/p>)(\s*<[^>]+>)*\s*$/i,
    '',
  );

  const group = signOffAlt();
  s = s.replace(
    new RegExp(
      `(<p[^>]*>\\s*(?:<[^>]+>\\s*)*(?:${group}),?\\s*(?:<\\/[^>]+>\\s*)*<\\/p>[\\s\\S]*)$`,
      'i',
    ),
    '',
  );
  s = s.replace(
    new RegExp(`(\\s*(?:<br\\s*\\/?>\\s*)*(?:${group}),[\\s\\S]*)$`, 'i'),
    '',
  );

  if (hints.senderName) {
    const esc = String(hints.senderName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(
      new RegExp(`(\\s*<p[^>]*>\\s*(?:<[^>]+>\\s*)*<img[^>]*>[\\s\\S]*?</p>\\s*)+$`, 'i'),
      '',
    );
    s = s.replace(
      new RegExp(
        `(\\s*<p[^>]*>\\s*(?:<[^>]+>\\s*)*${esc}[\\s\\S]*?</p>(?:\\s*<p[^>]*>[\\s\\S]*?</p>)*)\\s*$`,
        'i',
      ),
      '',
    );
  }

  s = s.replace(/(<br\s*\/?>\s*){2,}$/i, '');
  return s.trim();
}

export function normalizeGreetingFallback(raw) {
  let s = String(raw || '').trim();
  for (let i = 0; i < 3; i++) {
    const tagMatch = s.match(/\[\s*FirstName\s*,?\s*fallback\s*=\s*(.*)\]\s*$/i);
    if (!tagMatch) break;
    s = tagMatch[1].trim();
  }
  s = s.replace(/[,.\s]+$/, '').trim();
  s = s.replace(/^(?:dear|hello|hi|hey)\s+/i, '').trim();
  s = s.replace(/,/g, '').trim();
  return s;
}

export function stripPsPrefix(psHtml) {
  if (!psHtml) return '';
  let s = psHtml.trim();
  for (let i = 0; i < 6; i++) {
    const before = s;
    s = s.replace(
      /^(<p[^>]*>\s*(?:<(?:strong|em|b|i|span|u)[^>]*>\s*)*)P\.?\s*S\.?[:.\s\u00a0—–-]+/i,
      '$1',
    );
    if (s === before) break;
  }
  return s;
}
