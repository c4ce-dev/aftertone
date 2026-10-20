// api/extract-claude.js
//
// Doc extraction via Claude tool use. Replaces the Gemini-based
// extract-docx.js with structured tool-call output.
//
// Why tool use:
//   - Claude doesn't have a `response_schema` like Gemini
//   - But Claude's tool use is strictly schema-validated
//   - We define a single tool with the campaign-shaped output schema,
//     prompt Claude to call it, and read its arguments as our extraction
//   - This is more reliable than parsing JSON from prose responses
//
// Targets:
//   - 'subjects'      → array of subject-line variants
//   - 'meta_text'     → title, sender, body, ps, links, preview
//   - 'html'          → cleaned email body HTML
//   - 'lp_data'       → headline, subhead, youtube url for the LP page
//   - 'all'           → run all of the above in one call
//
// Broker-aware:
//   - Pass `brokerId` to use a broker-specific intake schema hint
//   - The system prompt is augmented with BROKER_EXTRACTION_HINTS

import Anthropic from '@anthropic-ai/sdk';
import mammoth from 'mammoth';
import { BROKER_EXTRACTION_HINTS, brokerIntakeSchemaKey } from '../src/hub/brokers.js';

const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-4-6';
const MAX_TOKENS = parseInt(process.env.CLAUDE_MAX_TOKENS || '8192', 10);

// ──────────────────────────────────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────────────────────────────────

/**
 * Extract structured campaign data from a docx file.
 *
 * @param {object} args
 * @param {Buffer} args.docxBuffer  — the .docx file as a Node Buffer
 * @param {'subjects'|'meta_text'|'html'|'lp_data'|'all'} args.target
 * @param {string} [args.brokerId]  — if set, use broker-specific extraction
 * @returns {Promise<object>}        — the structured extraction result
 */
