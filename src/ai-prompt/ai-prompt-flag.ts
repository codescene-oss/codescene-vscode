import { cwfSignedIn } from '../auth/cwf-auth';
import type { FeatureFlags } from '../centralized-webview-framework/types/cwf-feature';
import { getConfiguration, onDidChangeConfiguration } from '../configuration';

export const AI_PROMPT_FLAG: FeatureFlags = 'ai-prompt';
export const AI_PROMPT_SETTING = 'aiPrompt.enabled';

export function isAuthenticated(signedIn = cwfSignedIn(), accessToken = getConfiguration<string>('authToken', '')): boolean {
  return signedIn ?? Boolean(accessToken?.trim());
}

export function aiPromptSettingEnabled(): boolean {
  return getConfiguration<boolean>(AI_PROMPT_SETTING, true) !== false;
}

export function onDidChangeAiPromptSetting(listener: () => void) {
  return onDidChangeConfiguration(AI_PROMPT_SETTING, listener);
}

export function withAiPrompt<T extends { featureFlags?: FeatureFlags[] }>(
  props: T,
  enabled = aiPromptSettingEnabled() && isAuthenticated()
): T {
  if (!enabled) return props;
  return { ...props, featureFlags: [...(props.featureFlags ?? []), AI_PROMPT_FLAG] };
}
