import vscode from 'vscode';
import type { AiPromptMessage } from '../centralized-webview-framework/types/messages';
import { getConfiguration } from '../configuration';
import { logOutputChannel } from '../log';
import { findOrOpenDocument } from '../documentation/commands';
import Reviewer from '../review/reviewer';
import type { GoalPromptTarget } from '../objectives/goal-prompt-target';
import { AiPromptDeps, ChatTarget, handleAiPromptMessage, PromptInstructions } from './ai-prompt-messages';
import { capInstructions, REPO_INSTRUCTIONS_PATH } from './instructions';
import Telemetry from '../telemetry';

export const aiPromptMessageTypes = ['open-ai-chat', 'copy-ai-prompt'] as const;

type GoalResolver = (goalId: number, path: string) => GoalPromptTarget | string;

let goalResolver: GoalResolver = () => 'objectives-not-available';

export function registerAiPromptGoalResolver(resolver: GoalResolver): vscode.Disposable {
  goalResolver = resolver;
  return new vscode.Disposable(() => {
    goalResolver = () => 'objectives-not-available';
  });
}

export function isAiPromptMessage(message: { messageType: string }): message is AiPromptMessage {
  return (aiPromptMessageTypes as readonly string[]).includes(message.messageType);
}

async function reviewOf(fsPath: string) {
  try {
    const document = await findOrOpenDocument(vscode.Uri.file(fsPath));
    const cached = Reviewer.instance.reviewCache.get(document, 'any');
    return (await cached?.review.reviewResult) ?? undefined;
  } catch (e) {
    logOutputChannel.warn(`[ai-prompt] No review for ${fsPath}: ${e}`);
    return undefined;
  }
}

export async function openInAiChat(prompt: string): Promise<boolean> {
  if (vscode.workspace.getConfiguration('chat').get<boolean>('disableAIFeatures', false)) return false;
  const commands = await vscode.commands.getCommands(true);
  if (!commands.includes('workbench.action.chat.open')) return false;
  try {
    if (commands.includes('workbench.action.chat.newChat')) {
      await vscode.commands.executeCommand('workbench.action.chat.open');
      await vscode.commands.executeCommand('workbench.action.chat.newChat');
    }
    await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt, isPartialQuery: true });
    return true;
  } catch (e) {
    logOutputChannel.warn(`[ai-prompt] Could not open the AI chat: ${e}`);
    return false;
  }
}

async function repoInstructions(fsPath: string): Promise<string | undefined> {
  const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(fsPath));
  if (!root) return undefined;
  const file = vscode.Uri.joinPath(root.uri, ...REPO_INSTRUCTIONS_PATH);
  try {
    const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
    return capInstructions(text, file.fsPath, (message) => logOutputChannel.warn(message));
  } catch {
    return undefined;
  }
}

async function promptInstructions(fsPath: string): Promise<PromptInstructions> {
  const personal = getConfiguration<string>('aiPrompt.personalInstructions', '');
  return {
    repo: await repoInstructions(fsPath),
    personal: personal && capInstructions(personal, 'codescene.aiPrompt.personalInstructions', (m) => logOutputChannel.warn(m)),
  };
}

export const defaultAiPromptDeps: AiPromptDeps = {
  review: reviewOf,
  resolveGoal: (goalId, path) => goalResolver(goalId, path),
  relativePath: (fsPath) => vscode.workspace.asRelativePath(fsPath, false),
  instructions: promptInstructions,
  chatTarget: () => (getConfiguration<ChatTarget>('aiPrompt.sendToChat') === 'clipboard' ? 'clipboard' : 'auto'),
  openChat: openInAiChat,
  copy: async (prompt) => vscode.env.clipboard.writeText(prompt),
  notify: (message) => void vscode.window.showInformationMessage(message),
  log: (message) => logOutputChannel.info(message),
  logUsage: (eventName, data) => Telemetry.logUsage(eventName, data),
};

export function handleAiPrompt(message: AiPromptMessage, deps: AiPromptDeps = defaultAiPromptDeps): Promise<void> {
  return handleAiPromptMessage(message, deps);
}
