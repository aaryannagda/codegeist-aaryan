import { describe, expect, it } from 'vitest';
import { boundedDistance, closestTerm, fuzzyLimit } from '../src/engine/fuzzy.js';

describe('boundedDistance', () => {
  it.each([
    ['firebase', 'firebase', 0],
    ['firebsae', 'firebase', 1], // swapped pair
    ['firbase', 'firebase', 1], // missing letter
    ['mixpannel', 'mixpanel', 1], // extra letter
    ['mangodb', 'mongodb', 1], // wrong letter
    ['flutr', 'flutter', 2],
  ])('%s -> %s is %i', (a, b, d) => {
    expect(boundedDistance(a, b, 2)).toBe(d);
  });

  it('gives up past the limit', () => {
    expect(boundedDistance('flutr', 'flutter', 1)).toBe(Infinity);
    expect(boundedDistance('kafka', 'kubernetes', 2)).toBe(Infinity);
  });
});

describe('closestTerm', () => {
  const vocab = new Set(['firebase', 'mongodb', 'react', 'redis', 'flutter', 'launchdarkly']);

  it('scales the allowed edits with word length', () => {
    expect(fuzzyLimit(3)).toBe(0);
    expect(fuzzyLimit(5)).toBe(1);
    expect(fuzzyLimit(8)).toBe(1);
    expect(fuzzyLimit(12)).toBe(2);
  });

  it('finds the intended option', () => {
    expect(closestTerm('firebsae', vocab)).toBe('firebase');
    expect(closestTerm('launchdarkley', vocab)).toBe('launchdarkly');
  });

  it('needs the same first letter for short words', () => {
    expect(closestTerm('teact', vocab)).toBeNull();
    expect(closestTerm('redsi', vocab)).toBe('redis');
  });

  it('says nothing when two options are equally close', () => {
    expect(closestTerm('reacs', new Set(['react', 'reach']))).toBeNull();
  });
});
