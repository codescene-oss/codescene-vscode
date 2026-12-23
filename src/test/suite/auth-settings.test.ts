import * as assert from 'assert';
import * as vscode from 'vscode';
import { authConfiguration, readAuthSettings, writeAccessToken, writeServerUrl } from '../../auth/auth-settings';
import { mockConfiguration, restoreDefaultConfiguration } from '../setup';

suite('authConfiguration', () => {
  const cases = [
    {
      name: 'blank values become null',
      settings: { serverUrl: '  ', accessToken: '' },
      expected: { 'server-url': null, 'access-token': null },
    },
    {
      name: 'values are trimmed',
      settings: { serverUrl: ' https://cs.example ', accessToken: ' pat-1 ' },
      expected: { 'server-url': 'https://cs.example', 'access-token': 'pat-1' },
    },
  ];

  for (const { name, settings, expected } of cases) {
    test(name, () => {
      assert.deepStrictEqual(authConfiguration(settings), expected);
    });
  }
});

suite('readAuthSettings', () => {
  teardown(() => restoreDefaultConfiguration());

  test('reads the server URL and token', () => {
    mockConfiguration('codescene', { serverUrl: 'https://cs.example', authToken: 'pat-1' });
    assert.deepStrictEqual(readAuthSettings(), { serverUrl: 'https://cs.example', accessToken: 'pat-1' });
  });

  test('defaults to empty strings', () => {
    mockConfiguration('codescene', {});
    assert.deepStrictEqual(readAuthSettings(), { serverUrl: '', accessToken: '' });
  });
});

suite('writeAccessToken', () => {
  const updates: Array<{ key: string; value: unknown; target: unknown }> = [];

  function stubConfig(workspaceValue?: string) {
    updates.length = 0;
    (vscode.workspace as any).getConfiguration = () => ({
      get: () => undefined,
      has: () => true,
      inspect: () => ({ workspaceValue }),
      update: (key: string, value: unknown, target: unknown) => {
        updates.push({ key, value, target });
        return Promise.resolve();
      },
    });
  }

  teardown(() => restoreDefaultConfiguration());

  const cases = [
    {
      name: 'stores a token in user settings',
      workspaceValue: undefined,
      token: ' pat-1 ',
      expected: [{ key: 'authToken', value: 'pat-1', target: vscode.ConfigurationTarget.Global }],
    },
    {
      name: 'stores a token where a workspace value already wins',
      workspaceValue: 'old',
      token: 'pat-1',
      expected: [{ key: 'authToken', value: 'pat-1', target: vscode.ConfigurationTarget.Workspace }],
    },
    {
      name: 'removes the token from workspace and user settings',
      workspaceValue: 'old',
      token: undefined,
      expected: [
        { key: 'authToken', value: undefined, target: vscode.ConfigurationTarget.Workspace },
        { key: 'authToken', value: undefined, target: vscode.ConfigurationTarget.Global },
      ],
    },
    {
      name: 'treats a blank token as removal',
      workspaceValue: undefined,
      token: '  ',
      expected: [{ key: 'authToken', value: undefined, target: vscode.ConfigurationTarget.Global }],
    },
  ];

  for (const { name, workspaceValue, token, expected } of cases) {
    test(name, async () => {
      stubConfig(workspaceValue);
      await writeAccessToken(token);
      assert.deepStrictEqual(updates, expected);
    });
  }
});

suite('writeServerUrl', () => {
  const updates: Array<{ key: string; value: unknown; target: unknown }> = [];

  function stubConfig(workspaceValue?: string) {
    updates.length = 0;
    (vscode.workspace as any).getConfiguration = () => ({
      get: () => undefined,
      has: () => true,
      inspect: () => ({ workspaceValue }),
      update: (key: string, value: unknown, target: unknown) => {
        updates.push({ key, value, target });
        return Promise.resolve();
      },
    });
  }

  teardown(() => restoreDefaultConfiguration());

  const cases = [
    {
      name: 'writeServerUrl updates the Global value when no Workspace value exists',
      workspaceValue: undefined,
      url: ' https://cs.acme.com ',
      expected: [{ key: 'serverUrl', value: 'https://cs.acme.com', target: vscode.ConfigurationTarget.Global }],
    },
    {
      name: 'writeServerUrl updates the Workspace value when one exists',
      workspaceValue: 'https://old.acme.com',
      url: 'https://cs.acme.com',
      expected: [{ key: 'serverUrl', value: 'https://cs.acme.com', target: vscode.ConfigurationTarget.Workspace }],
    },
    {
      name: 'writeServerUrl clears the Workspace and Global values',
      workspaceValue: 'https://old.acme.com',
      url: undefined,
      expected: [
        { key: 'serverUrl', value: undefined, target: vscode.ConfigurationTarget.Workspace },
        { key: 'serverUrl', value: undefined, target: vscode.ConfigurationTarget.Global },
      ],
    },
    {
      name: 'writeServerUrl clears only the Global value without a Workspace value',
      workspaceValue: undefined,
      url: undefined,
      expected: [{ key: 'serverUrl', value: undefined, target: vscode.ConfigurationTarget.Global }],
    },
  ];

  for (const { name, workspaceValue, url, expected } of cases) {
    test(name, async () => {
      stubConfig(workspaceValue);
      await writeServerUrl(url);
      assert.deepStrictEqual(updates, expected);
    });
  }
});
