import vscode, { Disposable, ViewColumn, WebviewPanel } from 'vscode';
import { InteractiveDocsParams } from '../../../documentation/commands';
import { reportError, showDocAtPosition } from '../../../utils';
import { commonResourceRoots } from '../../../webview-utils';
import { MessageToIDEType } from '../../../centralized-webview-framework/types/messages';
import { initBaseContent, updateRendererMessage } from '../../../centralized-webview-framework/cwf-html-utils';
import { onDidChangeCwfAuth } from '../../../auth/cwf-auth';
import { routeAuthMessage } from '../../../auth/auth-message-handler';
import { getDocsData } from './docs-data-mapper';
import Telemetry from '../../../telemetry';
import { CsExtensionState } from '../../../cs-extension-state';
import { getExtensionSettingsFilter } from '../../../extension-id';
import { onDidChangeConfiguration } from '../../../configuration';
import { recordLinkClick } from '../../../centralized-webview-framework/link-telemetry';

export type CodeSceneTabPanelState = InteractiveDocsParams & {
  isStale?: boolean;
};

export class CodeSceneCWFDocsTabPanel implements Disposable {
  private static _instance: CodeSceneCWFDocsTabPanel | undefined;
  private static readonly viewType = 'codescene-docs-tab';
  private readonly webViewPanel: WebviewPanel;
  private webViewPanelDisposable?: Disposable | null;
  private disposables: Disposable[] = [];
  private state?: CodeSceneTabPanelState;
  private initialized: boolean = false;
  private isDisposing: boolean = false;

  public static get instance() {
    if (!CodeSceneCWFDocsTabPanel._instance) {
      CodeSceneCWFDocsTabPanel._instance = new CodeSceneCWFDocsTabPanel();
    }
    return CodeSceneCWFDocsTabPanel._instance;
  }

  constructor() {
    this.webViewPanel = vscode.window.createWebviewPanel(
      CodeSceneCWFDocsTabPanel.viewType,
      'CodeScene documentation',
      { viewColumn: ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: commonResourceRoots(),
      }
    );
    // NOTE: this line used to cause recursion. That's why we keep a separate webViewPanelDisposable variable instead of `this.disposables`
    // We want bi-directional disposing: disposing CodeSceneCWFDocsTabPanel should cause the webViewPanel to be disposed, and vice versa
    this.webViewPanelDisposable = this.webViewPanel.onDidDispose(() => this.dispose());
    this.webViewPanel.webview.onDidReceiveMessage(this.handleMessages, this, this.disposables);

    this.disposables.push(onDidChangeCwfAuth(() => this.refreshAceState()));
    this.disposables.push(
      CsExtensionState.onAceStateChanged(() => this.refreshAceState()),
      CsExtensionState.onAuthChanged(() => this.refreshAceState()),
      onDidChangeConfiguration('authToken', () => this.refreshAceState())
    );
    vscode.workspace.onDidCloseTextDocument(
      (e) => {
        const closedThisDoc = this.state?.document === e;
        if (closedThisDoc) this.webViewPanel.dispose();
      },
      this,
      this.disposables
    );
  }

  // MESSAGES
  private async handleMessages(message: MessageToIDEType) {
    try {
      if (recordLinkClick(message)) return;
      if (await routeAuthMessage(message)) return;
      if (!this.state) return;
      await this.handleDocumentationMessage(this.state, message);
    } catch (e) {
      reportError({ context: 'An error occurred in the CodeScene Docs panel', e });
    }
  }

  private async refreshAceState() {
    if (this.state) {
      await this.webViewPanel.webview.postMessage(updateRendererMessage(await getDocsData(this.state)));
    }
  }

  private async handleDocumentationMessage(params: InteractiveDocsParams, message: MessageToIDEType) {
    const handlers: Record<string, () => Promise<void> | void> = {
      init: async () => {
        if (message.messageType === 'init' && message.payload === 'docs') {
          this.initialized = true;

          // Refresh to latest data when tab is visible again to render correct data
          if (this.state) {
            await this.webViewPanel.webview.postMessage(updateRendererMessage(await getDocsData(this.state)));
          }
        }
      },
      'open-settings': async () => {
        Telemetry.logUsage('code-health-monitor/open-settings');
        try {
          await vscode.commands.executeCommand(
            'workbench.action.openWorkspaceSettings',
            getExtensionSettingsFilter()
          );
        } catch {
          await vscode.commands.executeCommand('workbench.action.openSettings', getExtensionSettingsFilter());
        }
      },
      'goto-function-location': () => {
        void showDocAtPosition(params.document, params.issueInfo.position);
      },

      acknowledged: async () => {
        await CsExtensionState.setAcknowledgedAceUsage(true);
        void vscode.commands.executeCommand(
          'codescene.requestAndPresentRefactoring',
          params.document,
          'interactive-docs',
          params.fnToRefactor,
          false, // Never skip cache
          params.codeSmell
        );
        this.webViewPanel.dispose();
      },
      'request-and-present-refactoring': () => {
        void vscode.commands.executeCommand(
          'codescene.requestAndPresentRefactoring',
          params.document,
          'interactive-docs',
          params.fnToRefactor,
          false, // Never skip cache
          params.codeSmell
        );
        this.webViewPanel.dispose();
      },
    };

    const handler = handlers[message.messageType];
    if (!handler) {
      throw new Error(`Command not implemented: "${message.messageType}"!`);
    }

    await handler();
  }

  // RENDERING
  // Webview is visible and initiated
  private isActive() {
    return CodeSceneCWFDocsTabPanel.instance.webViewPanel.visible && this.initialized;
  }

  // Render webview either by creating html or sending update-renderer message
  private async updateWebView(params: InteractiveDocsParams) {
    this.state = { ...params };

    if (this.isActive()) {
      await this.webViewPanel.webview.postMessage(updateRendererMessage(await getDocsData(this.state)));
    } else {
      const docsData = await getDocsData(this.state);
      const htmlContent = initBaseContent(this.webViewPanel.webview, docsData);
      this.webViewPanel.webview.html = htmlContent;
    }
  }

  dispose() {
    if (this.isDisposing) return;
    this.isDisposing = true;

    CodeSceneCWFDocsTabPanel._instance = undefined;
    this.state = undefined;
    this.initialized = false;

    const disposable = this.webViewPanelDisposable;
    this.webViewPanelDisposable = null;
    disposable?.dispose();

    this.webViewPanel.dispose();
    this.disposables.forEach((d) => d.dispose());
  }

  static show(params: InteractiveDocsParams) {
    void CodeSceneCWFDocsTabPanel.instance.updateWebView(params);
    if (!CodeSceneCWFDocsTabPanel.instance.webViewPanel.visible) {
      CodeSceneCWFDocsTabPanel.instance.webViewPanel.reveal(undefined, true);
    }
  }
}
