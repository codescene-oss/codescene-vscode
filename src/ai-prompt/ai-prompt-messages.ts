import * as path from 'path';
import type { AiPromptMessage, AiPromptPayload, AiPromptTarget } from '../centralized-webview-framework/types/messages';
import type { Review } from '../devtools-api/review-model';
import type { GoalPromptTarget } from '../objectives/goal-prompt-target';
import { isFindingGoal } from '../objectives/goal-target';
import { buildPrompt, dedupeSmells, hasText, PromptFunction, PromptInput, PromptSmell, withGuidance } from './prompt-builder';

export interface PromptInstructions {
  repo?: string;
  personal?: string;
}

interface ResolvedInput {
  fsPath: string;
  input: PromptInput;
}

export interface PromptTelemetry {
  target: AiPromptTarget['kind'];
  'smell-count': number;
  'has-repo-instructions': boolean;
  'has-personal-instructions': boolean;
}

export interface BuiltPrompt {
  text: string;
  telemetry: PromptTelemetry;
}

export type ChatTarget = 'auto' | 'copilot' | 'claude-code' | 'kiro' | 'devin' | 'clipboard';
export type OpenChatTarget = Exclude<ChatTarget, 'clipboard'>;

export interface AiPromptDeps {
  review: (fsPath: string) => Promise<Review | undefined>;
  resolveGoal: (goalId: number, path: string) => GoalPromptTarget | string;
  relativePath: (fsPath: string) => string;
  instructions: (fsPath: string) => Promise<PromptInstructions>;
  chatTarget: () => ChatTarget;
  openChat: (prompt: string, target: OpenChatTarget) => Promise<boolean>;
  copy: (prompt: string) => Promise<void>;
  notify: (message: string) => void;
  log: (message: string) => void;
  logUsage: (eventName: string, data: Record<string, unknown>) => void;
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

export async function buildAiPrompt(payload: AiPromptPayload, deps: AiPromptDeps): Promise<BuiltPrompt | string> {
  const resolved =
    payload.target.kind === 'goal' ? await goalInput(payload, payload.target, deps) : await fileOrFunctionInput(payload, deps);
  if (typeof resolved === 'string') {
    deps.log(`[ai-prompt] Cannot build a prompt for goal: ${resolved}`);
    return resolved;
  }
  const { repo, personal } = await deps.instructions(resolved.fsPath);
  const input = { ...resolved.input, repoInstructions: repo, personalInstructions: personal };
  return {
    text: buildPrompt(input),
    telemetry: {
      target: payload.target.kind,
      'smell-count': dedupeSmells(input.smells).length,
      'has-repo-instructions': hasText(repo),
      'has-personal-instructions': hasText(personal),
    },
  };
}

export async function promptFor(payload: AiPromptPayload, deps: AiPromptDeps): Promise<string | undefined> {
  const built = await buildAiPrompt(payload, deps);
  return typeof built === 'string' ? undefined : built.text;
}

type CopyReason = 'requested' | 'no-chat' | 'setting';

function copyReason(message: AiPromptMessage, useChat: boolean): CopyReason {
  if (message.messageType === 'copy-ai-prompt') return 'requested';
  return useChat ? 'no-chat' : 'setting';
}

export async function handleAiPromptMessage(message: AiPromptMessage, deps: AiPromptDeps): Promise<void> {
  const built = await buildAiPrompt(message.payload, deps);
  if (typeof built === 'string') {
    deps.logUsage('ai-prompt-failed', { target: message.payload.target.kind, reason: built });
    deps.notify('CodeScene could not build an AI prompt for this item.');
    return;
  }
  const target = deps.chatTarget();
  const useChat = message.messageType === 'open-ai-chat' && target !== 'clipboard';
  if (useChat && (await deps.openChat(built.text, target))) {
    deps.logUsage('ai-prompt-sent-to-chat', { ...built.telemetry });
    return;
  }
  await deps.copy(built.text);
  deps.logUsage('ai-prompt-copied', { ...built.telemetry, reason: copyReason(message, useChat) });
  deps.notify(
    useChat
      ? 'No AI chat is available. The CodeScene prompt was copied to the clipboard instead.'
      : 'CodeScene prompt copied to the clipboard. Paste it into your AI assistant.'
  );
}
