import assert from 'node:assert/strict';
import mammoth from 'mammoth';
import fs from 'fs';
import { restoreFormattingFromSource } from '../src/campaign/format-restore.js';
import { processCampaignBodyHtml } from '../src/campaign/body-pipeline.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}`);
    console.log(`    ${err.message}`);
  }
}

console.log('\nformat-restore');

test('restores prose bold dropped by extraction', () => {
  const source = '<p>Reporters <strong>WILL NOT</strong> do this.</p>';
  const target = '<p>Reporters WILL NOT do this.</p>';
  const out = restoreFormattingFromSource(source, target);
  assert.match(out, /<strong>WILL NOT<\/strong>/);
});

test('restores underlined donate link as bold xlink', () => {
  const source = '<p>P.S. Please <a href="https://x.com/d"><strong>chip in any amount</strong></a> today.</p>';
  const target = '<p>P.S. Please chip in any amount today.</p>';
  const out = restoreFormattingFromSource(source, target);
  assert.match(out, /<a[^>]*href="xlinkx"[^>]*><strong>chip in any amount<\/strong><\/a>/i);
});

test('LG e3 mammoth restores bold on fresh Claude-style body', async () => {
  const path = 'word-docs/LG/June_E3_They_Sue_They_Lose.docx';
  if (!fs.existsSync(path)) return;
  const { value: mammothHtml } = await mammoth.convertToHtml({ buffer: fs.readFileSync(path) });
  const claudeLike = mammothHtml
    .replace(/<strong>/gi, '')
    .replace(/<\/strong>/gi, '');
  const restored = restoreFormattingFromSource(mammothHtml, claudeLike);
  assert.ok((restored.match(/<strong>/gi) || []).length >= 3);
});

test('pipeline keeps restored bold through process', () => {
  const source = '<p><strong>P.S.</strong> Match <a href="https://x.com/m"><strong>your gift</strong></a>.</p>';
  const target = '<p>P.S. Match your gift.</p>';
  const out = processCampaignBodyHtml(restoreFormattingFromSource(source, target), { maxButtons: 0 });
  assert.match(out, /<strong>your gift<\/strong>/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
