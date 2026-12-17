import * as assert from 'assert';
import { INACTIVE_SNAPSHOT, toAuthFlow, toAuthPayload, type AuthSnapshot } from '../../auth/auth-payload';
import { createHarness, type Harness, type HarnessOptions } from '../fakes/auth-service-harness';
import type { AuthStatus } from '../../centralized-webview-framework/types/auth';
import {
  authRpcError,
  flushPromises,
  reachableServer,
  UNREACHABLE_SERVER_ERROR,
  unreachableServer,
} from '../fakes/fake-auth-transport';
import { authPayloadFixture, authStatusFixture } from '../fixtures/auth/auth-fixtures';
import { assertLogOmits } from '../setup';

const NULL_CONFIGURATION = { 'server-url': null, 'access-token': null };

suite('AuthService', () => {
  let harness: Harness;

  teardown(() => harness.service.dispose());

  test('stays inactive when cs-ide does not report auth-v1', async () => {
    harness = createHarness({ capabilities: [] });
    await harness.service.start();
    assert.deepStrictEqual(
      { requests: harness.transport.requests, snapshot: harness.service.current },
      { requests: [], snapshot: INACTIVE_SNAPSHOT }
    );
  });

  test('starts active with auth-v1 and no setting', async () => {
    harness = createHarness();
    await harness.service.start();
    assert.deepStrictEqual(
      { requests: harness.transport.requests, active: harness.service.current.active },
      { requests: [{ method: 'cs-ide/auth-configure', params: NULL_CONFIGURATION }], active: true }
    );
  });

  test('configures cs-ide on start and publishes the returned status', async () => {
    harness = createHarness();
    await harness.service.start();
    assert.deepStrictEqual(harness.transport.requests, [{ method: 'cs-ide/auth-configure', params: NULL_CONFIGURATION }]);
    assert.deepStrictEqual(toAuthPayload(harness.service.current), {
      status: authStatusFixture('signed-out'),
      accounts: null,
      projects: null,
      repo: null,
      'linked-project': null,
      'server-check': null,
    });
  });

  test('configures cs-ide when the first start fails and a later start event is not a restart', async () => {
    harness = createHarness();
    harness.transport.failStart(new Error('start failed'));
    await assert.rejects(harness.service.start(), /start failed/);
    harness.transport.emitStart();
    await flushPromises();
    assert.deepStrictEqual(harness.transport.requests, [{ method: 'cs-ide/auth-configure', params: NULL_CONFIGURATION }]);
  });

  test('configures cs-ide once when a start event precedes the resolved start', async () => {
    harness = createHarness();
    harness.transport.start = async () => {
      harness.transport.emitStart();
      return { sha: 'sha', version: 'version', capabilities: ['auth-v1'] };
    };
    await harness.service.start();
    await flushPromises();
    assert.deepStrictEqual(harness.transport.methods(), ['cs-ide/auth-configure']);
  });

  test('configures cs-ide again after a restart', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.transport.emitRestart();
    await flushPromises();
    assert.deepStrictEqual(harness.transport.methods(), ['cs-ide/auth-configure', 'cs-ide/auth-configure']);
  });

  test('publishes the status a restarted cs-ide answers even when it is unchanged', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-configure', () => authStatusFixture('signed-in-oauth'));
    const published: number[] = [];
    harness.service.onDidChange((snapshot) => published.push(snapshot.serverStart));
    await harness.service.start();
    await flushPromises();
    const beforeRestart = harness.service.current.serverStart;

    harness.transport.emitRestart();
    await flushPromises();

    assert.strictEqual(harness.service.current.serverStart, beforeRestart + 1);
    assert.deepStrictEqual(harness.service.current.status, authStatusFixture('signed-in-oauth'));
    assert.strictEqual(published[published.length - 1], beforeRestart + 1);
  });

  test('turns inactive when a restarted cs-ide no longer reports auth-v1', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.transport.emitRestart({ sha: 'old', version: 'old' });
    await flushPromises();
    assert.deepStrictEqual(
      { snapshot: harness.service.current, restarts: harness.transport.restarts },
      { snapshot: INACTIVE_SNAPSHOT, restarts: 0 }
    );
  });

  test('configures cs-ide again when the server URL or token changes', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.settings.update({ serverUrl: 'https://cs.example', accessToken: 'pat-1' });
    await flushPromises();
    assert.deepStrictEqual(harness.transport.requests[1], {
      method: 'cs-ide/auth-configure',
      params: { 'server-url': 'https://cs.example', 'access-token': 'pat-1' },
    });
  });

  test('publishes the invalid-token warning when cs-ide skips a rejected setting token', async () => {
    harness = createHarness({ accessToken: 'secret-pat-123' });
    harness.transport.respond('cs-ide/auth-configure', () => authStatusFixture('signed-in-oauth-setting-token-rejected'));
    await harness.service.start();
    assert.deepStrictEqual(
      {
        status: harness.service.current.status,
        statusCalls: harness.transport.methods().filter((method) => method === 'cs-ide/auth-status'),
      },
      { status: authStatusFixture('signed-in-oauth-setting-token-rejected'), statusCalls: [] }
    );
    assertLogOmits('secret-pat-123');
  });

  test('keeps the last status when auth-configure fails', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.transport.respond('cs-ide/auth-configure', () => {
      throw new Error('connection closed');
    });
    harness.settings.update({ accessToken: 'pat-1' });
    await flushPromises();
    assert.deepStrictEqual(
      { methods: harness.transport.methods(), status: harness.service.current.status },
      { methods: ['cs-ide/auth-configure', 'cs-ide/auth-configure'], status: authStatusFixture('signed-out') }
    );
  });

  test('keeps the latest notified status', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signing-in'));
    assert.deepStrictEqual(harness.service.current.status, authStatusFixture('signing-in'));
  });

  test('ignores status notifications while inactive', async () => {
    harness = createHarness({ capabilities: [] });
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    assert.deepStrictEqual(harness.service.current, INACTIVE_SNAPSHOT);
  });

  test('reports sign-in completion and failure from status transitions', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signing-in'));
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    harness.transport.notify(authStatusFixture('signing-in'));
    harness.transport.notify(authStatusFixture('signed-out-timeout'));
    assert.deepStrictEqual(harness.events, [
      { name: 'auth-sign-in-completed', data: { 'user-id': '1234' } },
      { name: 'auth-sign-in-failed', data: { 'error-code': 'auth/timeout' } },
    ]);
  });

  test('fires one change event per distinct snapshot', async () => {
    harness = createHarness();
    const states: Array<string | undefined> = [];
    harness.service.onDidChange((snapshot) => states.push(snapshot.status?.state));
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signed-out'));
    assert.deepStrictEqual(states, ['signed-out']);
  });

  test('does not call cs-ide on retry while inactive', async () => {
    harness = createHarness({ capabilities: [] });
    await harness.service.start();
    await harness.service.retry();
    assert.deepStrictEqual(
      { requests: harness.transport.requests, methods: harness.transport.methods() },
      { requests: [], methods: [] }
    );
  });

  test('refreshes status on retry while active', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-status', () => authStatusFixture('signed-in-oauth'));
    await harness.service.start();
    await harness.service.retry();
    assert.deepStrictEqual(
      { methods: harness.transport.methods(), status: harness.service.current.status },
      {
        methods: ['cs-ide/auth-configure', 'cs-ide/auth-status', 'cs-ide/auth-list-accounts', 'cs-ide/projects-list'],
        status: authStatusFixture('signed-in-oauth'),
      }
    );
  });
});

