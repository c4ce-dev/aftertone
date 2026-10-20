// src/campaign/render.js
//
// THE canonical email render. Single function. No drift.
//
// Every screen that needs to display an email — Step 3 preview, dash modal
// preview, Edit HTML preview, the actual push to Sendy/Mautic — calls this
// one function. If output looks wrong somewhere, it's wrong everywhere, and
// fixing it once fixes it everywhere.
//
// What this function does:
//   1. Resolve the variant (base + overrides)
//   2. Pull client info from CLIENTS (logo, signature, footer)
//   3. Pull list info from LISTS (sponsor bar for prospect lists)
//   4. Substitute placeholder tokens (xlinkNx → real URLs, [FirstName,...])
//   5. Emit email-safe HTML (table layout, inline styles, no fancy CSS)
//
// What this function does NOT do:
//   - It doesn't send the email (that's push())
//   - It doesn't track timing (that's phaseState)
//   - It doesn't save anything (it's pure — input → output)

import { CLIENTS, PLACEHOLDER_GRAPHIC_URL, PLACEHOLDER_VIDEO_GRAPHIC_URL } from '../hub/clients.js';
import { LISTS } from '../hub/lists.js';
import { resolveVariant, labelFor } from './schema.js';
import { flattenMergeTags } from '../tools/three-p-converter.js';
import { prepareCampaignHtmlForRender } from './body-pipeline.js';
import { XLINK_TOKEN_RE, xlinkHref } from './xlink-utils.js';

// ──────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────

/**
 * Render the canonical email HTML for a campaign variant.
 *
 * @param {object} campaign
 * @param {string} variantKey   — 'HF' | 'OHF' | 'MB' | '3P'
 * @param {object} [opts]
 * @param {string} [opts.destId] — explicit list id; if omitted, derived from
 *                                  variantKey + sourceId
 * @param {boolean} [opts.includeFullDocument=true] — wrap in <html><body>
 *                                  for standalone rendering. Set false for
 *                                  embedding in a parent doc (e.g. preview).
 * @returns {string} email HTML
 */
