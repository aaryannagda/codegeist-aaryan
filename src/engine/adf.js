// Readers for Atlassian Document Format (ADF): plain text for the matcher, plus extraction
// of decisions from Confluence pages. Three shapes are recognised:
//   1. inline decision items (typed with /decision in the editor) -> one decision each
//   2. ADR-style pages (Status / Context / Decision / Considered options headings, MADR or Nygard)
//   3. Atlassian's "Decision documentation" template (properties table + options table + Outcome)

import { parseDecisionSentence, cleanOption, splitAka, titleFor } from './parseDecision.js';
import { normalize } from './text.js';

const BLOCK_TYPES = new Set([
  'paragraph', 'heading', 'blockquote', 'codeBlock', 'panel', 'rule', 'listItem', 'taskItem', 'decisionItem',
  'tableRow', 'mediaSingle', 'expand', 'nestedExpand', 'layoutColumn', 'bodiedExtension',
]);

export function parseAdf(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Flatten ADF to readable text. Blocks end with newlines, table cells are separated by " | ". */
export function adfToText(node) {
  if (!node) return '';
  if (Array.isArray(node)) return node.map(adfToText).join('');
  switch (node.type) {
    case 'text':
      return node.text || '';
    case 'hardBreak':
      return '\n';
    case 'mention':
      return node.attrs?.text || '@someone';
    case 'emoji':
      return node.attrs?.text || '';
    case 'status':
      return node.attrs?.text ? ` ${node.attrs.text} ` : '';
    case 'date':
      return Number(node.attrs?.timestamp) ? new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10) : '';
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return node.attrs?.url ? ` ${node.attrs.url} ` : '';
    case 'tableCell':
    case 'tableHeader':
      return `${adfToText(node.content).replace(/\n+/g, ' ').trim()} | `;
    default: {
      const inner = adfToText(node.content);
      return BLOCK_TYPES.has(node.type) ? `${inner.trim()}\n` : inner;
    }
  }
}

export function walk(node, visit, parent = null) {
  if (!node) return;
  if (Array.isArray(node)) {
    node.forEach((n) => walk(n, visit, parent));
    return;
  }
  visit(node, parent);
  if (node.content) walk(node.content, visit, node);
}

/** Inline decision items: [{localId, state, text}] */
export function extractDecisionItems(doc) {
  const items = [];
  walk(doc, (node) => {
    if (node.type === 'decisionItem') {
      const text = adfToText(node.content).replace(/\s+/g, ' ').trim();
      if (text) items.push({ localId: node.attrs?.localId || String(items.length), state: node.attrs?.state || 'DECIDED', text });
    }
  });
  return items;
}

/** Split top-level content into sections by heading. */
export function sections(doc) {
  const out = [{ heading: '', level: 0, nodes: [] }];
  for (const node of doc?.content || []) {
    if (node.type === 'heading') {
      out.push({ heading: adfToText(node.content).trim(), level: node.attrs?.level || 1, nodes: [] });
    } else {
      out[out.length - 1].nodes.push(node);
    }
  }
  return out.map((s) => ({ ...s, text: adfToText(s.nodes).trim() }));
}

/** All tables as arrays of rows of cell text. */
export function tables(nodes) {
  const result = [];
  walk(nodes, (node) => {
    if (node.type !== 'table') return;
    const rows = (node.content || [])
      .filter((r) => r.type === 'tableRow')
      .map((r) => (r.content || []).map((c) => adfToText(c.content).replace(/\s+/g, ' ').trim()));
    result.push(rows);
  });
  return result;
}

function listItems(nodes) {
  const items = [];
  walk(nodes, (node, parent) => {
    if (node.type === 'listItem' && (parent?.type === 'bulletList' || parent?.type === 'orderedList')) {
      // first paragraph only: "PostgreSQL - mature, transactional" -> "PostgreSQL - mature, transactional"
      const first = (node.content || []).find((c) => c.type === 'paragraph');
      const text = adfToText(first ? first.content : node.content).replace(/\s+/g, ' ').trim();
      if (text) items.push(text);
    }
  });
  return items;
}

const HEADING = {
  status: /^status$/i,
  context: /^(context|background|context and problem statement|problem|problem statement)$/i,
  decision: /^(decision|decision outcome|outcome|the decision|resolution)$/i,
  options: /^(considered options|options considered|options|alternatives|alternatives considered|options and trade-?offs)$/i,
  consequences: /^(consequences|implications)$/i,
};

