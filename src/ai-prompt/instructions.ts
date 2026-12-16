export const REPO_INSTRUCTIONS_PATH = ['.codescene', 'ai-prompt.md'] as const;
export const MAX_INSTRUCTIONS_LENGTH = 4000;

export function capInstructions(text: string, source: string, log: (message: string) => void): string {
  if (text.length <= MAX_INSTRUCTIONS_LENGTH) return text;
  log(`[ai-prompt] ${source} is longer than ${MAX_INSTRUCTIONS_LENGTH} characters and was cut off.`);
  return text.slice(0, MAX_INSTRUCTIONS_LENGTH);
}
