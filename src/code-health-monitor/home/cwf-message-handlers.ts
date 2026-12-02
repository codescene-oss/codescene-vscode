import vscode from 'vscode';
import { routeAuthMessage } from '../../auth/auth-message-handler';
import { getFileAndFunctionFromState, getFunctionPosition } from '../../centralized-webview-framework/cwf-parsers';
import { HomeView } from './home-view';
import { showDocAtPosition } from '../../utils';
import { findOrOpenDocument, toDocsParamsRanged, docsKeyToDisplayName } from '../../documentation/commands';
import Telemetry from '../../telemetry';
import { getExtensionSettingsFilter } from '../../extension-id';
import { getMessageCategory } from './cwf-message-categories';
import { MessageToIDEType, OpenDocsMessage } from '../../centralized-webview-framework/types/messages';
import { FileMetaType } from '../../centralized-webview-framework/types';
import { CodeSmell } from '../../devtools-api/review-model';
import { setAutomaticAnalysisEnabled } from '../../configuration';
import { logOutputChannel } from '../../log';
import { findFunctionPosition } from './function-symbols';
import { recordLinkClick } from '../../centralized-webview-framework/link-telemetry';

/**
 * Finds position data fora. function and opens the function in editor
 * @param homeView
 * @param payload
 */
async function handleGoToFunction(homeView: HomeView, payload: FileMetaType) {
  const document = await documentToShow(homeView, payload.fileName);
  if (!document) return;
  const position = getFunctionPosition(payload.fn) ?? (await findFunctionPosition(document, payload.fn?.name));
  await showDocAtPosition(document, position);
}

async function documentToShow(homeView: HomeView, fileName: string): Promise<vscode.TextDocument | undefined> {
  const tracked = getFileAndFunctionFromState(homeView.getFileIssueMap(), fileName)?.file.document;
  if (tracked) return tracked;
  try {
    return await findOrOpenDocument(vscode.Uri.file(fileName));
  } catch (e) {
    logOutputChannel.warn(`Could not open ${fileName}: ${e}`);
    return undefined;
  }
}

/**
 * NYI: Find function in VSCode state and trigger autorefactor panel
 * @param payload
 */
async function handleAutoRefactor(homeView: HomeView, payload: any) {
  const document = await findOrOpenDocument(payload.fileName);
  const foundFileFunction = getFileAndFunctionFromState(homeView.getFileIssueMap(), payload.fileName, {
    name: payload.fn.name,
    startLine: payload.fn.range.startLine,
  });

  if (!foundFileFunction?.fnToRefactor) return;

  void vscode.commands.executeCommand(
    'codescene.requestAndPresentRefactoring',
    document,
    'code-health-details',
    foundFileFunction?.fnToRefactor
  );
}

/**
 * Opens docs panel for a codesmell
 * @param homeView
 * @param payload
 * @returns
 */
function handleOpenDocs(homeView: HomeView, payload: OpenDocsMessage['payload']) {
  const foundFileFunction = getFileAndFunctionFromState(
    homeView.getFileIssueMap(),
    payload.fileName,
    payload.fn?.name
      ? {
          name: payload.fn.name,
          startLine: payload.fn.range?.startLine || 0,
        }
      : undefined
  );
  if (!foundFileFunction) return;

  const docsParams = toDocsParamsRanged(
    docsKeyToDisplayName(payload.docType),
    foundFileFunction.file?.document,
    {
      'highlight-range': {
        'start-line': payload.fn?.range?.startLine ?? 1,
        'start-column': payload.fn?.range?.startColumn ?? 1,
        'end-line': payload.fn?.range?.endLine ?? 1,
        'end-column': payload.fn?.range?.endColumn ?? 1,
      },
    } as CodeSmell,
    { fnToRefactor: foundFileFunction.fnToRefactor }
  );
  if (docsParams) {
    void vscode.commands.executeCommand('codescene.openInteractiveDocsPanel', docsParams, 'code-health-details');
  }
}

/**
 * Open settings in editor
 */
export function handleOpenSettings() {
  Telemetry.logUsage('code-health-monitor/open-settings');
  vscode.commands.executeCommand('workbench.action.openWorkspaceSettings', getExtensionSettingsFilter()).then(
    () => {},
    (err) => {
      void vscode.commands.executeCommand('workbench.action.openSettings', getExtensionSettingsFilter());
    }
  );
}

/**
 * Handles messages related to webview meta state
 * @param homeView
 * @param message
 * @returns
 */
function handleLifecyleMessage(homeView: HomeView, message: MessageToIDEType) {
  switch (message.messageType) {
    case 'init':
      homeView.setInitiated(true);
      return;
  }
}

/**
 * Handling messages related to opening new panels
 * @param homeView
 * @param message
 * @returns
 */
function handlePanelMessage(homeView: HomeView, message: MessageToIDEType) {
  switch (message.messageType) {
    case 'request-and-present-refactoring':
      void handleAutoRefactor(homeView, message.payload);
      return;
    case 'open-docs-for-function':
      handleOpenDocs(homeView, message.payload);
      return;
  }
}

/**
 * Handling messages related to native UI interactions
 * @param homeView
 * @param message
 * @returns
 */
async function handleEditorMessage(homeView: HomeView, message: MessageToIDEType) {
  switch (message.messageType) {
    case 'goto-function-location':
      await handleGoToFunction(homeView, message.payload);
      return;
    case 'open-settings':
      handleOpenSettings();
      return;
  }
}

function handleAnalysisMessage(message: MessageToIDEType) {
  switch (message.messageType) {
    case 'stop-analysis':
      setAutomaticAnalysisEnabled(false);
      return;
    case 'start-analysis':
      setAutomaticAnalysisEnabled(true);
      return;
  }
}

type ObjectivesActions = {
  startWorkSession(goalId: number): Promise<void>;
  fixGoal(goalId: number, path: string): Promise<void>;
};

let objectivesActions: ObjectivesActions | undefined;

export function registerObjectivesMessages(actions: ObjectivesActions): { dispose(): void } {
  objectivesActions = actions;
  return {
    dispose: () => {
      objectivesActions = undefined;
    },
  };
}

async function handleObjectivesMessage(message: MessageToIDEType) {
  if (!objectivesActions) {
    console.warn(`[objectives] Message ${message.messageType} received but objectives actions not registered`);
    return;
  }
  switch (message.messageType) {
    case 'goal-work-session-start':
      await objectivesActions.startWorkSession(message.payload.goalId);
      return;
    case 'fix-goal':
      await objectivesActions.fixGoal(message.payload.goalId, message.payload.path);
      return;
  }
}

/**
 * Handles all messages from the home view panel
 * @param homeView
 * @param message
 * @returns
 */
export async function handleCWFMessage(homeView: HomeView, message: MessageToIDEType) {
  if (recordLinkClick(message)) return;
  if (await routeAuthMessage(message)) return;
  switch (getMessageCategory(message.messageType)) {
    case 'lifecycle':
      handleLifecyleMessage(homeView, message);
      return;
    case 'panel':
      handlePanelMessage(homeView, message);
      return;
    case 'editor':
      await handleEditorMessage(homeView, message);
      return;
    case 'analysis':
      handleAnalysisMessage(message);
      return;
    case 'objectives':
      await handleObjectivesMessage(message);
      return;
    default:
      console.warn(message.messageType, 'not supported yet');
  }
}
