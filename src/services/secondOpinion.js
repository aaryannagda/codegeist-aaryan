// Stage 2: the opt-in AI second opinion (see src/engine/secondOpinion.js for the rules).
// Calls an Atlassian-hosted Claude model through Forge LLMs. Answers are cached per text and
// decision, so re-checking the same issue never pays twice; failures and timeouts leave the
// deterministic result untouched.

import { chat } from '@forge/llm';
import { applyOpinion, buildPrompt, responseText, secondOpinionCandidates, validateOpinion } from '../engine/secondOpinion.js';
import { VERDICT_ORDER } from '../engine/matcher.js';
import { getDecision, getExpiring, getMeta, setExpiring, setMeta } from '../store/index.js';

export const AI_MODELS = [
  { value: 'claude-opus-5-5', label: 'Claude Opus 5.5 (most capable)' },
  { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (balanced)' },
  { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (fastest, lowest cost)' },
];
export const DEFAULT_MODEL = AI_MODELS[0].value;
const CACHE_DAYS = 30;
const TIMEOUT_MS = 12000;

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('AI second opinion timed out')), ms));

/** Add this check's questions to the monthly count, in one write (two questions are asked at once). */
async function recordUsage(usages) {
  const month = new Date().toISOString().slice(0, 7);
  const prev = (await getMeta('aiUsage')) || {};
  const base = prev.month === month ? prev : { month, calls: 0, inputTokens: 0, outputTokens: 0 };
  await setMeta('aiUsage', {
    month,
    calls: base.calls + usages.length,
    inputTokens: base.inputTokens + usages.reduce((n, u) => n + (u?.input_tokens || 0), 0),
    outputTokens: base.outputTokens + usages.reduce((n, u) => n + (u?.output_tokens || 0), 0),
  });
}

/** One decision, one question. Returns a validated opinion or null. */
async function askModel(text, decision, model, usages) {
  const res = await Promise.race([chat({ model, messages: buildPrompt(text, decision), max_completion_tokens: 400 }), timeout(TIMEOUT_MS)]);
  usages.push(res?.usage);
  return validateOpinion(responseText(res), text, decision);
}

/**
 * Upgrade "related" findings the matcher could not settle, when the admin turned stage 2 on.
 * @param {string} text the work item or proposal
 * @param {object[]} findings matcher findings
 * @param {{settings: object}} opts
 * @returns {Promise<{findings: object[], asked: number}>}
 */
export async function withSecondOpinion(text, findings, { settings }) {
  if (!settings?.aiSecondOpinion) return { findings, asked: 0 };
  const candidates = secondOpinionCandidates(findings);
  if (!candidates.length) return { findings, asked: 0 };
  const model = settings.aiModel || DEFAULT_MODEL;
  const textHash = hash(text);
  let asked = 0;
  const updated = new Map();
  const usages = [];
  await Promise.all(
    candidates.map(async (f) => {
      const d = await getDecision(f.decisionId);
      if (!d) return;
      const key = `ai:${textHash}:${d.id}`;
      const cached = await getExpiring(key);
      let opinion = cached && cached.decisionUpdatedAt === d.updatedAt && cached.model === model ? cached.opinion : undefined;
      if (opinion === undefined) {
        try {
          asked += 1;
          opinion = await askModel(text, d, model, usages);
        } catch (e) {
          console.warn(`AI second opinion for ${d.id} failed`, e.message);
          return;
        }
        await setExpiring(key, { opinion, model, decisionUpdatedAt: d.updatedAt || null }, CACHE_DAYS);
      }
      if (opinion) updated.set(f.decisionId, applyOpinion(f, opinion, { model }));
    })
  );
  if (usages.length) await recordUsage(usages).catch(() => {});
  if (!updated.size) return { findings, asked };
  const next = findings.map((f) => updated.get(f.decisionId) || f);
  next.sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || b.score - a.score);
  return { findings: next, asked };
}

export async function aiUsage() {
  const u = (await getMeta('aiUsage')) || null;
  return u && u.month === new Date().toISOString().slice(0, 7) ? u : { month: new Date().toISOString().slice(0, 7), calls: 0, inputTokens: 0, outputTokens: 0 };
}
