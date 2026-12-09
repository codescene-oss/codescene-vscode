import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { schemaDefinitions } from '../contract/contract';

const repoRoot = path.resolve(__dirname, '../../..');

function isTestDirectory(fullPath: string): boolean {
  return fullPath.includes(path.sep + 'test' + path.sep) || fullPath.endsWith(path.sep + 'test');
}

function isSourceFile(name: string): boolean {
  return name.endsWith('.ts') && !name.endsWith('.d.ts');
}

function getAllSourceFiles(dir: string, results: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory() && !isTestDirectory(fullPath)) {
      getAllSourceFiles(fullPath, results);
    } else if (entry.isFile() && isSourceFile(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractDirectLogUsageCalls(content: string, events: Set<string>): void {
  const regex = /logUsage\(\s*'([^']+)'/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    events.add(match[1]);
  }
}

function extractAuthOutcomeEvents(content: string, events: Set<string>): void {
  const regex = /name: '(auth-[^']+)'/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    events.add(match[1]);
  }
}

function extractAiStageEvents(content: string, file: string, events: Set<string>): void {
  const aiStageRegex = /logAiStage\(\s*[\w.]+,\s*([^,)]+)/g;
  let match: RegExpExecArray | null;
  while ((match = aiStageRegex.exec(content)) !== null) {
    const arg = match[1];
    const stageRegex = /'([a-z-]+)'/g;
    let stageMatch: RegExpExecArray | null;
    while ((stageMatch = stageRegex.exec(arg)) !== null) {
      const stage = stageMatch[1];
      const isGoalFix = file.endsWith(path.normalize('refactoring/goal-fix.ts'));
      if (isGoalFix) {
        events.add(`ai-fix-task-${stage}`);
      } else {
        events.add(`ai-refactor-${stage}`);
        events.add(`ai-fix-task-${stage}`);
      }
    }
  }
}

function extractPanelStageEvents(content: string, events: Set<string>): void {
  const panelStageRegex = /logPanelStage\(\s*[\w.]+,\s*([^,)]+)/g;
  let match: RegExpExecArray | null;
  while ((match = panelStageRegex.exec(content)) !== null) {
    const arg = match[1];
    const stageRegex = /'([a-z-]+)'/g;
    let stageMatch: RegExpExecArray | null;
    while ((stageMatch = stageRegex.exec(arg)) !== null) {
      events.add(`ai-refactor-${stageMatch[1]}`);
    }
  }
}

function extractSessionStarted(content: string, events: Set<string>): void {
  const match = /const SESSION_STARTED = '([^']+)'/.exec(content);
  if (match) events.add(match[1]);
}

