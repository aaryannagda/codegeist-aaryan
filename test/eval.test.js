// The golden evaluation as a gate: the matcher may not accuse more freely than this.
import { describe, expect, it } from 'vitest';
import { GOLDEN, MODES, evaluate } from './eval-harness.js';

describe('golden evaluation', () => {
  it('has at least 100 labelled cases', () => {
    expect(GOLDEN.cases.length).toBeGreaterThanOrEqual(100);
    expect(new Set(GOLDEN.cases.map((c) => c.id)).size).toBe(GOLDEN.cases.length);
  });

  it.each(MODES)('%s mode keeps conflict precision at 95%% or better', (mode) => {
    const r = evaluate(mode);
    expect(r.conflict.precision).toBeGreaterThanOrEqual(0.95);
  });

  it('balanced mode finds the conflicts and asks about the rest', () => {
    const r = evaluate('balanced');
    expect(r.conflict.recall).toBeGreaterThanOrEqual(0.9);
    expect(r.flag.precision).toBeGreaterThanOrEqual(0.95);
    expect(r.flag.recall).toBeGreaterThanOrEqual(0.9);
    expect(r.aligned.accuracy).toBeGreaterThanOrEqual(0.9);
    expect(r.casesPassed / r.cases).toBeGreaterThanOrEqual(0.95);
  });

  it('strict mode never flags more than balanced', () => {
    const strict = evaluate('strict');
    const balanced = evaluate('balanced');
    expect(strict.flag.tp + strict.flag.fp).toBeLessThanOrEqual(balanced.flag.tp + balanced.flag.fp);
  });
});