suite('AuthService account data', () => {
  const repo = { path: 'C:\\git\\acme-backend', name: 'acme-backend' };
  let harness: Harness;

  teardown(() => harness.service.dispose());

  test('loads accounts, projects and the repo link once signed in', async () => {
    const expected = authPayloadFixture('auth-payload-account-pick');
    harness = createHarness();
    harness.transport
      .respond('cs-ide/auth-list-accounts', () => expected.accounts)
      .respond('cs-ide/projects-list', () => expected.projects);
    await harness.service.start();
    await harness.service.setRepo(repo);
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    await flushPromises();
    assert.deepStrictEqual(toAuthPayload(harness.service.current), expected);
  });

  test('loads the link when a repo is selected after sign-in', async () => {
    const expected = authPayloadFixture('auth-payload-linked-project');
    harness = createHarness();
    harness.transport
      .respond('cs-ide/auth-list-accounts', () => expected.accounts)
      .respond('cs-ide/projects-list', () => expected.projects)
      .respond('cs-ide/project-link-get', (params) => ({
        project: params['repo-path'] === repo.path ? { id: '101', name: 'acme-backend' } : null,
      }));
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    await flushPromises();
    await harness.service.setRepo(repo);
    assert.deepStrictEqual(toAuthPayload(harness.service.current), expected);
  });

  test('clears account data after sign-out', async () => {
    harness = createHarness();
    harness.transport
      .respond('cs-ide/auth-list-accounts', () => authPayloadFixture('auth-payload-account-pick').accounts)
      .respond('cs-ide/auth-logout', () => authStatusFixture('signed-out'));
    await harness.service.start();
    await harness.service.setRepo(repo);
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    await flushPromises();
    await harness.service.signOut();
    await flushPromises();
    assert.deepStrictEqual(
      { payload: toAuthPayload(harness.service.current), events: harness.events },
      {
        payload: {
          status: authStatusFixture('signed-out'),
          accounts: null,
          projects: null,
          repo,
          'linked-project': null,
          'server-check': null,
        },
        events: [{ name: 'auth-sign-out' }],
      }
    );
  });

  test('publishes how the link was found when account data loads', async () => {
    const project = { id: '101', name: 'acme-backend' };
    const cases = [
      { name: 'git remote', response: { project, source: 'remote' }, expected: { linkedProject: project, projectSource: 'remote' } },
      { name: 'manual link', response: { project, source: 'link' }, expected: { linkedProject: project, projectSource: 'link' } },
      { name: 'no link', response: { project: null }, expected: { linkedProject: null, projectSource: null } },
    ];
    for (const { name, response, expected } of cases) {
      harness = createHarness();
      harness.transport.respond('cs-ide/project-link-get', () => response);
      await harness.service.setRepo(repo);
      await harness.service.start();
      harness.transport.notify(authStatusFixture('signed-in-oauth'));
      await flushPromises();
      const { linkedProject, projectSource } = harness.service.current;
      assert.deepStrictEqual({ linkedProject, projectSource }, expected, name);
      harness.service.dispose();
    }
  });

  test('publishes the source of the link for a newly selected repo', async () => {
    const project = { id: '101', name: 'acme-backend' };
    harness = createHarness();
    harness.transport.respond('cs-ide/project-link-get', (params) =>
      params['repo-path'] === repo.path ? { project, source: 'remote' } : { project: null }
    );
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    await flushPromises();
    await harness.service.setRepo(repo);
    assert.deepStrictEqual(
      { linkedProject: harness.service.current.linkedProject, projectSource: harness.service.current.projectSource },
      { linkedProject: project, projectSource: 'remote' }
    );
  });

  test('clears the link and source when the next repo has no link', async () => {
    const project = { id: '101', name: 'acme-backend' };
    harness = createHarness();
    harness.transport.respond('cs-ide/project-link-get', () => ({ project, source: 'remote' }));
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    await flushPromises();
    await harness.service.setRepo(repo);
    harness.transport.respond('cs-ide/project-link-get', () => ({ project: null }));
    await harness.service.setRepo({ path: 'C:\git\other-web', name: 'other-web' });
    assert.deepStrictEqual(
      { linkedProject: harness.service.current.linkedProject, projectSource: harness.service.current.projectSource },
      { linkedProject: null, projectSource: null }
    );
  });

  test('keeps working when account requests fail', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-list-accounts', () => {
      throw authRpcError('auth/network');
    });
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signed-in-oauth'));
    await flushPromises();
    assert.deepStrictEqual(
      { accounts: harness.service.current.accounts, projects: harness.service.current.projects },
      { accounts: null, projects: [] }
    );
  });
});