function checkNonLiteralLogUsage(content: string, file: string, relativePath: string, allowedFiles: string[], violations: string[]): void {
  const regex = /logUsage\(\s*([^'\s,)]+)/g;
  while (regex.exec(content) !== null) {
    const normalizedFile = path.normalize(file);
    if (!allowedFiles.includes(normalizedFile)) {
      violations.push(`${relativePath}: non-literal logUsage call`);
    }
  }
}

function extractEventNames(): { events: string[]; violations: string[] } {
  const srcDir = path.join(repoRoot, 'src');
  const files = getAllSourceFiles(srcDir);
  const events = new Set<string>();
  const violations: string[] = [];

  const allowedNonLiteralFiles = [
    path.join(srcDir, 'telemetry.ts'),
    path.join(srcDir, 'auth', 'auth-feature.ts'),
    path.join(srcDir, 'auth', 'auth-service.ts'),
    path.join(srcDir, 'refactoring', 'ai-telemetry.ts'),
  ].map((p) => path.normalize(p));

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const relativePath = path.relative(srcDir, file);

    extractDirectLogUsageCalls(content, events);
    extractSessionStarted(content, events);

    if (file === path.join(srcDir, 'auth', 'auth-telemetry.ts')) {
      extractAuthOutcomeEvents(content, events);
    }

    extractAiStageEvents(content, file, events);
    extractPanelStageEvents(content, events);
    checkNonLiteralLogUsage(content, file, relativePath, allowedNonLiteralFiles, violations);
  }

  return { events: Array.from(events).sort(), violations };
}

const AI_REFACTOR_STAGES = ['requested', 'agent-invoked', 'suggestion-produced', 'no-suggestion', 'cancelled', 'failed', 'presented', 'diff-shown', 'copied', 'applied', 'discarded'];
const AI_FIX_TASK_STAGES = ['requested', 'agent-invoked', 'suggestion-produced', 'no-suggestion', 'cancelled', 'failed', 'applied', 'undone'];

/** The name each event had on the wire before it was sent by its catalog name, and that catalog name. */
const RENAMED: Array<[string, string]> = [
  ['vscode/session/started', 'session-started'],
  ['vscode/session/ended', 'session-ended'],
  ['vscode/auth/sign-in-started', 'auth-sign-in-started'],
  ['vscode/auth/sign-in-completed', 'auth-sign-in-completed'],
  ['vscode/auth/sign-in-cancelled', 'auth-sign-in-cancelled'],
  ['vscode/auth/sign-in-failed', 'auth-sign-in-failed'],
  ['vscode/auth/reauthorize-started', 'auth-reauthorize-started'],
  ['vscode/auth/reauthorize-failed', 'auth-reauthorize-failed'],
  ['vscode/auth/sign-out', 'auth-sign-out'],
  ['vscode/auth/pat-set', 'auth-pat-set'],
  ['vscode/auth/pat-removed', 'auth-pat-removed'],
  ['vscode/code-health-monitor/visibility', 'code-health-monitor-visibility'],
  ['vscode/code-health-monitor/open-settings', 'code-health-monitor-open-settings'],
  ['vscode/code-health-monitor/open-link', 'code-health-monitor-open-link'],
  ['vscode/code-health-rules/create-template', 'code-health-rules-create-template'],
  ['vscode/code-health-rules/check', 'code-health-rules-check'],
  ['vscode/docs/open-interactive-panel', 'docs-open-interactive-panel'],
  ['vscode/docs/open-code-health', 'docs-open-code-health'],
  ...AI_REFACTOR_STAGES.map((s): [string, string] => [`vscode/ai/refactor/${s}`, `ai-refactor-${s}`]),
  ...AI_FIX_TASK_STAGES.map((s): [string, string] => [`vscode/ai/fix-task/${s}`, `ai-fix-task-${s}`]),
];

const EXPECTED = RENAMED.map(([, name]) => name).sort();

/** cs-ide's stored name of a catalog name (codescene.devtools.ide.telemetry-names/wire-name). */
function storedName(eventName: string): string {
  return `ide-vscode-${eventName}`;
}

/** cs-ide's stored name of an old `vscode/<domain>/<action>` name, through its legacy mapping. */
function legacyStoredName(oldName: string): string {
  const [editor, ...rest] = oldName.split('/');
  assert.strictEqual(editor, 'vscode');
  return storedName(rest.join('-'));
}

suite('Telemetry event inventory', () => {
  test('extracts exactly the expected set of event names', () => {
    const { events } = extractEventNames();
    assert.deepStrictEqual(events, EXPECTED);
  });

  test('every event sent is a catalog key, and every catalog event is sent', () => {
    const catalog = Object.keys(schemaDefinitions('telemetry-events.json')).sort();
    assert.deepStrictEqual(EXPECTED, catalog);
  });

  test('every event name is in the catalog key format', () => {
    for (const name of EXPECTED) assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  test('a renamed event keeps the name cs-ide stores it under', () => {
    for (const [oldName, name] of RENAMED) {
      assert.strictEqual(storedName(name), legacyStoredName(oldName), `${oldName} -> ${name}`);
    }
  });

  test('the guard allows non-literal call sites only in the telemetry plumbing', () => {
    const { violations } = extractEventNames();
    assert.deepStrictEqual(violations, []);
  });
});
