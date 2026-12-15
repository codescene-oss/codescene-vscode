import { basename } from 'path';
import vscode, { Range, WorkspaceEdit } from 'vscode';
import { AbortError } from '../devtools-api/abort-error';
import { RefactorResponse } from '../devtools-api/refactor-models';
import { AgentTimeoutError } from './agent-process';
import { RefactoringRequest } from './request';
import { failureReason, logAiStage } from './ai-telemetry';
import { logOutputChannel } from '../log';

export const OPEN_GOAL_FIX = 'Open';
export const UNDO_GOAL_FIX = 'Undo';

export async function replaceDocument(document: vscode.TextDocument, code: string): Promise<boolean> {
  const fullDocumentRange = new Range(document.positionAt(0), document.positionAt(document.getText().length));
  const workSpaceEdit = new WorkspaceEdit();
  workSpaceEdit.replace(document.uri, fullDocumentRange, code);
  return vscode.workspace.applyEdit(workSpaceEdit);
}

function awaitWithProgress(request: RefactoringRequest): Thenable<RefactorResponse> {
  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Refactoring Agent: fixing ${basename(request.document.fileName)}`,
      cancellable: true,
    },
    (progress, token) => {
      void progress;
      token.onCancellationRequested(() => request.abort());
      return request.promise;
    }
  );
}

async function awaitResponse(request: RefactoringRequest): Promise<RefactorResponse | undefined> {
  try {
    return await awaitWithProgress(request);
  } catch (e) {
    if (e instanceof AbortError) return undefined;
    const reason = e instanceof AgentTimeoutError ? ` ${e.message}` : ' See the CodeScene output for details.';
    void vscode.window.showErrorMessage(`The Refactoring Agent could not fix ${basename(request.document.fileName)}.${reason}`);
    return undefined;
  }
}

async function applyAndSave(document: vscode.TextDocument, code: string): Promise<string | undefined> {
  if (!(await replaceDocument(document, code))) return undefined;
  if (!(await document.save())) throw new Error(`Could not save ${basename(document.fileName)}`);
  return document.getText();
}

function fileChanged(request: RefactoringRequest): void {
  void vscode.window.showWarningMessage('The file changed after the CodeScene Refactoring Agent read it. Run the goal fix again on the current file.');
  logAiStage(request, 'failed', { reason: 'file-changed' });
}

async function applyFix(request: RefactoringRequest, code: string): Promise<string | undefined> {
  const { document } = request;
  try {
    const applied = await applyAndSave(document, code);
    if (applied === undefined) fileChanged(request);
    return applied;
  } catch (e) {
    logOutputChannel.error(`[fix-goal] Applying the goal fix to ${basename(document.fileName)} failed: ${e}`);
    logAiStage(request, 'failed', { reason: failureReason(e) });
    void vscode.window.showErrorMessage(`The Refactoring Agent could not fix ${basename(document.fileName)}. See the CodeScene output for details.`);
    return undefined;
  }
}

async function undo(request: RefactoringRequest, applied: string): Promise<void> {
  const { document, fnToRefactor } = request;
  const name = basename(document.fileName);
  if (document.getText() !== applied || !(await applyAndSave(document, fnToRefactor.body))) {
    void vscode.window.showWarningMessage(`${name} changed after the goal fix was applied, so it was not undone.`);
    return;
  }
  logAiStage(request, 'undone');
}

async function offerOpenAndUndo(request: RefactoringRequest, response: RefactorResponse, applied: string): Promise<void> {
  const { document } = request;
  const name = basename(document.fileName);
  const details = response.confidence['recommended-action'].details;
  try {
    const choice = await vscode.window.showInformationMessage(`The Refactoring Agent changed ${name}. ${details}.`, OPEN_GOAL_FIX, UNDO_GOAL_FIX);
    if (choice === OPEN_GOAL_FIX) await vscode.window.showTextDocument(document);
    else if (choice === UNDO_GOAL_FIX) await undo(request, applied);
  } catch (e) {
    logOutputChannel.error(`[fix-goal] Open or Undo of the goal fix in ${name} failed: ${e}`);
    void vscode.window.showErrorMessage(`Could not open or undo the goal fix in ${name}. See the CodeScene output for details.`);
  }
}

export async function runGoalFix(request: RefactoringRequest): Promise<void> {
  const response = await awaitResponse(request);
  if (!response) return;

  const { document, fnToRefactor } = request;
  if (response['goal-outcome'] === 'unable' || response.code === fnToRefactor.body) {
    void vscode.window.showInformationMessage(
      `The Refactoring Agent found no change that improves ${basename(document.fileName)} towards the goal.`
    );
    return;
  }

  if (document.getText() !== fnToRefactor.body) {
    fileChanged(request);
    return;
  }

  const applied = await applyFix(request, response.code);
  if (applied === undefined) return;
  logAiStage(request, 'applied');
  void offerOpenAndUndo(request, response, applied);
}
