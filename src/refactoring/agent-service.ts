import { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { TextDocument } from 'vscode';
import { FnToRefactor, RefactorResponse, Confidence, Reason } from '../devtools-api/refactor-models';
import { logOutputChannel } from '../log';
import { buildAgentConfigWithToken, AgentSkill, RENDER_CODE_FIX_SKILL, FIX_GOAL_SKILL } from './agent-config';
import { AgentInput, AgentOutput, ConfidenceLevel, AgentChange, ScoreGoalTarget, FixGoalInput, FixGoalOutput, AGENT_INPUT_CONTEXT, FindingGoalTarget } from './agent-types';
import { CsExtensionState } from '../cs-extension-state';
import { resolveAgentToken } from './agent-token';
import { getAgentModel } from '../configuration';
import { getAgentProviderOptions } from './provider-secrets';
import { acquireGitApi, getRepoRootPath } from '../git-utils';
import { findingOutcome, fixGoalCode, mapFindingFixResponse, mapFixGoalResponse } from './fix-goal-response';
import { Review } from '../devtools-api/review-model';
import { AbortError } from '../devtools-api/abort-error';
import { functionFromWholeFile } from './whole-file-change';
import { spawnAgent, stripAnsi, waitForExit } from './agent-process';
import { agentAuthError } from '../auth-error';
import { MissingAuthTokenError } from '../missing-auth-token-error';

function toLf(str: string): string {
  return str.replace(/\r\n/g, '\n');
}

export type ProgressCallback = (message: string) => void;
export type ContentScorer = (content: string) => Promise<number | undefined>;
export type ContentReviewer = (content: string) => Promise<Review | undefined>;

const AGENT_TIMEOUT_MS = 20 * 60 * 1000;

export function agentArgs(skill: AgentSkill, model: string): string[] {
  return ['run', `skill:${skill.name}`, '--model', model];
}

export class AgentRefactoringService {
  static readOutput<T>(outputPath: string, stderr: string): T {
    if (!fs.existsSync(outputPath)) {
      throw AgentRefactoringService.missingOutputError(stderr);
    }
    const outputContent = fs.readFileSync(outputPath, 'utf-8');
    return JSON.parse(outputContent);
  }

  private static async runSkill<TOutput>(
    skill: AgentSkill,
    workDir: string,
    input: object,
    signal?: AbortSignal,
    onProgress?: ProgressCallback,
    skipCleanup?: boolean
  ): Promise<TOutput> {
    const ioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-agent-io-'));

    try {
      const inputPath = path.join(ioDir, skill.inputFile);
      fs.writeFileSync(inputPath, JSON.stringify(input, null, 2));

      const token = await AgentRefactoringService.requireToken();
      if (signal?.aborted) {
        throw new AbortError('Agent invocation aborted');
      }
      const stderr = await AgentRefactoringService.invokeAgent(skill, workDir, ioDir, token, signal, onProgress);

      const outputPath = path.join(ioDir, skill.outputFile);
      return AgentRefactoringService.readOutput<TOutput>(outputPath, stderr);
    } finally {
      if (!skipCleanup) {
        AgentRefactoringService.cleanup(ioDir);
      }
    }
  }

  private static requireSaved(document: TextDocument): void {
    if (document.isDirty) {
      throw new Error(`Save ${path.basename(document.fileName)} before refactoring: the agent reads the file from disk.`);
    }
  }

  static async runRefactoring(
    document: TextDocument,
    fnToRefactor: FnToRefactor,
    signal?: AbortSignal,
    skipCleanup?: boolean,
    onProgress?: ProgressCallback
  ): Promise<RefactorResponse> {
    AgentRefactoringService.requireSaved(document);
    const taskId = `refactor-${uuidv4()}`;
    const gitApi = acquireGitApi();
    const repo = gitApi?.getRepository(document.uri);
    const workDir = repo ? getRepoRootPath(repo) : path.dirname(document.fileName);

    const input = AgentRefactoringService.buildInput(document, fnToRefactor, taskId);
    logOutputChannel.info(`Agent refactoring started for task ${taskId}`);

    const output = await AgentRefactoringService.runSkill<AgentOutput>(
      RENDER_CODE_FIX_SKILL,
      workDir,
      input,
      signal,
      onProgress,
      skipCleanup
    );

    logOutputChannel.info(`Agent refactoring completed for task ${taskId}: ${output.fix_result}`);
    return AgentRefactoringService.mapOutputToResponse(output, document, fnToRefactor);
  }

  private static missingOutputError(stderr: string): Error {
    const plain = stripAnsi(stderr);
    const detail = plain.trim().split('\n').slice(-5).join('\n');
    logOutputChannel.error(`Agent exited successfully without producing output. stderr: ${detail}`);
    const authError = agentAuthError(plain);
    if (authError) return authError;
    return new Error(detail ? `Agent did not produce output file: ${detail}` : 'Agent did not produce output file');
  }

  static buildInput(document: TextDocument, fnToRefactor: FnToRefactor, taskId: string): AgentInput {
    const target = fnToRefactor['refactoring-targets'][0];
    if (!target) {
      throw new Error('No refactoring target found');
    }

    return {
      '@context': AGENT_INPUT_CONTEXT,
      task_id: taskId,
      file: document.fileName,
      line: target.line,
      smell: target.category,
    };
  }

  static buildFixGoalInput(goal: ScoreGoalTarget, taskId: string): FixGoalInput {
    return {
      '@context': AGENT_INPUT_CONTEXT,
      task_id: taskId,
      file: goal.path,
      goal: { id: goal.goalId, 'metric-id': goal.metricId, operator: goal.operator, target: goal.target },
      baseline: goal.baseline,
    };
  }

  private static async requireToken(): Promise<string> {
    const token = await resolveAgentToken();
    if (!token) {
      throw new MissingAuthTokenError(
        'Refactoring requires you to be signed in to CodeScene. Sign in, or set a personal access token in the "Auth token" setting.'
      );
    }
    return token;
  }

  private static spawnAgentProcess(
    skill: AgentSkill,
    workDir: string,
    ioDir: string,
    token: string,
    providerOptions: Record<string, string>
  ): ChildProcess {
    const server = CsExtensionState.stateProperties.auth.status?.server;
    const config = buildAgentConfigWithToken(token, skill.plugin, ioDir, server, providerOptions);
    const args = agentArgs(skill, getAgentModel(providerOptions));

    logOutputChannel.debug(`Spawning agent: cs-agent ${args.join(' ')}`);

    return spawnAgent(args, JSON.stringify(config), { cwd: workDir });
  }

  private static setupStderrHandler(proc: ChildProcess): { getStderr: () => string } {
    let stderr = '';
    proc.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString();
      const lines = data.toString().split('\n').filter((line) => line.trim());
      for (const line of lines) {
        logOutputChannel.debug(`[cs-agent:err] ${stripAnsi(line)}`);
      }
    });
    return { getStderr: () => stderr };
  }

  private static setupStdoutHandler(proc: ChildProcess, onProgress?: ProgressCallback): void {
    proc.stdout?.on('data', (data: Buffer) => {
      const output = data.toString();
      logOutputChannel.debug(`Agent stdout: ${output}`);
      if (!onProgress) return;
      const lines = output.split('\n').filter((line) => line.trim());
      const lastLine = lines[lines.length - 1];
      if (lastLine) onProgress(lastLine);
    });
  }

  private static async invokeAgent(
    skill: AgentSkill,
    workDir: string,
    ioDir: string,
    token: string,
    signal?: AbortSignal,
    onProgress?: ProgressCallback
  ): Promise<string> {
    const proc = AgentRefactoringService.spawnAgentProcess(skill, workDir, ioDir, token, await getAgentProviderOptions());
    const { getStderr } = AgentRefactoringService.setupStderrHandler(proc);
    AgentRefactoringService.setupStdoutHandler(proc, onProgress);

    const code = await waitForExit(proc, { signal, timeoutMs: AGENT_TIMEOUT_MS });
    const stderr = getStderr();
    if (code !== 0) {
      logOutputChannel.error(`Agent exited with code ${code}: ${stderr}`);
      throw agentAuthError(stripAnsi(stderr)) ?? new Error(`Agent exited with code ${code}: ${stderr}`);
    }
    return stderr;
  }

  static mapOutputToResponse(
    output: AgentOutput,
    document: TextDocument,
    fnToRefactor: FnToRefactor
  ): RefactorResponse {
    const code = AgentRefactoringService.applyChanges(document, fnToRefactor, output.changes);

    const effectiveOutput =
      code === fnToRefactor.body
        ? { ...output, fix_result: 'unable_to_fix' as const, confidence: 'low' as const, summary: 'No changes proposed' }
        : output;

    const confidence = AgentRefactoringService.mapConfidence(effectiveOutput);
    const reasons = AgentRefactoringService.mapReasons(effectiveOutput);

    return {
      code,
      confidence,
      declarations: undefined,
      metadata: { 'cached?': false },
      reasons,
      'refactoring-properties': {
        'added-code-smells': [],
        'removed-code-smells': fnToRefactor['refactoring-targets'].map((t) => t.category),
      },
      'trace-id': output.task_id,
    };
  }

  private static applyWholeFileChange(code: string, change: AgentChange, document: TextDocument, fnToRefactor: FnToRefactor): string {
    const fn = functionFromWholeFile(document, fnToRefactor, change.whole_file_content ?? '');
    if (fn === undefined) {
      logOutputChannel.warn(`Agent rewrote ${path.basename(document.fileName)} outside ${fnToRefactor.name}; ignoring the change.`);
      return code;
    }
    return fn;
  }

  private static applyChange(code: string, change: AgentChange, document: TextDocument, fnToRefactor: FnToRefactor): string {
    if (change.change_type === 'whole_file' && change.whole_file_content) {
      return AgentRefactoringService.applyWholeFileChange(code, change, document, fnToRefactor);
    }
    if (!change.replacements) return code;
    return change.replacements.reduce((c, r) => {
      const exact = { search: toLf(r.search), replace: toLf(r.replace) };
      const trimmed = { search: exact.search.replace(/\n+$/, ''), replace: exact.replace.replace(/\n+$/, '') };
      const match = [exact, trimmed].find((candidate) => candidate.search && c.includes(candidate.search));
      if (!match) {
        logOutputChannel.warn(
          `Agent replacement did not match the function body.\nsearch: ${JSON.stringify(r.search)}\nbody: ${JSON.stringify(code)}`
        );
        return c;
      }
      return c.replace(match.search, () => match.replace);
    }, code);
  }

  private static applyChanges(
    document: TextDocument,
    fnToRefactor: FnToRefactor,
    changes: AgentChange[]
  ): string {
    const relevantChanges = changes.filter(
      (change) => path.basename(change.file) === path.basename(document.fileName)
    );
    const usesCrlf = fnToRefactor.body.includes('\r\n');
    const patched = relevantChanges.reduce(
      (code, change) => AgentRefactoringService.applyChange(code, change, document, fnToRefactor),
      toLf(fnToRefactor.body)
    );
    return usesCrlf ? patched.replace(/\n/g, '\r\n') : patched;
  }

  private static mapConfidence(output: AgentOutput): Confidence {
    const levelMap: Record<ConfidenceLevel, number> = {
      high: 3,
      medium: 2,
      low: 1,
    };

    let title: string;
    let description: string;

    switch (output.fix_result) {
      case 'fix_proposed':
        title = output.summary;
        description = 'Review the suggested changes and apply if appropriate.';
        break;
      case 'unable_to_fix':
        title = 'Unable to refactor';
        description = 'The agent could not find a suitable refactoring for this code.';
        break;
      case 'needs_human_review':
        title = 'Needs review';
        description = 'The suggested changes require careful human review before applying.';
        break;
    }

    return {
      level: levelMap[output.confidence] ?? 2,
      title,
      'review-header': output.fix_result === 'fix_proposed' ? undefined : 'Review required',
      'recommended-action': {
        description,
        details: output.reasoning,
      },
    };
  }

  private static mapReasons(output: AgentOutput): Reason[] {
    if (output.fix_result === 'fix_proposed') {
      return [];
    }

    return [
      {
        summary: output.summary,
        details: undefined,
      },
    ];
  }

  static async resolveFixGoal(
    output: FixGoalOutput,
    fnToRefactor: FnToRefactor,
    goal: ScoreGoalTarget,
    score: ContentScorer
  ): Promise<RefactorResponse> {
    const code = fixGoalCode(output, fnToRefactor.body);
    let reached: number | undefined;

    if (code === fnToRefactor.body) {
      reached = undefined;
    } else {
      reached = await score(code);
      if (reached === undefined) {
        throw new Error('Could not score the proposed change with CodeScene');
      }
    }

    const response = mapFixGoalResponse(output, goal, code, reached);

    if (response['goal-outcome'] === 'unable' && output.explanation) {
      logOutputChannel.info(output.explanation);
    }

    return response;
  }

  static async runFixGoal(
    document: TextDocument,
    fnToRefactor: FnToRefactor,
    goal: ScoreGoalTarget,
    score: ContentScorer,
    signal?: AbortSignal,
    onProgress?: ProgressCallback
  ): Promise<RefactorResponse> {
    AgentRefactoringService.requireSaved(document);
    const current = await AgentRefactoringService.withCurrentBaseline(goal, fnToRefactor.body, score);

    const taskId = `fix-goal-${uuidv4()}`;
    const input = AgentRefactoringService.buildFixGoalInput(current, taskId);

    logOutputChannel.info(`Agent fix-goal started for task ${taskId}`);

    const output = await AgentRefactoringService.runSkill<FixGoalOutput>(
      FIX_GOAL_SKILL,
      goal.repoRoot,
      input,
      signal,
      onProgress
    );

    logOutputChannel.info(`Agent fix-goal completed for task ${taskId}: ${output.fix_result}`);

    return AgentRefactoringService.resolveFixGoal(output, fnToRefactor, current, score);
  }

  private static async withCurrentBaseline(goal: ScoreGoalTarget, body: string, score: ContentScorer): Promise<ScoreGoalTarget> {
    const baseline = await score(body);
    if (baseline === undefined) {
      throw new Error('Could not score the current file with CodeScene');
    }
    return { ...goal, baseline };
  }

  static async resolveFindingFix(
    response: RefactorResponse,
    fnToRefactor: FnToRefactor,
    goal: FindingGoalTarget,
    review: ContentReviewer
  ): Promise<RefactorResponse> {
    if (response.code === fnToRefactor.body) return mapFindingFixResponse(response, goal, 'unable');

    const reviewed = await review(response.code);
    if (!reviewed) {
      throw new Error('Could not review the proposed change with CodeScene');
    }
    return mapFindingFixResponse(response, goal, findingOutcome(reviewed, goal.finding));
  }

  static async runFindingFix(
    document: TextDocument,
    fnToRefactor: FnToRefactor,
    goal: FindingGoalTarget,
    review: ContentReviewer,
    signal?: AbortSignal,
    onProgress?: ProgressCallback
  ): Promise<RefactorResponse> {
    const response = await AgentRefactoringService.runRefactoring(document, fnToRefactor, signal, undefined, onProgress);
    return AgentRefactoringService.resolveFindingFix(response, fnToRefactor, goal, review);
  }

  private static cleanup(ioDir: string): void {
    try {
      if (fs.existsSync(ioDir)) {
        fs.rmSync(ioDir, { recursive: true });
      }
    } catch (err) {
      logOutputChannel.warn(`Failed to cleanup directory ${ioDir}: ${err}`);
    }
  }
}