export function render(campaign, variantKey, opts = {}) {
  const { includeFullDocument = true, threePCode = null } = opts;

  const client = CLIENTS[campaign.sourceId];
  if (!client) {
    throw new Error(
      `render: unknown sourceId "${campaign.sourceId}" — not in CLIENTS registry`,
    );
  }

  const effectiveClient = resolveEffectiveClientSignature(
    client,
    campaign.base?.signatureOverride || {},
  );

  // Resolve fields: base + variant overrides
  const fields = resolveVariant(campaign, variantKey);

  // Determine destination list (for sponsor bar / footer)
  const destId = opts.destId ?? deriveDestId(campaign, variantKey);
  const destList = destId ? LISTS[destId] : null;
  const isProspect = destList?.kind === 'prospect';

  // Layout selection — explicit format wins, otherwise infer from video signals.
  //   campaign.graphic.format = 'roadblock-16-9' | 'sidebar-321-400'
  //   • set explicitly via QA1 layout toggle
  //   • when null, video campaigns (youtubeUrl set or type==='video') default
  //     to roadblock; everything else defaults to sidebar
  const explicitFormat = campaign.graphic?.format;
  const isVideo = !!(campaign.lpConfig?.youtubeUrl || campaign.type === 'video');
  const useRoadblock = explicitFormat === 'roadblock-16-9'
                    || (!explicitFormat && isVideo);

  // Resolve a graphic URL — real upload, then layout-specific placeholder.
  //   sidebar  → placeholder.png (portrait)
  //   roadblock → placeholder_video.png (16:9 still)
  const placeholderForLayout = useRoadblock
    ? PLACEHOLDER_VIDEO_GRAPHIC_URL
    : PLACEHOLDER_GRAPHIC_URL;
  const graphicUrl =
    (campaign.graphic && !campaign.graphic.isPlaceholder && campaign.graphic.ftpUrl)
      ? campaign.graphic.ftpUrl
      : placeholderForLayout;

  // Substitute placeholders in body + ps. Sendy/Mautic merge-tag format is
  //   [FirstName,fallback=Friend]   ← no space after the first comma,
  //                                   NO trailing comma inside the brackets.
  // The literal comma in `Dear X,` sits OUTSIDE the brackets in the sentence.
  // The fallback value MUST NOT contain a comma (would break the tag), so we
  // strip commas defensively here too — the editor input also strips on type.
  const greetingFallback = normalizeGreetingFallback(fields.greeting) || 'Friend';
  const ctx = {
    fname: `[FirstName,fallback=${greetingFallback}]`,
    greetingFallback,
    defaultAmount: fields.defaultDonationAmount ?? 35,
    defaultRecurring: !!fields.defaultDonationRecurring,
    variantKey,
    destList,
    destId,
    threePCode,
    graphicUrl,
    campaign, // exposed so URL builder can read sourceId + slug
  };
  const prepBase = {
    linkRegistry: fields.links || campaign.base?.links,
    defaultDonationAmount:
      fields.defaultDonationAmount ?? client.defaultDonationAmount ?? 35,
    defaultDonationRecurring: !!fields.defaultDonationRecurring,
    sourceDocHtml: campaign.meta?.sourceDocHtml,
    // Without this, any CTA that hasn't already been stamped (e.g. a fresh
    // edit shown in the live preview before save) gets this safety-net pass's
    // default yellow regardless of client — already-stamped buttons are
    // unaffected (ALREADY_BUTTON skips them either way).
    theme: client,
  };
  let bodyHtml = prepareCampaignHtmlForRender(fields.bodyHtml || '', {
    ...prepBase,
    maxButtons: 2,
  });
  let psHtml = prepareCampaignHtmlForRender(fields.psHtml || '', {
    ...prepBase,
    maxButtons: 1,
  });
  bodyHtml = substitutePlaceholders(bodyHtml, ctx);
  bodyHtml = syncEmbeddedGraphicSrc(
    bodyHtml,
    graphicUrl,
    !!(campaign.graphic && !campaign.graphic.isPlaceholder && campaign.graphic.ftpUrl),
  );
  psHtml = substitutePlaceholders(psHtml, ctx);

  // Strip baked-in greeting/signature/P.S. from the body and a leading "P.S."
  // from the P.S. — render adds its own scaffold around them, so we must NOT
  // let extracted source duplicate the wrapping. (Ported from signal-end-game.)
  bodyHtml = stripGreetingSignaturePs(bodyHtml, {
    senderName: effectiveClient.senderName,
    signoffGreeting: effectiveClient.signoffGreeting,
  });
  psHtml = stripPsPrefix(psHtml);

  // Client link color (e.g. FW's red) — inlined directly on each anchor,
  // not left to the <head><style> `a { color }` cascade rule below. That
  // rule only exists in the full-document shell, so the app's own live
  // preview (rendered with includeFullDocument:false) never saw it; inline
  // styles work everywhere and are the standard for HTML email anyway (many
  // clients strip <style> blocks). Only touches links that don't already
  // have their own explicit color (buttons, footer/unsub links already do).
  if (effectiveClient.linkColor) {
    bodyHtml = applyLinkColor(bodyHtml, effectiveClient.linkColor);
    psHtml = applyLinkColor(psHtml, effectiveClient.linkColor);
  }

  // Split body on `.video-roadblock` divs — each becomes its own full-width row
  // at the position the editor placed it (not forced to the top).
  let bodySegments = splitBodyAroundRoadblocks(bodyHtml);

  // Auto-inject a placeholder graphic when:
  //  • the body has no embedded graphic yet (no xgraphicx, no align="right" image,
  //    no Donation Page alt) — so a fresh extracted body still shows the layout
  //    the recipient will see, with a visible "where the graphic goes" tile.
  //
  // Layout choice depends on whether this is a video campaign:
  //   • lpConfig.youtubeUrl is set OR campaign.type === 'video' → ROADBLOCK
  //     (full-width 16:9 image), inline with body copy — after the first
  //     paragraph, NOT wedged between the greeting and the first line (that
  //     broke the "Dear X," → copy flow). Real editorial placement is a hook
  //     line, then the image, then the rest of the pitch — this matches that.
  //   • Otherwise → SIDEBAR (right-floated 280px image with body wrapping it).
  const bodyHasGraphic =
    /\bvideo-roadblock\b/i.test(bodyHtml) ||
    /xgraphicx/.test(bodyHtml) ||
    /align=["']right["']/i.test(bodyHtml) ||
    /alt=["']Donation Page["']/i.test(bodyHtml) ||
    bodySegments.some((s) => s.type === 'roadblock');

  // Hero-led (opt-in via campaign.graphic.heroLed) — a donate-linked
  // masthead above the client logo (both still above the greeting), instead
  // of sitting as a body row. HEADER-level choice, independent of whether
  // the body uses a sidebar or roadblock layout — a "111" campaign can run
  // a hero AND its own separate sidebar/roadblock body image, e.g. a hero
  // graphic up top plus a stat graphic further down (campaign.graphic.heroUrl
  // set to a distinct URL). When heroUrl is left blank, hero-led falls back
  // to reusing the single shared campaign.graphic.ftpUrl as the hero and
  // skips the body's own auto-injection so the one image doesn't show twice.
  const heroLed = !!campaign.graphic?.heroLed;
  const heroGraphicUrl = String(campaign.graphic?.heroUrl || '').trim() || null;
  // Escape hatch for the minority of hero-led campaigns that want the hero
  // and NOTHING else — no separate sidebar/roadblock body image at all.
  const heroOnly = heroLed && !!campaign.graphic?.heroOnly;
  let heroHtml = null;
  let skipBodyGraphicInjection = heroOnly;

  if (heroLed) {
    const href = buildSampleDonateUrl(ctx.defaultAmount, ctx, ctx.defaultRecurring);
    if (heroGraphicUrl) {
      // Distinct hero asset — body still gets its own normal sidebar/
      // roadblock treatment below, using the regular campaign graphic.
      heroHtml =
        `<a href="${escapeAttr(href)}" style="text-decoration:none;">` +
        `<img alt="Donation Page" src="${escapeAttr(heroGraphicUrl)}" width="582" ` +
        `style="border:0;outline:none;max-width:97%;height:auto;display:block;margin:0 auto;">` +
        `</a>`;
    } else if (!bodyHasGraphic) {
      // No separate hero asset and nothing in the body yet — the single
      // shared graphic becomes the hero; don't also inject it into the body.
      heroHtml =
        `<a href="${escapeAttr(href)}" style="text-decoration:none;">` +
        `<img alt="Donation Page" src="${escapeAttr(graphicUrl)}" width="582" ` +
        `style="border:0;outline:none;max-width:97%;height:auto;display:block;margin:0 auto;">` +
        `</a>`;
      skipBodyGraphicInjection = true;
    } else {
      // Body already carries a roadblock — either the user placed one (Insert
      // roadblock here) or a prior render auto-injected it. Promote the first
      // one to the hero slot instead of rendering it twice (header + body row).
      const idx = bodySegments.findIndex((s) => s.type === 'roadblock');
      if (idx !== -1) heroHtml = bodySegments.splice(idx, 1)[0].content;
    }
  }

  if (!bodyHasGraphic && !skipBodyGraphicInjection) {
    const href = buildSampleDonateUrl(ctx.defaultAmount, ctx, ctx.defaultRecurring);
    if (useRoadblock) {
      const inner =
        `<a href="${escapeAttr(href)}" style="text-decoration:none;">` +
        `<img alt="Donation Page" src="${escapeAttr(graphicUrl)}" width="582" ` +
        `style="border:0;outline:none;max-width:97%;height:auto;display:block;margin:0 auto;">` +
        `</a>`;
      // Slot the roadblock in after the first paragraph of the first HTML
      // segment, not before it. Falls back to the old top-of-body
      // placement only if there's no </p> to split on (e.g. body is a
      // single unwrapped line).
      const roadblockSeg = { type: 'roadblock', content: inner };
      const first = bodySegments[0];
      const split = first?.type === 'html' && first.content
        ? first.content.match(/^([\s\S]*?<\/p>)([\s\S]*)$/i)
        : null;
      if (split) {
        const [, firstPara, rest] = split;
        const replacement = [{ type: 'html', content: firstPara }, roadblockSeg];
        if (rest.trim()) replacement.push({ type: 'html', content: rest });
        bodySegments.splice(0, 1, ...replacement);
      } else {
        bodySegments.unshift(roadblockSeg);
      }
    } else {
      const sidebar =
        `<a href="${escapeAttr(href)}" style="text-decoration:none;">` +
        `<img align="right" alt="Donation Page" src="${escapeAttr(graphicUrl)}" ` +
        `width="280" vspace="15" hspace="0" ` +
        `style="border:0;outline:none;max-width:47%;height:auto;display:block;margin-left:15px;">` +
        `</a>`;
      const first = bodySegments[0];
      if (first?.type === 'html') first.content = sidebar + (first.content || '');
      else bodySegments.unshift({ type: 'html', content: sidebar });
    }
  }

  // Resolve the href used by the header logo (and anywhere else we need a
  // single sample link for chrome elements that don't sit inside the body's
  // xlinkx-replaced HTML).
  const headerHref = buildSampleDonateUrl(ctx.defaultAmount, ctx, ctx.defaultRecurring);

  // Build the canonical email table — extracted (user-inserted) roadblock
  // wins over auto-injection, since the user explicitly placed it.
  const inner = buildEmailTable({
    client: effectiveClient,
    fields,
    bodySegments,
    psHtml,
    isProspect,
    destList,
    variantKey,
    headerHref,
    heroHtml,
  });

  if (!includeFullDocument) return applyThreePMergeFlatten(inner, variantKey);

  // Approved email shell — matches mb-cursor's Step 6 export exactly.
  // Critical: #dddddd outer body bg fills viewport on wide screens,
  // hidden preheader feeds inbox preview line, <center> wraps the
  // 600px-max table, mso-* + img normalizers keep Outlook/dark-mode honest,
  // CTA-button width-fix prevents stretched buttons in Gmail iOS.
  // Never fall back to the subject — the inbox shows subject and preview
  // side by side, so repeating it wastes the second line. Pull from the
  // body's own hook lines instead (see derivePreviewTextFromBody).
  const previewText = String(fields.previewText || '').trim()
    || derivePreviewTextFromBody(bodyHtml)
    || 'Support our cause today!';
  const safePreviewText = escapeHtml(previewText);
  // Invisible runway after the real preview text — if a client's snippet
  // window (some run 140-150 chars) outlasts safePreviewText, it keeps
  // reading into the DOM for more characters, and the next real text it
  // would hit is the unsubscribe strip. &zwnj; (zero-width, not just
  // whitespace) survives clients that collapse repeated &nbsp;.
  const preheaderPadding = '&zwnj; '.repeat(150);
  const safeTitle = escapeHtml(fields.subjects?.find?.((s) => s.id === fields.defaultSubjectId)?.text
    || fields.subjects?.[0]?.text
    || (campaign.slug || 'Update'));

  // 3P exports go into third-party vendor templates. Those templates supply
  // their own page background — the #dddddd outer frame conflicts visually
  // and creates a hard edge inside their layouts. Drop the bg on both
  // <body> and <center> for 3P. HF / OHF / MB still get the normal shell.
  const isThreePShell = variantKey === '3P';
  const bodyStyle   = isThreePShell ? ''                                            : 'background-color:#dddddd;';
  const centerStyle = isThreePShell ? 'width:100%;table-layout:fixed;'              : 'width:100%;table-layout:fixed;background-color:#dddddd;';

  const fullDoc = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html lang="en" xml:lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta http-equiv="content-type" content="text/html; charset=UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="format-detection" content="telephone=no">
  <title>${safeTitle}</title>
  <style type="text/css">
    body { width: 100%; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; margin: 0; padding: 0; }
    img { border: 0; outline: none; -ms-interpolation-mode: bicubic; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; border-collapse: collapse; width: 100%; }
    a { color: ${effectiveClient.linkColor || '#3737ef'}; }
    /* CTA button wrapper must not stretch to full width (Gmail iOS / Outlook fix) */
    table.cta-button-wrap, table.cta-button-wrap td { width: auto !important; max-width: 100% !important; }
  </style>
</head>
<body${bodyStyle ? ` style="${bodyStyle}"` : ''}>
  <div id="pt" style="width:0px;height:0px;overflow:hidden;position:absolute;min-height:0px;line-height:0px;font-size:0px;color:#ffffff;">
    ${safePreviewText}
    <span style="display:none !important;visibility:hidden;mso-hide:all;font-size:1px;line-height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;">
      ${preheaderPadding}
    </span>
  </div>
  <center style="${centerStyle}">
    <!--[if mso]>
    <table role="presentation" align="center" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td>
    <![endif]-->
    ${inner}
    <!--[if mso]>
    </td></tr></table>
    <![endif]-->
  </center>
</body>
</html>`;

  return applyThreePMergeFlatten(fullDoc, variantKey);
}

/** 3P vendor lists do not process Sendy merge tags — use the fallback name. */
export function applyThreePMergeFlatten(html, variantKey) {
  if (variantKey !== '3P' || !html) return html || '';
  return flattenMergeTags(html).html;
}

// ──────────────────────────────────────────────────────────────────────────
// Internal: destination derivation
// ──────────────────────────────────────────────────────────────────────────

function deriveDestId(campaign, variantKey) {
  const client = CLIENTS[campaign.sourceId];
  if (!client) return null;

  switch (variantKey) {
    case 'HF':
      return client.houseListId; // own house
    case 'OHF':
      // LG-OMG only — sends to OMG's house
      return client.crossHouseListId ?? null;
    case 'MB':
      // Default sponsored prospect = IC. Real campaigns may pick TLD instead.
      // The Step 4 LP automator surfaces this choice; render() defaults to IC
      // if not explicitly passed via opts.destId.
      return 'ic';
    case '3P':
      return 'ic';
    default:
      return null;
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Internal: placeholder substitution
// ──────────────────────────────────────────────────────────────────────────

const XGRAPHIC_TOKEN = /xgraphicx/g;

// ──────────────────────────────────────────────────────────────────────────
// Donate URL builder — produces the actual link the recipient will click.
// Mirrors mb-cursor/src/dash.html `anedotAccountSlugForClient` /
// `getMbDonationUrlPrefix` so what the editor preview shows matches what
// Sendy/Mautic / Outlook will receive.
// ──────────────────────────────────────────────────────────────────────────

const PLATFORM_BY_CLIENT = {
  omg:    'anedot',
  alf:    'revv',
  lg:     'anedot',
  mfa:    'anedot',
  ll:     'revv',
  lg_omg: 'anedot',
  nclu:   'winred',
  hostem: 'anedot',  // Hostem pages live on Liberty Guard's Anedot account
  // FW is mid-migration off revv.co onto Anedot (2026-08) — still revv for
  // now. Flip this to 'anedot' (and add an anedotAccountSlugForClient entry)
  // once their Anedot account is actually live.
  fw:     'revv',
};

function anedotAccountSlugForClient(clientId) {
  if (!clientId) return 'okeefemediagroup';
  if (clientId === 'lg_omg') return 'liberty-guard';
  if (clientId === 'omg')    return 'okeefemediagroup';
  if (clientId === 'lg')     return 'liberty-guard';
  if (clientId === 'mfa')    return 'moms';
  if (clientId === 'hostem') return 'liberty-guard'; // shares LG's anedot
  return clientId;
}

function donationBaseUrl(clientId) {
  const platform = PLATFORM_BY_CLIENT[clientId] || 'anedot';
  if (platform === 'winred') {
    const slug = clientId === 'nclu' ? 'national-constitutional-law-union' : clientId;
    return `https://secure.winred.com/${slug}/`;
  }
  if (platform === 'revv') {
    if (clientId === 'alf') return 'https://donate.americanlibertyfund.com/';
    if (clientId === 'll')  return 'https://loomered.revv.co/';
    if (clientId === 'fw')  return 'https://freedomwatch.revv.co/'; // org name subdomain, not "fw"
    return `https://${clientId}.revv.co/`;
  }
  return `https://secure.anedot.com/${anedotAccountSlugForClient(clientId)}/`;
}

// Prefix that goes before the campaign slug in the URL path:
//   omg → "omg-", lg → "lg-", lg_omg → "lg-omg-", alf → "alf-", etc.
function donationSlugPrefix(clientId) {
  switch (clientId) {
    case 'lg_omg': return 'lg-omg-';
    case 'lg':     return 'lg-';
    case 'omg':    return 'omg-';
    case 'nclu':   return 'nclu-';
    case 'alf':    return 'alf-';
    case 'mfa':    return 'mfa-';
    case 'll':     return 'll-';
    case 'hostem': return 'lg-hostem-'; // Hostem pages live on Liberty Guard's Anedot account, so the path carries the lg- prefix too
    default:       return `${clientId}-`;
  }
}

// Suffix after the slug:  -hf | -ohf | -mb | -mb-{3pcode}
function donationSlugSuffix(variantKey, threePCode) {
  switch (variantKey) {
    case 'HF':  return '-hf';
    case 'OHF': return '-ohf';
    case 'MB':  return '-mb';
    case '3P':  return `-mb-${(threePCode || 'bm').toLowerCase()}`;
    default:    return '';
  }
}

function donationUtmMedium(variantKey, threePCode, destId) {
  if (variantKey === '3P') return (threePCode || 'bm').toLowerCase();
  // MB prospect sends: utm_campaign=mb already; medium = list (ic | tld).
  if (variantKey === 'MB' && destId) return String(destId).toLowerCase();
  return variantKey.toLowerCase(); // hf | ohf
}

function donationUtmCampaign() {
  // App-wide rule: utm_campaign is ALWAYS 'mb' for campaigns we generate.
  // The only exception is rentals (where URLs come from the rental creative
  // verbatim and are never constructed here), so the variantKey doesn't
  // change this — even HF/OHF house sends use utm_campaign=mb.
  return 'mb';
}

/**
 * Build the actual donation URL for a given amount.
 * Used by substitutePlaceholders to resolve xlinkx / xlinkNx into the real
 * link the recipient will click in the rendered email.
 */
function buildSampleDonateUrl(amount, ctx, recurring = false) {
  const c = ctx.campaign;
  if (!c) return xlinkHref(amount, recurring);
  const clientId = c.sourceId;
  const base = donationBaseUrl(clientId);
  const prefix = donationSlugPrefix(clientId);
  const slug = (c.slug || 'campaign').toLowerCase().replace(/\s+/g, '-');
  const suffix = donationSlugSuffix(ctx.variantKey, ctx.threePCode);
  const utmMedium = donationUtmMedium(ctx.variantKey, ctx.threePCode, ctx.destId);
  const utmCampaign = donationUtmCampaign();
  const amt = (amount && Number(amount) > 0) ? Number(amount) : (ctx.defaultAmount || 35);
  const path = `${prefix}${slug}${suffix}`;
  const utmSource = `${prefix}${slug}`;
  // xlink…recurring → monthly gift. The donation platforms read `frequency`
  // off the query string, so a recurring token differs from a one-time one by
  // this parameter alone; everything else about the link is identical.
  const freq = recurring ? '&frequency=monthly' : '';
  return `${base}${path}?utm_source=${utmSource}&utm_medium=${utmMedium}&utm_campaign=${utmCampaign}&amount=${amt}${freq}`;
}

/**
 * Replace tokens in HTML with their resolved values.
 *
 * Tokens we know:
 *   xlinkNx     — donate link with amount N. e.g. xlink35x → /donate?amt=35
 *   xgraphicx   — placeholder for the graphic image src
 *   [FirstName, fallback=...] — already in canonical form, leave as-is
 *
 * @param {string} html
 * @param {object} ctx
 * @returns {string}
 */
/** Graphic URL for editor insert + preview (campaign FTP or layout placeholder). */
export function resolveCampaignGraphicUrl(campaign) {
  const explicitFormat = campaign?.graphic?.format;
  const isVideo = !!(campaign?.lpConfig?.youtubeUrl || campaign?.type === 'video');
  const useRoadblock = explicitFormat === 'roadblock-16-9' || (!explicitFormat && isVideo);
  const placeholder = useRoadblock ? PLACEHOLDER_VIDEO_GRAPHIC_URL : PLACEHOLDER_GRAPHIC_URL;
  if (campaign?.graphic && !campaign.graphic.isPlaceholder && campaign.graphic.ftpUrl) {
    return campaign.graphic.ftpUrl;
  }
  return placeholder;
}

/** Keep embedded Donation Page imgs on the campaign graphic, not stale placeholders. */
export function syncEmbeddedGraphicSrc(html, graphicUrl, hasCustomGraphic) {
  if (!html || !hasCustomGraphic || !graphicUrl) return html || '';
  return html.replace(
    /(<img\b[^>]*\balt\s*=\s*["']Donation Page["'][^>]*\bsrc\s*=\s*["'])([^"']*)(["'][^>]*>)/gi,
    `$1${graphicUrl}$3`,
  );
}

function substitutePlaceholders(html, ctx) {
  if (!html) return '';

  // Every xlink form resolves in ONE pass: xlinkNx, xlinkx, and either with a
  // `recurring` suffix. It has to be one pass — a separate bare-xlinkx sweep
  // would match the `xlinkx` inside `xlinkxrecurring` and strand the suffix as
  // literal text after the resolved URL.
  let out = html.replace(XLINK_TOKEN_RE, (_, n, recurring) =>
    buildSampleDonateUrl(n || ctx.defaultAmount, ctx, !!recurring));

  // xgraphicx — always resolves to a real (or placeholder) graphic URL so the
  // preview shows actual imagery instead of a literal "xgraphicx" string.
  out = out.replace(XGRAPHIC_TOKEN, ctx.graphicUrl ?? 'xgraphicx');

  return out;
}

// ──────────────────────────────────────────────────────────────────────────
// Internal: email HTML scaffolding
// ──────────────────────────────────────────────────────────────────────────

/**
 * Build the core email table. Email-safe: tables, inline styles, no flex/grid.
 *
 * Structure:
 *   <table> outer wrapper (centered, max-width 600)
 *     <tr><td> header row (logo OR sponsor bar)
 *     <tr><td> body row (greeting + paragraphs + sidebar/roadblock graphic)
 *     <tr><td> signature block
 *     <tr><td> p.s. row
 *     <tr><td> footer row (address + unsubscribe)
 *   </table>
 */
// Unsubscribe header — same as mb-cursor's UNSUBSCRIBE_HEADER. Sits at the very
// top of the email body (above sponsor bar / client logo). Sendy/Mautic
// substitute [unsubscribe] with the per-recipient one-click unsub URL.
// Clients may override the copy via `unsubHeaderHtml` on their registry entry
// (see src/hub/clients.js), but ONLY for house sends — the recipient is that
// client's own subscriber there, so "Not interested in X updates?" makes
// sense. On a prospect send (MB → IC/TLD) the recipient is subscribed to the
// LIST, not whichever client is sponsoring today's creative, so this always
// stays the generic, list-owned copy regardless of client.
const DEFAULT_UNSUBSCRIBE_HEADER_TEXT =
  'We appreciate your subscription to our alerts and updates.<br>' +
  'To be removed from this list, <strong><a href="[unsubscribe]" style="text-decoration:underline;color:#3737ef;">unsubscribe here</a></strong>.';

function renderUnsubscribeHeader(client, isProspect) {
  const inner = (!isProspect && client?.unsubHeaderHtml) || DEFAULT_UNSUBSCRIBE_HEADER_TEXT;
  return `<table border="0" cellpadding="0" cellspacing="0" role="presentation" width="100%" style="mso-table-lspace:0pt;mso-table-rspace:0pt;border-collapse:collapse;width:100%;">
    <tbody><tr>
      <td style="padding:8px 12px 4px;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;font-size:13px;line-height:18px;color:#181818;text-align:center;">
        ${inner}
        <hr style="margin:6px 0 0;border:0;border-top:1px solid #ddd;">
      </td>
    </tr></tbody>
  </table>`;
}

/** Inline margin on every <p> so email clients agree with the preview iframe. */
function normalizeBodyParagraphMargins(html) {
  if (!html) return '';
  return html.replace(/<p\b([^>]*?)>/gi, (m, attrs) => {
    if (/\bstyle\s*=/i.test(attrs)) {
      return `<p${attrs.replace(/\bstyle\s*=\s*(["'])(.*?)\1/i, (sm, q, styles) => {
        if (/\bmargin\s*:/i.test(styles)) return `style=${q}${styles}${q}`;
        const next = `${styles};margin:0 0 1em;`.replace(/^;/, '');
        return `style=${q}${next}${q}`;
      })}>`;
    }
    return `<p${attrs} style="margin:0 0 1em;">`;
  });
}

/** @typedef {{ type: 'html'|'roadblock', content: string }} BodySegment */

/** Index after the closing `</div>` for a `<div>` that opens at `openStart`. */
function findBalancedDivClose(html, openStart) {
  const openEnd = html.indexOf('>', openStart);
  if (openEnd === -1) return -1;
  let depth = 1;
  let i = openEnd + 1;
  while (i < html.length && depth > 0) {
    const nextOpen = html.toLowerCase().indexOf('<div', i);
    const nextClose = html.toLowerCase().indexOf('</div', i);
    if (nextClose === -1) return -1;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1;
      i = nextOpen + 4;
      continue;
    }
    depth -= 1;
    i = nextClose + 6;
    if (depth === 0) return i;
  }
  return -1;
}

const ROADBLOCK_OPEN_RE = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bvideo-roadblock\b[^"']*["'][^>]*>/gi;

/** Split saved body HTML into copy blocks and full-width roadblock rows. */
export function splitBodyAroundRoadblocks(bodyHtml) {
  const html = String(bodyHtml || '');
  const segments = /** @type {BodySegment[]} */ ([]);
  let last = 0;
  let m;
  ROADBLOCK_OPEN_RE.lastIndex = 0;
  while ((m = ROADBLOCK_OPEN_RE.exec(html)) !== null) {
    const start = m.index;
    const end = findBalancedDivClose(html, start);
    if (end === -1) break;
    if (start > last) {
      const chunk = html.slice(last, start).trim();
      if (chunk) segments.push({ type: 'html', content: chunk });
    }
    const block = html.slice(start, end);
    const inner = block
      .replace(/^\s*<div\b[^>]*>/i, '')
      .replace(/<\/div>\s*$/i, '')
      .trim();
    segments.push({ type: 'roadblock', content: inner });
    last = end;
    ROADBLOCK_OPEN_RE.lastIndex = end;
  }
  const tail = html.slice(last).trim();
  if (tail) segments.push({ type: 'html', content: tail });
  if (!segments.length) segments.push({ type: 'html', content: '' });
  return segments;
}

/** Last <p> in a body chunk — no bottom margin before the signature block. */
function zeroLastParagraphBottomMargin(html) {
  if (!html) return '';
  const lastOpen = html.toLowerCase().lastIndexOf('<p');
  if (lastOpen === -1) return html;
  const head = html.slice(0, lastOpen);
  const tail = html.slice(lastOpen);
  const fixedTail = tail.replace(/<p\b([^>]*?)>/i, (m, attrs) => {
    if (/\bstyle\s*=/i.test(attrs)) {
      return `<p${attrs.replace(/\bstyle\s*=\s*(["'])(.*?)\1/i, (sm, q, styles) => {
        let next = styles.replace(/\bmargin-bottom\s*:\s*[^;]+;?/i, 'margin-bottom:0;');
        if (!/\bmargin-bottom\s*:/i.test(next)) {
          next = styles.includes('margin:')
            ? styles.replace(/\bmargin\s*:\s*[^;]+;?/i, 'margin:0 0 0;')
            : `${styles};margin-bottom:0;`.replace(/^;/, '');
        }
        return `style=${q}${next}${q}`;
      })}>`;
    }
    return `<p${attrs} style="margin:0;">`;
  });
  return head + fixedTail;
}

/** First <p> in a body chunk — no extra top margin (segment/table supplies spacing). */
function zeroFirstParagraphTopMargin(html) {
  if (!html) return '';
  return html.replace(
    /<p\b([^>]*?)>/i,
    (m, attrs) => {
      if (/\bstyle\s*=/i.test(attrs)) {
        return `<p${attrs.replace(/\bstyle\s*=\s*(["'])(.*?)\1/i, (sm, q, styles) => {
          const next = styles.includes('margin-top')
            ? styles.replace(/\bmargin-top\s*:\s*[^;]+;?/i, 'margin-top:0;')
            : `${styles};margin-top:0;`.replace(/^;/, '');
          return `style=${q}${next}${q}`;
        })}>`;
      }
      return `<p${attrs} style="margin:0 0 1em;margin-top:0;">`;
    },
  );
}

function buildBodySegmentRows(segments, padX) {
  let lastHtmlIdx = -1;
  segments.forEach((seg, i) => {
    if (seg.type === 'html') lastHtmlIdx = i;
  });
  return segments.map((seg, idx) => {
    if (seg.type === 'roadblock') {
      // Same side padding as every other row (was full-bleed, sat flush to
      // the edges while everything else respected padX) + a default bottom
      // gap so the next paragraph doesn't sit flush against the image.
      return (
        `<tr><td class="video-roadblock" style="padding:0 ${padX}% 16px;text-align:center;background:#ffffff;">` +
        `${seg.content}</td></tr>`
      );
    }

    let bodyForCell = normalizeBodyParagraphMargins(seg.content || '');
    bodyForCell = bodyForCell.replace(/^(\s*<br\s*\/?>\s*)+/i, '');
    bodyForCell = zeroFirstParagraphTopMargin(bodyForCell);
    if (idx === lastHtmlIdx) bodyForCell = zeroLastParagraphBottomMargin(bodyForCell);
    return `<tr><td style="padding:0 ${padX}% 0;font-size:15px;line-height:1.5;">${bodyForCell}</td></tr>`;
  }).join('');
}

function buildEmailTable({ client, fields, bodySegments, psHtml, isProspect, destList, variantKey, headerHref, heroHtml }) {
  // Percent, not px — a fixed 40px eats a huge share of a narrow phone screen
  // (it never scaled down; Outlook mobile in particular doesn't reliably
  // apply @media, so a media-query fix wouldn't even show up there). Percent
  // padding on a table cell resolves against the actual rendered width, so it
  // shrinks proportionally on any viewport without needing a breakpoint.
  // 4% ≈ 24px at the 600px desktop cap and ≈ 15-16px on a ~390-400px phone.
  const padX = 4;
  // No border, no fixed width — `max-width:600px` + `<center>` outer wrapper
  // handle centering and let the page bg show through on wider viewports.
  // table-layout:fixed is load-bearing here: without it the table uses auto
  // layout, where a wide cell (e.g. the 582px roadblock placeholder image)
  // can force the WHOLE table wider than the viewport regardless of
  // max-width, causing horizontal overflow/runoff on narrow screens. (The
  // `table-layout:fixed` on the outer <center> below does nothing — it's not
  // a table element — this is the one that actually matters.)
  const wrapperStyle =
    'mso-table-lspace:0pt;mso-table-rspace:0pt;border-collapse:collapse;table-layout:fixed;background-color:#ffffff;margin:0 auto;max-width:600px;width:100%;font-family:Arial,Helvetica,sans-serif;color:#222;';

  // 3P is sent through vendor lists (the 11 codes). Those don't carry the
  // IC/TLD list chrome — recipient just sees the client logo at top, content,
  // and a generic footer. Sponsor bar OFF + list footer OFF for 3P.
  const isThreeP = variantKey === '3P';
  const showSponsorBar = isProspect && !isThreeP;

  // Compliance chrome (postal address + unsub copy) belongs to whoever owns the
  // list being mailed — NOT to whoever the creative is branded as. These are the
  // same client for every send except OHF: an LG-OMG creative mailed to OMG's
  // house file has to carry OMG's address, not Liberty Guard's. Brand chrome
  // (logo, signature, metallic banner) still follows the creative's client.
  const houseOwner = (!isProspect && !isThreeP && destList?.owner && CLIENTS[destList.owner]) || null;
  const listClient = houseOwner || client;

  // Hero (heroHtml set) and the client logo (renderClientHeader) are two
  // separate components — hero-led stacks them (hero on top, logo below,
  // still both before the greeting), it doesn't replace one with the other.
  // The sponsor-bar decision (MB prospect sends) is orthogonal to both.
  const identityHeader = heroHtml
    ? renderHeroHeader(heroHtml) + renderClientHeader(client, headerHref, { afterSponsorBar: false })
    : renderClientHeader(client, headerHref, { afterSponsorBar: showSponsorBar });
  const header = showSponsorBar
    ? renderListSponsorBar(client, destList, headerHref) + identityHeader
    : identityHeader;

  // Merge-tag format is [FirstName,fallback=X] — no space after the first
  // comma, NO trailing comma INSIDE the brackets. The literal comma after
  // the closing bracket is just regular sentence punctuation: `Dear X,`
  // Strip commas from the fallback value defensively (editor blocks them too).
  const greetFallback = normalizeGreetingFallback(fields.greeting) || 'Friend';
  const fnameToken = isThreeP
    ? escapeHtml(greetFallback)
    : `[FirstName,fallback=${escapeHtml(greetFallback)}]`;
  // One line of space after the greeting — same 1em bottom margin as body <p>s.
  const greeting = `<p style="font-size:15px;line-height:1.5;margin:0 0 1em;">Dear ${fnameToken},</p>`;

  const sig = renderSignature(client);
  const ps = formatPsBlock(psHtml);
  // Footer composition:
  //   • 3P    → metallic graphic footer only (no IC/TLD list footer, no house unsub block)
  //   • HF/OHF → client metallic footer img (if any) + the HOUSE OWNER's footer
  //   • MB    → client metallic footer img (if any) + list-specific footer (IC / TLD)
  const metallic = client.metallicFooterImg
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="line-height:0;margin:0;padding:0;">
       <a href="${escapeAttr(headerHref)}"><img alt="${escapeAttr(client.displayName)}" src="${escapeAttr(client.metallicFooterImg)}" width="100%" style="display:block;border:0;outline:none;max-width:600px;"></a>
       </td></tr></table>`
    : '';
  let footerBlock;
  if (isThreeP) {
    // 3P exports go into third-party vendor templates. The vendor's own
    // template carries the ADDRESS/unsub footer, so we drop that chrome to
    // avoid colliding with theirs. But the metallic footer image is a
    // separate branded component (just an image + link) — it rides along on
    // 3P. Clients without a metallicFooterImg get an empty footer here.
    footerBlock = metallic;
  } else if (isProspect && destList?.footerHtml) {
    footerBlock = metallic + destList.footerHtml;
  } else if (listClient.houseFooterHtml) {
    footerBlock = metallic + listClient.houseFooterHtml;
  } else {
    footerBlock = metallic + renderFooter(listClient, destList, isProspect);
  }

  const bodyRows = buildBodySegmentRows(bodySegments || [{ type: 'html', content: '' }], padX);
  const unsubRow = isThreeP
    ? ''
    : `<tr><td style="padding:0;">${renderUnsubscribeHeader(listClient, isProspect)}</td></tr>`;

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="${wrapperStyle}">
    ${unsubRow}
    <tr><td style="padding:0;">${header}</td></tr>
    <tr><td style="padding:10px ${padX}% 0;">${greeting}</td></tr>
    ${bodyRows}
    <tr><td style="padding:1em ${padX}% 0;">${sig}</td></tr>
    <tr><td style="padding:0 ${padX}% ${padX}%;font-size:15px;line-height:1.5;">${ps}</td></tr>
    <tr><td style="padding:0;">${footerBlock}</td></tr>
  </table>`;
}

// List-specific sponsor bar (IC: white wordmark + grey hr; TLD: dark wordmark + grey hr).
// Falls back to the generic "Sponsored by X" strip if the list doesn't supply one.
function renderListSponsorBar(client, destList, headerHref) {
  const safeHref = escapeAttr(headerHref || 'xlinkx');
  const safeName = escapeHtml(client.displayName || '');
  const tpl = destList?.sponsorBarHtml;
  if (tpl) {
    return tpl
      .replace(/\$\{headerHref\}/g, safeHref)
      .replace(/\$\{sponsorClientName\}/g, safeName);
  }
  // Generic fallback
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#222;color:#fff;">
    <tr><td style="padding:8px 16px;font-size:12px;font-family:Arial,sans-serif;text-align:center;">Sponsored by ${safeName}</td></tr>
  </table>`;
}

function renderClientHeader(client, headerHref, opts = {}) {
  // Width can be a px count or a percentage (e.g. "276" or "70%") — pass through verbatim.
  const widthAttr = client.logoWidth ? `width="${escapeAttr(client.logoWidth)}"` : 'width="276"';
  const href = headerHref || 'xlinkx';
  // IC/TLD: less padding above the creative client logo only (below sponsor bar).
  const pad = opts.afterSponsorBar ? '2px 12px 18px' : '6px 12px 18px';
  // No bottom border — the faint #eee line was showing as a stray hairline
  // between the logo and the greeting in some clients. Spacing alone separates
  // logo from body now.
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
    <tr><td align="center" style="padding:${pad};text-align:center;line-height:0;">
      <a href="${escapeAttr(href)}" style="text-decoration:none;display:inline-block;max-width:100%;">
        <img src="${escapeAttr(client.logoPath)}" alt="${escapeAttr(client.displayName)}" ${widthAttr} style="height:auto;max-width:100%;display:block;border:0;outline:none;margin:0 auto;">
      </a>
    </td></tr>
  </table>`;
}

// Hero header — a full-width, donate-linked roadblock graphic standing in for
// the header slot (Shane's "Fauci 111 times" build: no client logo, just the
// creative itself). Deliberately NOT a variant of renderClientHeader — it's a
// different component with different content (arbitrary hero markup, not a
// client logo image) that happens to occupy the same table row. Same
// full-bleed styling as a roadblock body row (buildBodySegmentRows) since
// visually it IS one, just promoted to the top of the email above the
// greeting instead of sitting in the body flow.
function renderHeroHeader(heroHtml) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr><td style="padding:0;text-align:center;background:#ffffff;">${heroHtml}</td></tr>
  </table>`;
}

/** Resolve signature block line with legacy senderTitle / organizationLine keys. */
export function resolveSignatureBlockLine(client, signatureOverride, lineNum) {
  const sig = signatureOverride || {};
  const key = lineNum === 1 ? 'signatureLine1' : 'signatureLine2';

  if (Object.prototype.hasOwnProperty.call(sig, key)) {
    return String(sig[key] ?? '').trim();
  }
  if (client[key] != null) {
    return String(client[key]).trim();
  }
  if (lineNum === 1) {
    const legacy = sig.senderTitle?.trim();
    if (legacy) return legacy;
    if (client.senderTitle) return String(client.senderTitle).trim();
  } else if (Object.prototype.hasOwnProperty.call(sig, 'organizationLine')) {
    return String(sig.organizationLine ?? '').trim();
  }
  return '';
}

/** Merge client registry + per-campaign signatureOverride for render. */
export function resolveEffectiveClientSignature(client, signatureOverride = {}) {
  return {
    ...client,
    signoffGreeting: signatureOverride.signoffGreeting?.trim() || client.signoffGreeting,
    senderName: signatureOverride.senderName?.trim() || client.senderName,
    signaturePath: signatureOverride.signaturePath?.trim() || client.signaturePath,
    signatureLine1: resolveSignatureBlockLine(client, signatureOverride, 1),
    signatureLine2: resolveSignatureBlockLine(client, signatureOverride, 2),
  };
}

/** Drop duplicate / nested signature lines (e.g. title already includes org name). */
export function dedupeSignatureLines(lines) {
  const out = [];
  for (const line of lines) {
    const norm = String(line || '').trim();
    if (!norm) continue;
    const lower = norm.toLowerCase();
    const redundant = out.some((prev) => {
      const pl = prev.toLowerCase();
      return pl === lower || pl.includes(lower) || lower.includes(pl);
    });
    if (!redundant) out.push(norm);
  }
  return out;
}

export function buildSignatureTextLines(client) {
  return dedupeSignatureLines([
    client.senderName,
    client.signatureLine1,
    client.signatureLine2,
  ].filter(Boolean));
}

function renderSignature(client) {
  const signoff = client.signoffGreeting || 'In Truth';
  const sigImg = client.signaturePath
    ? `<img src="${escapeAttr(client.signaturePath)}" alt="${escapeAttr(client.senderName ?? '')}" style="display:block;width:${client.sigImageWidthPct ?? 35}%;max-width:240px;height:auto;margin:6px 0 4px;">`
    : '';
  const lines = buildSignatureTextLines(client);
  const lineHtml = lines
    .map((l, i) => {
      const weight = i === 0 ? 'bold' : 'normal';
      return `<div style="font-size:14px;font-weight:${weight};line-height:1.4;margin:0;">${escapeHtml(l)}</div>`;
    })
    .join('');
  return `<div style="margin:0;">${escapeHtml(signoff)},${sigImg}${lineHtml}</div>`;
}

function renderFooter(client, destList, isProspect) {
  // footerAddress may contain HTML (e.g. multi-line `&copy; ... <br> address`),
  // so don't escape — the registry value is trusted authored content.
  const address = isProspect
    ? destList?.addressFooter ?? client.footerAddress
    : client.footerAddress;
  return `<div style="font-size:11px;color:#888;line-height:1.5;text-align:center;">${address ?? ''}<br><a href="#" style="color:#888;">Unsubscribe</a></div>`;
}

/** Inline a client's link color onto <a> tags that don't already set their own. */
function applyLinkColor(html, color) {
  if (!html || !color) return html || '';
  return html.replace(/<a\b([^>]*)>/gi, (full, attrs) => {
    const styleMatch = attrs.match(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/i);
    if (styleMatch) {
      if (/color\s*:/i.test(styleMatch[2])) return full; // already has an explicit color
      const nextStyle = `${styleMatch[2]};color:${color};`;
      const nextAttrs = attrs.slice(0, styleMatch.index)
        + `style=${styleMatch[1]}${nextStyle}${styleMatch[1]}`
        + attrs.slice(styleMatch.index + styleMatch[0].length);
      return `<a${nextAttrs}>`;
    }
    return `<a${attrs} style="color:${color};">`;
  });
}

/**
 * Fallback preheader/preview text pulled from the body copy itself — never
 * the subject line. Inbox UIs show subject and preview side by side, so
 * repeating the subject wastes that second line; it also means a campaign
 * with no previewText silently ships without warning (the UI should nudge
 * the user to write one — see the missing-preview-text check in app.js).
 * Prefers bolded/emphasized text (usually the punchiest hook in this
 * codebase's content), then plain paragraph text, and stays generous —
 * clients with a long snippet window (~140-150 chars) should get real,
 * on-message copy instead of running out and grabbing whatever's next in
 * the document (e.g. the unsubscribe strip).
 */
function derivePreviewTextFromBody(bodyHtml) {
  if (!bodyHtml) return '';
  const stripTags = (s) => String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const strongLines = [...String(bodyHtml).matchAll(/<strong[^>]*>([\s\S]*?)<\/strong>/gi)]
    .map((m) => stripTags(m[1]))
    .filter((t) => t.length > 8); // skip trivial bolded fragments ("$35", single words)
  const plain = stripTags(bodyHtml);
  return [...strongLines, plain].filter(Boolean).join(' — ').slice(0, 300).trim();
}

// ──────────────────────────────────────────────────────────────────────────
// Internal: tiny escape helpers
// ──────────────────────────────────────────────────────────────────────────

function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

// ──────────────────────────────────────────────────────────────────────────
// Strip-baked-in greeting/signature/P.S. — ported from signal-end-game.html
// (`stripGreetingSignaturePs`). Doc extraction often leaves a sign-off,
// signature lines, and a P.S. paragraph at the END of the extracted body
// (because the source .docx had them inline). Render builds its OWN
// greeting/signature/P.S. scaffold around the body, so without this we
// double up — visible as "For truth, James O'Keefe, OMG" + the canonical
// "In Truth, [sig], James O'Keefe, Founder and CEO, OMG" stacked, and a
// "P.S." label followed by another "P.S. ..." paragraph.
// ──────────────────────────────────────────────────────────────────────────

const SIGN_OFFS = [
  'For the truth', 'For truth', 'In Truth', 'In Vigilance',
  'Sincerely', 'Talk Soon',
  'With Respect and Gratitude', 'With Respect', 'For Justice',
  'For Liberty', 'Best Regards', 'Best', 'Regards', 'Yours truly',
  'Standing with you', 'With Vigilance', 'For Faith, Family, and Freedom',
];

function signOffAlt() {
  return SIGN_OFFS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
}

export function stripGreetingSignaturePs(bodyHtml, hints = {}) {
  if (!bodyHtml) return '';
  let s = bodyHtml;

  // 1. Leading greeting ("Dear FNAME,", "[FirstName,fallback=...],", "Hello X,")
  s = s.replace(
    /^(\s*(?:<br\s*\/?>\s*)*)<(p|div|span|strong|em|u)[^>]*>\s*(?:Dear|Hello|Hi|Hey)\s+(?:FNAME|\[FirstName[^\]]*\]|[^,<]{1,60}),\s*<\/\2>\s*(?:<br\s*\/?>\s*)*/i,
    '$1',
  );
  s = s.replace(
    /^(\s*(?:<br\s*\/?>\s*)*)(?:Dear|Hello|Hi|Hey)\s+(?:FNAME|\[FirstName[^\]]*\]|[^,<\n]{1,60}),\s*(?:<br\s*\/?>\s*)*/i,
    '$1',
  );

  // 2. Trailing P.S. block (paragraph form OR plain-text "P.S. ...")
  s = s.replace(
    /(<p[^>]*>\s*(?:<[^>]+>\s*)*P\.?\s*S\.?\b[\s\S]*?<\/p>)(\s*<[^>]+>)*\s*$/i,
    '',
  );

  // 3. Trailing signature block — strips from first sign-off line through end.
  const group = signOffAlt();
  s = s.replace(
    new RegExp(
      `(<p[^>]*>\\s*(?:<[^>]+>\\s*)*(?:${group}),?\\s*(?:<\\/[^>]+>\\s*)*<\\/p>[\\s\\S]*)$`,
      'i',
    ),
    '',
  );
  // Plain-text variant (no wrapping <p>)
  s = s.replace(
    new RegExp(`(\\s*(?:<br\\s*\\/?>\\s*)*(?:${group}),[\\s\\S]*)$`, 'i'),
    '',
  );

  // 4. Trailing signature image + name/title lines (common in docx extraction).
  if (hints.senderName) {
    const esc = String(hints.senderName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(
      new RegExp(
        `(\\s*<p[^>]*>\\s*(?:<[^>]+>\\s*)*<img[^>]*>[\\s\\S]*?</p>\\s*)+$`,
        'i',
      ),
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

  // Clean up trailing <br> cascades
  s = s.replace(/(<br\s*\/?>\s*){2,}$/i, '');
  return s.trim();
}

/** FName merge-tag fallback only — not "Dear Patriot", just "Patriot". */
export function normalizeGreetingFallback(raw) {
  let s = String(raw || '').trim();
  // Defensive: if an already-rendered merge tag ended up in this field
  // (e.g. exported HTML pasted back into the greeting input), pull out just
  // the fallback value instead of stripping its comma and letting render()
  // wrap the mangled remainder in a second tag — that's how you get
  // "[FirstName,fallback=[FirstNamefallback=Patriot]]" instead of a name.
  // Looped (not just once) so an already-doubly-nested value from before
  // this fix existed still unwraps all the way down to the real name.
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

function formatPsBlock(psHtml) {
  if (!psHtml) return '';
  const trimmed = psHtml.trim();
  const alreadyPrefixed = /^(?:\s*<p[^>]*>\s*(?:<[^>]+>\s*)*)P\.?\s*S\.?\b/i.test(trimmed);
  if (/^\s*<p\b/i.test(trimmed)) {
    if (alreadyPrefixed) {
      return trimmed.replace(/^(\s*<p)([^>]*>)/i, (m, open, tail) => {
        if (/\bstyle\s*=/i.test(tail)) return m;
        return `${open} style="font-size:15px;line-height:1.5;margin:1em 0 0;"${tail}`;
      });
    }
    return trimmed.replace(/^(\s*<p[^>]*>)/i, '$1P.S. ');
  }
  return `<p style="font-size:15px;line-height:1.5;margin:1em 0 0;">${alreadyPrefixed ? trimmed : `P.S. ${trimmed}`}</p>`;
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
    s = s.replace(/^P\.?\s*S\.?[:.\s\u00a0—–-]+/i, '');
    if (s === before) break;
  }
  const group = signOffAlt();
  s = s.replace(
    new RegExp(
      `(<p[^>]*>\\s*(?:<[^>]+>\\s*)*(?:${group}),?\\s*(?:<\\/[^>]+>\\s*)*<\\/p>[\\s\\S]*)$`,
      'i',
    ),
    '',
  );
  return s.trim();
}
