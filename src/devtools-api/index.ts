import { Review } from './review-model';
import { CodeHealthRulesResult } from './model';
import { getWorkspaceCwd } from '../utils';
import vscode, { ExtensionContext, TextDocument } from 'vscode';
import { automaticAnalysisEnabled } from '../configuration';
import { logOutputChannel } from '../log';
import { Delta } from './delta-model';
import { TelemetryEvent, TelemetryResponse } from './telemetry-model';
import { acquireGitApi, fireFileDeletedFromGit, getRepoRootPath } from '../git-utils';
import Reviewer, { ReviewOpts } from '../review/reviewer';
import { CsIdeServerClient, ReviewQueue, ServerStartEvent, TelemetryErrorParams, WatchInventory } from './ide-server-client';
import { v4 as uuid } from 'uuid';
import { PresentedDelta, PresentedReview, ReviewPipeline, ReviewPipelinePresentation } from '../review/review-pipeline';
import { CsReview } from '../review/cs-review';
import CsDiagnostics from '../diagnostics/cs-diagnostics';
import { relativePosix } from '../utils/fs-paths';

export class DevtoolsAPI {
  private static ideServer: CsIdeServerClient;
  private static pipeline: ReviewPipeline;
  private static queueSubscription?: vscode.Disposable;
  private static licenseGate: { readonly licensed: boolean } = { licensed: false };

  static init(binaryPath: string, context: ExtensionContext, ideServer?: CsIdeServerClient) {
    DevtoolsAPI.pipeline?.dispose();
    DevtoolsAPI.queueSubscription?.dispose();
    DevtoolsAPI.ideServer?.dispose();
    DevtoolsAPI.ideServer = ideServer ?? new CsIdeServerClient(binaryPath);
    DevtoolsAPI.pipeline = new ReviewPipeline(DevtoolsAPI.ideServer, DevtoolsAPI.pipelinePresentation(), uuid);
    DevtoolsAPI.queueCount = 0;
    DevtoolsAPI.queueDone = 0;
    DevtoolsAPI.queued = [];
    DevtoolsAPI.licenseGate = { licensed: false };
    DevtoolsAPI.queueSubscription = DevtoolsAPI.ideServer.onDidQueue((queue) => DevtoolsAPI.applyQueue(queue));
  }

  static useLicenseGate(gate: { readonly licensed: boolean }): void {
    DevtoolsAPI.licenseGate = gate;
  }

  static get licensed(): boolean {
    return DevtoolsAPI.licenseGate.licensed;
  }

  static get reviewPipeline(): ReviewPipeline {
    return DevtoolsAPI.pipeline;
  }

  static watchFiles(repoRoot: string, relativePaths?: string[]): void {
    DevtoolsAPI.ideServer.watchFiles(repoRoot, relativePaths);
  }

  static stopWatchFiles(repoRoot: string, relativePaths?: string[]): void {
    DevtoolsAPI.ideServer.stopWatchFiles(repoRoot, relativePaths);
  }

  static getWatchInventory(repoRoot: string): Promise<WatchInventory> {
    return DevtoolsAPI.ideServer.getWatchInventory(repoRoot);
  }

  static readonly onDidWatchInventory: vscode.Event<WatchInventory> = (listener, thisArgs?, disposables?) =>
    DevtoolsAPI.ideServer.onDidWatchInventory(listener, thisArgs, disposables);

  static readonly onDidServerStart: vscode.Event<ServerStartEvent> = (listener, thisArgs?, disposables?) =>
    DevtoolsAPI.ideServer.onDidServerStart(listener, thisArgs, disposables);

  static readonly onDidQueue: vscode.Event<ReviewQueue> = (listener, thisArgs?, disposables?) =>
    DevtoolsAPI.ideServer.onDidQueue(listener, thisArgs, disposables);

  static invalidateReviewEpoch(): void {
    DevtoolsAPI.pipeline?.invalidate();
  }

  static async codeHealthRulesTemplate() {
    return (await DevtoolsAPI.ideServer.codeHealthRulesTemplate()).template;
  }

