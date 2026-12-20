import { parseCrmContact360Response } from '../crmSchemas';

describe('crmSchemas', () => {
  it('keeps numeric contact ids and rejects a contact without an id', () => {
    const parsed = parseCrmContact360Response({
      contact: { id: 42, display_name: 'Ada' },
    });
    expect(parsed.contact.id).toBe('42');
    expect(() => parseCrmContact360Response({ contact: {} })).toThrow();
  });
});
