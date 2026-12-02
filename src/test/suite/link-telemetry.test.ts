import * as assert from 'assert';
import Telemetry from '../../telemetry';
import { ALLOWED_LINK_HOSTS, allowedLinkHost, recordLinkClick } from '../../centralized-webview-framework/link-telemetry';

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
