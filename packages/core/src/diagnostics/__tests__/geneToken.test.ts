import {
  parseToken,
  tokenKey,
  tokenizeAddress,
  tokenizeQueryString,
} from '../geneToken';

describe('geneToken SDK parity', () => {
  it('emits entity facets like the Python tokenizer', () => {
    const keys = tokenizeAddress({ entity_key: 'uuid:abc' })
      .map(tokenKey)
      .sort();

    expect(keys).toEqual(['entity:abc', 'entity:uuid']);
  });

  it('omits empty tokens for whitespace-only genetic tags', () => {
    expect(tokenizeAddress({ genetic_tag: '   ' })).toEqual([]);
  });

  it('rejects typed tokens with empty values and trims valid values', () => {
    expect(() => parseToken('tag:')).toThrow('gene token value must be non-empty');
    expect(parseToken('tag: crm ').value).toBe('crm');
  });

  it('rejects empty comma-separated query terms', () => {
    expect(() => tokenizeQueryString('tag:x,,path:y')).toThrow(
      'provide non-empty gene tokens',
    );
  });
});