function findSection(secs, re) {
  return secs.find((s) => re.test(s.heading.replace(/[:\s]+$/, '').trim()));
}

export function mapStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (/supersed|replaced by/.test(s)) return 'superseded';
  if (/deprecat|rejected|obsolete|retired/.test(s)) return 'deprecated';
  if (/propos|draft|in progress|not started|open|under review|discussion/.test(s)) return 'proposed';
  if (/accept|approv|decided|done|final|agreed|active/.test(s)) return 'active';
  return null;
}

/** "PostgreSQL (aka Postgres) - transactional" -> ['Postgres'] */
function optionAliases(raw) {
  const head = String(raw || '').split(/\s[-–—]\s|:\s(?![^(]*\))/)[0];
  return splitAka(head).aliases;
}

function optionName(raw) {
  // "Option 1: PostgreSQL" / "PostgreSQL - transactional" / "[PostgreSQL]" / "PostgreSQL (recommended)"
  let s = String(raw || '')
    .replace(/^\s*(option\s*\d+\s*[:.-]?|\d+[.)]\s*)/i, '')
    .replace(/[[\]]/g, '')
    .trim();
  s = s.split(/\s[-–—]\s|:\s|\s\(/)[0].trim();
  return s.length > 60 ? cleanOption(s) : s;
}

function optionNote(raw) {
  const m = /\s[-–—]\s|:\s/.exec(String(raw || ''));
  return m ? String(raw).slice(m.index + m[0].length).trim() : '';
}

function propertyTable(doc) {
  // two-column table at the top of Atlassian's Decision template: Status | DECIDED, Outcome | ..., etc.
  const props = {};
  for (const rows of tables(doc.content || [])) {
    if (!rows.length || rows.some((r) => r.length !== 2)) continue;
    for (const [k, v] of rows) props[k.replace(/[:\s]+$/, '').toLowerCase()] = v;
  }
  return props;
}

/** @param {boolean} [anywhere] looking through the whole page, not under an options heading */
function optionsFromTables(nodes, anywhere = false) {
  // Options table: header row ["", "Option 1: X", "Option 2: Y"] (Atlassian template)
  for (const rows of tables(nodes)) {
    if (!rows.length) continue;
    const header = rows[0];
    const named = header.filter((c) => /^option\s*\d/i.test(c));
    if (named.length >= 2) return named.map((c) => ({ option: optionName(c), note: '' }));
    // or first column lists options; outside an options section the header has to say so, or a
    // page's properties table (Impact, Driver, Approver) would read as three rejected options
    if (anywhere && !/^(options?|alternatives?|candidates?)\b/i.test(header[0] || '')) continue;
    const firstCol = rows.slice(1).map((r) => r[0]).filter(Boolean);
    if (firstCol.length >= 2 && firstCol.every((c) => c.length <= 60)) return firstCol.map((c) => ({ option: optionName(c), note: '' }));
  }
  return [];
}

