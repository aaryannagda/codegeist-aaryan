// Turn a one-line decision ("We'll use Keycloak for SSO instead of Firebase Auth because we
// need on-prem installs") into a structured record: chosen option, rejected options, rationale.
// Used for Confluence /decision items and for free text sent through Rovo or the ledger.

const STOP_NP = new Set(
  (
    'for in on at to as and with across when unless until by of because since instead rather over than which that ' +
    'so but or is are was were be will would should could from into within throughout everywhere where while ' +
    'going forward from now on now this these those our all every each any new existing'
  ).split(/\s+/)
);
const DETERMINERS = new Set(['a', 'an', 'the', 'our', 'their', 'its', 'one', 'single', 'just']);

const CHOOSE_PATTERNS = [
  /\b(?:we(?:'ll| will| have| shall)?\s+)?(?:decided to\s+|agreed to\s+|chose to\s+|choose to\s+)?(?:use|adopt|choose|chose|pick|picked|select|selected|standardi[sz]e on|standardi[sz]ed on|go with|went with|stick with|stay with|stay on|keep|keeping|build on|move to|migrate to|switch to|consolidate on|settle on|settled on|prefer|preferring)\s+(.+)/i,
  /\b(?:decided on|decision is|decision:|outcome:|chosen option:?)\s+(.+)/i,
];

const REJECT_PATTERNS = [
  { re: /\binstead of\s+(.+)/i },
  { re: /\brather than\s+(.+)/i },
  { re: /\bin favou?r of\s+(.+)/i, flip: true }, // "drop X in favour of Y" -> Y chosen, X rejected
  { re: /\b(?:not|never|won'?t|will not|do not|don'?t|shall not|must not)\s+(?:use|adopt|introduce|build on|go with|move to|migrate to|switch to)\s+(.+)/i },
  { re: /\bavoid(?:ing)?\s+(.+)/i },
  { re: /\bno more\s+(.+)/i },
  { re: /\b(?:over|vs\.?|versus)\s+(.+)/i, loose: true },
];

const NEGATED_CLAUSE =
  /\b(?:not|never|won'?t|will not|do not|don'?t|shall not|must not|no longer)\s+(?:use|adopt|introduce|build on|go with|move to|migrate to|switch to|keep)\s+[^,.;]+/gi;

const REASON_RE =/\b(?:because|since|due to|given that|so that|as we|as it|as they|which means|in order to|to avoid|to keep|to stay|to meet|to comply)\b\s*(.+)/i;

export function cleanOption(raw) {
  if (!raw) return '';
  const words = String(raw)
    .replace(/["“”'‘’()[\]]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = [];
  for (const w of words) {
    const bare = w.replace(/[.,;:!?]+$/, '');
    const lower = bare.toLowerCase();
    if (out.length === 0 && DETERMINERS.has(lower)) continue;
    if (STOP_NP.has(lower) && out.length > 0) break;
    if (STOP_NP.has(lower)) break;
    out.push(bare);
    if (bare !== w) break; // punctuation ended the phrase
    if (out.length >= 4) break;
  }
  return out.join(' ').trim();
}

// "GraphQL over HTTP", "rolled out over two weeks": how or how long, not an option that lost
const NOT_AN_OPTION = /^(?:https?|tcp|udp|tls|ssl|ssh|the wire|(?:\S+ ){0,2}(?:days?|weeks?|months?|quarters?|years?|sprints?|releases?|time))\b/i;

function splitList(raw) {
  // "Auth0, Okta or Firebase Auth" -> three options
  const firstClause = String(raw).split(/\b(?:because|since|due to|given that|so that)\b|[.;]/i)[0];
  return firstClause
    .split(/,|\bor\b|\band\b|\/|\bnor\b/i)
    .map((s) => cleanOption(s))
    .filter((s) => s && s.length <= 60);
}

/**
 * @returns {{chosen: string, rejected: {option: string, reason: string}[], rationale: string, summary: string}}
 */
export function parseDecisionSentence(sentence) {
  const text = String(sentence || '').replace(/\s+/g, ' ').trim();
  const reasonMatch = REASON_RE.exec(text);
  const rationale = reasonMatch ? reasonMatch[1].replace(/[.\s]+$/, '') : '';
  const head = reasonMatch ? text.slice(0, reasonMatch.index) : text;

  // "won't use X" must not make X the chosen option
  const positiveHead = head.replace(NEGATED_CLAUSE, ' ');
  let chosen = '';
  for (const re of CHOOSE_PATTERNS) {
    const m = re.exec(positiveHead);
    if (m) {
      chosen = cleanOption(m[1]);
      if (chosen) break;
    }
  }

  const rejected = [];
  for (const { re, flip, loose } of REJECT_PATTERNS) {
    const m = re.exec(head);
    if (!m) continue;
    if (flip) {
      // "Drop MongoDB in favour of PostgreSQL"
      const favoured = cleanOption(m[1]);
      const before = head.slice(0, m.index);
      const dropped = /\b(?:drop|replace|retire|deprecate|remove|move off|migrate off|move away from|migrate away from|stop using)\s+(.+)$/i.exec(before);
      if (favoured && !chosen) chosen = favoured;
      if (dropped) splitList(dropped[1]).forEach((o) => rejected.push({ option: o, reason: rationale }));
      continue;
    }
    splitList(m[1]).forEach((o) => {
      if (loose && NOT_AN_OPTION.test(o)) return;
      if (o && o.toLowerCase() !== chosen.toLowerCase()) rejected.push({ option: o, reason: rationale });
    });
  }

  // "replace X with Y" / "migrate from X to Y"
  const replace = /\b(?:replace|swap)\s+(.+?)\s+with\s+(.+)/i.exec(head);
  if (replace) {
    const y = cleanOption(replace[2]);
    if (y && !chosen) chosen = y;
    splitList(replace[1]).forEach((o) => rejected.push({ option: o, reason: rationale }));
  }
  const fromTo = /\b(?:migrate|move|switch|transition)\s+(?:\w+\s+){0,3}?from\s+(.+?)\s+to\s+(.+)/i.exec(head);
  if (fromTo) {
    const y = cleanOption(fromTo[2]);
    if (y) chosen = chosen && chosen !== cleanOption(fromTo[1]) ? chosen : y;
    splitList(fromTo[1]).forEach((o) => rejected.push({ option: o, reason: rationale }));
  }

  const seen = new Set();
  const uniqueRejected = rejected.filter((r) => {
    const k = r.option.toLowerCase();
    if (!r.option || seen.has(k) || k === chosen.toLowerCase()) return false;
    seen.add(k);
    return true;
  });

  return { chosen, rejected: uniqueRejected, rationale, summary: text };
}

const AKA_RE = /\s*[(,]?\s*\b(?:aka|a\.k\.a\.?|also known as|also called)\b[:\s]*([^)]*)\)?/i;

/**
 * Split "Firebase Auth (aka Firebase Authentication, Google Identity Platform)" into the name
 * and its other names. Also reads "a.k.a.", "also known as" and "also called".
 * @param {string} raw
 * @returns {{name: string, aliases: string[]}}
 */
export function splitAka(raw) {
  const text = String(raw || '').trim();
  const m = AKA_RE.exec(text);
  if (!m) return { name: text, aliases: [] };
  const aliases = m[1]
    .split(/,|;|\bor\b|\//i)
    .map((a) => a.replace(/["“”'‘’]/g, '').trim())
    .filter((a) => a && a.length <= 60);
  return { name: text.slice(0, m.index).replace(/[\s,(]+$/, '').trim(), aliases: [...new Set(aliases)] };
}

const OPTION_LINE = /^(.+?(?:\([^)]*\))?)\s*(:|—|–| - |\(because)\s*(.*)$/;

/**
 * The options in "one per line" or "A - reason; B - reason" text. Lines are never split further,
 * and on a single line a piece that reads like more of the last reason stays with it, because
 * reasons contain semicolons too ("sends device IDs to a third party; failed two reviews").
 */
function optionLines(text) {
  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1) return lines;
  const out = [];
  for (const part of lines[0].split(/[;|]/).map((p) => p.trim()).filter(Boolean)) {
    const last = out[out.length - 1];
    const continues = last && OPTION_LINE.test(last) && !OPTION_LINE.test(part) && (/^[a-z]/.test(part) || part.split(/\s+/).length > 4);
    if (continues) out[out.length - 1] = `${last}; ${part}`;
    else out.push(part);
  }
  return out;
}

/** Parse "Option A: reason; Option B (aka B2) - reason" style input from forms and Rovo. */
export function parseRejectedList(input) {
  if (!input) return [];
  if (Array.isArray(input)) return input.filter((r) => r && r.option);
  return optionLines(String(input))
    .map((part) => {
      const m = OPTION_LINE.exec(part);
      const head = m ? m[1].trim() : part;
      const { name, aliases } = splitAka(head);
      const reason = m ? (m[2] === '(because' ? m[3].replace(/\)$/, '') : m[3]).trim() : '';
      return { option: name, reason, ...(aliases.length ? { aliases } : {}) };
    })
    .filter((r) => r.option);
}

/** Short human title for a decision when none is given. */
export function titleFor(parsed, fallback) {
  if (parsed.chosen) {
    const scope = /\bfor\s+(.+?)(?=\s+(?:instead|rather|because|since|over|so|in favou?r|across|going)\b|[,.;]|$)/i.exec(parsed.summary);
    const scopeText = scope && scope[1].length >= 3 && scope[1].length <= 40 ? ` for ${scope[1].trim()}` : '';
    return `Use ${parsed.chosen}${scopeText}`;
  }
  const t = String(fallback || parsed.summary || '').trim();
  return t.length > 90 ? `${t.slice(0, 87)}…` : t;
}
