import vscode from 'vscode';
import type { AiPromptMessage } from '../centralized-webview-framework/types/messages';
import { getConfiguration } from '../configuration';
import { logOutputChannel } from '../log';
import { findOrOpenDocument } from '../documentation/commands';
import Reviewer from '../review/reviewer';
import type { GoalPromptTarget } from '../objectives/goal-prompt-target';
import { AiPromptDeps, ChatTarget, handleAiPromptMessage, OpenChatTarget, PromptInstructions } from './ai-prompt-messages';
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

type ChatId = Exclude<OpenChatTarget, 'auto'>;
type ChatOpener = (prompt: string, commands: string[]) => Promise<boolean>;

export const COPILOT_CHAT_EXTENSION_ID = 'GitHub.copilot-chat';
export const CLAUDE_CODE_OPEN_COMMAND = 'claude-vscode.sidebar.open';
export const KIRO_OPEN_COMMAND = 'kiroAgent.focusChatInput';
export const DEVIN_NEW_CHAT_COMMAND = 'devin.prioritized.chat.openNewConversation';
export const DEVIN_INSERT_TEXT_COMMAND = 'devin.sendTextToChat';

async function openCopilotChat(prompt: string, commands: string[]): Promise<boolean> {
  if (vscode.workspace.getConfiguration('chat').get<boolean>('disableAIFeatures', false)) return false;
  if (!commands.includes('workbench.action.chat.open')) return false;
  if (commands.includes('workbench.action.chat.newChat')) {
    await vscode.commands.executeCommand('workbench.action.chat.open');
    await vscode.commands.executeCommand('workbench.action.chat.newChat');
  }
  await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt, isPartialQuery: true });
  return true;
}

async function openClaudeCode(prompt: string, commands: string[]): Promise<boolean> {
  if (!commands.includes(CLAUDE_CODE_OPEN_COMMAND)) return false;
  await vscode.commands.executeCommand(CLAUDE_CODE_OPEN_COMMAND, { prompt });
  return true;
}

async function openKiro(prompt: string, commands: string[]): Promise<boolean> {
  if (!commands.includes(KIRO_OPEN_COMMAND)) return false;
  await vscode.commands.executeCommand(KIRO_OPEN_COMMAND, { prompt, newSession: true, submit: false, reference: '' });
  return true;
}

async function openDevin(prompt: string, commands: string[]): Promise<boolean> {
  if (vscode.env.uriScheme !== 'devin') return false;
  if (!commands.includes(DEVIN_NEW_CHAT_COMMAND) || !commands.includes(DEVIN_INSERT_TEXT_COMMAND)) return false;
  await vscode.commands.executeCommand(DEVIN_NEW_CHAT_COMMAND, false);
  await vscode.commands.executeCommand(DEVIN_INSERT_TEXT_COMMAND, prompt);
  return true;
}

const chatOpeners: Record<ChatId, ChatOpener> = {
  copilot: openCopilotChat,
  'claude-code': openClaudeCode,
  kiro: openKiro,
  devin: openDevin,
};

function chatOrder(target: OpenChatTarget): ChatId[] {
  if (target !== 'auto') return [target];
  const copilotInstalled = vscode.extensions.getExtension(COPILOT_CHAT_EXTENSION_ID) !== undefined;
  const order: ChatId[] = copilotInstalled ? ['copilot', 'claude-code'] : ['claude-code'];
  if (vscode.env.uriScheme === 'devin') return ['devin', ...order, 'kiro'];
  if (vscode.env.appName === 'Kiro') order.unshift('kiro');
  else order.push('kiro');
  if (!copilotInstalled) order.push('copilot');
  return order;
}

async function tryOpen(chat: ChatId, prompt: string, commands: string[]): Promise<boolean> {
  try {
    return await chatOpeners[chat](prompt, commands);
  } catch (e) {
    logOutputChannel.warn(`[ai-prompt] Could not open the AI chat (${chat}): ${e}`);
    return false;
  }
}

export async function openInAiChat(prompt: string, target: OpenChatTarget = 'auto'): Promise<boolean> {
  const commands = await vscode.commands.getCommands(true);
  for (const chat of chatOrder(target)) {
    if (await tryOpen(chat, prompt, commands)) return true;
  }
  return false;
}

const chatTargets: readonly ChatTarget[] = ['auto', 'copilot', 'claude-code', 'kiro', 'devin', 'clipboard'];

function chatTargetSetting(): ChatTarget {
  const value = getConfiguration<ChatTarget>('aiPrompt.sendToChat');
  return value && chatTargets.includes(value) ? value : 'auto';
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
  chatTarget: chatTargetSetting,
  openChat: openInAiChat,
  copy: async (prompt) => vscode.env.clipboard.writeText(prompt),
  notify: (message) => void vscode.window.showInformationMessage(message),
  log: (message) => logOutputChannel.info(message),
  logUsage: (eventName, data) => Telemetry.logUsage(eventName, data),
};

export function handleAiPrompt(message: AiPromptMessage, deps: AiPromptDeps = defaultAiPromptDeps): Promise<void> {
  return handleAiPromptMessage(message, deps);
}
