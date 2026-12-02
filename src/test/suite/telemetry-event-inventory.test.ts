import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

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
  const regex = /name: '(auth\/[^']+)'/g;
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
        events.add(`ai/fix-task/${stage}`);
      } else {
        events.add(`ai/refactor/${stage}`);
        events.add(`ai/fix-task/${stage}`);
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
      events.add(`ai/refactor/${stageMatch[1]}`);
    }
  }
}

function checkNonLiteralLogUsage(content: string, file: string, relativePath: string, allowedFiles: string[], violations: string[]): void {
  const regex = /logUsage\(\s*([^'"\s,)]+)/g;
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

    if (file === path.join(srcDir, 'auth', 'auth-telemetry.ts')) {
      extractAuthOutcomeEvents(content, events);
    }

    extractAiStageEvents(content, file, events);
    extractPanelStageEvents(content, events);
    checkNonLiteralLogUsage(content, file, relativePath, allowedNonLiteralFiles, violations);
  }

  return { events: Array.from(events).sort(), violations };
}

const EXPECTED = [
  'session/started',
  'session/ended',
  'auth/sign-in-started',
  'auth/sign-in-completed',
  'auth/sign-in-cancelled',
  'auth/sign-in-failed',
  'auth/reauthorize-started',
  'auth/reauthorize-failed',
  'auth/sign-out',
  'auth/pat-set',
  'auth/pat-removed',
  'code-health-monitor/visibility',
  'code-health-monitor/open-settings',
  'code-health-monitor/open-link',
  'code-health-rules/create-template',
  'code-health-rules/check',
  'docs/open-interactive-panel',
  'docs/open-code-health',
  ...['requested', 'agent-invoked', 'suggestion-produced', 'no-suggestion', 'cancelled', 'failed', 'presented', 'diff-shown', 'copied', 'applied', 'discarded'].map(
    (s) => `ai/refactor/${s}`
  ),
  ...['requested', 'agent-invoked', 'suggestion-produced', 'no-suggestion', 'cancelled', 'failed', 'applied', 'undone'].map((s) => `ai/fix-task/${s}`),
].sort();

suite('Telemetry event inventory', () => {
  test('extracts exactly the expected set of event names', () => {
    const { events } = extractEventNames();
    assert.deepStrictEqual(events, EXPECTED);
  });

  test('the guard allows non-literal call sites only in the telemetry plumbing', () => {
    const { violations } = extractEventNames();
    assert.deepStrictEqual(violations, []);
  });
});
