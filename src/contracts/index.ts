// Shared domain contracts: TypeScript types plus Zod schemas that check data where it enters
// or leaves Precedent's trust boundary:
//
//   - KVS:  every decision read from storage (readDecision) and written to it (assertDecisionRecord)
//   - ADF:  every decision extracted from a Confluence page before it reaches the ledger
//   - agents: the findings, past-fix matches and related-work matches the Rovo actions and MCP
//            tools return (checked in the test suite, so a refactor cannot silently change them)
//
// The schemas are deliberately permissive about extra fields (looseObject): they guard the shape
// the code relies on, not every key a future version might add.

import { z } from 'zod';

const optStr = z.string().nullable().optional();
const strList = z.array(z.string());

// ---------------------------------------------------------------- decisions

export const DecisionStatusSchema = z.enum(['active', 'proposed', 'superseded', 'deprecated']);

export const RejectedOptionSchema = z.looseObject({
  option: z.string().min(1),
  reason: optStr,
  aliases: strList.optional(),
});

export const DecisionScopeSchema = z.looseObject({
  projectKeys: strList.optional(),
  components: strList.optional(),
  labels: strList.optional(),
});

export const DecisionSourceSchema = z.looseObject({
  type: z.string(),
  key: optStr,
  url: optStr,
  pageId: optStr,
  pageTitle: optStr,
  issueKey: optStr,
});

export const DecisionSchema = z.looseObject({
  id: z.string().regex(/^DEC-\d+$/),
  title: z.string().min(1).max(1000),
  status: DecisionStatusSchema,
  chosen: optStr,
  chosenAliases: strList.nullable().optional(),
  summary: optStr,
  rationale: optStr,
  rejected: z.array(RejectedOptionSchema),
  tags: strList.optional(),
  owner: optStr,
  ownerAccountId: optStr,
  decidedAt: optStr,
  reviewBy: optStr,
  scope: DecisionScopeSchema.nullable().optional(),
  source: DecisionSourceSchema.nullable().optional(),
  supersededBy: optStr,
  supersedes: optStr,
  proposedToSupersede: optStr,
  createdAt: optStr,
  updatedAt: optStr,
  createdBy: optStr,
});

export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;
export type RejectedOption = z.infer<typeof RejectedOptionSchema>;
export type Decision = z.infer<typeof DecisionSchema>;

/** A decision found on a Confluence page (ADR or /decision item), before it becomes a record. */
export const ExtractedDecisionSchema = z.looseObject({
  kind: z.string().min(1),
  key: z.string().min(1),
  title: z.string(),
  chosen: optStr,
  chosenAliases: strList.nullable().optional(),
  rejected: z.array(z.looseObject({ option: z.string(), reason: optStr, aliases: strList.optional() })).optional(),
  rationale: optStr,
  summary: optStr,
  status: optStr,
  tags: strList.optional(),
  supersededByRef: optStr,
  supersedes: optStr,
});

export type ExtractedDecision = z.infer<typeof ExtractedDecisionSchema>;

// ---------------------------------------------------------------- check results

export const VerdictSchema = z.enum(['conflict', 'possible', 'aligned', 'related']);

export const FindingSchema = z.looseObject({
  decisionId: z.string().regex(/^DEC-\d+$/),
  decisionTitle: z.string(),
  verdict: VerdictSchema,
  score: z.number().min(0),
  relevance: z.number().min(0).max(1).optional(),
  signal: z
    .looseObject({
      kind: z.string(),
      option: optStr,
      matchQuality: z.string().optional(),
    })
    .nullable(),
  explanation: z.string().min(1),
  snippet: optStr,
  reviewDue: z.boolean().optional(),
});

export const CheckResultSchema = z.looseObject({
  findings: z.array(FindingSchema),
  counts: z.object({ conflict: z.number(), possible: z.number(), aligned: z.number(), related: z.number() }),
});

export type Verdict = z.infer<typeof VerdictSchema>;
export type Finding = z.infer<typeof FindingSchema>;
export type CheckResult = z.infer<typeof CheckResultSchema>;

