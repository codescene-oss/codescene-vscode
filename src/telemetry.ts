// This module provides a global interface to the CodeScene telemetry singleton.
import * as vscode from 'vscode';
import { v4 as uuid } from 'uuid';
import { getConfiguration } from './configuration';
import { CsExtensionState, type CsStateProperties } from './cs-extension-state';
import { getExtensionSettingsFilter } from './extension-id';
import { DevtoolsAPI } from './devtools-api';
import type { TelemetryErrorParams } from './devtools-api/ide-server-client';
import { TelemetryEvent } from './devtools-api/telemetry-model';
import { TelemetryContextParams } from './devtools-api/telemetry-context';
import { logOutputChannel } from './log';
import { serializeError } from './utils';
import { kebabKeys } from './utils/kebab-keys';
import { RoutingGate } from './telemetry-routing-gate';

function telemetryUserId({ auth, legacySession }: CsStateProperties): string | undefined {
  return auth.status?.user?.id ?? legacySession?.userId;
}

function repositoryPathsOf(value: unknown): string[] {
  const paths = value instanceof vscode.TelemetryTrustedValue ? value.value : value;
  if (paths === undefined) return vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath) ?? [];
  if (typeof paths === 'string') return [paths];
  return Array.isArray(paths) ? paths : [];
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** The error as cs-ide takes it: cs-ide filters, redacts, deduplicates and rate-limits it, so nothing is dropped here. */
function telemetryErrorParams(error: Error, data?: Record<string, any>): TelemetryErrorParams {
  const repositoryPaths = repositoryPathsOf(undefined);
  const optional: Omit<TelemetryErrorParams, 'name'> = {
    message: nonEmpty(error?.message),
    stack: nonEmpty(error?.stack),
    context: nonEmpty(data?.context),
    'repository-paths': repositoryPaths.length > 0 ? repositoryPaths : undefined,
  };
  const present = Object.entries(optional).filter(([, value]) => value !== undefined);
  return { name: nonEmpty(error?.name) ?? 'Error', ...Object.fromEntries(present) };
}

const SESSION_STARTED = 'session-started';
const EDITOR_TYPE = 'vscode';

export function catalogEventName(extensionId: string, eventName: string): string {
  const prefix = `${extensionId}/`;
  return eventName.startsWith(prefix) ? eventName.slice(prefix.length) : eventName;
}

interface QueuedEvent {
  name: string;
  data: any;
  eventTime: string;
}

export default class Telemetry {
  private static _instance?: Telemetry;
  private static sessionId?: string;
  private static sessionStartSent = false;
  private static gate?: RoutingGate<QueuedEvent>;
  private static inFlight = new Set<Promise<any>>();
  private static extension?: vscode.Extension<any>;
  private static sendingError = false;
  private static readonly contextEmitter = new vscode.EventEmitter<void>();
  static readonly onDidChangeContext = Telemetry.contextEmitter.event;

  private telemetryLogger: vscode.TelemetryLogger;
  private enableStatesSubscription: vscode.Disposable;

  constructor(private extension: vscode.Extension<any>) {
    const sender: vscode.TelemetrySender = {
      sendEventData: (eventName, eventData) => {
        // The telemetry-sender apparently adds the extension id to the event name - strip it so cs-ide gets the catalog name
        const evtName = catalogEventName(extension.id, eventName);
        const eventTime = new Date().toISOString();
        if (evtName === SESSION_STARTED) {
          Telemetry.sessionStartSent = true;
        }

        if (Telemetry.gate) {
          Telemetry.gate.submit({ name: evtName, data: eventData, eventTime });
        } else {
          void this.postTelemetry(evtName, eventData, eventTime);
        }
      },
      sendErrorData: (error, data) => Telemetry.sendError(error, data),
    };

    // No built-in common.* properties: they are not in the CodeScene event catalog and include the VS Code machine id.
    // Unhandled errors are not ignored: VS Code forwards the extension's own uncaught errors to sendErrorData.
    this.telemetryLogger = vscode.env.createTelemetryLogger(sender, {
      ignoreUnhandledErrors: false,
      ignoreBuiltInCommonProperties: true,
    });
    this.enableStatesSubscription = this.telemetryLogger.onDidChangeEnableStates(() => {
      if (this.telemetryLogger.isUsageEnabled) {
        Telemetry.startSession();
      }
      Telemetry.contextEmitter.fire();
    });
  }

