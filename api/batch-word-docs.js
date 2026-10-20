// api/batch-word-docs.js
//
// POST /api/batch-word-docs
// Walk word-docs/{LG,OMG House,OMG Prospect}/*.docx, extract each via Claude,
// return ready-to-save campaign objects for the UI to import into localStorage.
//
// This is the "docs already sat on the server" door. The Batch tab's upload
// picker is the other one — both build campaigns through
// buildCampaignFromExtraction() so the results are identical.
//
// Extraction runs DEFAULT_IMPORT_CONCURRENCY docs at a time. One long Claude
// call per doc, serialized, is what used to push a full weekly drop past the
// request timeout.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractFromDocx } from './extract-claude.js';
import {
  DEFAULT_IMPORT_CONCURRENCY,
  buildCampaignFromExtraction,
  mapWithConcurrency,
  slugFromFilename,
} from '../src/campaign/batch-import.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

const DOC_FOLDERS = [
  { rel: 'word-docs/LG', sourceId: 'lg' },
  { rel: 'word-docs/OMG House', sourceId: 'omg' },
  { rel: 'word-docs/OMG Prospect', sourceId: 'omg' },
];

function listDocxFiles(relDir) {
  const full = path.join(ROOT, relDir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full)
    .filter((f) => f.toLowerCase().endsWith('.docx'))
    .map((f) => ({ file: f, full: path.join(full, f), relDir }));
}

export async function batchProcessWordDocs({ concurrency = DEFAULT_IMPORT_CONCURRENCY } = {}) {
  const jobs = DOC_FOLDERS.flatMap(({ rel, sourceId }) =>
    listDocxFiles(rel).map((entry) => ({ ...entry, sourceId })),
  );

  if (jobs.length === 0) {
    throw new Error('No .docx files found under word-docs/');
  }

  const settled = await mapWithConcurrency(jobs, concurrency, async (job) => {
    const buf = fs.readFileSync(job.full);
    const out = await extractFromDocx({ docxBuffer: buf, target: 'all' });
    const { campaign } = buildCampaignFromExtraction({
      slug: slugFromFilename(job.file),
      sourceId: job.sourceId,
      extraction: out,
      sourceDocName: job.file,
      importSource: 'batch-word-docs',
    });
    return campaign;
  });

  const results = [];
  const errors = [];
  settled.forEach((r, i) => {
    const label = `${jobs[i].relDir}/${jobs[i].file}`;
    if (r.ok) results.push({ file: label, campaign: r.value });
    else errors.push({ file: label, error: r.error?.message || String(r.error) });
  });

  return { count: results.length, campaigns: results.map((r) => r.campaign), results, errors };
}

export default async function handler(req, res) {
  try {
    if (req.method === 'OPTIONS') return res.status(200).json({ ok: true });
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const payload = await batchProcessWordDocs();
    return res.status(200).json(payload);
  } catch (error) {
    return res.status(500).json({ error: 'Batch extraction failed', message: error.message });
  }
}
