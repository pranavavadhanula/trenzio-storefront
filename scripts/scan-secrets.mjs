#!/usr/bin/env node
/**
 * Lightweight secret scan for tracked files.
 *
 * It prints only the file, line and finding type. It never prints the matched
 * value, so CI logs cannot leak a credential.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const TOKEN_PATTERNS = [
  { name: 'Shopify admin token', re: /shpat_[A-Za-z0-9]{20,}/g },
  { name: 'Shopify custom app token', re: /shpca_[A-Za-z0-9]{20,}/g },
  { name: 'Shopify shared secret', re: /shpss_[A-Za-z0-9]{20,}/g },
  { name: 'Shopify token header literal', re: /X-Shopify-Storefront-Access-Token['"]?\s*:\s*['"][^'"]{8,}/g },
  { name: 'OpenAI project key', re: /sk-proj-[A-Za-z0-9_-]{20,}/g },
  { name: 'OpenAI key', re: /sk-[A-Za-z0-9]{32,}/g },
  { name: 'JWT', re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: 'GitHub token', re: /(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g },
  { name: 'GitHub fine-grained token', re: /github_pat_[A-Za-z0-9_]{30,}/g },
  { name: 'Slack token', re: /xox[baprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{35}/g },
  { name: 'Stripe live secret', re: /(sk|rk)_live_[A-Za-z0-9]{20,}/g },
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
];

const ASSIGNMENT_KEYS = new Set([
  'DATABASE_URL',
  'ADMIN_PASSWORD',
  'CRON_SECRET',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'PRINTROVE_API_TOKEN',
  'PRINTROVE_REFRESH_TOKEN',
  'PRINTROVE_MERCHANT_ID',
  'PRINTROVE_WEBHOOK_SECRET',
  'PRINTROVE_PASSWORD',
  'OPENAI_API_KEY',
  'SHOPIFY_STOREFRONT_TOKEN',
  'SHOPIFY_ADMIN_TOKEN',
  'GMAIL_APP_PASSWORD',
  'SMTP_PASS',
  'RESEND_API_KEY',
]);

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
}

function looksLikePlaceholder(rawValue) {
  const value = String(rawValue || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();

  if (!value) return true;
  if (value.length < 8) return true;

  const lower = value.toLowerCase();
  if (['your_', 'your-', 'example', 'changeme', 'change-me', 'placeholder', 'xxx', '...', 'todo', '<', '${'].some((marker) => lower.includes(marker))) {
    return true;
  }

  // README examples such as "choose a unique password" are plain lowercase words.
  if (/\s/.test(value) && value.split(/\s+/).every((part) => /^[a-z]+[.,!?]?$/.test(part))) {
    return true;
  }

  return false;
}

const findings = [];

for (const file of trackedFiles()) {
  // The scanner contains the patterns themselves; skip it.
  if (file === 'scripts/scan-secrets.mjs') continue;

  let buffer;
  try {
    buffer = readFileSync(file);
  } catch {
    continue;
  }

  // Skip binary files.
  if (buffer.includes(0)) continue;

  const lines = buffer.toString('utf8').split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    for (const pattern of TOKEN_PATTERNS) {
      pattern.re.lastIndex = 0;
      if (pattern.re.test(line)) {
        findings.push({ file, line: index + 1, type: pattern.name });
      }
    }

    const assignment = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (assignment && ASSIGNMENT_KEYS.has(assignment[1])) {
      const value = assignment[2].replace(/\s+#.*$/, '');
      if (!looksLikePlaceholder(value)) {
        findings.push({ file, line: index + 1, type: `${assignment[1]} assignment` });
      }
    }
  }
}

if (findings.length === 0) {
  console.log('No obvious hardcoded secrets found in tracked files.');
  process.exit(0);
}

console.error(`Found ${findings.length} possible secret(s). Values are intentionally hidden:`);
for (const finding of findings) {
  console.error(`- ${finding.file}:${finding.line} [${finding.type}]`);
}
process.exit(1);
