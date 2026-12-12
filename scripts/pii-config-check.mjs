import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const IGNORE_DIRS = new Set(['.git', '.wrangler', 'node_modules', 'dist', 'coverage']);
const FORBIDDEN_PATTERNS = [
  { name: 'local-macos-path', regex: /\/Users\/[A-Za-z0-9._-]+/ },
  { name: 'google-api-key', regex: /AIza[0-9A-Za-z_-]{20,}/ },
  { name: 'private-key-header', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'personal-gmail', regex: /[a-z0-9._%+-]+@gmail\.com/i }
];

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, acc);
    } else if (/\.(mjs|js|json|jsonc|md|html|css)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

const files = walk(ROOT);
const failures = [];

for (const file of files) {
  const rel = path.relative(ROOT, file);
  if (rel === 'scripts/pii-config-check.mjs') continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const { name, regex } of FORBIDDEN_PATTERNS) {
    if (regex.test(text)) {
      failures.push(`${rel}: matched forbidden pattern ${name}`);
    }
  }
}

try {
  const wrangler = JSON.parse(fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8'));
  if (wrangler?.observability?.traces?.enabled !== false) {
    failures.push('wrangler.jsonc: observability.traces.enabled must be false to prevent PII trace leaks');
  }
} catch (err) {
  failures.push(`wrangler.jsonc: invalid JSON (${err.message})`);
}

if (failures.length > 0) {
  console.error('Pre-deploy PII & config check FAILED:\n - ' + failures.join('\n - '));
  process.exit(1);
}

console.log(`Pre-deploy PII & config check passed (${files.length} files scanned).`);