export async function extractFromDocx({ docxBuffer, target = 'all', brokerId }) {
  if (!docxBuffer) throw new Error('extractFromDocx: docxBuffer required');
  if (!process.env.ANTHROPIC_API_KEY)
    throw new Error('ANTHROPIC_API_KEY not set in env');

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  // 1) Convert docx → HTML so bold/italic/structure survive extraction.
  // extractRawText() strips all formatting — bold never reaches Claude.
  //
  // Mammoth's default style map ignores direct-run underline formatting
  // (Word's `<w:u w:val="single"/>`). Our writers use underlines as the
  // "inline donate link" convention, so we add an explicit `r[underline]
  // => u` rule that keeps those runs as `<u>` tags. Downstream the
  // pipeline rewrites every standalone `<u>` into
  // `<a href="xlinkx"><strong>…</strong></a>` so the convention works.
  const { value: html } = await mammoth.convertToHtml(
    { buffer: docxBuffer },
    // `u => u` keeps mammoth's internal underline marker as a real <u>
    // tag in the output. The default style map drops underline.
    { styleMap: ['u => u'] },
  );
  if (!html || html.trim().length === 0) {
    throw new Error('extractFromDocx: docx parsed to empty HTML — file may be corrupt or 0-byte');
  }

  // 2) Build the extraction tool for the requested target
  const tool = buildExtractionTool(target);

  // 3) Build system prompt (broker-aware)
  const systemPrompt = buildSystemPrompt(target, brokerId);

  // 4) Call Claude with the doc as user content + tool use
  const response = await client.messages.create({
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: systemPrompt,
    tools: [tool],
    tool_choice: { type: 'tool', name: tool.name }, // force the tool call
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Below is the HTML of a ${brokerId ? 'brokered ' : ''}email campaign document (converted from .docx). Extract the structured fields by calling the ${tool.name} tool. Be precise — preserve original wording and inline formatting (<strong>, <em>) where present.\n\n=== DOCUMENT HTML ===\n${html}`,
          },
        ],
      },
    ],
  });

  // 5) Find the tool call in the response and return its arguments
  const toolCall = response.content.find((block) => block.type === 'tool_use');
  if (!toolCall) {
    throw new Error(
      `extractFromDocx: Claude did not call the ${tool.name} tool. Response: ${JSON.stringify(response.content)}`,
    );
  }
  const input = toolCall.input;
  input._sourceDocHtml = html;
  return input;
}

// ──────────────────────────────────────────────────────────────────────────
// Tool builders — one per target, plus an aggregate
// ──────────────────────────────────────────────────────────────────────────

function buildExtractionTool(target) {
  switch (target) {
    case 'subjects':
      return {
        name: 'extract_subjects',
        description: 'Extract every subject-line variant from the doc.',
        input_schema: {
          type: 'object',
          properties: {
            subjects: {
              type: 'array',
              description:
                'All subject lines found in the document. Pull from a "Subject Line Options" or "Subjects:" section if present, otherwise infer from headers and labeled "Subject:" lines.',
              items: { type: 'string' },
            },
          },
          required: ['subjects'],
        },
      };

    case 'meta_text':
      return {
        name: 'extract_meta_text',
        description: 'Extract structured campaign metadata from the doc.',
        input_schema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Campaign title or headline of the doc' },
            senderName: { type: 'string', description: 'Sender name from signature block' },
            senderTitle: { type: 'string', description: 'Sender title (e.g. "Founder and CEO")' },
            greeting: { type: 'string', description: 'First-name fallback word only (e.g. "Patriot" or "Friend") — NOT "Dear Patriot"' },
            previewText: { type: 'string', description: 'First 90 chars of body — inbox preview text' },
            bodyParagraphs: {
              type: 'array',
              description: 'Body paragraphs in order. One paragraph per item.',
              items: { type: 'string' },
            },
            ps: { type: 'string', description: 'P.S. line at the bottom (without the "P.S." prefix)' },
            links: {
              type: 'array',
              description: 'Donation/share links found in the body.',
              items: {
                type: 'object',
                properties: {
                  text: { type: 'string', description: 'The clickable text in the body' },
                  url: { type: 'string', description: 'The destination URL' },
                  amount: {
                    type: 'number',
                    description: 'Donation amount if present (e.g. 35, 50, 100)',
                  },
                  type: {
                    type: 'string',
                    enum: ['donation', 'share', 'watch', 'other'],
                  },
                },
                required: ['text', 'url'],
              },
            },
          },
          required: ['bodyParagraphs', 'links'],
        },
      };

    case 'html':
      return {
        name: 'extract_html',
        description: 'Extract clean email-safe HTML for the body.',
        input_schema: {
          type: 'object',
          properties: {
            bodyHtml: {
              type: 'string',
              description:
                'Email-safe HTML for the body. Use only inline styles, <p>, <a>, <strong>, <em>, <ul>, <ol>, <li>. Convert link patterns to <a href="..."> and preserve donation amounts in href if extractable.',
            },
            psHtml: {
              type: 'string',
              description: 'Email-safe HTML for the P.S. section.',
            },
          },
          required: ['bodyHtml'],
        },
      };

    case 'lp_data':
      return {
        name: 'extract_lp_data',
        description: 'Extract landing-page-specific fields.',
        input_schema: {
          type: 'object',
          properties: {
            headline: {
              type: 'string',
              description: 'Headline for the LP page. Pull from a "Headline:" block or use the campaign title.',
            },
            subhead: {
              type: 'string',
              description: 'Gray italic subhead under the headline. Pull from a "Subhead:" block if present, otherwise empty.',
            },
            youtubeUrl: {
              type: 'string',
              description: 'YouTube embed URL if a video is referenced. Empty if not a video campaign.',
            },
          },
          required: ['headline'],
        },
      };

    case 'all':
    default:
      return {
        name: 'extract_full_campaign',
        description: 'Extract all structured campaign fields in one pass.',
        input_schema: {
          type: 'object',
          properties: {
            subjects: {
              type: 'array',
              description: 'All subject-line variants found in the doc.',
              items: { type: 'string' },
            },
            title: { type: 'string' },
            senderName: { type: 'string' },
            senderTitle: { type: 'string' },
            greeting: { type: 'string' },
            previewText: { type: 'string' },
            bodyHtml: {
              type: 'string',
              description:
                'Email-safe HTML for the body. Use only inline styles, <p>, <a>, <strong>, <em>, <ul>, <ol>, <li>. Every donate/watch CTA must be <a href="xlinkx"> or xlinkNNx — never bold-only without a link.',
            },
            psHtml: { type: 'string' },
            links: {
              type: 'array',
              description: 'Every donate and watch CTA in the doc — ground truth for button stamping.',
              items: {
                type: 'object',
                properties: {
                  text: { type: 'string' },
                  url: { type: 'string' },
                  amount: { type: 'number' },
                  type: {
                    type: 'string',
                    enum: ['donation', 'share', 'watch', 'other'],
                  },
                },
                required: ['text', 'url'],
              },
            },
            lpHeadline: { type: 'string' },
            lpSubhead: { type: 'string' },
            youtubeUrl: { type: 'string' },
          },
          required: ['subjects', 'bodyHtml', 'links'],
        },
      };
  }
}

// ──────────────────────────────────────────────────────────────────────────
// System prompts
// ──────────────────────────────────────────────────────────────────────────

function buildSystemPrompt(target, brokerId) {
  const targetHint =
    {
      subjects: 'Focus only on subject lines.',
      meta_text: 'Focus on metadata: title, sender, greeting, body, P.S., links.',
      html: 'Focus on producing clean email-safe HTML for the body and P.S.',
      lp_data: 'Focus on landing-page fields: headline, subhead, YouTube URL.',
      all: 'Extract all fields in one pass.',
    }[target] ?? 'Extract all fields.';

  let brokerHint = '';
  if (brokerId) {
    const schemaKey = brokerIntakeSchemaKey(brokerId);
    if (schemaKey && BROKER_EXTRACTION_HINTS[schemaKey]) {
      brokerHint = `\n\n${BROKER_EXTRACTION_HINTS[schemaKey]}`;
    }
  }

  return `You extract structured campaign data from email creative documents.

${targetHint}

Rules:
- Preserve original wording. Do NOT rewrite, summarize, or paraphrase.
- Subject lines: extract every variant, including A/B test options. Strip
  "A. " / "1. " / "Subject:" / "Option:" prefixes and surrounding quotes.
- Input is HTML from mammoth — preserve <strong>/<em> from the source in bodyHtml.
  Underlined donate/watch links in the source are usually <a><strong>…</strong></a> — keep that pattern.
  Do not drop bold on CTA lines. Prose emphasis (<strong>WILL NOT</strong> etc.) must stay bold in output.
- Body: keep paragraph breaks. Output HTML with only email-safe tags
  (<p>, <a>, <strong>, <em>, <ul>, <ol>, <li>).
- Donation / CTA links: output href="xlinkx" (default amount) or href="xlink35x"
  etc. when a specific dollar amount is in the link text or URL. Do NOT paste
  raw donate URLs — the send pipeline rewrites xlink tokens at push time.
- RECURRING asks: when the CTA asks for a MONTHLY / recurring gift ("$25 a
  month", "give monthly", "become a monthly donor"), append the word recurring
  to the token — href="xlink25xrecurring", or href="xlinkxrecurring" with no
  amount. That is what adds &frequency=monthly to the donation URL. Only use it
  when the copy actually asks for a repeating gift; a one-time ask stays xlinkNx.
- Every donate/watch CTA MUST be an <a href="xlink…"> — never bold-only text
  without a link. Standalone CTAs (their own paragraph) must be exactly
  <p><a href="xlinkx">LABEL</a></p> (or xlink35x etc.) so batch processing
  can stamp them as yellow email buttons.
- Populate links[] with every donate and watch CTA you find. Each links[].text
  must appear in bodyHtml or psHtml inside an anchor with an xlink href.
- Donation amounts: when a link points to a donate URL, extract the dollar
  amount from the link text or URL pattern (e.g. "/x35x", "?amt=50").
- If a field is genuinely missing from the doc, return an empty string or
  empty array — do NOT invent content.

You will be given the document HTML in the user message. Call the provided
tool with the extracted fields. Do not respond with prose — only the tool call.${brokerHint}`;
}

function toLegacyShape(all) {
  return {
    subjects: Array.isArray(all.subjects) ? all.subjects : [],
    greeting: all.greeting || '',
    previewText: all.previewText || '',
    bodyHtml: all.bodyHtml || '',
    psHtml: all.psHtml || '',
    links: Array.isArray(all.links) ? all.links : [],
    lpHeadline: all.lpHeadline || '',
    lpSubhead: all.lpSubhead || '',
    youtubeUrl: all.youtubeUrl || '',
  };
}

export default async function handler(req, res) {
  try {
    if (req.method === 'OPTIONS') return res.status(200).json({ ok: true });
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const { fileData, target = 'all', brokerId } = req.body || {};
    if (!fileData) return res.status(400).json({ error: 'Missing fileData' });
    const base64 = fileData.includes(',') ? fileData.split(',')[1] : fileData;
    const docxBuffer = Buffer.from(base64, 'base64');
    const out = await extractFromDocx({ docxBuffer, target, brokerId });
    const normalized = target === 'all' ? toLegacyShape(out) : out;
    return res.status(200).json(normalized);
  } catch (error) {
    return res.status(500).json({ error: 'Extraction failed', message: error.message });
  }
}
