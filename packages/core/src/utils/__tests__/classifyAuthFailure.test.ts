import { isTransientSessionMissReason } from '../classifyAuthFailure';

describe('isTransientSessionMissReason', () => {
  it('keeps startup transport races retryable but confirms a missing row as terminal', () => {
    expect(isTransientSessionMissReason('dna_timeout')).toBe(true);
    expect(isTransientSessionMissReason('session_resolve_busy')).toBe(true);
    expect(isTransientSessionMissReason('session_row_missing')).toBe(false);
  });
});
