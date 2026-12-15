import { isDeepStrictEqual } from 'util';
import vscode from 'vscode';
import type { ObjectivesSnapshot } from '../centralized-webview-framework/types/objectives';
import type { ServerMetadata } from '../devtools-api/ide-server-client';
import { logOutputChannel } from '../log';
import { normalizeFsPath } from '../utils/fs-paths';
import { ObjectivesRpc } from './objectives-rpc';
import type { ObjectivesTransport } from './objectives-transport';

export const OBJECTIVES_CAPABILITY = 'objectives-v1';
export const GOAL_WORK_SESSIONS_CAPABILITY = 'goal-work-sessions-v1';

export interface ObjectivesContext {
  active: boolean;
  signedIn: boolean;
  settled: boolean;
  repoPath: string | undefined;
}

function containsGoal(snapshot: ObjectivesSnapshot, goalId: number): boolean {
  return snapshot.objectives.some((obj) => obj.kind === 'goal' && obj.id === goalId);
}

export class ObjectivesService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly loadingEmitter = new vscode.EventEmitter<void>();
  private readonly pending = new Map<string, number>();
  private reportedLoading = false;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly snapshots = new Map<string, ObjectivesSnapshot>();
  private capable = false;
  private _workSessionsCapable = false;
  private epoch = 0;
  private hasSettled = false;
  private context: ObjectivesContext = { active: false, signedIn: false, settled: false, repoPath: undefined };
  readonly onDidChange = this.emitter.event;
  readonly onDidChangeLoading = this.loadingEmitter.event;

  private readonly rpc: ObjectivesRpc;

  constructor(private readonly transport: ObjectivesTransport) {
    this.rpc = new ObjectivesRpc(transport);
  }

  get current(): ObjectivesSnapshot | undefined {
    const repoPath = this.servableRepo(this.hasSettled);
    return repoPath ? this.snapshots.get(normalizeFsPath(repoPath)) : undefined;
  }

  get loading(): boolean {
    const repoPath = this.servableRepo(this.hasSettled);
    return repoPath !== undefined && this.pending.has(normalizeFsPath(repoPath));
  }

  get workSessionsCapable(): boolean {
    return this._workSessionsCapable;
  }

  findSnapshotWithGoal(goalId: number): ObjectivesSnapshot | undefined {
    // Prefer the current snapshot when it contains the goal
    const current = this.current;
    if (current && containsGoal(current, goalId)) {
      return current;
    }
    // Fall back to other cached snapshots
    for (const snapshot of this.snapshots.values()) {
      if (containsGoal(snapshot, goalId)) {
        return snapshot;
      }
    }
    return undefined;
  }

  async start(): Promise<void> {
    this.disposables.push(
      this.transport.onDidServerStart((event) => this.handleServerStart(event.metadata)),
      this.transport.onDidObjectivesChange((snapshot) => this.store(snapshot))
    );
    this.handleServerStart(await this.transport.start());
  }

  setContext(context: ObjectivesContext): void {
    const before = this.current;
    const reload = this.needsLoad(context);
    const signedOut = this.context.signedIn && !context.signedIn;
    this.context = context;
    if (signedOut) this.dropSession();
    this.hasSettled ||= context.settled;
    if (reload) void this.load();
    this.fireIfChanged(before);
    this.fireIfLoadingChanged();
  }

  dispose(): void {
    this.disposables.forEach((disposable) => disposable.dispose());
    this.emitter.dispose();
    this.loadingEmitter.dispose();
  }

  private dropSession(): void {
    this.epoch++;
    this.hasSettled = false;
    this.snapshots.clear();
  }

  private servableRepo(settled: boolean): string | undefined {
    const { active, repoPath } = this.context;
    return active && this.capable && settled ? repoPath : undefined;
  }

  private needsLoad(next: ObjectivesContext): boolean {
    if (!next.settled || !next.repoPath) return false;
    const { settled, repoPath } = this.context;
    return !settled || repoPath === undefined || normalizeFsPath(repoPath) !== normalizeFsPath(next.repoPath);
  }

  private handleServerStart(metadata: ServerMetadata): void {
    const before = this.current;
    this.capable = metadata.capabilities?.includes(OBJECTIVES_CAPABILITY) === true;
    this._workSessionsCapable = metadata.capabilities?.includes(GOAL_WORK_SESSIONS_CAPABILITY) === true;
    this.epoch++;
    this.hasSettled = this.context.settled;
    this.snapshots.clear();
    void this.load();
    this.fireIfChanged(before);
    this.fireIfLoadingChanged();
  }

  private store(snapshot: ObjectivesSnapshot): void {
    if (!this.context.signedIn) return;
    const before = this.current;
    this.snapshots.set(normalizeFsPath(snapshot['repo-root']), snapshot);
    this.fireIfChanged(before);
  }

  private fireIfChanged(before: ObjectivesSnapshot | undefined): void {
    if (!isDeepStrictEqual(before, this.current)) this.emitter.fire();
  }

  private async load(): Promise<void> {
    const repoPath = this.servableRepo(this.context.settled);
    if (!repoPath) return;
    const epoch = this.epoch;
    const key = normalizeFsPath(repoPath);
    this.trackPending(key, 1);
    try {
      const snapshot = await this.rpc.snapshot(repoPath);
      logOutputChannel.info(`[objectives] requested snapshot repo=${snapshot['repo-root']} state=${snapshot.state} count=${snapshot.objectives.length}`);
      if (epoch === this.epoch) this.store(snapshot);
    } catch (error) {
      logOutputChannel.warn(`[objectives] request failed: ${String(error)}`);
    } finally {
      this.trackPending(key, -1);
    }
  }

  private trackPending(key: string, delta: number): void {
    const count = (this.pending.get(key) ?? 0) + delta;
    if (count > 0) this.pending.set(key, count);
    else this.pending.delete(key);
    this.fireIfLoadingChanged();
  }

  private fireIfLoadingChanged(): void {
    if (this.reportedLoading === this.loading) return;
    this.reportedLoading = this.loading;
    this.loadingEmitter.fire();
  }
}