suite('AuthService account sync', () => {
  const repo = { path: 'C:\\git\\acme-backend', name: 'acme-backend' };
  const otherRepo = { path: 'C:\\git\\other-web', name: 'other-web' };
  const signedIn = authStatusFixture('signed-in-oauth');
  const switched: AuthStatus = { ...signedIn, account: { id: '7', name: 'Other Corp' } };
  let harness: Harness;

  teardown(() => harness.service.dispose());

  const syncedPaths = () =>
    harness.transport.requests
      .filter((request) => request.method === 'cs-ide/auth-sync-account')
      .map((request) => (request.params as Record<string, unknown>)['repo-path']);

  const signInTo = async (status: AuthStatus = signedIn) => {
    harness.transport.notify(status);
    await flushPromises();
  };

  test('moves to the repository account when signing in and reloads its account data', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-sync-account', () => switched);
    await harness.service.setRepo(repo);
    await harness.service.start();
    await signInTo();
    assert.deepStrictEqual(
      {
        synced: syncedPaths(),
        account: harness.service.current.status?.account,
        accountLists: harness.transport.methods().filter((method) => method === 'cs-ide/auth-list-accounts').length,
      },
      { synced: [repo.path], account: switched.account, accountLists: 2 }
    );
  });

  test('asks nothing without a repository, then asks when one is selected', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-sync-account', () => signedIn);
    await harness.service.start();
    await signInTo();
    const before = syncedPaths();
    await harness.service.setRepo(repo);
    assert.deepStrictEqual({ before, after: syncedPaths() }, { before: [], after: [repo.path] });
  });

  test('asks again when another repository is selected and loads its link under the resulting account', async () => {
    harness = createHarness();
    harness.transport
      .respond('cs-ide/auth-sync-account', (params) => (params['repo-path'] === otherRepo.path ? switched : signedIn))
      .respond('cs-ide/project-link-get', (params) => ({
        project: params['repo-path'] === otherRepo.path ? { id: '201', name: 'other-web' } : null,
      }));
    await harness.service.setRepo(repo);
    await harness.service.start();
    await signInTo();
    await harness.service.setRepo(otherRepo);
    await flushPromises();
    assert.deepStrictEqual(
      {
        synced: syncedPaths(),
        account: harness.service.current.status?.account,
        linked: harness.service.current.linkedProject,
      },
      { synced: [repo.path, otherRepo.path], account: switched.account, linked: { id: '201', name: 'other-web' } }
    );
  });

  test('leaves the account the user picked alone', async () => {
    harness = createHarness();
    harness.transport
      .respond('cs-ide/auth-sync-account', () => signedIn)
      .respond('cs-ide/auth-select-account', () => switched);
    await harness.service.setRepo(repo);
    await harness.service.start();
    await signInTo();
    await harness.service.selectAccount('7');
    await flushPromises();
    assert.deepStrictEqual(
      { synced: syncedPaths(), account: harness.service.current.status?.account },
      { synced: [repo.path], account: switched.account }
    );
  });

  test('asks again after signing out and in', async () => {
    harness = createHarness();
    harness.transport
      .respond('cs-ide/auth-sync-account', () => signedIn)
      .respond('cs-ide/auth-logout', () => authStatusFixture('signed-out'))
      .respond('cs-ide/auth-login', () => ({ 'login-id': 'abc', 'authorize-url': 'https://codescene.io/oauth2/auth' }));
    await harness.service.setRepo(repo);
    await harness.service.start();
    await signInTo();
    await harness.service.signOut();
    await harness.service.signIn();
    await signInTo();
    assert.deepStrictEqual(syncedPaths(), [repo.path, repo.path]);
  });

  test('stops asking a cs-ide that does not know the method, and still loads the link', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/project-link-get', (params) => ({
      project: params['repo-path'] === otherRepo.path ? { id: '201', name: 'other-web' } : null,
    }));
    await harness.service.setRepo(repo);
    await harness.service.start();
    await signInTo();
    await harness.service.setRepo(otherRepo);
    assert.deepStrictEqual(
      { synced: syncedPaths(), linked: harness.service.current.linkedProject },
      { synced: [repo.path], linked: { id: '201', name: 'other-web' } }
    );
  });

  test('keeps the account and keeps asking when a request fails', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-sync-account', () => {
      throw authRpcError('auth/network');
    });
    await harness.service.setRepo(repo);
    await harness.service.start();
    await signInTo();
    await harness.service.setRepo(otherRepo);
    assert.deepStrictEqual(
      { synced: syncedPaths(), status: harness.service.current.status },
      { synced: [repo.path, otherRepo.path], status: signedIn }
    );
  });
});

