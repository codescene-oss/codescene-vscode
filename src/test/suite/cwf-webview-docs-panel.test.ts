import * as assert from 'assert';
import * as vscode from 'vscode';
import { CodeSceneCWFDocsTabPanel } from '../../codescene-tab/webview/documentation/cwf-webview-docs-panel';
import { CsExtensionState } from '../../cs-extension-state';
import { InteractiveDocsParams } from '../../documentation/commands';
import { TestTextDocument } from '../mocks/test-text-document';
import { createMockExtensionContext } from '../mocks/mock-extension-context';
import {
  getWebviewMessageHandler,
  resetWebviewPanelMocks,
} from '../setup';
import { initExtensionId } from '../../extension-id';
import Telemetry from '../../telemetry';

function resetDocsPanel() {
  const panelClass = CodeSceneCWFDocsTabPanel as unknown as { _instance?: CodeSceneCWFDocsTabPanel };
  panelClass._instance?.dispose();
  panelClass._instance = undefined;
}

function createDocsParams(): InteractiveDocsParams {
  const document = new TestTextDocument('/test/sample.cpp', 'int main() {}', 'cpp');
  return {
    document,
    issueInfo: { category: 'Complex Method' },
  };
}

suite('CodeSceneCWFDocsTabPanel Test Suite', () => {
  let mockContext: ReturnType<typeof createMockExtensionContext>;
  let originalExecuteCommand: typeof vscode.commands.executeCommand;
  const executedCommands: { command: string; args: unknown[] }[] = [];
  let originalLogUsage: typeof Telemetry.logUsage;
  const logged: Array<{ name: string }> = [];

  setup(() => {
    resetWebviewPanelMocks();
    resetDocsPanel();
    mockContext = createMockExtensionContext('/test/docs-panel');
    initExtensionId({ extension: { id: 'CodeScene.codescene-vscode' } } as vscode.ExtensionContext);
    CsExtensionState.init(mockContext);

    originalExecuteCommand = vscode.commands.executeCommand;
    executedCommands.length = 0;
    vscode.commands.executeCommand = ((command: string, ...args: unknown[]) => {
      executedCommands.push({ command, args });
      if (command === 'workbench.action.openWorkspaceSettings') {
        return Promise.reject(new Error('No workspace settings'));
      }
      return Promise.resolve(undefined);
    }) as typeof vscode.commands.executeCommand;

    logged.length = 0;
    originalLogUsage = Telemetry.logUsage.bind(Telemetry);
    Telemetry.logUsage = function (name: string, data?: Record<string, unknown>) {
      logged.push({ name });
      return originalLogUsage(name, data);
    };
  });

  teardown(() => {
    resetDocsPanel();
    resetWebviewPanelMocks();
    vscode.commands.executeCommand = originalExecuteCommand;
    Telemetry.logUsage = originalLogUsage;
  });

  function primeDocsPanel() {
    const panel = CodeSceneCWFDocsTabPanel.instance as any;
    panel.state = createDocsParams();
  }

  test('open-settings uses workspace settings when available', async () => {
    vscode.commands.executeCommand = ((command: string, ...args: unknown[]) => {
      executedCommands.push({ command, args });
      return Promise.resolve(undefined);
    }) as typeof vscode.commands.executeCommand;

    primeDocsPanel();
    const handler = getWebviewMessageHandler();
    assert.ok(handler, 'Expected webview message handler');

    await handler!({ messageType: 'open-settings' });

    assert.ok(
      executedCommands.some((c) => c.command === 'workbench.action.openWorkspaceSettings'),
      'Expected workspace settings command'
    );
    assert.strictEqual(executedCommands[0].args[0], '@ext:CodeScene.codescene-vscode');
  });

  test('prompt messages go to the AI prompt handler', async () => {
    primeDocsPanel();
    const handler = getWebviewMessageHandler();
    await handler!({ messageType: 'copy-ai-prompt', payload: { target: { kind: 'goal', goalId: 1, path: 'a.ts' } } });

    assert.deepStrictEqual(logged.map((e) => e.name), ['ai-prompt-failed']);
  });

  test('open-settings reports code-health-monitor-open-settings', async () => {
    primeDocsPanel();
    const handler = getWebviewMessageHandler();
    await handler!({ messageType: 'open-settings' });

    assert.deepStrictEqual(logged.map((e) => e.name), ['code-health-monitor-open-settings']);
  });

  test('open-settings falls back to user settings when workspace settings fail', async () => {
    primeDocsPanel();
    const handler = getWebviewMessageHandler();
    assert.ok(handler, 'Expected webview message handler');

    await handler!({ messageType: 'open-settings' });

    assert.ok(
      executedCommands.some((c) => c.command === 'workbench.action.openWorkspaceSettings'),
      'Expected workspace settings attempt'
    );
    assert.ok(
      executedCommands.some((c) => c.command === 'workbench.action.openSettings'),
      'Expected fallback to user settings'
    );
  });
});
