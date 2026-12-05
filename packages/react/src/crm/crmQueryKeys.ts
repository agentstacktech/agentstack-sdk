import { coerceProjectIdKeyPart, stableKeyPart } from '../lib/queryKeyUtils';

export type CrmContactsKeyParams = {
  page?: number;
  per_page?: number;
  q?: string;
  lifecycle?: string;
};

export const crmKeys = {
  contacts: (projectId: number, params?: CrmContactsKeyParams) =>
    [
      'crm',
      'contacts',
      coerceProjectIdKeyPart(projectId, 'crm.contacts.projectId'),
      stableKeyPart(params ?? {}),
    ] as const,
};