suite('AuthService actions', () => {
  const authorizeUrl = 'https://codescene.io/oauth2/auth?state=xyz';
  const cancelled: AuthStatus = {
    ...authStatusFixture('signed-out'),
    'oauth-supported': true,
    error: { code: 'auth/cancelled', message: 'Sign-in was cancelled.' },
  };
  let harness: Harness;

  teardown(() => harness.service.dispose());

  test('sign-in opens the authorize URL returned by auth-login', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-login', () => ({ 'login-id': '3f1c9a2e', 'authorize-url': authorizeUrl }));
    await harness.service.start();
    await harness.service.signIn();
    assert.deepStrictEqual(
      { opened: harness.opened, events: harness.events },
      { opened: [authorizeUrl], events: [{ name: 'auth-sign-in-started' }] }
    );
  });

  test('a failed auth-login reports the error code and requests nothing else', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-login', () => {
      throw authRpcError('auth/port-unavailable');
    });
    await harness.service.start();
    await harness.service.signIn();
    assert.deepStrictEqual(
      { methods: harness.transport.methods(), opened: harness.opened, events: harness.events },
      {
        methods: ['cs-ide/auth-configure', 'cs-ide/auth-login'],
        opened: [],
        events: [
          { name: 'auth-sign-in-started' },
          { name: 'auth-sign-in-failed', data: { 'error-code': 'auth/port-unavailable' } },
        ],
      }
    );
  });

  const signInFailureCases = [
    {
      name: 'auth-login fails before signing-in: one failure with its code',
      setup: (h: Harness) => {
        h.transport.respond('cs-ide/auth-login', () => {
          throw authRpcError('auth/port-unavailable');
        });
      },
      signIn: async (h: Harness) => {
        await h.service.signIn();
      },
      expected: [
        { name: 'auth-sign-in-started' },
        { name: 'auth-sign-in-failed', data: { 'error-code': 'auth/port-unavailable' } },
      ],
    },
    {
      name: 'browser fails to open after signing-in: only the transition reports',
      setup: (h: Harness, authorizeUrl: string) => {
        h.transport.respond('cs-ide/auth-login', () => {
          h.transport.notify(authStatusFixture('signing-in'));
          return { 'login-id': 'l1', 'authorize-url': authorizeUrl };
        });
      },
      signIn: async (h: Harness) => {
        await h.service.signIn();
        h.transport.notify(authStatusFixture('signed-out-timeout'));
      },
      expected: [
        { name: 'auth-sign-in-started' },
        { name: 'auth-sign-in-failed', data: { 'error-code': 'auth/timeout' } },
      ],
    },
    {
      name: 'auth-login fails after signing-in: only the transition reports',
      setup: (h: Harness) => {
        h.transport.respond('cs-ide/auth-login', () => {
          h.transport.notify(authStatusFixture('signing-in'));
          throw authRpcError('auth/network');
        });
      },
      signIn: async (h: Harness) => {
        await h.service.signIn();
        h.transport.notify(authStatusFixture('signed-out-timeout'));
      },
      expected: [
        { name: 'auth-sign-in-started' },
        { name: 'auth-sign-in-failed', data: { 'error-code': 'auth/timeout' } },
      ],
    },
    {
      name: 'retry while a login is pending, browser fails: silent',
      setup: (h: Harness, authorizeUrl: string) => {
        h.transport.notify(authStatusFixture('signing-in'));
        h.transport.respond('cs-ide/auth-login', () => {
          return { 'login-id': '3f1c9a2e', 'authorize-url': authorizeUrl };
        });
      },
      signIn: async (h: Harness) => {
        await h.service.signIn();
      },
      expected: [{ name: 'auth-sign-in-started' }],
    },
    {
      name: 'reauthorize browser fails: one reauthorize-failed',
      setup: (h: Harness, authorizeUrl: string) => {
        h.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': true });
        h.transport.respond('cs-ide/auth-reauthorize', () => {
          return { 'login-id': 'r1', 'authorize-url': authorizeUrl };
        });
      },
      signIn: async (h: Harness) => {
        await h.service.reauthorize();
      },
      expected: [
        { name: 'auth-reauthorize-started' },
        { name: 'auth-reauthorize-failed', data: { 'error-code': 'auth/network' } },
      ],
    },
  ];

  signInFailureCases.forEach((testCase, index) => {
    test(testCase.name, async () => {
      const authorizeUrl = 'https://example.com/auth';
      const browserError =
        index === 4
          ? Object.assign(new Error('x'), { code: -32803, data: { code: 'auth/network' } })
          : new Error('no browser');
      harness = createHarness({
        openExternal: () => {
          throw browserError;
        },
      });
      await harness.service.start();
      testCase.setup(harness, authorizeUrl);
      await testCase.signIn(harness);
      assert.deepStrictEqual(harness.events, testCase.expected);
    });
  });

  test('open-browser-again re-opens the pending authorize URL', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signing-in'));
    await harness.service.openBrowserAgain();
    assert.deepStrictEqual(harness.opened, [authStatusFixture('signing-in').login?.['authorize-url']]);
  });

  test('cancel sends the pending login id and reports the cancellation', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-cancel-login', () => cancelled);
    await harness.service.start();
    harness.transport.notify(authStatusFixture('signing-in'));
    await harness.service.cancelSignIn();
    assert.deepStrictEqual(
      { last: harness.transport.requests.at(-1), status: harness.service.current.status, events: harness.events },
      {
        last: { method: 'cs-ide/auth-cancel-login', params: { 'login-id': '3f1c9a2e' } },
        status: cancelled,
        events: [{ name: 'auth-sign-in-cancelled' }],
      }
    );
  });

  test('retry applies the auth-status result', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-status', () => authStatusFixture('signed-in-network-error'));
    await harness.service.start();
    await harness.service.retry();
    assert.deepStrictEqual(harness.service.current.status, authStatusFixture('signed-in-network-error'));
  });

  test('selecting an account without a local session opens its authorize URL', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-select-account', () => authStatusFixture('signing-in'));
    await harness.service.start();
    await harness.service.selectAccount('7');
    assert.deepStrictEqual(
      { last: harness.transport.requests.at(-1), opened: harness.opened, events: harness.events },
      {
        last: { method: 'cs-ide/auth-select-account', params: { 'account-id': '7' } },
        opened: [authStatusFixture('signing-in').login?.['authorize-url']],
        events: [{ name: 'auth-sign-in-started' }],
      }
    );
  });

  test('selecting an account with a local session opens no browser', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-select-account', () => authStatusFixture('signed-in-oauth'));
    await harness.service.start();
    await harness.service.selectAccount('42');
    assert.deepStrictEqual(
      { opened: harness.opened, status: harness.service.current.status },
      { opened: [], status: authStatusFixture('signed-in-oauth') }
    );
  });

  test('link-project stores the link for the current repo', async () => {
    const repo = { path: 'C:\\git\\acme-backend', name: 'acme-backend' };
    harness = createHarness();
    harness.transport.respond('cs-ide/project-link-set', () => ({ project: { id: '102', name: 'acme-frontend' } }));
    await harness.service.start();
    await harness.service.setRepo(repo);
    await harness.service.linkProject('102');
    assert.deepStrictEqual(
      { last: harness.transport.requests.at(-1), linked: harness.service.current.linkedProject },
      {
        last: { method: 'cs-ide/project-link-set', params: { 'repo-path': repo.path, 'project-id': '102' } },
        linked: { id: '102', name: 'acme-frontend' },
      }
    );
  });

  test('link-project marks a chosen project as manually linked', async () => {
    const repo = { path: 'C:\git\acme-backend', name: 'acme-backend' };
    harness = createHarness();
    harness.transport.respond('cs-ide/project-link-set', () => ({ project: { id: '102', name: 'acme-frontend' } }));
    await harness.service.start();
    await harness.service.setRepo(repo);
    await harness.service.linkProject('102');
    assert.deepStrictEqual(
      { project: harness.service.current.linkedProject, source: harness.service.current.projectSource },
      { project: { id: '102', name: 'acme-frontend' }, source: 'link' }
    );
  });

  test('link-project with null resets the link and publishes the re-read result', async () => {
    const repo = { path: 'C:\git\acme-backend', name: 'acme-backend' };
    const project = { id: '101', name: 'acme-backend' };
    const cases = [
      { name: 'git remote match', get: { project, source: 'remote' }, expected: { project, source: 'remote' } },
      { name: 'nothing found', get: { project: null }, expected: { project: null, source: null } },
    ];
    for (const { name, get, expected } of cases) {
      harness = createHarness();
      harness.transport.respond('cs-ide/project-link-set', () => ({ project: null }));
      await harness.service.start();
      await harness.service.setRepo(repo);
      harness.transport.respond('cs-ide/project-link-get', () => get);
      await harness.service.linkProject(null);
      assert.deepStrictEqual(
        {
          methods: harness.transport.methods().slice(-2),
          project: harness.service.current.linkedProject,
          source: harness.service.current.projectSource,
        },
        { methods: ['cs-ide/project-link-set', 'cs-ide/project-link-get'], ...expected },
        name
      );
      harness.service.dispose();
    }
  });

  test('setting and removing the access token writes the setting and configures cs-ide again', async () => {
    harness = createHarness();
    await harness.service.start();
    await harness.service.setAccessToken('pat-1');
    await flushPromises();
    await harness.service.removeAccessToken();
    await flushPromises();
    assert.deepStrictEqual(
      {
        writes: harness.settings.tokenWrites,
        configurations: harness.transport.requests
          .filter((request) => request.method === 'cs-ide/auth-configure')
          .map((request) => request.params),
        events: harness.events,
      },
      {
        writes: ['pat-1', undefined],
        configurations: [NULL_CONFIGURATION, { 'server-url': null, 'access-token': 'pat-1' }, NULL_CONFIGURATION],
        events: [{ name: 'auth-pat-set' }, { name: 'auth-pat-removed' }],
      }
    );
  });

  test('reauthorize-opens-authorize-url-test', async () => {
    const reauthorizeUrl = 'https://codescene.acme.internal/oauth/authorize?state=reauth-xyz';
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-reauthorize', () => ({ 'login-id': 'reauth-1', 'authorize-url': reauthorizeUrl }));
    await harness.service.start();
    harness.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': true });
    await harness.service.reauthorize();
    assert.deepStrictEqual(
      { opened: harness.opened, events: harness.events },
      { opened: [reauthorizeUrl], events: [{ name: 'auth-reauthorize-started' }] }
    );
  });

  test('reauthorize-failure-logs-reauthorize-failed-test', async () => {
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-reauthorize', () => {
      throw authRpcError('auth/port-unavailable');
    });
    await harness.service.start();
    harness.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': true });
    await harness.service.reauthorize();
    assert.deepStrictEqual(
      { opened: harness.opened, events: harness.events },
      {
        opened: [],
        events: [
          { name: 'auth-reauthorize-started' },
          { name: 'auth-reauthorize-failed', data: { 'error-code': 'auth/port-unavailable' } },
        ],
      }
    );
  });

  test('reauthorize-not-needed-does-nothing-test', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': false });
    await flushPromises();
    const before = harness.transport.methods();
    await harness.service.reauthorize();
    assert.deepStrictEqual(
      { methods: harness.transport.methods(), opened: harness.opened, events: harness.events },
      { methods: before, opened: [], events: [] }
    );
  });

  test('reauthorize-twice-opens-same-url-test', async () => {
    const reauthorizeUrl = 'https://codescene.acme.internal/oauth/authorize?state=reauth-xyz';
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-reauthorize', () => ({ 'login-id': 'reauth-1', 'authorize-url': reauthorizeUrl }));
    await harness.service.start();
    harness.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': true });
    await harness.service.reauthorize();
    await harness.service.reauthorize();
    assert.deepStrictEqual(
      { methods: harness.transport.methods().slice(-2), opened: harness.opened },
      { methods: ['cs-ide/auth-reauthorize', 'cs-ide/auth-reauthorize'], opened: [reauthorizeUrl, reauthorizeUrl] }
    );
  });

  test('cancel-reauthorize-test', async () => {
    const reauthorizeUrl = 'https://codescene.acme.internal/oauth/authorize?state=reauth-xyz';
    const cancelled = { ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': true, login: null };
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-reauthorize', () => ({ 'login-id': 'reauth-1', 'authorize-url': reauthorizeUrl }));
    harness.transport.respond('cs-ide/auth-cancel-login', () => cancelled);
    await harness.service.start();
    harness.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': true });
    await harness.service.reauthorize();
    await harness.service.closeAuth();
    assert.deepStrictEqual(
      { last: harness.transport.requests.at(-1), status: harness.service.current.status },
      {
        last: { method: 'cs-ide/auth-cancel-login', params: { 'login-id': 'reauth-1' } },
        status: cancelled,
      }
    );
  });

  test('reauthorize-completed-forgets-login-test', async () => {
    const reauthorizeUrl = 'https://codescene.acme.internal/oauth/authorize?state=reauth-xyz';
    harness = createHarness();
    harness.transport.respond('cs-ide/auth-reauthorize', () => ({ 'login-id': 'reauth-1', 'authorize-url': reauthorizeUrl }));
    harness.transport.respond('cs-ide/auth-cancel-login', () => authStatusFixture('signed-in-oauth'));
    await harness.service.start();
    harness.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': true });
    await harness.service.reauthorize();
    harness.transport.notify({ ...authStatusFixture('signed-in-oauth'), 'reauthorize-needed': false });
    await harness.service.closeAuth();
    assert.ok(!harness.transport.methods().includes('cs-ide/auth-cancel-login'));
  });

  test('holds and releases routing on start', async () => {
    harness = createHarness();
    await harness.service.start();
    assert.deepStrictEqual(harness.routing.holds, [1]);
    assert.deepStrictEqual(harness.routing.readies, [1]);
  });

  test('holds routing on server stop', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.routing.holds = [];
    harness.routing.readies = [];
    harness.transport.crash();
    await flushPromises();
    assert.deepStrictEqual(harness.routing.holds, [2]);
    assert.deepStrictEqual(harness.routing.readies, []);
  });

  test('holds and releases routing on restart', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.routing.holds = [];
    harness.routing.readies = [];
    await harness.transport.restart();
    await flushPromises();
    assert.deepStrictEqual(harness.routing.holds, [2, 3]);
    assert.deepStrictEqual(harness.routing.readies, [3]);
  });

  test('does not hold or release routing on settings change', async () => {
    harness = createHarness();
    await harness.service.start();
    harness.routing.holds = [];
    harness.routing.readies = [];
    harness.settings.update({ serverUrl: 'https://cs.example' });
    await flushPromises();
    assert.deepStrictEqual(harness.routing.holds, []);
    assert.deepStrictEqual(harness.routing.readies, []);
  });
});

