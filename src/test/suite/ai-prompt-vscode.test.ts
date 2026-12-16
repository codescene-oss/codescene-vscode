import * as assert from 'assert';
import vscode from 'vscode';
import { defaultAiPromptDeps, handleAiPrompt, openInAiChat } from '../../ai-prompt/index';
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
  const original = {
    executeCommand: stub.commands.executeCommand,
    getCommands: stub.commands.getCommands,
    getWorkspaceFolder: stub.workspace.getWorkspaceFolder,
    fs: stub.workspace.fs,
  };

  setup(() => {
    executed = [];
    available = ['workbench.action.chat.open', 'workbench.action.chat.newChat'];
    files = {};
    resetCapturedLogs();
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

  test('the chat target is the clipboard only when set to it', () => {
    assert.strictEqual(defaultAiPromptDeps.chatTarget(), 'auto');
    mockConfiguration('codescene', { 'aiPrompt.sendToChat': 'clipboard' });
    assert.strictEqual(defaultAiPromptDeps.chatTarget(), 'clipboard');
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
