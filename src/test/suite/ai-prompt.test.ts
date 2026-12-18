import * as assert from 'assert';
import * as path from 'path';
import type { AiPromptMessage, AiPromptPayload } from '../../centralized-webview-framework/types/messages';
import type { Review } from '../../devtools-api/review-model';
import type { GoalPromptTarget } from '../../objectives/goal-prompt-target';
import { handleAiPromptMessage, promptFor, type AiPromptDeps, type ChatTarget } from '../../ai-prompt/ai-prompt-messages';
import { buildPrompt } from '../../ai-prompt/prompt-builder';
import { capInstructions, MAX_INSTRUCTIONS_LENGTH } from '../../ai-prompt/instructions';
import { validate } from '../contract/contract';

const repoRoot = path.join('C:', 'repo');
const fileName = path.join(repoRoot, 'src', 'orders.ts');

const range = (start: number, end = start + 10) => ({
  'start-line': start,
  'start-column': 1,
  'end-line': end,
  'end-column': 1,
});

const review: Review = {
  'raw-score': '',
  score: 6.1,
  'file-level-code-smells': [{ category: 'Low Cohesion', details: '4 groups', 'highlight-range': range(1) }],
  'function-level-code-smells': [
    {
      function: 'calculateTotals',
      range: range(42, 118),
      'code-smells': [
        { category: 'Complex Method', details: 'cc = 14', 'highlight-range': range(42) },
        { category: 'Bumpy Road Ahead', details: '3 bumps', 'highlight-range': range(50) },
      ],
    },
    {
      function: 'parseOrder',
      range: range(130),
      'code-smells': [{ category: 'Large Method', details: '120 lines', 'highlight-range': range(130) }],
    },
  ],
} as unknown as Review;

const fnTarget = {
  kind: 'function' as const,
  fileName,
  fn: { name: 'calculateTotals', range: { startLine: 42, startColumn: 1, endLine: 118, endColumn: 1 } },
};

const guidance = [
  { category: 'Complex Method', guidance: 'Use EXTRACT FUNCTION.' },
  { category: 'Deep, Nested Complexity', guidance: 'Flatten the nesting.' },
  { category: 'Low Cohesion', guidance: 'Split the module.' },
];