  static async checkRules(rootPath: string, filePath: string) {
    const { result, 'parsing-errors': parsingErrors, failed } = await DevtoolsAPI.ideServer.checkRules(rootPath, filePath);
    if (failed && parsingErrors?.length) {
      const errorMessages = parsingErrors.map((error) => error.message).join('\n');
      return {
        rulesMsg: result,
        errorMsg: `Problem in ruleset:\n${errorMessages}\nFailed to parse the code health rule set`,
      } as CodeHealthRulesResult;
    }
    return { rulesMsg: result } as CodeHealthRulesResult;
  }

  private static readonly analysisStateEmitter = new vscode.EventEmitter<AnalysisEvent>();
  public static readonly onDidAnalysisStateChange = DevtoolsAPI.analysisStateEmitter.event;
  private static analysesRunning = 0;
  public static jobs = new Set<string>();
  private static queueCount = 0;
  private static queueDone = 0;
  private static queued: string[] = [];
  private static readonly analysisErrorEmitter = new vscode.EventEmitter<Error>();
  public static readonly onDidAnalysisFail = DevtoolsAPI.analysisErrorEmitter.event;

  private static startAnalysisEvent(fileName: string, delta?: boolean) {
    if (delta) DevtoolsAPI.jobs.add(fileName);
    DevtoolsAPI.analysesRunning++;
    DevtoolsAPI.fireAnalysisState();
  }

  private static endAnalysisEvent(fileName: string, delta?: boolean) {
    if (delta) DevtoolsAPI.jobs.delete(fileName);
    DevtoolsAPI.analysesRunning--;
    DevtoolsAPI.fireAnalysisState();
  }

  private static applyQueue(snapshot: ReviewQueue): void {
    const queue = automaticAnalysisEnabled() ? snapshot : { count: 0, done: 0, files: [] };
    DevtoolsAPI.queueCount = queue.count;
    DevtoolsAPI.queueDone = queue.done;
    DevtoolsAPI.queued = queue.files;
    DevtoolsAPI.fireAnalysisState();
  }

  static clearQueue(): void {
    DevtoolsAPI.applyQueue({ count: 0, done: 0, files: [] });
  }

  private static fireAnalysisState(): void {
    const running = DevtoolsAPI.analysesRunning > 0 || DevtoolsAPI.queueCount > 0;
    DevtoolsAPI.analysisStateEmitter.fire({
      state: running ? 'running' : 'idle',
      jobs: DevtoolsAPI.jobs,
      queued: DevtoolsAPI.queued,
      queueCount: DevtoolsAPI.queueCount,
      queueDone: DevtoolsAPI.queueDone,
    });
  }

  private static readonly reviewEmitter = new vscode.EventEmitter<ReviewEvent>();
  public static readonly onDidReviewComplete = DevtoolsAPI.reviewEmitter.event;

  static reviewWithServer(document: vscode.TextDocument, reviewOpts?: ReviewOpts): Promise<Review | void> {
    if (!DevtoolsAPI.licensed) {
      logOutputChannel.debug(`[review] skipped path=${document.fileName} reason=unlicensed`);
      return Promise.resolve(undefined);
    }
    const repoRoot = DevtoolsAPI.repoRootFor(document);
    return DevtoolsAPI.pipeline.submit(repoRoot, {
      document,
      relPath: relativePosix(repoRoot, document.fileName),
      content: document.getText(),
      updateDiagnosticsPane: reviewOpts?.updateDiagnosticsPane ?? false,
      updateMonitor: !(reviewOpts?.skipMonitorUpdate ?? false),
    });
  }

  static releaseBufferMonitorOwnership(document: vscode.TextDocument): void {
    DevtoolsAPI.pipeline.releaseBufferMonitorOwnership(DevtoolsAPI.repoRootFor(document), document);
  }

  static restoreFromDiskIfBufferOwned(document: vscode.TextDocument): void {
    DevtoolsAPI.pipeline.restoreFromDiskIfBufferOwned(DevtoolsAPI.repoRootFor(document), document);
  }

  private static repoRootFor(document: vscode.TextDocument): string {
    const repo = acquireGitApi()?.getRepository(document.uri);
    if (repo) return getRepoRootPath(repo);
    const cwd = getWorkspaceCwd();
    logOutputChannel.debug(`[cs-ide] repoRoot fallback path=${document.fileName} cwd=${cwd}`);
    return cwd;
  }

