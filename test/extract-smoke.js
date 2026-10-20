// test/extract-smoke.js
//
// Smoke test for Claude extraction. Run after `.env` is set up:
//   node test/extract-smoke.js path/to/your-doc.docx
//
// Confirms:
//   - ANTHROPIC_API_KEY is reachable
//   - mammoth can parse the docx
//   - Claude returns a tool call with the expected shape

import 'dotenv/config'; // optional — falls back to process.env
import { readFileSync } from 'node:fs';
import { extractFromDocx } from '../api/extract-claude.js';

const docPath = process.argv[2];
if (!docPath) {
  console.error('Usage: node test/extract-smoke.js path/to/file.docx');
  process.exit(1);
}

const docxBuffer = readFileSync(docPath);

console.log(`Extracting from ${docPath} (${docxBuffer.length} bytes)...`);

try {
  const result = await extractFromDocx({ docxBuffer, target: 'all' });
  console.log('\n=== Extraction result ===\n');
  console.log(JSON.stringify(result, null, 2));
  console.log('\n=== Sanity checks ===');
  console.log('subjects:', Array.isArray(result.subjects) ? `✓ ${result.subjects.length} found` : '✗ missing');
  console.log('bodyHtml:', typeof result.bodyHtml === 'string' && result.bodyHtml.length > 0 ? `✓ ${result.bodyHtml.length} chars` : '✗ missing');
  console.log('links:', Array.isArray(result.links) ? `✓ ${result.links.length} found` : '✗ missing');
} catch (err) {
  console.error('\n✗ Extraction failed:');
  console.error(err.message);
  if (err.stack) console.error(err.stack);
  process.exit(1);
}
