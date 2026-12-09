import * as assert from 'assert';
import * as vscode from 'vscode';
import { register } from '../../documentation/commands';
import Telemetry from '../../telemetry';
import { CodeSceneCWFDocsTabPanel } from '../../codescene-tab/webview/documentation/cwf-webview-docs-panel';

suite('docs commands telemetry', () => {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const logged: { eventName: string; eventData?: any }[] = [];
  const originalRegister = vscode.commands.registerCommand;
  const originalLogUsage = Telemetry.logUsage;
  const originalShow = CodeSceneCWFDocsTabPanel.show;
  const originalOpenTextDocument = vscode.workspace.openTextDocument;

  setup(() => {
    (vscode.commands as any).registerCommand = (id: string, handler: (...args: any[]) => unknown) => {
      handlers.set(id, handler);
      return { dispose: () => {} };
    };
    (Telemetry as any).logUsage = (eventName: string, eventData?: any) => {
      logged.push({ eventName, eventData });
    };
    (CodeSceneCWFDocsTabPanel as any).show = () => {};
    register({ subscriptions: [] } as unknown as vscode.ExtensionContext);
  });

  teardown(() => {
    (vscode.commands as any).registerCommand = originalRegister;
    (Telemetry as any).logUsage = originalLogUsage;
    (CodeSceneCWFDocsTabPanel as any).show = originalShow;
    (vscode.workspace as any).openTextDocument = originalOpenTextDocument;
    handlers.clear();
    logged.length = 0;
  });

  test('openInteractiveDocsPanel sends unknown when it gets no issue info', () => {
    handlers.get('codescene.openInteractiveDocsPanel')!(undefined, 'codelens (review)');

    assert.deepStrictEqual(logged, [
      { eventName: 'docs-open-interactive-panel', eventData: { source: 'codelens (review)', category: 'unknown' } },
    ]);
  });

  test('openInteractiveDocsFromDiagnosticTarget sends the diagnostic category before opening the document', async () => {
    const openFailed = new Error('document not available');
    (vscode.workspace as any).openTextDocument = async () => {
      throw openFailed;
    };

    await assert.rejects(
      async () =>
        handlers.get('codescene.openInteractiveDocsFromDiagnosticTarget')!({
          category: 'Complex Method',
          lineNo: 0,
          charNo: 0,
          documentUri: vscode.Uri.file('/not-open.ts'),
        }),
      openFailed,
    );

    assert.deepStrictEqual(logged, [
      {
        eventName: 'docs-open-interactive-panel',
        eventData: { source: 'diagnostic-item', category: 'Complex Method' },
      },
    ]);
  });
});