  private static pipelinePresentation(): ReviewPipelinePresentation {
    return {
      reviewStarted: (document) => DevtoolsAPI.startAnalysisEvent(document.fileName),
      reviewFinished: (document) => DevtoolsAPI.endAnalysisEvent(document.fileName),
      deltaStarted: (document) => DevtoolsAPI.startAnalysisEvent(document.fileName, true),
      deltaFinished: (document) => DevtoolsAPI.endAnalysisEvent(document.fileName, true),
      presentReview: (review) => {
        if (DevtoolsAPI.licensed) DevtoolsAPI.presentServerReview(review);
      },
      presentDelta: (delta) => {
        if (DevtoolsAPI.licensed) DevtoolsAPI.presentServerDelta(delta);
      },
      remove: (document) => DevtoolsAPI.removeServerReview(document),
      failed: (error) => DevtoolsAPI.analysisErrorEmitter.fire(error),
    };
  }

  private static presentServerReview({ document, result, updateDiagnosticsPane, updateMonitor }: PresentedReview): void {
    const review = new CsReview(document, Promise.resolve(result));
    Reviewer.instance.updateOrAdd(document, review, !updateMonitor);
    if (updateDiagnosticsPane) {
      void review.diagnostics.then((diagnostics) => CsDiagnostics.set(
        document.uri,
        diagnostics.filter((diagnostic) => diagnostic.codeSmell !== null)
      ));
    }
    DevtoolsAPI.reviewEmitter.fire({ document, result });
  }

  private static presentServerDelta({ document, result, updateMonitor }: PresentedDelta): void {
    const normalized = result ?? undefined;
    if (normalized) {
      normalized['file-level-findings'] ??= [];
      normalized['function-level-findings'] ??= [];
    }
    Reviewer.instance.reviewCache.get(document, 'any')?.setDelta(normalized);
    DevtoolsAPI.deltaAnalysisEmitter.fire({ document, result: normalized, updateMonitor });
  }

  private static removeServerReview(document: TextDocument): void {
    CsDiagnostics.set(document.uri, []);
    Reviewer.instance.reviewCache.delete(document.uri.fsPath);
    fireFileDeletedFromGit(document.uri.fsPath);
  }

  static clearAllResults(): void {
    DevtoolsAPI.pipeline?.clear();
    CsDiagnostics.clear();
    Reviewer.instance?.reviewCache.clear();
    DevtoolsAPI.resultsClearedEmitter.fire();
  }

  private static readonly resultsClearedEmitter = new vscode.EventEmitter<void>();
  public static readonly onDidClearResults = DevtoolsAPI.resultsClearedEmitter.event;
  private static readonly deltaAnalysisEmitter = new vscode.EventEmitter<DeltaAnalysisEvent>();
  public static readonly onDidDeltaAnalysisComplete = DevtoolsAPI.deltaAnalysisEmitter.event;

  static authToken() {
    return DevtoolsAPI.ideServer.authToken();
  }

  static postTelemetry(event: TelemetryEvent): Promise<TelemetryResponse> {
    return DevtoolsAPI.ideServer.telemetry(event);
  }

  /** Fire and forget; dropped when cs-ide is not running. */
  static postTelemetryError(params: TelemetryErrorParams): void {
    DevtoolsAPI.ideServer?.telemetryError(params);
  }

  static async getDeviceId() {
    return (await DevtoolsAPI.ideServer.deviceId())['device-id'];
  }

  static dispose() {
    DevtoolsAPI.pipeline?.dispose();
    DevtoolsAPI.queueSubscription?.dispose();
    DevtoolsAPI.ideServer?.dispose();
    try { DevtoolsAPI.analysisStateEmitter.dispose(); } catch {}
    try { DevtoolsAPI.analysisErrorEmitter.dispose(); } catch {}
    try { DevtoolsAPI.reviewEmitter.dispose(); } catch {}
    try { DevtoolsAPI.deltaAnalysisEmitter.dispose(); } catch {}
    try { DevtoolsAPI.resultsClearedEmitter.dispose(); } catch {}
  }
}

export type AnalysisEvent = {
  state: 'running' | 'idle';
  jobs?: Set<string>;
  queued?: string[];
  queueCount?: number;
  queueDone?: number;
};
export type ReviewEvent = { document: vscode.TextDocument; result?: Review };
export type DeltaAnalysisEvent = {
  document: vscode.TextDocument;
  result?: Delta;
  updateMonitor: boolean;
};
