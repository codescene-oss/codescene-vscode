import * as assert from 'assert';
import vscode from 'vscode';
import {
  CLAUDE_CODE_OPEN_COMMAND,
  COPILOT_CHAT_EXTENSION_ID,
  defaultAiPromptDeps,
  handleAiPrompt,
  KIRO_OPEN_COMMAND,
  openInAiChat,
} from '../../ai-prompt/index';
import { MAX_INSTRUCTIONS_LENGTH } from '../../ai-prompt/instructions';
import type { AiPromptDeps } from '../../ai-prompt/ai-prompt-messages';
import { assertLogContains, mockConfiguration, resetCapturedLogs, restoreDefaultConfiguration } from '../setup';
import Telemetry from '../../telemetry';
import { handleCWFMessage } from '../../code-health-monitor/home/cwf-message-handlers';
import type { HomeView } from '../../code-health-monitor/home/home-view';
import { FileWithIssues } from '../../code-health-monitor/file-with-issues';
import { DeltaFunctionInfo } from '../../code-health-monitor/delta-function-info';
import { DeltaIssue } from '../../code-health-monitor/delta-issue';
import { issueToDocsParams } from '../../documentation/commands';
import { ChangeType } from '../../devtools-api/delta-model';

const stub = vscode as any;
const workspaceRoot = { uri: vscode.Uri.file('/repo'), name: 'repo', index: 0 };
const fileInRepo = '/repo/src/orders.ts';