suite('AuthService flow payload', () => {
  const active: AuthSnapshot = {
    ...INACTIVE_SNAPSHOT,
    active: true,
    status: authStatusFixture('signed-in-oauth'),
    projectSource: 'remote',
    step: 'pick-project',
    context: 'sign-in',
    syncing: true,
  };
  const cases: Array<{ name: string; snapshot: AuthSnapshot; expected: unknown }> = [
    { name: 'inactive', snapshot: INACTIVE_SNAPSHOT, expected: undefined },
    {
      name: 'active',
      snapshot: active,
      expected: {
        step: 'pick-project',
        context: 'sign-in',
        'project-source': 'remote',
        syncing: true,
        'project-reason': null,
        'project-candidates': [],
      },
    },
    {
      name: 'unlinked',
      snapshot: {
        ...active,
        projectSource: null,
        projectReason: 'multiple-projects',
        projectCandidates: [{ id: '1', name: 'a', 'account-id': '3834' }],
      },
      expected: {
        step: 'pick-project',
        context: 'sign-in',
        'project-source': null,
        syncing: true,
        'project-reason': 'multiple-projects',
        'project-candidates': [{ id: '1', name: 'a', 'account-id': '3834' }],
      },
    },
  ];

  cases.forEach(({ name, snapshot, expected }) => {
    test(`maps the ${name} snapshot to the auth flow`, () => {
      assert.deepStrictEqual(toAuthFlow(snapshot), expected);
    });
  });
});