  static async init(context: vscode.ExtensionContext): Promise<void> {
    try {
      this.sessionId = uuid();
      this.extension = context.extension;
      this.sessionStartSent = false;
      this.gate?.close();
      this.gate = Telemetry.createGate();
      this.gate.hold();

      // this `void` used to be an `await`, but it turned out to needlessly block execution.
      // `checkFirstRun` doesn't immediately change the settings value anyway - it just opens a settings form.
      void this.checkFirstRun();

      const enableTelemetry = getConfiguration('enableTelemetry');
      if (enableTelemetry) {
        logOutputChannel.info('Initializing telemetry logger');
        this._instance = new Telemetry(context.extension);
        // send telemetry on activation (gives us basic usage stats)
        Telemetry.startSession();
      } else {
        logOutputChannel.debug('Telemetry is disabled by user preference');
      }

      // Listen for changes in telemetry setting
      const disposable = vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('codescene.enableTelemetry')) {
          Telemetry.refreshConfig(context.extension);
        }
      });

      context.subscriptions.push(disposable);
      context.subscriptions.push(vscode.env.onDidChangeTelemetryEnabled(() => Telemetry.contextEmitter.fire()));
      Telemetry.contextEmitter.fire();
    } catch (error) {
      logOutputChannel.error('Error during telemetry initialization:', error);
      this._instance = undefined;
    }
  }

  static telemetryContext(): TelemetryContextParams | undefined {
    const extension = Telemetry.extension;
    if (!Telemetry.sessionId || !extension) return undefined;
    return {
      'editor-type': EDITOR_TYPE,
      'editor-version': vscode.version,
      'extension-version': extension.packageJSON.version,
      'session-id': Telemetry.sessionId,
      ...(process.env.X_CODESCENE_INTERNAL ? { internal: true } : {}),
      'telemetry-enabled': Telemetry.usageEnabled(),
    };
  }

  private static usageEnabled(): boolean {
    const logger = Telemetry._instance?.telemetryLogger;
    return !!logger && getConfiguration('enableTelemetry') === true && vscode.env.isTelemetryEnabled && logger.isUsageEnabled;
  }

  static startSession(): void {
    if (Telemetry._instance && !Telemetry.sessionStartSent) {
      Telemetry.logUsage(SESSION_STARTED);
    }
  }

  static logUsage(eventName: string, eventData?: any) {
    if (!Telemetry._instance) {
      return;
    }
    Telemetry._instance.telemetryLogger.logUsage(eventName, eventData);
  }

  /** Reports a caught error. The TelemetryLogger applies the user's telemetry level before it reaches sendErrorData. */
  static logError(error: Error, context?: string) {
    if (!Telemetry._instance) {
      return;
    }
    Telemetry._instance.telemetryLogger.logError(error, context ? { context } : undefined);
  }

  /**
   * Fire and forget, straight to cs-ide (not through the routing gate): an error may be dropped.
   * An error raised while reporting one is never reported, and nothing here may throw.
   */
  private static sendError(error: Error, data?: Record<string, any>): void {
    if (Telemetry.sendingError) return;
    Telemetry.sendingError = true;
    try {
      DevtoolsAPI.postTelemetryError(telemetryErrorParams(error, data));
    } catch (e) {
      logOutputChannel.debug(`telemetry-error not sent: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      Telemetry.sendingError = false;
    }
  }

  static get routing() {
    return {
      hold: () => Telemetry.gate?.hold() ?? 0,
      ready: (generation: number) => Telemetry.gate?.ready(generation),
      close: () => Telemetry.gate?.close(),
    };
  }

  static async endSession(timeoutMs = 3000): Promise<void> {
    if (!Telemetry._instance) {
      Telemetry.routing.close();
      return;
    }

    const willLog = getConfiguration('enableTelemetry');
    if (!willLog && Telemetry.inFlight.size === 0) {
      Telemetry.routing.close();
      return;
    }

    if (willLog && Telemetry.sessionStartSent) {
      Telemetry.logUsage('session-ended');
    }

    Telemetry.routing.close();

    if (Telemetry.inFlight.size > 0) {
      const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
      await Promise.race([Promise.allSettled([...Telemetry.inFlight]), delay(timeoutMs)]);
    }
  }

  static resetForTests(boundMs?: number) {
    Telemetry.gate?.close();
    Telemetry.gate = Telemetry.createGate(boundMs);
    Telemetry.inFlight.clear();
    Telemetry.sessionStartSent = false;
  }

  private static forgetDroppedStart(eventName: string): void {
    if (eventName === SESSION_STARTED) {
      Telemetry.sessionStartSent = false;
    }
  }

  private static createGate(boundMs = 15000): RoutingGate<QueuedEvent> {
    return new RoutingGate<QueuedEvent>({
      boundMs,
      maxHeld: 100,
      isFirst: (item) => item.name === SESSION_STARTED,
      send: (item) => {
        if (Telemetry._instance) {
          void Telemetry._instance.postTelemetry(item.name, item.data, item.eventTime);
        } else {
          Telemetry.forgetDroppedStart(item.name);
        }
      },
      onDrop: (item) => {
        Telemetry.forgetDroppedStart(item.name);
      },
    });
  }

  private async postTelemetry(eventName: string, eventData: any, eventTime?: string) {
    const promise = (async () => {
      try {
        await this.postTelemetryImpl(eventName, eventData, eventTime);
      } catch (e) {
        logOutputChannel.debug(JSON.stringify(e instanceof Error ? serializeError(e) : e));
      }
    })();

    Telemetry.inFlight.add(promise);
    void promise.finally(() => Telemetry.inFlight.delete(promise));
    return promise;
  }

  private async postTelemetryImpl(eventName: string, eventData: any, eventTime?: string) {
    if (!getConfiguration('enableTelemetry')){
      Telemetry.forgetDroppedStart(eventName);
      return;
    }

    const { 'repository-paths': repositoryPathsValue, ...otherData } = eventData ?? {};
    const repositoryPaths = repositoryPathsOf(repositoryPathsValue);

    const telemetryEvent: TelemetryEvent = {
      // Event properties are free-form and come from many call sites; the protocol takes kebab-case keys.
      ...kebabKeys(otherData),
      'event-time': eventTime ?? new Date().toISOString(),
      'event-name': eventName,
      'editor-type': EDITOR_TYPE,
      'editor-version': vscode.version,
      'extension-version': this.extension.packageJSON.version,
      'process-platform': process.platform,
      'process-arch': process.arch,
    };
    if (!telemetryEvent['user-id']) {
      const userId = telemetryUserId(CsExtensionState.stateProperties);
      if (userId) telemetryEvent['user-id'] = userId;
    }
    if (process.env.X_CODESCENE_INTERNAL) {
      telemetryEvent['internal'] = true;
    }
    if (Telemetry.sessionId) telemetryEvent['session-id'] = Telemetry.sessionId;
    if (repositoryPaths.length > 0) telemetryEvent['repository-paths'] = repositoryPaths;
    return DevtoolsAPI.postTelemetry(telemetryEvent);
  }

  private static async checkFirstRun() {
    if (!CsExtensionState.telemetryNoticeShown) {
      const openSettings = 'Open Settings';
      const selection = await vscode.window.showInformationMessage(
        'Telemetry is enabled by default to help improve this extension. You can disable it in the settings.',
        openSettings
      );

      if (selection === openSettings) {
        await vscode.commands.executeCommand('workbench.action.openSettings', getExtensionSettingsFilter());
      }

      // Mark that the first run notice has been shown
      await CsExtensionState.setTelemetryNoticeShown(true);
    }
  }

  private static refreshConfig(extension: vscode.Extension<any>) {
    const enableTelemetry = getConfiguration('enableTelemetry');
    if (enableTelemetry && !this._instance) {
      logOutputChannel.info('Enabling telemetry at runtime');
      this._instance = new Telemetry(extension);
      Telemetry.startSession();
    } else if (!enableTelemetry && this._instance) {
      logOutputChannel.info('Disabling telemetry at runtime');
      this._instance.dispose();
      this._instance = undefined;
    }
    Telemetry.contextEmitter.fire();
  }

  dispose() {
    logOutputChannel.info('Telemetry logger disposed');
    this.enableStatesSubscription.dispose();
    this.telemetryLogger.dispose();
  }
}
