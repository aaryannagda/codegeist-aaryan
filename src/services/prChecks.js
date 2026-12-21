// Pull request checks. Forge does not allow Bitbucket workspace scopes in the same app as Jira and
// Confluence site scopes, so Bitbucket runs a small companion app (bitbucket/ in this repo) whose
// merge check sends each pull request here, to a web trigger, and gets the ledger's verdict back:
//
//   companion merge check --POST {pullRequest, diff}--> precedent-pr-check web trigger
//                         <--{conflicts, possible, markdown}--
//
// The web trigger URL is public, so every call must carry the key an admin creates in the
// Decision Ledger (Import & settings > Pull request checks). Only a SHA-256 hash of the key is stored, in KVS
// secret storage; the key itself is shown once.

import crypto from 'node:crypto';
import { webTrigger } from '@forge/api';
import { dependencyChanges, dependencySentences } from '../engine/dependencies.js';
import { deleteSecretValue, getSecretValue, logActivity, setSecretValue } from '../store/index.js';
import { checkProposal } from './checker.js';
import { ledgerUrl } from './graphConnector.js';

export const WEBTRIGGER_KEY = 'precedent-pr-check';
const SECRET = 'pr-check-key';
const MAX_BODY = 1024 * 1024;
const MAX_DIFF = 400 * 1024;

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();

export async function prCheckStatus() {
  const s = await getSecretValue(SECRET);
  return s ? { configured: true, createdAt: s.createdAt || null, createdBy: s.createdBy || null } : { configured: false };
}

/** A new key (replacing any old one). Returned once; only its hash is kept. */
export async function createPrCheckKey(actor) {
  const key = `prc_${crypto.randomBytes(24).toString('base64url')}`;
  await setSecretValue(SECRET, { hash: sha256(key).toString('hex'), createdAt: new Date().toISOString(), createdBy: actor || null });
  await logActivity({ type: 'pr-check-key-created', by: actor || null });
  return { key, url: await webTrigger.getUrl(WEBTRIGGER_KEY) };
}

export async function revokePrCheckKey(actor) {
  await deleteSecretValue(SECRET);
  await logActivity({ type: 'pr-check-key-revoked', by: actor || null });
  return { configured: false };
}

/** Header lookup that ignores case; web trigger header values are arrays. */
function header(request, name) {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(request?.headers || {})) {
    if (k.toLowerCase() === want) return Array.isArray(v) ? v[0] : v;
  }
  return null;
}

async function authorised(request) {
  const given = header(request, 'x-precedent-key') || String(header(request, 'authorization') || '').replace(/^Bearer\s+/i, '');
  if (!given) return false;
  const s = await getSecretValue(SECRET);
  if (!s?.hash) return false;
  const want = Buffer.from(s.hash, 'hex');
  const got = sha256(given);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body) });

const clean = (s, max) => String(s || '').replace(/\u0000/g, '').slice(0, max);

/**
 * The text the decision matcher reads for a pull request: title, description, and one sentence
 * per dependency added or removed.
 */
export function pullRequestText(pr, diff) {
  const changes = dependencyChanges(clean(diff, MAX_DIFF));
  const lines = [clean(pr?.title, 300), clean(pr?.description, 8000), ...dependencySentences(changes)].filter(Boolean);
  return { text: lines.join('\n'), changes };
}

/** The PR comment, in Bitbucket markdown. */
export function commentMarkdown(conflicts, possible, { ledger = '' } = {}) {
  const line = (f) => `- **${f.decisionId}: ${f.decisionTitle}** — ${f.explanation}`;
  const parts = ['**Precedent: this pull request may contradict a recorded decision**', ''];
  if (conflicts.length) parts.push(...conflicts.map(line), '');
  if (possible.length) parts.push(conflicts.length ? '_Worth a look:_' : '_Worth a look (not blocking):_', ...possible.map(line), '');
  parts.push(`If this is intentional, propose superseding the decision${ledger ? ` in the [Decision Ledger](${ledger})` : ' in the Decision Ledger'} so the next person knows why it changed.`);
  return parts.join('\n');
}

/**
 * Web trigger handler.
 * Request body: {pullRequest: {id, title, description, url, author}, repository: {name, url}, diff, trigger}
 * or {ping: true} to test the connection.
 */
export async function handlePrCheck(request) {
  if (String(request?.method || 'POST').toUpperCase() !== 'POST') return reply(405, { error: 'Use POST' });
  if (!(await authorised(request))) return reply(401, { error: 'Missing or wrong x-precedent-key' });
  if (String(request?.body || '').length > MAX_BODY) return reply(413, { error: 'Request too large' });
  let body;
  try {
    body = JSON.parse(request?.body || '{}');
  } catch {
    return reply(400, { error: 'Body must be JSON' });
  }
  if (body.ping) return reply(200, { ok: true, service: 'precedent' });

  const pr = body.pullRequest || {};
  const { text, changes } = pullRequestText(pr, body.diff);
  if (!text.trim()) return reply(200, { ok: true, conflicts: [], possible: [], dependencies: changes, summary: 'Nothing to check.' });
  const res = await checkProposal(text, { limit: 8 });
  const out = (f) => ({ decisionId: f.decisionId, decisionTitle: f.decisionTitle, verdict: f.verdict, option: f.signal?.option || null, explanation: f.explanation });
  const conflicts = res.findings.filter((f) => f.verdict === 'conflict').map(out);
  const possible = res.findings.filter((f) => f.verdict === 'possible').map(out);
  const ledger = await ledgerUrl().catch(() => '');
  const summary = conflicts.length
    ? `Contradicts ${conflicts.map((c) => c.decisionId).join(', ')}.`
    : possible.length
      ? `No conflicts; worth checking ${possible.map((c) => c.decisionId).join(', ')}.`
      : 'Consistent with the decision ledger.';
  await logActivity({
    type: 'pr-checked',
    target: clean(pr.url || `${body.repository?.name || 'repo'}#${pr.id || ''}`, 300),
    title: clean(pr.title, 200),
    decisions: [...conflicts, ...possible].map((c) => c.decisionId),
    conflicts: conflicts.length,
  });
  return reply(200, {
    ok: true,
    conflicts,
    possible,
    dependencies: changes,
    summary,
    markdown: conflicts.length || possible.length ? commentMarkdown(conflicts, possible, { ledger }) : null,
  });
}