suite('AI prompt VS Code glue Test Suite', () => {
  let executed: unknown[][];
  let available: string[];
  let files: Record<string, string>;
  let installed: string[];
  const original = {
    appName: stub.env.appName,
    getExtension: stub.extensions.getExtension,
    executeCommand: stub.commands.executeCommand,
    getCommands: stub.commands.getCommands,
    getWorkspaceFolder: stub.workspace.getWorkspaceFolder,
    fs: stub.workspace.fs,
  };

  setup(() => {
    executed = [];
    available = ['workbench.action.chat.open', 'workbench.action.chat.newChat'];
    files = {};
    installed = [COPILOT_CHAT_EXTENSION_ID];
    resetCapturedLogs();
    stub.extensions.getExtension = (id: string) => (installed.includes(id) ? { id } : original.getExtension(id));
    stub.commands.getCommands = () => Promise.resolve(available);
    stub.commands.executeCommand = (...args: unknown[]) => {
      executed.push(args);
      return Promise.resolve();
    };
    stub.workspace.getWorkspaceFolder = (uri: vscode.Uri) => (uri.fsPath.startsWith('/repo/') ? workspaceRoot : undefined);
    stub.workspace.fs = {
      ...original.fs,
      readFile: (uri: vscode.Uri) =>
        uri.fsPath in files ? Promise.resolve(new TextEncoder().encode(files[uri.fsPath])) : Promise.reject(new Error('ENOENT')),
    };
  });

  teardown(() => {
    stub.env.appName = original.appName;
    stub.extensions.getExtension = original.getExtension;
    stub.commands.executeCommand = original.executeCommand;
    stub.commands.getCommands = original.getCommands;
    stub.workspace.getWorkspaceFolder = original.getWorkspaceFolder;
    stub.workspace.fs = original.fs;
    restoreDefaultConfiguration();
  });

  suite('openInAiChat', () => {
    test('opens a new chat with the prompt typed in but not sent', async () => {
      assert.strictEqual(await openInAiChat('Fix it'), true);
      assert.deepStrictEqual(executed, [
        ['workbench.action.chat.open'],
        ['workbench.action.chat.newChat'],
        ['workbench.action.chat.open', { query: 'Fix it', isPartialQuery: true }],
      ]);
    });

    test('opens the current chat when there is no new chat command', async () => {
      available = ['workbench.action.chat.open'];
      assert.strictEqual(await openInAiChat('Fix it'), true);
      assert.deepStrictEqual(executed, [['workbench.action.chat.open', { query: 'Fix it', isPartialQuery: true }]]);
    });

    test('reports no chat without the chat command', async () => {
      available = [];
      assert.strictEqual(await openInAiChat('Fix it'), false);
      assert.deepStrictEqual(executed, []);
    });

    test('reports no chat when AI features are turned off', async () => {
      mockConfiguration('chat', { disableAIFeatures: true });
      assert.strictEqual(await openInAiChat('Fix it'), false);
      assert.deepStrictEqual(executed, []);
    });

    test('reports no chat and logs when the chat fails to open', async () => {
      stub.commands.executeCommand = () => Promise.reject(new Error('no chat view'));
      assert.strictEqual(await openInAiChat('Fix it'), false);
      assertLogContains('warn', 'Could not open the AI chat');
    });
  });

  suite('openInAiChat with Claude Code', () => {
    const copilotCommands = ['workbench.action.chat.open', 'workbench.action.chat.newChat'];
    const claudeCode = [CLAUDE_CODE_OPEN_COMMAND, { prompt: 'Fix it' }];

    setup(() => {
      available = [...copilotCommands, CLAUDE_CODE_OPEN_COMMAND];
    });

    test('opens Claude Code in the side bar with the prompt typed in but not sent', async () => {
      assert.strictEqual(await openInAiChat('Fix it', 'claude-code'), true);
      assert.deepStrictEqual(executed, [claudeCode]);
    });

    test('auto prefers Copilot Chat when it is installed', async () => {
      assert.strictEqual(await openInAiChat('Fix it', 'auto'), true);
      assert.strictEqual(executed[0][0], 'workbench.action.chat.open');
      assert.ok(!executed.some((args) => args[0] === CLAUDE_CODE_OPEN_COMMAND));
    });

    test('auto opens Claude Code when Copilot Chat is not installed', async () => {
      installed = [];
      assert.strictEqual(await openInAiChat('Fix it', 'auto'), true);
      assert.deepStrictEqual(executed, [claudeCode]);
    });

    test('auto falls back to the built-in chat when neither is installed', async () => {
      installed = [];
      available = copilotCommands;
      assert.strictEqual(await openInAiChat('Fix it', 'auto'), true);
      assert.strictEqual(executed[0][0], 'workbench.action.chat.open');
    });

    test('auto opens Claude Code when AI features are turned off', async () => {
      mockConfiguration('chat', { disableAIFeatures: true });
      assert.strictEqual(await openInAiChat('Fix it', 'auto'), true);
      assert.deepStrictEqual(executed, [claudeCode]);
    });

    test('auto opens Claude Code when Copilot Chat fails to open', async () => {
      stub.commands.executeCommand = (...args: unknown[]) => {
        executed.push(args);
        return args[0] === CLAUDE_CODE_OPEN_COMMAND ? Promise.resolve() : Promise.reject(new Error('no chat view'));
      };
      assert.strictEqual(await openInAiChat('Fix it', 'auto'), true);
      assert.deepStrictEqual(executed.at(-1), claudeCode);
      assertLogContains('warn', 'Could not open the AI chat (copilot)');
    });

    test('copilot never opens Claude Code', async () => {
      available = [CLAUDE_CODE_OPEN_COMMAND];
      assert.strictEqual(await openInAiChat('Fix it', 'copilot'), false);
      assert.deepStrictEqual(executed, []);
    });

    test('claude-code reports no chat without Claude Code', async () => {
      available = copilotCommands;
      assert.strictEqual(await openInAiChat('Fix it', 'claude-code'), false);
      assert.deepStrictEqual(executed, []);
    });
  });

  suite('openInAiChat with Kiro', () => {
    const prompt = 'Fix it\n\n```ts\nconst total = a + b;\n```';
    const draft = ['kiroAgent.focusChatInput', { prompt, newSession: true, submit: false, reference: '' }];

    setup(() => {
      available.push(KIRO_OPEN_COMMAND, CLAUDE_CODE_OPEN_COMMAND);
    });

    test('auto prefers a fresh Kiro draft in Kiro IDE even with other chats installed', async () => {
      stub.env.appName = 'Kiro';
      assert.strictEqual(await openInAiChat(prompt), true);
      assert.deepStrictEqual(executed, [draft]);
    });

    test('kiro opens only Kiro in VS Code even when built-in AI is disabled', async () => {
      mockConfiguration('chat', { disableAIFeatures: true });
      assert.strictEqual(await openInAiChat(prompt, 'kiro'), true);
      assert.deepStrictEqual(executed, [draft]);
    });

    test('kiro reports no chat when only other chats are available', async () => {
      available = [CLAUDE_CODE_OPEN_COMMAND, 'workbench.action.chat.open'];
      assert.strictEqual(await openInAiChat(prompt, 'kiro'), false);
      assert.deepStrictEqual(executed, []);
    });

    test('auto tries Kiro after Claude fails and before unconfigured VS Code chat', async () => {
      installed = [];
      stub.commands.executeCommand = async (...args: unknown[]) => {
        executed.push(args);
        if (args[0] === CLAUDE_CODE_OPEN_COMMAND) throw new Error('no chat view');
      };
      assert.strictEqual(await openInAiChat(prompt), true);
      assert.deepStrictEqual(executed, [[CLAUDE_CODE_OPEN_COMMAND, { prompt }], draft]);
    });
  });

  suite('openInAiChat with Devin Desktop', () => {
    const newChat = 'devin.prioritized.chat.openNewConversation';
    const insertText = 'devin.sendTextToChat';
    const originalScheme = stub.env.uriScheme;

    setup(() => {
      stub.env.uriScheme = 'devin';
      available.push(newChat, insertText, CLAUDE_CODE_OPEN_COMMAND, KIRO_OPEN_COMMAND);
    });

    teardown(() => {
      stub.env.uriScheme = originalScheme;
    });

    for (const target of ['auto', 'devin'] as const) {
      test(`${target} starts a fresh Devin conversation and inserts the entire draft`, async () => {
        const prompt = 'Fix it\n\nKeep the existing API.';
        assert.strictEqual(await openInAiChat(prompt, target), true);
        assert.deepStrictEqual(executed, [
          [newChat, false],
          [insertText, prompt],
        ]);
      });
    }

    for (const missing of [newChat, insertText]) {
      test(`devin opens no chat without ${missing}`, async () => {
        available = available.filter((id) => id !== missing);
        assert.strictEqual(await openInAiChat('Fix it', 'devin'), false);
        assert.deepStrictEqual(executed, []);
      });
    }

    test('auto tries Claude Code if Devin fails and Copilot is not installed', async () => {
      installed = [];
      stub.commands.executeCommand = async (...args: unknown[]) => {
        executed.push(args);
        if (args[0] === newChat) throw new Error('no chat view');
      };
      assert.strictEqual(await openInAiChat('Fix it'), true);
      assert.deepStrictEqual(executed, [[newChat, false], [CLAUDE_CODE_OPEN_COMMAND, { prompt: 'Fix it' }]]);
    });

    test('auto allows clipboard fallback instead of opening an uninstalled Copilot in Devin', async () => {
      installed = [];
      available = ['workbench.action.chat.open'];
      assert.strictEqual(await openInAiChat('Fix it'), false);
      assert.deepStrictEqual(executed, []);
    });
  });

  suite('instructions', () => {
    test('reads the repository file of the target file and the personal setting', async () => {
      files['/repo/.codescene/ai-prompt.md'] = 'Follow CONTRIBUTING.md.';
      mockConfiguration('codescene', { 'aiPrompt.personalInstructions': 'Explain each step.' });
      assert.deepStrictEqual(await defaultAiPromptDeps.instructions(fileInRepo), {
        repo: 'Follow CONTRIBUTING.md.',
        personal: 'Explain each step.',
      });
    });

    test('has no repository instructions outside a workspace folder or without the file', async () => {
      assert.strictEqual((await defaultAiPromptDeps.instructions('/elsewhere/a.ts')).repo, undefined);
      assert.strictEqual((await defaultAiPromptDeps.instructions(fileInRepo)).repo, undefined);
    });

    test('cuts both instructions to the maximum length and logs it', async () => {
      const long = 'x'.repeat(MAX_INSTRUCTIONS_LENGTH + 1);
      files['/repo/.codescene/ai-prompt.md'] = long;
      mockConfiguration('codescene', { 'aiPrompt.personalInstructions': long });
      const { repo, personal } = await defaultAiPromptDeps.instructions(fileInRepo);
      assert.deepStrictEqual([repo?.length, personal?.length], [MAX_INSTRUCTIONS_LENGTH, MAX_INSTRUCTIONS_LENGTH]);
      assertLogContains('warn', 'codescene.aiPrompt.personalInstructions is longer than');
    });
  });

  test('the chat target is the setting, or auto when unset or unknown', () => {
    assert.strictEqual(defaultAiPromptDeps.chatTarget(), 'auto');
    for (const value of ['copilot', 'claude-code', 'kiro', 'devin', 'clipboard'] as const) {
      mockConfiguration('codescene', { 'aiPrompt.sendToChat': value });
      assert.strictEqual(defaultAiPromptDeps.chatTarget(), value);
    }
    mockConfiguration('codescene', { 'aiPrompt.sendToChat': 'cursor' });
    assert.strictEqual(defaultAiPromptDeps.chatTarget(), 'auto');
  });

  test('a file without a review gives no review', async () => {
    assert.strictEqual(await defaultAiPromptDeps.review('/repo/missing.ts'), undefined);
  });

  test('handleAiPrompt passes the message to the handler', async () => {
    const notices: string[] = [];
    const deps: AiPromptDeps = {
      ...defaultAiPromptDeps,
      resolveGoal: () => 'goal-not-found',
      notify: (message) => notices.push(message),
      logUsage: () => {},
    };
    await handleAiPrompt({ messageType: 'copy-ai-prompt', payload: { target: { kind: 'goal', goalId: 1, path: 'a.ts' } } }, deps);
    assert.deepStrictEqual(notices, ['CodeScene could not build an AI prompt for this item.']);
  });
});

