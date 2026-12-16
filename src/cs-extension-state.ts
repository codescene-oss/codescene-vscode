import vscode, { Uri } from 'vscode';
import type { LegacySession } from './auth/legacy-session';
import type { AuthStatus } from './centralized-webview-framework/types/auth';
import { CsStatusBar } from './cs-statusbar';
import { AnalysisEvent, DevtoolsAPI } from './devtools-api';
import { logOutputChannel } from './log';
import { isDefined } from './utils';

export type FeatureState = 'loading' | 'enabled' | 'disabled' | 'error' | 'offline';

/**
 * state - indicates the state of the feature
 * error - holds the last error the feature has thrown. Note that error can be set even
 *    if state itself is not 'error'. This just indicates that there was a runtime error
 *    in the feature. It may very well be considered 'enabled' anyway.
 */
export interface CsFeature {
  state: FeatureState;
  error?: Error;
}

export type AnalysisFeature = CsFeature & { analysisState?: RunnerState; queueCount?: number };
type RunnerState = 'running' | 'idle';

interface CsFeatures {
  analysis: AnalysisFeature;
}

export interface ExtensionAuthState {
  active: boolean;
  status: AuthStatus | null;
}

export interface CsStateProperties {
  auth: ExtensionAuthState;
  legacySession?: LegacySession;
  features: CsFeatures;
}

const telemetryNoticeShownKey = 'telemetryNoticeShown';

/**
 * This class is used to handle the state of the extension. One part is managing and presenting
 * the state properties, the other part is to handle the state of components that are registered
 * when the user signs in and out of CodeScene.
 */
export class CsExtensionState {
  readonly stateProperties: CsStateProperties;
  readonly statusBar: CsStatusBar;
  readonly extensionUri: Uri;

  private authChangedEmitter = new vscode.EventEmitter<void>();
  readonly onAuthChanged = this.authChangedEmitter.event;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.stateProperties = {
      auth: { active: false, status: null },
      features: {
        analysis: { state: 'loading' },
      },
    };
    this.extensionUri = context.extensionUri;
    context.subscriptions.push(
      vscode.commands.registerCommand('codescene.extensionState.clearErrors', () => {
        CsExtensionState.clearErrors();
        logOutputChannel.show();
      })
    );
    this.statusBar = new CsStatusBar();
    this.setupGlobalStateSync();
  }

  private setupGlobalStateSync() {
    this.context.globalState.setKeysForSync([telemetryNoticeShownKey]);
  }

  private static _instance: CsExtensionState;

  static init(context: vscode.ExtensionContext) {
    CsExtensionState._instance = new CsExtensionState(context);
  }

  static get hasInstance(): boolean {
    return !!this._instance;
  }

  static get telemetryNoticeShown() {
    return this._instance.context.globalState.get<boolean>(telemetryNoticeShownKey);
  }

  static async setTelemetryNoticeShown(value?: boolean) {
    await this._instance.context.globalState.update(telemetryNoticeShownKey, value);
  }

  static get stateProperties() {
    return CsExtensionState._instance.stateProperties;
  }

  static get extensionUri(): Uri {
    return CsExtensionState._instance.extensionUri;
  }

  /**
   * Call this after the Reviewer and DeltaAnalyser have been initialized.
   */
  static addListeners(context: vscode.ExtensionContext) {
    context.subscriptions.push(
      DevtoolsAPI.onDidAnalysisStateChange(CsExtensionState._instance.handleAnalysisEvent),
      DevtoolsAPI.onDidAnalysisFail(CsExtensionState._instance.handleAnalysisError)
    );
  }

  static clearErrors() {
    CsExtensionState.stateProperties.features.analysis.error = undefined;
    CsExtensionState.stateProperties.features.analysis.state = 'enabled';
    CsExtensionState._instance.updateStatusViews();
  }

  private handleAnalysisEvent(event: AnalysisEvent) {
    CsExtensionState.setAnalysisState({
      ...CsExtensionState.stateProperties.features.analysis,
      analysisState: event.state,
      queueCount: event.queueCount,
    });
  }

  private handleAnalysisError(error: Error) {
    CsExtensionState.setAnalysisState({ ...CsExtensionState.stateProperties.features.analysis, error, state: 'error' });
  }

  private updateStatusViews() {
    CsExtensionState._instance.statusBar.update();
  }

  static setAuth(auth: ExtensionAuthState) {
    CsExtensionState._instance.stateProperties.auth = auth;
    CsExtensionState._instance.authChanged();
  }

  static setLegacySession(session: LegacySession | undefined) {
    CsExtensionState._instance.stateProperties.legacySession = session;
    CsExtensionState._instance.authChanged();
  }

  static get onAuthChanged() {
    return this._instance.onAuthChanged;
  }

  private authChanged() {
    this.updateStatusViews();
    this.authChangedEmitter.fire();
  }

  static setAnalysisState({ analysisState, error, state, queueCount }: AnalysisFeature) {
    CsExtensionState.stateProperties.features = {
      ...CsExtensionState.stateProperties.features,
      analysis: { state: featureState({ state, error }), error, analysisState, queueCount },
    };
    CsExtensionState._instance.updateStatusViews();
  }

}

function featureState(feature: CsFeature) {
  if (isDefined(feature.error)) return 'error';
  return feature.state;
}

export function getExtensionPath(): string | undefined {
  if (!CsExtensionState.hasInstance) return undefined;
  return CsExtensionState.extensionUri.fsPath;
}
