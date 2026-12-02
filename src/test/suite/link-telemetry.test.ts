import * as assert from 'assert';
import * as vm from 'vm';
import Telemetry from '../../telemetry';
import {
  ALLOWED_LINK_HOSTS,
  allowedLinkHost,
  linkClickScript,
  recordLinkClick,
} from '../../centralized-webview-framework/link-telemetry';

suite('Link telemetry', () => {
  test('ALLOWED_LINK_HOSTS is the shared list', () => {
    assert.deepStrictEqual(ALLOWED_LINK_HOSTS, [
      'refactoring.com',
      'en.wikipedia.org',
      'codescene.io',
      'codescene.com',
      'blog.ploeh.dk',
      'supporthub.codescene.com',
      'forms.clickup.com',
      'helpcenter.codescene.com',
    ]);
  });

  suite('allowedLinkHost', () => {
    const testCases = [
      { url: 'https://codescene.io/docs', expected: 'codescene.io' },
      { url: 'https://www.codescene.com/x', expected: 'www.codescene.com' },
      { url: 'https://CodeScene.IO/x', expected: 'codescene.io' },
      { url: 'https://en.wikipedia.org/wiki/Cohesion', expected: 'en.wikipedia.org' },
      { url: 'https://blog.ploeh.dk/any/other/path', expected: 'blog.ploeh.dk' },
      { url: 'https://refactoring.com/catalog/', expected: 'refactoring.com' },
      { url: 'https://supporthub.codescene.com/a', expected: 'supporthub.codescene.com' },
      { url: 'https://forms.clickup.com/f', expected: 'forms.clickup.com' },
      { url: 'https://helpcenter.codescene.com/a', expected: 'helpcenter.codescene.com' },
      { url: 'https://codescene.io:8443/', expected: 'codescene.io' },
      { url: 'http://codescene.io', expected: undefined },
      { url: 'https://evilcodescene.io', expected: undefined },
      { url: 'https://codescene.io.evil.com', expected: undefined },
      { url: 'https://codescene.io./', expected: undefined },
      { url: 'https://user:pw@codescene.io', expected: undefined },
      { url: 'https://github.com/x', expected: undefined },
      { url: 'mailto:support@codescene.com', expected: undefined },
      { url: 'command:codescene.openCodeHealthDocs', expected: undefined },
      { url: 'vscode-webview://abc/index.html#', expected: undefined },
      { url: 'not a url', expected: undefined },
      { url: '', expected: undefined },
    ];

    for (const { url, expected } of testCases) {
      test(`${url} -> ${expected}`, () => {
        assert.strictEqual(allowedLinkHost(url), expected);
      });
    }
  });

  suite('recordLinkClick', () => {
    let logged: Array<{ name: string; data?: Record<string, unknown> }>;
    let originalLogUsage: typeof Telemetry.logUsage;

    setup(() => {
      logged = [];
      originalLogUsage = Telemetry.logUsage.bind(Telemetry);
      Telemetry.logUsage = function (name: string, data?: Record<string, unknown>) {
        logged.push(data ? { name, data } : { name });
        return originalLogUsage(name, data);
      };
    });

    teardown(() => {
      Telemetry.logUsage = originalLogUsage;
    });

    const testCases = [
      {
        message: { messageType: 'open-link', payload: { url: 'https://codescene.io/docs' } },
        expectedReturn: true,
        expectedLogged: [{ name: 'code-health-monitor/open-link', data: { host: 'codescene.io' } }],
      },
      {
        message: { messageType: 'open-link', payload: { url: 'https://github.com/x' } },
        expectedReturn: true,
        expectedLogged: [],
      },
      {
        message: { messageType: 'open-link', payload: {} },
        expectedReturn: true,
        expectedLogged: [],
      },
      {
        message: { messageType: 'open-settings' },
        expectedReturn: false,
        expectedLogged: [],
      },
      {
        message: undefined,
        expectedReturn: false,
        expectedLogged: [],
      },
    ];

    for (const { message, expectedReturn, expectedLogged } of testCases) {
      test(`${JSON.stringify(message)} -> ${expectedReturn}, ${JSON.stringify(expectedLogged)}`, () => {
        logged.length = 0;
        const result = recordLinkClick(message);
        assert.strictEqual(result, expectedReturn);
        assert.deepStrictEqual(logged, expectedLogged);
      });
    }
  });
});