suite('AI prompt Test Suite', () => {
  let goal: GoalPromptTarget | string;
  let chatAvailable: boolean;
  let chatTarget: ChatTarget;
  let chats: string[];
  let chatTargets: string[];
  let copies: string[];
  let notices: string[];
  let usage: [string, Record<string, unknown>][];
  let deps: AiPromptDeps;

  setup(() => {
    goal = 'goal-not-found';
    chatAvailable = true;
    chatTarget = 'auto';
    chats = [];
    chatTargets = [];
    copies = [];
    notices = [];
    usage = [];
    deps = {
      review: () => Promise.resolve(review),
      resolveGoal: () => goal,
      relativePath: (fsPath) => path.relative(repoRoot, fsPath).split(path.sep).join('/'),
      instructions: () => Promise.resolve({ repo: 'Follow CONTRIBUTING.md.', personal: 'Explain each step.' }),
      chatTarget: () => chatTarget,
      openChat: (prompt, target) => {
        chats.push(prompt);
        chatTargets.push(target);
        return Promise.resolve(chatAvailable);
      },
      copy: (prompt) => {
        copies.push(prompt);
        return Promise.resolve();
      },
      notify: (message) => notices.push(message),
      log: () => {},
      logUsage: (eventName, data) => usage.push([eventName, data]),
    };
  });

  const prompt = async (payload: AiPromptPayload) => (await promptFor(payload, deps)) ?? '';

  test('a function prompt names the file, function, smells, guidance and custom instructions', async () => {
    const text = await prompt({
      target: fnTarget,
      smells: [{ category: 'Complex Method', details: 'cc = 14', line: 42, guidance: 'Use EXTRACT FUNCTION.' }],
    });
    [
      '#file:src/orders.ts, function `calculateTotals` (lines 42-118)',
      '- Complex Method (line 42): cc = 14',
      '    Use EXTRACT FUNCTION.',
      'Repository instructions:\nFollow CONTRIBUTING.md.\n\nPersonal instructions:\nExplain each step.',
    ].forEach((expected) => assert.ok(text.includes(expected), `missing "${expected}" in:\n${text}`));
  });

  test('the instructions are looked up for the file of the prompt', async () => {
    const asked: string[] = [];
    deps.instructions = (fsPath) => {
      asked.push(fsPath);
      return Promise.resolve({});
    };
    await prompt({ target: fnTarget });
    assert.deepStrictEqual(asked, [fileName]);
  });

  test('long instructions are cut off and logged', () => {
    const logged: string[] = [];
    const text = capInstructions('x'.repeat(MAX_INSTRUCTIONS_LENGTH + 10), 'ai-prompt.md', (m) => logged.push(m));
    assert.strictEqual(text.length, MAX_INSTRUCTIONS_LENGTH);
    assert.strictEqual(logged.length, 1);
    assert.strictEqual(capInstructions('short', 'ai-prompt.md', (m) => logged.push(m)), 'short');
    assert.strictEqual(logged.length, 1);
  });

  [
    {
      what: 'smells without details are filled in from the review of that function',
      payload: { target: fnTarget, smells: [{ category: 'Complex Method', guidance: 'Use EXTRACT FUNCTION.' }] },
      present: ['Complex Method (line 42): cc = 14', 'Use EXTRACT FUNCTION.'],
      absent: ['Bumpy Road Ahead', 'Large Method', 'Low Cohesion'],
    },
    {
      what: 'a function prompt without smells takes all smells of that function',
      payload: { target: fnTarget },
      present: ['Complex Method (line 42)', 'Bumpy Road Ahead (line 50)'],
      absent: ['Large Method', 'Low Cohesion'],
    },
    {
      what: 'a file prompt without smells takes the whole review',
      payload: { target: { kind: 'file' as const, fileName } },
      present: ['#file:src/orders.ts.', 'Low Cohesion (line 1): 4 groups', 'Large Method'],
      absent: ['function `'],
    },
  ].forEach(({ what, payload, present, absent }) => {
    test(what, async () => {
      const text = await prompt(payload);
      present.forEach((expected) => assert.ok(text.includes(expected), `missing "${expected}" in:\n${text}`));
      absent.forEach((unexpected) => assert.ok(!text.includes(unexpected), `unexpected "${unexpected}" in:\n${text}`));
    });
  });

  test('a finding goal prompt names the issues with guidance and why it matters', async () => {
    goal = {
      target: { goalId: 7, repoRoot, path: 'src/orders.ts', finding: { function: 'calculateTotals', issues: ['Deep, Nested Complexity'], line: 42 } },
      why: 'This hotspot changes every week.',
    };
    const text = await prompt({ target: { kind: 'goal', goalId: 7, path: 'src/orders.ts' }, smellGuidance: guidance });
    [
      'Help me fix the CodeScene Goal for #file:src/orders.ts, function `calculateTotals` (line 42).',
      'Why it matters: This hotspot changes every week.',
      '- Deep, Nested Complexity (line 42)',
      'Flatten the nesting.',
    ].forEach((expected) => assert.ok(text.includes(expected), `missing "${expected}" in:\n${text}`));
  });

  test('a score goal prompt names the target and the current smells of the file', async () => {
    goal = {
      target: { goalId: 8, repoRoot, path: 'src/orders.ts', metricId: 'code-health', operator: '>=', target: 9, baseline: 6.1 },
    };
    const text = await prompt({ target: { kind: 'goal', goalId: 8, path: 'src/orders.ts' }, smellGuidance: guidance });
    [
      'code-health must be >= 9 (currently 6.1)',
      '- Complex Method (line 42): cc = 14',
      'Use EXTRACT FUNCTION.',
      '- Low Cohesion (line 1): 4 groups',
      'Split the module.',
    ].forEach((expected) => assert.ok(text.includes(expected), `missing "${expected}" in:\n${text}`));
  });

  test('an unresolvable goal gives no prompt and tells the user', async () => {
    await handleAiPromptMessage(
      { messageType: 'copy-ai-prompt', payload: { target: { kind: 'goal', goalId: 1, path: 'x.ts' } } },
      deps
    );
    assert.deepStrictEqual(copies, []);
    assert.strictEqual(notices.length, 1);
    assert.deepStrictEqual(usage, [['ai-prompt-failed', { target: 'goal', reason: 'goal-not-found' }]]);
    validate('telemetry-events.json', usage[0][0], usage[0][1]);
  });

  const message = (messageType: AiPromptMessage['messageType']): AiPromptMessage => ({
    messageType,
    payload: { target: fnTarget },
  });

  const sent = { target: 'function', 'smell-count': 2, 'has-repo-instructions': true, 'has-personal-instructions': true };

  [
    { what: 'open-ai-chat opens the chat', type: 'open-ai-chat' as const, chat: true, chats: 1, copies: 0, notices: 0, event: ['ai-prompt-sent-to-chat', sent] },
    { what: 'open-ai-chat copies when no chat is available', type: 'open-ai-chat' as const, chat: false, chats: 1, copies: 1, notices: 1, event: ['ai-prompt-copied', { ...sent, reason: 'no-chat' }] },
    { what: 'copy-ai-prompt only copies', type: 'copy-ai-prompt' as const, chat: true, chats: 0, copies: 1, notices: 1, event: ['ai-prompt-copied', { ...sent, reason: 'requested' }] },
    { what: 'open-ai-chat only copies when set to the clipboard', type: 'open-ai-chat' as const, chat: true, target: 'clipboard' as const, chats: 0, copies: 1, notices: 1, event: ['ai-prompt-copied', { ...sent, reason: 'setting' }] },
  ].forEach((c) => {
    test(c.what, async () => {
      chatAvailable = c.chat;
      chatTarget = c.target ?? 'auto';
      await handleAiPromptMessage(message(c.type), deps);
      assert.deepStrictEqual([chats.length, copies.length, notices.length], [c.chats, c.copies, c.notices]);
      assert.deepStrictEqual(usage, [c.event]);
      validate('telemetry-events.json', usage[0][0], usage[0][1]);
    });
  });

  test('open-ai-chat passes the chosen chat to the chat opener', async () => {
    chatTarget = 'claude-code';
    await handleAiPromptMessage(message('open-ai-chat'), deps);
    assert.deepStrictEqual(chatTargets, ['claude-code']);
    assert.deepStrictEqual(usage, [['ai-prompt-sent-to-chat', sent]]);
  });

  test('blank custom instructions count as none in the telemetry', async () => {
    deps.instructions = () => Promise.resolve({ repo: '  ', personal: '' });
    await handleAiPromptMessage(message('copy-ai-prompt'), deps);
    assert.deepStrictEqual(usage[0][1], { ...sent, 'has-repo-instructions': false, 'has-personal-instructions': false, reason: 'requested' });
  });

  test('the guidance of a category is given once, after all its smells', () => {
    const text = buildPrompt({
      filePath: 'a.ts',
      smells: [
        { category: 'Complex Method', line: 3, guidance: 'Use EXTRACT FUNCTION.' },
        { category: 'Large Method', line: 9 },
        { category: 'Complex Method', line: 20, guidance: 'Use EXTRACT FUNCTION.' },
      ],
    });
    assert.strictEqual(text.split('Use EXTRACT FUNCTION.').length - 1, 1);
    assert.ok(
      text.includes(
        [
          '- Complex Method (line 3)',
          '- Complex Method (line 20)',
          '  CodeScene guidance:',
          '    Use EXTRACT FUNCTION.',
          '- Large Method (line 9)',
        ].join('\n')
      ),
      text
    );
  });

  test('repeated smells are listed once and custom instructions are optional', () => {
    const smell = { category: 'Complex Method', line: 3 };
    const text = buildPrompt({ filePath: 'a.ts', smells: [smell, smell] });
    assert.strictEqual(text.split('Complex Method').length - 1, 1);
    assert.ok(!text.includes('Repository instructions'));
    assert.ok(!text.includes('Personal instructions'));
  });
});
