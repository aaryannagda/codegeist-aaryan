// Error fingerprints for "Fixed before?": the exception names, error codes, HTTP statuses and
// stack frames a bug report quotes. Two reports that quote the same TokenExpiredError are far
// more likely to be the same bug than two that merely share words. Pure, like all of src/engine.

const EXCEPTION_RE = /\b([A-Z][A-Za-z0-9]*?(?:Error|Exception|Fault|Panic|Failure))\b/g;
const NODE_CODE_RE = /\b(E(?:CONNRESET|CONNREFUSED|TIMEDOUT|NOTFOUND|ADDRINUSE|PIPE|ACCES|PERM|NOENT|HOSTUNREACH|AI_AGAIN))\b/g;
const CONSTANT_CODE_RE = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+){1,})\b/g;
const HTTP_RE = /\b(?:HTTP|status(?:\s+code)?|returns?|returned|got|with)\s*:?\s*([45]\d\d)\b|\b([45]\d\d)\s+(?:error|response|status|bad request|unauthori[sz]ed|forbidden|not found|conflict|too many requests|internal server error|bad gateway|service unavailable|gateway time-?out)\b/gi;
const FILE_RE = /\b([\w-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|java|kt|go|rb|cs|swift|php|scala|rs))(?::\d+)?\b/g;
const FRAME_FN_RE = /\bat\s+(?:async\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*[(\s]/g;

// Names that look like exceptions but say nothing about which bug it is.
const GENERIC_SIGNATURES = new Set(['error', 'exception', 'typeerror', 'referenceerror', 'syntaxerror', 'runtimeexception', 'failure']);

function collect(re, text, pick = (m) => m[1]) {
  const out = new Set();
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    const v = pick(m);
    if (v) out.add(v);
  }
  return [...out];
}

/**
 * @param {string} text
 * @returns {{exceptions: string[], codes: string[], http: string[], frames: string[], all: string[]}}
 *   all: every signature, lowercased, as the keys to compare
 */
export function extractSignatures(text) {
  const t = String(text || '');
  const exceptions = collect(EXCEPTION_RE, t).filter((e) => !GENERIC_SIGNATURES.has(e.toLowerCase()));
  const codes = [...new Set([...collect(NODE_CODE_RE, t), ...collect(CONSTANT_CODE_RE, t).filter((c) => /[A-Z]/.test(c) && c.length >= 5)])];
  const http = collect(HTTP_RE, t, (m) => `HTTP ${m[1] || m[2]}`);
  const frames = [...new Set([...collect(FILE_RE, t), ...collect(FRAME_FN_RE, t)])];
  const all = [...exceptions, ...codes, ...http, ...frames].map((s) => s.toLowerCase());
  return { exceptions, codes, http, frames, all: [...new Set(all)] };
}

/** How much a signature tells: an exception or code names the bug, a 500 barely does. */
export function signatureWeight(sig) {
  if (/^http [45]\d\d$/.test(sig)) return 0.3;
  if (/\.(?:js|mjs|cjs|ts|tsx|jsx|py|java|kt|go|rb|cs|swift|php|scala|rs)$/.test(sig)) return 0.6;
  if (sig.includes('.')) return 0.8; // a stack frame function
  return 1;
}

/**
 * Share of the current report's signature weight that the other report also quotes.
 * @returns {{score: number, shared: string[], strong: boolean}} strong: an exception, code or frame is shared
 */
export function signatureOverlap(current, other) {
  const mine = current.all || [];
  if (!mine.length) return { score: 0, shared: [], strong: false };
  const theirs = new Set(other.all || []);
  let total = 0;
  let hit = 0;
  const shared = [];
  for (const s of mine) {
    const w = signatureWeight(s);
    total += w;
    if (theirs.has(s)) {
      hit += w;
      shared.push(s);
    }
  }
  return { score: total ? hit / total : 0, shared, strong: shared.some((s) => signatureWeight(s) >= 0.6) };
}

/**
 * A term made safe for a JQL text search: Lucene operators and quotes removed.
 * @param {string} term
 */
export function sanitizeForJql(term) {
  return String(term || '')
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\b(?:AND|OR|NOT)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** A JQL string literal: double quotes, with quotes and backslashes escaped. */
export function jqlString(value) {
  return `"${String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** `text ~ "\"exact phrase\""`: an exact-phrase text search clause. */
export function jqlPhrase(term) {
  const clean = sanitizeForJql(term);
  return clean ? `text ~ ${jqlString(`"${clean}"`)}` : null;
}

/** `text ~ "word"`: a single-term text search clause. */
export function jqlTerm(term) {
  const clean = sanitizeForJql(term);
  return clean ? `text ~ ${jqlString(clean)}` : null;
}

/** A CQL string literal (Confluence): same escaping rules as JQL. */
export const cqlString = jqlString;