suite('Link click script', () => {
  type Listener = { type: string; fn: (event: unknown) => void; options: unknown };

  function runScript(withApi = true) {
    const listeners: Listener[] = [];
    const posted: unknown[] = [];
    const api = { postMessage: (message: unknown) => posted.push(JSON.parse(JSON.stringify(message))) };
    let originalCalls = 0;
    const original = () => {
      originalCalls++;
      if (originalCalls > 1) {
        throw new Error('An instance of the VS Code API has already been acquired');
      }
      return api;
    };
    const sandbox: Record<string, unknown> = {
      addEventListener: (type: string, fn: (event: unknown) => void, options: unknown) =>
        listeners.push({ type, fn, options }),
    };
    sandbox.window = sandbox;
    if (withApi) {
      sandbox.acquireVsCodeApi = original;
    }
    vm.runInNewContext(linkClickScript, sandbox);
    return { listeners, posted, api, sandbox, originalCalls: () => originalCalls };
  }

  const span = { tagName: 'SPAN' };
  const body = { tagName: 'BODY' };

  const clickCases = [
    {
      name: 'trusted anchor click posts open-link',
      isTrusted: true,
      path: [span, { tagName: 'A', href: 'https://codescene.io/docs' }, body],
      expected: [{ messageType: 'open-link', payload: { url: 'https://codescene.io/docs' } }],
    },
    {
      name: 'untrusted click is ignored',
      isTrusted: false,
      path: [span, { tagName: 'A', href: 'https://codescene.io/docs' }, body],
      expected: [],
    },
    {
      name: 'click outside an anchor is ignored',
      isTrusted: true,
      path: [span, body],
      expected: [],
    },
    {
      name: 'anchor without href is ignored',
      isTrusted: true,
      path: [span, { tagName: 'A', href: '' }, body],
      expected: [],
    },
    {
      name: 'SVG anchor posts its baseVal',
      isTrusted: true,
      path: [span, { tagName: 'a', href: { baseVal: 'https://refactoring.com/' } }, body],
      expected: [{ messageType: 'open-link', payload: { url: 'https://refactoring.com/' } }],
    },
  ];

  for (const { name, isTrusted, path, expected } of clickCases) {
    test(name, () => {
      const { listeners, posted } = runScript();
      let preventDefaultCalls = 0;
      let stopPropagationCalls = 0;
      const event = {
        isTrusted,
        composedPath: () => path,
        preventDefault: () => preventDefaultCalls++,
        stopPropagation: () => stopPropagationCalls++,
      };

      listeners.filter((l) => l.type === 'click').forEach((l) => l.fn(event));

      assert.deepStrictEqual(posted, expected);
      assert.strictEqual(preventDefaultCalls, 0);
      assert.strictEqual(stopPropagationCalls, 0);
    });
  }

  test('registers one bubble-phase click listener on window', () => {
    const { listeners } = runScript();
    assert.deepStrictEqual(
      listeners.map((l) => [l.type, !!l.options]),
      [['click', false]],
    );
  });

  test('CWF can still acquire the API', () => {
    const { listeners, posted, api, sandbox, originalCalls } = runScript();

    const acquired = (sandbox.acquireVsCodeApi as () => unknown)();
    listeners[0].fn({
      isTrusted: true,
      composedPath: () => [{ tagName: 'A', href: 'https://codescene.io/docs' }],
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });

    assert.strictEqual(acquired, api);
    assert.deepStrictEqual(posted, [{ messageType: 'open-link', payload: { url: 'https://codescene.io/docs' } }]);
    assert.strictEqual(originalCalls(), 1);
  });

  test('does nothing without acquireVsCodeApi', () => {
    const { listeners } = runScript(false);
    assert.deepStrictEqual(listeners, []);
  });
});