const UNDECIDED = /^\W*$|\b(?:tbd|tbc|to be (?:decided|determined|confirmed|agreed)|pending|undecided|not (?:yet )?(?:decided|agreed)|no decision)\b/i;
const NEGATIVE = /\b(?:no|not|none|neither|never|won['’]?t|reject(?:ed)?|without|avoid|against)\b/i;

function pickChosen(decisionText, options) {
  const madr = /chosen option:?\s*["“]?([^"”,]+)["”]?/i.exec(decisionText);
  if (madr) return optionName(madr[1]);
  const parsed = parseDecisionSentence(decisionText);
  const norm = normalize(decisionText);
  // prefer an option name that literally appears in the outcome text
  const present = options.filter((o) => o.option && norm.includes(normalize(o.option)));
  if (parsed.chosen) {
    const match = options.find((o) => normalize(parsed.chosen).includes(normalize(o.option)) || normalize(o.option).includes(normalize(parsed.chosen)));
    return match ? match.option : parsed.chosen;
  }
  if (present.length === 1) return present[0].option;
  return '';
}

/**
 * Extract decisions from a Confluence page.
 * @param {object} doc ADF document
 * @param {{title?: string, labels?: string[]}} meta
 * @returns {{kind: 'adr'|'item', key: string, title: string, chosen: string, rejected: {option, reason}[], rationale: string, summary: string, status: string, supersedes?: string, supersededByRef?: string}[]}
 */
export function extractDecisionsFromPage(doc, meta = {}) {
  if (!doc) return [];
  const labels = (meta.labels || []).map((l) => l.toLowerCase());
  const secs = sections(doc);
  const results = [];

  const statusSec = findSection(secs, HEADING.status);
  const decisionSec = findSection(secs, HEADING.decision);
  const optionsSec = findSection(secs, HEADING.options);
  const contextSec = findSection(secs, HEADING.context);
  const props = propertyTable(doc);

  const labelled = labels.some((l) => ['adr', 'decision', 'decisions', 'architecture-decision', 'decision-record'].includes(l));
  const looksLikeAdr = Boolean(decisionSec && (optionsSec || statusSec || props.outcome)) || Boolean(props.outcome && props.status);

  if (labelled || looksLikeAdr) {
    const decisionText = (decisionSec?.text || props.outcome || props.decision || '').trim();
    let options = [];
    if (optionsSec) {
      const items = listItems(optionsSec.nodes);
      options = items.length
        ? items.map((i) => ({ option: optionName(i), note: optionNote(i), aliases: optionAliases(i) }))
        : optionsFromTables(optionsSec.nodes);
    }
    if (!options.length) options = optionsFromTables(doc.content || [], true);
    options = options.filter((o) => o.option);

    const chosen = decisionText ? pickChosen(decisionText, options) : '';
    if (decisionText || chosen) {
      const parsed = parseDecisionSentence(decisionText);
      const rationale = parsed.rationale || (/because\s+(.+)/i.exec(decisionText)?.[1] || '').replace(/[.\s]+$/, '');
      // "TBD" is not a decision against every option; "we will add none of these" is
      const ruledOut = Boolean(chosen) || (!UNDECIDED.test(decisionText) && NEGATIVE.test(decisionText));
      const rejected = (ruledOut ? options : [])
        .filter((o) => normalize(o.option) !== normalize(chosen))
        .map((o) => ({
          option: o.option,
          reason: o.note || (rationale ? `Not chosen: ${chosen} won because ${rationale}` : `Not chosen in favour of ${chosen || 'the selected option'}`),
          ...(o.aliases?.length ? { aliases: o.aliases } : {}),
        }));
      const chosenAliases = options.find((o) => normalize(o.option) === normalize(chosen))?.aliases || [];
      for (const r of parsed.rejected) {
        if (!rejected.some((x) => normalize(x.option) === normalize(r.option))) rejected.push(r);
      }
      const rawStatus = statusSec?.text || props.status || '';
      const status = mapStatus(rawStatus) || 'active';
      const supersededByRef = /supersed(?:ed)? by\s+((?:[A-Za-z]+[\s-]*)?\d+)/i.exec(rawStatus)?.[1];
      const supersedes = /supersedes\s+((?:[A-Za-z]+[\s-]*)?\d+)/i.exec(`${rawStatus} ${decisionText} ${contextSec?.text || ''}`)?.[1];
      results.push({
        kind: 'adr',
        key: 'adr',
        title: (meta.title || '').replace(/^\s*(adr|decision)[\s-]*\d*[:.\s-]*/i, '').trim() || meta.title || chosen,
        chosen,
        ...(chosenAliases.length ? { chosenAliases } : {}),
        rejected,
        rationale,
        summary: decisionText.slice(0, 600),
        context: (contextSec?.text || '').slice(0, 600),
        status,
        supersededByRef,
        supersedes,
      });
    }
  }

  for (const item of extractDecisionItems(doc)) {
    const parsed = parseDecisionSentence(item.text);
    if (!parsed.chosen && !parsed.rejected.length) continue; // not a choice between options
    if (results.some((r) => r.kind === 'adr' && normalize(r.chosen) === normalize(parsed.chosen))) continue;
    results.push({
      kind: 'item',
      key: item.localId,
      title: titleFor(parsed, item.text),
      chosen: parsed.chosen,
      rejected: parsed.rejected,
      rationale: parsed.rationale,
      summary: item.text,
      status: 'active',
    });
  }
  return results;
}
