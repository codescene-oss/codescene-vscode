import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

const repoRoot = path.resolve(__dirname, '../../..');

function getAllSourceFiles(dir: string, results: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!fullPath.includes(path.sep + 'test' + path.sep) && !fullPath.endsWith(path.sep + 'test')) {
        getAllSourceFiles(fullPath, results);
      }
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      results.push(fullPath);
    }
  }
  return results;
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

    const directRegex = /logUsage\(\s*'([^']+)'/g;
    let match: RegExpExecArray | null;
    while ((match = directRegex.exec(content)) !== null) {
      events.add(match[1]);
    }

    if (file === path.join(srcDir, 'auth', 'auth-telemetry.ts')) {
      const authOutcomeRegex = /name: '(auth\/[^']+)'/g;
      while ((match = authOutcomeRegex.exec(content)) !== null) {
        events.add(match[1]);
      }
    }

    const aiStageRegex = /logAiStage\(\s*[\w.]+,\s*([^,)]+)/g;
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

    const panelStageRegex = /logPanelStage\(\s*[\w.]+,\s*([^,)]+)/g;
    while ((match = panelStageRegex.exec(content)) !== null) {
      const arg = match[1];
      const stageRegex = /'([a-z-]+)'/g;
      let stageMatch: RegExpExecArray | null;
      while ((stageMatch = stageRegex.exec(arg)) !== null) {
        const stage = stageMatch[1];
        events.add(`ai/refactor/${stage}`);
      }
    }

    const nonLiteralRegex = /logUsage\(\s*([^'"\s,)]+)/g;
    while ((match = nonLiteralRegex.exec(content)) !== null) {
      const normalizedFile = path.normalize(file);
      if (!allowedNonLiteralFiles.includes(normalizedFile)) {
        violations.push(`${relativePath}: non-literal logUsage call`);
      }
    }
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