suite('AuthService server choice', () => {
  const login = { 'login-id': 'abc', 'authorize-url': 'https://cs.acme.com/oauth2/auth' };
  let harness: Harness;
  let checks: unknown[];

  async function startWith(check: () => unknown, options: HarnessOptions = {}): Promise<void> {
    harness = createHarness(options);
    harness.transport.respond('cs-ide/auth-check-server', check).respond('cs-ide/auth-login', () => login);
    await harness.service.start();
    harness.transport.requests.length = 0;
    checks = [];
    harness.service.onDidChange((snapshot) => checks.push(toAuthPayload(snapshot)?.['server-check']));
  }

  function serverCheck(): unknown {
    return toAuthPayload(harness.service.current)?.['server-check'];
  }

  teardown(() => harness.service.dispose());

  test('chooseServer publishes checking, saves the normalized URL, configures, then signs in', async () => {
    await startWith(() => reachableServer('https://cs.acme.com'));
    await harness.service.chooseServer('cs.acme.com', true);
    assert.deepStrictEqual(
      {
        requests: harness.transport.requests,
        writes: harness.settings.serverWrites,
        first: checks[0],
        last: checks[checks.length - 1],
        events: harness.events,
      },
      {
        requests: [
          { method: 'cs-ide/auth-check-server', params: { url: 'cs.acme.com' } },
          { method: 'cs-ide/auth-configure', params: { 'server-url': 'https://cs.acme.com', 'access-token': null } },
          { method: 'cs-ide/auth-login', params: {} },
        ],
        writes: ['https://cs.acme.com'],
        first: { url: 'cs.acme.com', state: 'checking', error: null },
        last: null,
        events: [{ name: 'auth-server-chosen', data: { kind: 'onprem' } }, { name: 'auth-sign-in-started' }],
      }
    );
  });

  test('chooseServer with the Cloud URL logs kind cloud', async () => {
    const cloudUrl = authStatusFixture('signed-out').server['cloud-url'];
    await startWith(() => reachableServer(cloudUrl));
    await harness.service.chooseServer(cloudUrl, true);
    assert.deepStrictEqual(
      { writes: harness.settings.serverWrites, chosen: harness.events[0] },
      { writes: [cloudUrl], chosen: { name: 'auth-server-chosen', data: { kind: 'cloud' } } }
    );
  });

  test('chooseServer logs kind cloud when typed URL normalizes to cloud URL', async () => {
    const cloudUrl = authStatusFixture('signed-out').server['cloud-url'];
    await startWith(() => ({ url: cloudUrl, reachable: true, 'oauth-supported': true, error: null }));
    await harness.service.chooseServer('codescene.io', true);
    assert.deepStrictEqual(
      { writes: harness.settings.serverWrites, chosen: harness.events[0] },
      { writes: [cloudUrl], chosen: { name: 'auth-server-chosen', data: { kind: 'cloud' } } }
    );
  });

  const failures = [
    { name: 'the server is unreachable', check: () => unreachableServer('https://cs.acme.com'), message: UNREACHABLE_SERVER_ERROR.message },
    {
      name: 'cs-ide does not know auth-check-server',
      check: () => {
        throw Object.assign(new Error('Method not found'), { code: -32601 });
      },
      message: UNREACHABLE_SERVER_ERROR.message,
    },
    {
      name: 'auth-check-server fails with an auth error',
      check: () => {
        throw authRpcError('auth/network', 'No route to host.');
      },
      message: 'No route to host.',
    },
    {
      name: 'the result has null url',
      check: () => ({ url: null, reachable: true, 'oauth-supported': true, error: null }),
      message: 'Could not reach a CodeScene server at this address.',
    },
  ];

  for (const { name, check, message } of failures) {
    test(`chooseServer saves nothing when ${name}`, async () => {
      await startWith(check);
      await harness.service.chooseServer('cs.acme.com', true);
      assert.deepStrictEqual(
        {
          methods: harness.transport.methods(),
          writes: harness.settings.serverWrites,
          check: serverCheck(),
          events: harness.events,
        },
        {
          methods: ['cs-ide/auth-check-server'],
          writes: [],
          check: { url: 'cs.acme.com', state: 'failed', error: { code: 'auth/network', message } },
          events: [{ name: 'auth-server-check-failed', data: { 'error-code': 'auth/network' } }],
        }
      );
    });
  }

  const noBrowserCases = [
    { name: 'signIn false', signIn: false, oauth: true, status: 'signed-out' as const },
    { name: 'a server without OAuth', signIn: true, oauth: false, status: 'signed-out' as const },
    { name: 'CS_ACCESS_TOKEN', signIn: true, oauth: true, status: 'signed-out-env-token-invalid' as const },
    { name: 'configure returns signed-in', signIn: true, oauth: true, status: 'signed-in-setting-token-onprem' as const },
  ];

  for (const { name, signIn, oauth, status } of noBrowserCases) {
    test(`chooseServer does not start browser sign-in with ${name}`, async () => {
      await startWith(() => reachableServer('https://cs.acme.com', oauth));
      harness.transport.respond('cs-ide/auth-configure', () => authStatusFixture(status));
      await harness.service.chooseServer('cs.acme.com', signIn);
      await flushPromises();
      const methods = harness.transport.methods();
      const hasLogin = methods.includes('cs-ide/auth-login');
      const expectedMethods = status === 'signed-in-setting-token-onprem'
        ? ['cs-ide/auth-check-server', 'cs-ide/auth-configure', 'cs-ide/auth-list-accounts', 'cs-ide/projects-list']
        : ['cs-ide/auth-check-server', 'cs-ide/auth-configure'];
      assert.deepStrictEqual(
        { hasLogin, methods, writes: harness.settings.serverWrites, check: serverCheck() },
        { hasLogin: false, methods: expectedMethods, writes: ['https://cs.acme.com'], check: null }
      );
    });
  }

  test('a second chooseServer while one is checking is dropped', async () => {
    let answer: (value: unknown) => void = () => undefined;
    await startWith(() => new Promise((resolve) => (answer = resolve)));
    const first = harness.service.chooseServer('cs.acme.com', false);
    const second = harness.service.chooseServer('other.acme.com', false);
    answer(reachableServer('https://cs.acme.com'));
    await Promise.all([first, second]);
    assert.deepStrictEqual(
      harness.transport.methods().filter((method) => method === 'cs-ide/auth-check-server'),
      ['cs-ide/auth-check-server']
    );
  });

  test('cancelServerChange while checking abandons the check and accepts the next choice', async () => {
    const answers: Array<(value: unknown) => void> = [];
    await startWith(() => new Promise((resolve) => answers.push(resolve)));
    const abandoned = harness.service.chooseServer('old.acme.com', false);
    harness.service.cancelServerChange();
    const next = harness.service.chooseServer('cs.acme.com', false);
    answers[0](reachableServer('https://old.acme.com'));
    answers[1](reachableServer('https://cs.acme.com'));
    await Promise.all([abandoned, next]);
    assert.deepStrictEqual(
      { writes: harness.settings.serverWrites, check: serverCheck() },
      { writes: ['https://cs.acme.com'], check: null }
    );
  });

  function holdConfigure(): () => void {
    let release: () => void = () => undefined;
    let calls = 0;
    harness.transport.respond('cs-ide/auth-configure', () => {
      calls++;
      if (calls > 1) return authStatusFixture('signed-out');
      return new Promise((resolve) => (release = () => resolve(authStatusFixture('signed-out'))));
    });
    return () => release();
  }

  const interruptions = [
    { name: 'cancelServerChange', interrupt: (h: Harness) => h.service.cancelServerChange() },
    { name: 'useEnvServer', interrupt: (h: Harness) => h.service.useEnvServer() },
  ];

  for (const { name, interrupt } of interruptions) {
    test(`${name} while the chosen server is being configured stops the sign-in`, async () => {
      await startWith(() => reachableServer('https://cs.acme.com'));
      const release = holdConfigure();
      const choice = harness.service.chooseServer('cs.acme.com', true);
      await flushPromises();
      const interrupted = interrupt(harness);
      release();
      await Promise.all([choice, interrupted]);
      assert.deepStrictEqual(
        { login: harness.transport.methods().includes('cs-ide/auth-login'), check: serverCheck() },
        { login: false, check: null }
      );
    });
  }

  test('chooseServer reports a failed check and does not sign in when auth-configure fails', async () => {
    await startWith(() => reachableServer('https://cs.acme.com'));
    harness.transport.respond('cs-ide/auth-configure', () => {
      throw new Error('connection closed');
    });
    await harness.service.chooseServer('cs.acme.com', true);
    assert.deepStrictEqual(
      {
        methods: harness.transport.methods(),
        writes: harness.settings.serverWrites,
        check: serverCheck(),
        events: harness.events,
      },
      {
        methods: ['cs-ide/auth-check-server', 'cs-ide/auth-configure'],
        writes: ['https://cs.acme.com'],
        check: { url: 'cs.acme.com', state: 'failed', error: UNREACHABLE_SERVER_ERROR },
        events: [],
      }
    );
  });

  test('chooseServer reports a failed check when the setting cannot be saved, and accepts the next choice', async () => {
    await startWith(() => reachableServer('https://cs.acme.com'));
    const setServerUrl = harness.settings.setServerUrl;
    harness.settings.setServerUrl = async () => {
      throw new Error('settings are read-only');
    };
    await harness.service.chooseServer('cs.acme.com', true);
    const failed = { methods: harness.transport.methods(), check: serverCheck(), events: [...harness.events] };
    harness.settings.setServerUrl = setServerUrl;
    await harness.service.chooseServer('cs.acme.com', false);
    assert.deepStrictEqual(
      { failed, writes: harness.settings.serverWrites, check: serverCheck() },
      {
        failed: {
          methods: ['cs-ide/auth-check-server'],
          check: { url: 'cs.acme.com', state: 'failed', error: UNREACHABLE_SERVER_ERROR },
          events: [],
        },
        writes: ['https://cs.acme.com'],
        check: null,
      }
    );
  });

  test('the debounced settings change after chooseServer does not cancel the login', async () => {
    let loginStarted = false;
    await startWith(() => reachableServer('https://cs.acme.com'));
    harness.transport
      .respond('cs-ide/auth-configure', () => authStatusFixture(loginStarted ? 'signing-in' : 'signed-out'))
      .respond('cs-ide/auth-login', () => {
        loginStarted = true;
        harness.transport.notify(authStatusFixture('signing-in'));
        return login;
      });
    await harness.service.chooseServer('cs.acme.com', true);
    harness.settings.update({});
    await flushPromises();
    assert.deepStrictEqual(
      { cancels: harness.transport.methods().filter((method) => method === 'cs-ide/auth-cancel-login'), state: harness.service.current.status?.state },
      { cancels: [], state: 'signing-in' }
    );
  });

  test('useEnvServer clears the server setting and configures', async () => {
    await startWith(() => unreachableServer('https://cs.acme.com'), { serverUrl: 'https://old.acme.com' });
    await harness.service.chooseServer('cs.acme.com', true);
    harness.transport.requests.length = 0;
    await harness.service.useEnvServer();
    assert.deepStrictEqual(
      { writes: harness.settings.serverWrites, requests: harness.transport.requests, check: serverCheck() },
      { writes: [undefined], requests: [{ method: 'cs-ide/auth-configure', params: NULL_CONFIGURATION }], check: null }
    );
  });

  test('cancelServerChange clears a failed check', async () => {
    await startWith(() => unreachableServer('https://cs.acme.com'));
    await harness.service.chooseServer('cs.acme.com', true);
    const failed = serverCheck();
    harness.service.cancelServerChange();
    assert.deepStrictEqual(
      { failed: (failed as { state: string }).state, check: serverCheck(), methods: harness.transport.methods() },
      { failed: 'failed', check: null, methods: ['cs-ide/auth-check-server'] }
    );
  });

  test('a failed server check is cleared when settings change triggers refresh', async () => {
    await startWith(() => unreachableServer('https://cs.acme.com'), { serverUrl: 'https://old.example.com' });
    await harness.service.chooseServer('cs.acme.com', true);
    const failed = serverCheck();
    harness.settings.update({ serverUrl: 'https://fixed.example.com' });
    await flushPromises();
    assert.deepStrictEqual(
      { failed: (failed as { state: string }).state, check: serverCheck() },
      { failed: 'failed', check: null }
    );
  });
});
