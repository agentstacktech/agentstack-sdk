import {
  submitHostedForm,
  type SubmitHostedFormInput,
  type SubmitHostedFormResult,
} from '@agentstack/sdk';

import { useSDKConfig, useSDKInstance } from '../context/SDKContext';
import { useSDKMutation, type SDKMutationOptions } from './useSDKMutation';

function hostedSiteOrigin(apiBase: string | undefined): string {
  const raw = (apiBase ?? '').trim().replace(/\/$/, '');
  if (!raw) return '';
  return raw.endsWith('/api') ? raw.slice(0, -4) : raw;
}

/** Public hosted-site form intake (`POST /api/public/projects/{id}/form-intake`). */
export function useSubmitForm(
  projectId: number,
  options?: SDKMutationOptions<SubmitHostedFormResult, SubmitHostedFormInput>,
) {
  const sdk = useSDKInstance();
  const { apiBase, baseUrl } = useSDKConfig();
  const origin = hostedSiteOrigin(apiBase ?? baseUrl);
  return useSDKMutation<SubmitHostedFormResult, SubmitHostedFormInput>(
    sdk,
    `hosted.form-intake.${projectId}`,
    (input) =>
      submitHostedForm(projectId, input, {
        baseUrl: origin,
      }),
    options,
  );
}