import { cwfSignedIn } from '../auth/cwf-auth';
import type { FeatureFlags } from '../centralized-webview-framework/types/cwf-feature';
import { getConfiguration } from '../configuration';

export const AI_PROMPT_FLAG: FeatureFlags = 'ai-prompt';

export function isAuthenticated(signedIn = cwfSignedIn(), accessToken = getConfiguration<string>('authToken', '')): boolean {
  return signedIn ?? Boolean(accessToken?.trim());
}

export function withAiPrompt<T extends { featureFlags?: FeatureFlags[] }>(props: T, authenticated = isAuthenticated()): T {
  if (!authenticated) return props;
  return { ...props, featureFlags: [...(props.featureFlags ?? []), AI_PROMPT_FLAG] };
}
