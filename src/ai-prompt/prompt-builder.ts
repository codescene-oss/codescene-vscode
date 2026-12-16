export interface PromptSmell {
  category: string;
  details?: string;
  line?: number;
  guidance?: string;
}

export interface PromptFunction {
  name: string;
  startLine?: number;
  endLine?: number;
}

export interface ScoreGoal {
  kind: 'score';
  metricId: string;
  operator: string;
  target: number;
  baseline: number;
}

export interface FindingGoal {
  kind: 'finding';
  why?: string;
}

export interface PromptInput {
  filePath: string;
  fn?: PromptFunction;
  smells: PromptSmell[];
  goal?: ScoreGoal | FindingGoal;
  repoInstructions?: string;
  personalInstructions?: string;
}

const BASE_INSTRUCTIONS = [
  'Keep the behaviour unchanged and refactor in small, safe steps.',
  "Keep the function's public signature unless a change is required to fix the issue.",
  'Prefer extracting well-named, cohesive functions over adding comments.',
  'When done, the CodeScene Code Health of the file should improve. If the CodeScene CodeHealth MCP server is available, use its code_health_review tool to verify.',
  'If the CodeScene CodeHealth MCP server is available, use its explain_code_health tool for more about a code smell.',
];

function lineRange(fn: PromptFunction): string {
  if (fn.startLine === undefined) return '';
  if (fn.endLine === undefined || fn.endLine === fn.startLine) return ` (line ${fn.startLine})`;
  return ` (lines ${fn.startLine}-${fn.endLine})`;
}

function headline(input: PromptInput): string {
  const file = `#file:${input.filePath}`;
  const where = input.fn ? `${file}, function \`${input.fn.name}\`${lineRange(input.fn)}` : file;
  if (input.goal?.kind === 'score') {
    const { metricId, operator, target, baseline } = input.goal;
    return `Help me reach a CodeScene Goal in ${where}: ${metricId} must be ${operator} ${target} (currently ${baseline}).`;
  }
  if (input.goal?.kind === 'finding') return `Help me fix the CodeScene Goal for ${where}.`;
  return `Fix the CodeScene Code Health issues in ${where}.`;
}

function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim() ? `    ${line}` : ''))
    .join('\n');
}

function smellLine(smell: PromptSmell): string {
  const at = smell.line !== undefined ? ` (line ${smell.line})` : '';
  const details = smell.details ? `: ${smell.details}` : '';
  return `- ${smell.category}${at}${details}`;
}

function byCategory(smells: PromptSmell[]): PromptSmell[][] {
  const groups = new Map<string, PromptSmell[]>();
  smells.forEach((smell) => groups.set(smell.category, [...(groups.get(smell.category) ?? []), smell]));
  return [...groups.values()];
}

function categoryLines(smells: PromptSmell[]): string[] {
  const guidance = smells.find((smell) => smell.guidance)?.guidance;
  const lines = smells.map(smellLine);
  return guidance ? [...lines, '  CodeScene guidance:', indent(guidance)] : lines;
}

function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : ['', `${title}:`, ...lines];
}

export function hasText(text: string | undefined): boolean {
  return Boolean(text?.trim());
}

function optionalSection(title: string, text: string | undefined): string[] {
  const trimmed = text?.trim();
  return trimmed ? section(title, [trimmed]) : [];
}

export function dedupeSmells(smells: PromptSmell[]): PromptSmell[] {
  const seen = new Set<string>();
  return smells.filter((smell) => {
    const key = `${smell.category}|${smell.line ?? ''}|${smell.details ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildPrompt(input: PromptInput): string {
  const why = input.goal?.kind === 'finding' && input.goal.why ? ['', `Why it matters: ${input.goal.why}`] : [];
  return [
    headline(input),
    ...why,
    ...section('Code smells', byCategory(dedupeSmells(input.smells)).flatMap(categoryLines)),
    ...section(
      'Instructions',
      BASE_INSTRUCTIONS.map((line) => `- ${line}`)
    ),
    ...optionalSection('Repository instructions', input.repoInstructions),
    ...optionalSection('Personal instructions', input.personalInstructions),
  ].join('\n');
}

function normalizeCategory(category: string): string {
  return category.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function withGuidance(
  smells: PromptSmell[],
  guidance: { category: string; guidance: string }[] | undefined
): PromptSmell[] {
  if (!guidance?.length) return smells;
  const byCategory = new Map(guidance.map((g) => [normalizeCategory(g.category), g.guidance]));
  return smells.map((smell) => ({
    ...smell,
    guidance: smell.guidance ?? byCategory.get(normalizeCategory(smell.category)),
  }));
}