suite('AI prompt routing and docs parameters Test Suite', () => {
  const originalLogUsage = Telemetry.logUsage;
  let logged: string[];

  setup(() => {
    logged = [];
    (Telemetry as any).logUsage = (eventName: string) => logged.push(eventName);
  });

  teardown(() => {
    (Telemetry as any).logUsage = originalLogUsage;
  });

  test('the Home view hands prompt messages to the AI prompt handler', async () => {
    await handleCWFMessage({} as HomeView, {
      messageType: 'copy-ai-prompt',
      payload: { target: { kind: 'goal', goalId: 1, path: 'a.ts' } },
    });
    assert.deepStrictEqual(logged, ['ai-prompt-failed']);
  });

  test('docs parameters of a monitor issue carry the function range from the review', () => {
    const document = { uri: vscode.Uri.file('/repo/a.ts') } as vscode.TextDocument;
    const file = new FileWithIssues({ 'file-level-findings': [], 'function-level-findings': [] } as any, document);
    const range = { 'start-line': 5, 'start-column': 1, 'end-line': 20, 'end-column': 1 };
    const fnInfo = new DeltaFunctionInfo(file, { name: 'calculate', range });
    const issue = new DeltaIssue(fnInfo, { 'change-type': ChangeType.Introduced, category: 'Complex Method', description: '', line: 5 });
    const params = issueToDocsParams(issue, fnInfo);
    assert.strictEqual(params.issueInfo.fnName, 'calculate');
    assert.deepStrictEqual(params.functionRange, { function: 'calculate', range });
    assert.strictEqual(params.document, document);
  });
});
