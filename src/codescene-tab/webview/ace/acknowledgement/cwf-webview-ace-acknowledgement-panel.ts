import vscode, { Disposable, ViewColumn, WebviewPanel } from 'vscode';
import { initBaseContent, updateRendererMessage } from '../../../../centralized-webview-framework/cwf-html-utils';
import { onDidChangeCwfAuth } from '../../../../auth/cwf-auth';
import { routeAuthMessage } from '../../../../auth/auth-message-handler';
import { AceAcknowledgeContextViewProps } from '../../../../centralized-webview-framework/types';
import { MessageToIDEType } from '../../../../centralized-webview-framework/types/messages';
import { logOutputChannel } from '../../../../log';
import { RefactoringRequest } from '../../../../refactoring/request';
import { highlightCode } from '../../../../refactoring/utils';
import { reportError, showDocAtPosition } from '../../../../utils';
import { commonResourceRoots } from '../../../../webview-utils';
import { handleOpenSettings } from '../../../../code-health-monitor/home/cwf-message-handlers';
import { CsExtensionState } from '../../../../cs-extension-state';
import { getAceAcknowledgeData } from './ace-acknowledgement-mapper';
import { recordLinkClick } from '../../../../centralized-webview-framework/link-telemetry';

export interface CwfAceAcknowledgementTabParams {
  request: RefactoringRequest;
  cwfProps?: AceAcknowledgeContextViewProps;
}

export class CodeSceneCWFAceAcknowledgementTabPanel implements Disposable {
  private static _instance: CodeSceneCWFAceAcknowledgementTabPanel | undefined;
  private static readonly viewType = 'codescene-ace-acknowledgement-tab';
  private readonly webViewPanel: WebviewPanel;

  private disposables: Disposable[] = [];
  private state?: CwfAceAcknowledgementTabParams;
  private initialized: boolean = false;

  public static get instance() {
    if (!CodeSceneCWFAceAcknowledgementTabPanel._instance) {
      CodeSceneCWFAceAcknowledgementTabPanel._instance = new CodeSceneCWFAceAcknowledgementTabPanel();
    }
    return CodeSceneCWFAceAcknowledgementTabPanel._instance;
  }

  constructor() {
    this.webViewPanel = vscode.window.createWebviewPanel(
      CodeSceneCWFAceAcknowledgementTabPanel.viewType,
      'CodeScene Refactoring Agent - AI-Powered Refactoring',
      { viewColumn: ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: commonResourceRoots(),
      }
    );

    this.webViewPanel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.webViewPanel.webview.onDidReceiveMessage(this.handleMessages, this, this.disposables);

    vscode.workspace.onDidCloseTextDocument(
      (e) => {
        const closedThisDoc = this.state?.request.document === e;
        if (closedThisDoc) this.webViewPanel.dispose();
      },
      this,
      this.disposables
    );

    onDidChangeCwfAuth(() => this.rerender(), this, this.disposables);
  }

  private rerender() {
    const state = this.state;
    if (state?.cwfProps) void this.renderAce(state.request, state.cwfProps);
  }

  private async handleMessages(message: MessageToIDEType) {
    try {
      if (recordLinkClick(message)) return;
      if (await routeAuthMessage(message)) return;
      if (!this.state) return;
      await this.handleMessage(this.state.request, message);
    } catch (e) {
      reportError({ context: 'An error occurred in the CodeScene Agent Acknowledgement panel', e });
    }
  }

  private async handleMessage(request: RefactoringRequest, message: MessageToIDEType) {
    const handlers: Record<string, () => void> = {
      init: () => this.handleInit(message),
      'goto-function-location': async () => {
        await showDocAtPosition(request.document, request.fnToRefactor.vscodeRange.start);
        void highlightCode(request, false);
      },
      'open-settings': handleOpenSettings,
      acknowledged: async () => {
        const document = this.state?.request.document;
        const fnToRefactor = this.state?.request.fnToRefactor;
        const goal = this.state?.request.goal;

        this.webViewPanel.dispose();

        await CsExtensionState.setAcknowledgedAceUsage(true);

        void vscode.commands.executeCommand(
          'codescene.requestAndPresentRefactoring',
          document,
          'ace-acknowledgement',
          fnToRefactor,
          false,
          undefined,
          goal
        );
        return;
      },
    };

    const handler = handlers[message.messageType];
    if (!handler) {
      logOutputChannel.error(
        `Unable to handle ACE acknowledgement message: Command not available: "${message.messageType}".`
      );
      return;
    }

    handler();
  }

  private handleInit(message: MessageToIDEType) {
    const aceMessage = message.messageType === 'init' && message.payload === 'aceAcknowledge';
    if (!aceMessage) return;

    this.initialized = true;

    const { cwfProps: aceData, request } = this.state as CwfAceAcknowledgementTabParams;
    if (aceData) void this.renderAce(request, aceData);
  }

  private isActive() {
    return this.initialized;
  }

  private async updateWebView(request: RefactoringRequest) {
    const data = getAceAcknowledgeData(request);
    await this.renderAce(request, data);
  }

  private async renderAce(request: RefactoringRequest, data: AceAcknowledgeContextViewProps) {
    this.state = { request, cwfProps: data };

    const message = updateRendererMessage(data);

    if (this.isActive()) {
      await this.webViewPanel.webview.postMessage(message);
    } else {
      const htmlContent = initBaseContent(this.webViewPanel.webview, data);
      this.webViewPanel.webview.html = htmlContent;
    }
  }

  dispose() {
    CodeSceneCWFAceAcknowledgementTabPanel._instance = undefined;

    this.state = undefined;
    this.initialized = false;

    this.disposables.forEach((d) => d.dispose());
  }

  static show(request: RefactoringRequest) {
    void CodeSceneCWFAceAcknowledgementTabPanel.instance.updateWebView(request);

    if (!CodeSceneCWFAceAcknowledgementTabPanel.instance.webViewPanel.visible) {
      CodeSceneCWFAceAcknowledgementTabPanel.instance.webViewPanel.reveal(undefined, true);
    }
  }
}