/** One finding as check-against-decisions returns it to Rovo and MCP clients. */
export const AgentFindingSchema = z.looseObject({
  decisionId: z.string(),
  decisionTitle: z.string(),
  verdict: VerdictSchema,
  confidence: z.number(),
  explanation: z.string(),
  option: optStr,
  matchQuality: optStr,
  aiSecondOpinion: z
    .object({ workQuote: optStr, decisionQuote: optStr, reason: optStr, model: optStr })
    .nullable(),
});

// ---------------------------------------------------------------- Fixed before? / Related work

export const OutcomeStateSchema = z.enum(['reverted', 'rolled_back', 'reopened', 'regressed', 'possible_revert', 'no_revert_detected', 'unknown']);

export const PastFixMatchSchema = z.looseObject({
  key: z.string().regex(/^[A-Z][A-Z0-9_]*-\d+$/),
  summary: z.string(),
  url: optStr,
  likelySameBug: z.boolean(),
  score: z.number().min(0).max(1),
  reasons: z.array(z.string()),
  outcome: OutcomeStateSchema,
  outcomeLabel: optStr,
  evidence: z.array(z.string()),
  pullRequests: z.array(z.looseObject({ title: z.string(), url: optStr })),
  revertPullRequests: z.array(z.looseObject({ title: z.string(), url: optStr, kind: z.string() })),
  deployment: optStr,
});

export const RelatedWorkMatchSchema = z.looseObject({
  kind: z.enum(['issue', 'page']),
  key: optStr,
  pageId: optStr,
  title: optStr,
  url: optStr,
  team: optStr,
  owner: optStr,
  progress: optStr,
  pullRequests: z.number().nullable(),
  goals: z.array(z.string()),
  deployment: optStr,
  score: z.number().min(0).max(1),
  reasons: z.array(z.unknown()),
});

export type PastFixMatch = z.infer<typeof PastFixMatchSchema>;
export type RelatedWorkMatch = z.infer<typeof RelatedWorkMatchSchema>;

// ---------------------------------------------------------------- boundary helpers

/** "rejected.0.option: Too small" for the first few problems. */
export function describeIssues(error: z.ZodError, max = 3): string {
  return error.issues
    .slice(0, max)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}

/**
 * A decision read from KVS. Valid records come back unchanged. A damaged record is repaired
 * where that is safe (missing lists, unknown status) so one bad row never breaks the ledger;
 * one that cannot be repaired is skipped with a warning.
 */
export function readDecision(raw: unknown): Decision | null {
  if (!raw || typeof raw !== 'object') return null;
  const first = DecisionSchema.safeParse(raw);
  if (first.success) return raw as Decision;
  const r = raw as Record<string, unknown>;
  const repaired = {
    ...r,
    title: typeof r.title === 'string' && r.title ? r.title : String(r.id || 'Untitled decision'),
    status: DecisionStatusSchema.safeParse(r.status).success ? r.status : 'active',
    rejected: Array.isArray(r.rejected) ? r.rejected.filter((x) => x && typeof x === 'object' && typeof (x as { option?: unknown }).option === 'string' && (x as { option: string }).option) : [],
    tags: Array.isArray(r.tags) ? r.tags.filter((t) => typeof t === 'string') : [],
  };
  const second = DecisionSchema.safeParse(repaired);
  console.warn(`decision ${String(r.id)} failed validation (${describeIssues(first.error)})${second.success ? '; repaired' : '; skipped'}`);
  return second.success ? (repaired as Decision) : null;
}

/** A decision about to be written to KVS. Throws with a readable message if it is malformed. */
export function assertDecisionRecord(record: unknown): Decision {
  const res = DecisionSchema.safeParse(record);
  if (!res.success) throw new Error(`Refusing to save a malformed decision: ${describeIssues(res.error)}`);
  return record as Decision;
}

/** Decisions extracted from a page: the valid ones, and how many were dropped. */
export function validExtractedDecisions(list: unknown[]): { valid: ExtractedDecision[]; dropped: number } {
  const valid: ExtractedDecision[] = [];
  let dropped = 0;
  for (const item of list || []) {
    const res = ExtractedDecisionSchema.safeParse(item);
    if (res.success) valid.push(item as ExtractedDecision);
    else {
      dropped += 1;
      console.warn(`dropped a decision from a page (${describeIssues(res.error)})`);
    }
  }
  return { valid, dropped };
}
