import * as path from 'path';
import type { AiPromptMessage, AiPromptPayload, AiPromptTarget } from '../centralized-webview-framework/types/messages';
import type { Review } from '../devtools-api/review-model';
import type { GoalPromptTarget } from '../objectives/fix-goal-messages';
import { isFindingGoal } from '../objectives/goal-target';
import { buildPrompt, PromptFunction, PromptInput, PromptSmell, withGuidance } from './prompt-builder';

export interface PromptInstructions {
  repo?: string;
  personal?: string;
}

interface ResolvedInput {
  fsPath: string;
  input: PromptInput;
}

export type ChatTarget = 'auto' | 'clipboard';

export interface AiPromptDeps {
  review: (fsPath: string) => Promise<Review | undefined>;
  resolveGoal: (goalId: number, path: string) => GoalPromptTarget | string;
  relativePath: (fsPath: string) => string;
  instructions: (fsPath: string) => Promise<PromptInstructions>;
  chatTarget: () => ChatTarget;
  openChat: (prompt: string) => Promise<boolean>;
  copy: (prompt: string) => Promise<void>;
  notify: (message: string) => void;
  log: (message: string) => void;
}

type FunctionTarget = Extract<AiPromptTarget, { kind: 'function' }>;

function linesOf(target: FunctionTarget): Pick<PromptFunction, 'startLine' | 'endLine'> {
  const range = target.fn?.range;
  if (range) return { startLine: range.startLine, endLine: range.endLine };
  const refactorRange = target.fnToRefactor?.range;
  return { startLine: refactorRange?.['start-line'], endLine: refactorRange?.['end-line'] };
}

function functionOf(target: FunctionTarget): PromptFunction | undefined {
  const name = target.fn?.name ?? target.fnToRefactor?.name;
  return name ? { name, ...linesOf(target) } : undefined;
}

function smellsOfReview(review: Review | undefined, fn?: PromptFunction): PromptSmell[] {
  if (!review) return [];
  const fileSmells = fn ? [] : review['file-level-code-smells'];
  const fnSmells = review['function-level-code-smells']
    .filter((f) => !fn || (f.function === fn.name && (fn.startLine === undefined || f.range['start-line'] === fn.startLine)))
    .flatMap((f) => f['code-smells']);
  return [...fnSmells, ...fileSmells].map((smell) => ({
    category: smell.category,
    details: smell.details,
    line: smell['highlight-range']['start-line'],
  }));
}

function hasGuidance(smell: PromptSmell): smell is PromptSmell & { guidance: string } {
  return Boolean(smell.guidance);
}

function matchingCategories(smells: PromptSmell[], categories: PromptSmell[]): PromptSmell[] {
  const wanted = new Set(categories.map((smell) => smell.category));
  const matching = smells.filter((smell) => wanted.has(smell.category));
  return matching.length > 0 ? matching : smells;
}

async function smellsFor(
  payload: AiPromptPayload,
  fsPath: string,
  fn: PromptFunction | undefined,
  deps: AiPromptDeps
): Promise<PromptSmell[]> {
  const given = payload.smells ?? [];
  if (given.some((smell) => smell.details)) return given;
  const fromReview = matchingCategories(smellsOfReview(await deps.review(fsPath), fn), given);
  if (fromReview.length === 0) return given;
  return withGuidance(fromReview, given.filter(hasGuidance));
}

async function fileOrFunctionInput(payload: AiPromptPayload, deps: AiPromptDeps): Promise<ResolvedInput> {
  const target = payload.target as Exclude<AiPromptTarget, { kind: 'goal' }>;
  const fn = target.kind === 'function' ? functionOf(target) : undefined;
  const input = {
    filePath: deps.relativePath(target.fileName),
    fn,
    smells: await smellsFor(payload, target.fileName, fn, deps),
  };
  return { fsPath: target.fileName, input };
}

async function goalInput(
  payload: AiPromptPayload,
  target: Extract<AiPromptTarget, { kind: 'goal' }>,
  deps: AiPromptDeps
): Promise<ResolvedInput | string> {
  const resolved = deps.resolveGoal(target.goalId, target.path);
  if (typeof resolved === 'string') return resolved;
  const goal = resolved.target;
  const fsPath = path.join(goal.repoRoot, goal.path);
  const filePath = deps.relativePath(fsPath);
  if (isFindingGoal(goal)) {
    const { finding } = goal;
    const fn = finding.function ? { name: finding.function, startLine: finding.line } : undefined;
    const issues: PromptSmell[] = finding.issues.map((category) => ({ category, line: finding.line }));
    const input: PromptInput = {
      filePath,
      fn,
      smells: withGuidance(issues, payload.smellGuidance),
      goal: { kind: 'finding', why: resolved.why },
    };
    return { fsPath, input };
  }
  const input: PromptInput = {
    filePath,
    smells: withGuidance(smellsOfReview(await deps.review(fsPath)), payload.smellGuidance),
    goal: { kind: 'score', metricId: goal.metricId, operator: goal.operator, target: goal.target, baseline: goal.baseline },
  };
  return { fsPath, input };
}

export async function promptFor(payload: AiPromptPayload, deps: AiPromptDeps): Promise<string | undefined> {
  const resolved =
    payload.target.kind === 'goal' ? await goalInput(payload, payload.target, deps) : await fileOrFunctionInput(payload, deps);
  if (typeof resolved === 'string') {
    deps.log(`[ai-prompt] Cannot build a prompt for goal: ${resolved}`);
    return undefined;
  }
  const { repo, personal } = await deps.instructions(resolved.fsPath);
  return buildPrompt({ ...resolved.input, repoInstructions: repo, personalInstructions: personal });
}

export async function handleAiPromptMessage(message: AiPromptMessage, deps: AiPromptDeps): Promise<void> {
  const prompt = await promptFor(message.payload, deps);
  if (!prompt) {
    deps.notify('CodeScene could not build an AI prompt for this item.');
    return;
  }
  const wantsChat = message.messageType === 'open-ai-chat' && deps.chatTarget() === 'auto';
  if (wantsChat && (await deps.openChat(prompt))) return;
  await deps.copy(prompt);
  deps.notify(
    wantsChat
      ? 'No AI chat is available. The CodeScene prompt was copied to the clipboard instead.'
      : 'CodeScene prompt copied to the clipboard. Paste it into your AI assistant.'
  );
}
