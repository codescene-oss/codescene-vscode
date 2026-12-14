import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import vscode from 'vscode';
import Telemetry, { catalogEventName } from '../../telemetry';
import { validate } from '../contract/contract';
import { DevtoolsAPI } from '../../devtools-api';
import { CsExtensionState } from '../../cs-extension-state';
import { mockWorkspaceFolders, restoreDefaultWorkspaceFolders, createMockWorkspaceFolder, setMockExtensionForTelemetry, resetMockExtensionForTelemetry, mockConfiguration, restoreDefaultConfiguration, fireConfigurationChange, resetConfigurationListeners, setMockTelemetryLevel, resetMockTelemetryLevel } from '../setup';
import { createMockExtensionContext } from '../mocks/mock-extension-context';
import { createHarness, type Harness, type HarnessOptions } from '../fakes/auth-service-harness';
import { flushPromises } from '../fakes/fake-auth-transport';
import { authStatusFixture } from '../fixtures/auth/auth-fixtures';

suite('Telemetry Test Suite', () => {
  test('creates the logger with unhandled errors forwarded and built-in common properties ignored', () => {
    let capturedOptions: vscode.TelemetryLoggerOptions | undefined;
    const originalCreateTelemetryLogger = (vscode.env as any).createTelemetryLogger;

    (vscode.env as any).createTelemetryLogger = (
      sender: vscode.TelemetrySender,
      options?: vscode.TelemetryLoggerOptions
    ) => {
      void sender;
      capturedOptions = options;
      return { logUsage: () => {}, logError: () => {}, onDidChangeEnableStates: () => ({ dispose: () => {} }), dispose: () => {} };
    };

    try {
      const extension = { id: 'test', packageJSON: { version: '1.0.0' } } as any;
      new Telemetry(extension);

      assert.ok(capturedOptions, 'Options should be passed to createTelemetryLogger');
      // VS Code forwards the extension's own unhandled errors to sendErrorData.
      assert.strictEqual(capturedOptions?.ignoreUnhandledErrors, false);
      // The CodeScene event catalog has no common.* properties (they include the VS Code machine id).
      assert.strictEqual(capturedOptions?.ignoreBuiltInCommonProperties, true);
    } finally {
      (vscode.env as any).createTelemetryLogger = originalCreateTelemetryLogger;
    }
  });
});

suite('Telemetry errors', () => {
  let sentErrors: any[] = [];
  let sentEvents: any[] = [];
  let telemetryError: (params: any) => void;
  let originalIdeServer: any;
  let originalInstance: any;
  let extension: any;

  setup(() => {
    mockConfiguration('codescene', { enableTelemetry: true });
    sentErrors = [];
    sentEvents = [];
    telemetryError = (params) => sentErrors.push(params);
    originalIdeServer = (DevtoolsAPI as any).ideServer;
    (DevtoolsAPI as any).ideServer = {
      telemetryError: (params: any) => telemetryError(params),
      telemetry: async (event: any) => {
        sentEvents.push(event);
        return { status: 200 };
      },
    };
    originalInstance = (Telemetry as any)._instance;
    extension = { id: 'codescene.codescene-vscode', packageJSON: { version: '1.0.0' } };
    setMockExtensionForTelemetry(extension);
    Telemetry.resetForTests();
    (Telemetry as any)._instance = new Telemetry(extension);
    mockWorkspaceFolders([createMockWorkspaceFolder('/workspace/project1')]);
  });

  teardown(() => {
    Telemetry.resetForTests();
    (DevtoolsAPI as any).ideServer = originalIdeServer;
    (Telemetry as any)._instance = originalInstance;
    resetMockExtensionForTelemetry();
    resetMockTelemetryLevel();
    restoreDefaultWorkspaceFolders();
    restoreDefaultConfiguration();
  });

  test('logError sends the error, its context and the workspace repositories as cs-ide/telemetry-error params', () => {
    const error = new TypeError('Cannot read properties of undefined');
    Telemetry.logError(error, 'Refactoring error');

    assert.deepStrictEqual(sentErrors, [
      {
        name: 'TypeError',
        message: 'Cannot read properties of undefined',
        stack: error.stack,
        context: 'Refactoring error',
        'repository-paths': ['/workspace/project1'],
      },
    ]);
    assert.strictEqual(sentEvents.length, 0, 'errors are not sent as cs-ide/telemetry events');
  });

  test('an unhandled error forwarded by VS Code without data is sent with only what the error has', () => {
    mockWorkspaceFolders(undefined);
    const error = new Error('');
    error.stack = undefined;
    captureSender().sendErrorData(error);

    assert.deepStrictEqual(sentErrors, [{ name: 'Error' }]);
  });

  test('logError sends nothing when the telemetry level is off and sends at the error level', () => {
    setMockTelemetryLevel('off');
    Telemetry.logError(new Error('off'), 'ctx');
    assert.strictEqual(sentErrors.length, 0);

    setMockTelemetryLevel('error');
    Telemetry.logError(new Error('on'), 'ctx');
    assert.strictEqual(sentErrors.length, 1);
  });

  test('logError sends nothing when telemetry is disabled in the extension', () => {
    (Telemetry as any)._instance = undefined;
    Telemetry.logError(new Error('disabled'), 'ctx');
    assert.strictEqual(sentErrors.length, 0);
  });

  test('a failure to send the error is swallowed', () => {
    telemetryError = () => {
      throw new Error('cs-ide/telemetry-error failed');
    };
    assert.doesNotThrow(() => Telemetry.logError(new Error('boom'), 'ctx'));
  });

  test('an error raised while sending an error is not reported', () => {
    telemetryError = (params) => {
      sentErrors.push(params);
      Telemetry.logError(new Error('nested'), 'while reporting');
    };
    Telemetry.logError(new Error('outer'), 'ctx');
    assert.deepStrictEqual(sentErrors.map((params) => params.message), ['outer']);

    Telemetry.logError(new Error('next'), 'ctx');
    assert.deepStrictEqual(sentErrors.map((params) => params.message), ['outer', 'next'], 'the guard is released');
  });

  function captureSender(): vscode.TelemetrySender {
    let captured: vscode.TelemetrySender | undefined;
    const originalCreateTelemetryLogger = (vscode.env as any).createTelemetryLogger;
    (vscode.env as any).createTelemetryLogger = (s: vscode.TelemetrySender, options?: any) => {
      captured = s;
      return originalCreateTelemetryLogger(s, options);
    };
    try {
      new Telemetry(extension);
    } finally {
      (vscode.env as any).createTelemetryLogger = originalCreateTelemetryLogger;
    }
    return captured!;
  }
});

suite('Telemetry envelope', () => {
  let capturedEvents: any[] = [];
  let originalIdeServer: any;
  let originalInstance: any;
  let originalStateProperties: PropertyDescriptor | undefined;
  let extension: any;

  setup(() => {
    mockConfiguration('codescene', { enableTelemetry: true });
    capturedEvents = [];

    originalStateProperties = Object.getOwnPropertyDescriptor(CsExtensionState, 'stateProperties');
    Object.defineProperty(CsExtensionState, 'stateProperties', {
      get: () => ({
        auth: { active: true, status: null },
        features: { analysis: { state: 'enabled' }, ace: { state: 'enabled' } },
      }),
      configurable: true,
    });

    originalIdeServer = (DevtoolsAPI as any).ideServer;
    (DevtoolsAPI as any).ideServer = {
      telemetry: async (event: any) => {
        capturedEvents.push(event);
        return { status: 200 };
      },
    };
    originalInstance = (Telemetry as any)._instance;
    (Telemetry as any).sessionId = 'test-session-id';
    extension = { id: 'codescene.codescene-vscode', packageJSON: { version: '1.0.0' } };
    setMockExtensionForTelemetry(extension);
    Telemetry.resetForTests();
    (Telemetry as any)._instance = new Telemetry(extension);
  });

  teardown(() => {
    Telemetry.resetForTests();
    (DevtoolsAPI as any).ideServer = originalIdeServer;
    (Telemetry as any)._instance = originalInstance;
    (Telemetry as any).sessionId = undefined;
    if (originalStateProperties) {
      Object.defineProperty(CsExtensionState, 'stateProperties', originalStateProperties);
    }
    resetMockExtensionForTelemetry();
    restoreDefaultWorkspaceFolders();
    restoreDefaultConfiguration();
  });

  test('carries the session id on every event', async () => {
    Telemetry.logUsage('test-event');
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.strictEqual(capturedEvents.length, 1, 'postTelemetry should be called once');
    const event = capturedEvents[0];
    assert.strictEqual(event['session-id'], 'test-session-id');
  });

  test('keeps the session id when telemetry is disabled and enabled again', async () => {
    Telemetry.logUsage('event-1');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const firstSessionId = capturedEvents[0]['session-id'];

    (Telemetry as any)._instance.dispose();
    (Telemetry as any)._instance = undefined;

    (Telemetry as any)._instance = new Telemetry(extension);
    Telemetry.logUsage('event-2');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const secondSessionId = capturedEvents[1]['session-id'];

    assert.strictEqual(firstSessionId, secondSessionId, 'Session ID should remain the same');
  });

  test('uses the workspace folders when no repository paths are given', async () => {
    mockWorkspaceFolders([
      createMockWorkspaceFolder('/workspace/project1'),
      createMockWorkspaceFolder('/workspace/project2'),
    ]);

    Telemetry.logUsage('test-event');
    await new Promise((resolve) => setTimeout(resolve, 100));

    const event = capturedEvents[0];
    assert.deepStrictEqual(event['repository-paths'], ['/workspace/project1', '/workspace/project2']);
  });

  test('omits repository paths without workspace folders', async () => {
    mockWorkspaceFolders(undefined);

    Telemetry.logUsage('test-event');
    await new Promise((resolve) => setTimeout(resolve, 100));

    const event = capturedEvents[0];
    assert.strictEqual(event['repository-paths'], undefined);
  });

  test('an AI event\'s repository root under the home directory reaches cs-ide unredacted', async () => {
    const repoPath = path.join(os.homedir(), 'repo');
    Telemetry.logUsage('ai/test', {
      'repository-paths': new vscode.TelemetryTrustedValue([repoPath]),
      'other-path': path.join(os.homedir(), 'other'),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const event = capturedEvents[0];
    assert.deepStrictEqual(event['repository-paths'], [repoPath], 'Trusted repository path should be unredacted');
    assert.strictEqual(event['other-path'], '<REDACTED: user-file-path>', 'Non-trusted path should be redacted');
  });

  test('an empty trusted repository list omits the field', async () => {
    Telemetry.logUsage('test-event', {
      'repository-paths': new vscode.TelemetryTrustedValue([]),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const event = capturedEvents[0];
    assert.strictEqual(event['repository-paths'], undefined, 'Empty repository list should be omitted');
  });

  test('sends nothing when enableTelemetry is false', async () => {
    mockConfiguration('codescene', { enableTelemetry: false });

    Telemetry.logUsage('test-event');
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.strictEqual(capturedEvents.length, 0, 'postTelemetry should not be called when telemetry is disabled');
  });

  test('a held event keeps the event-time it was logged with', async () => {
    const generation = Telemetry.routing.hold();

    const beforeTime = new Date();
    Telemetry.logUsage('test-event');
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.strictEqual(capturedEvents.length, 0, 'Event should be held');

    Telemetry.routing.ready(generation);
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.strictEqual(capturedEvents.length, 1, 'Event should be released');
    const event = capturedEvents[0];
    const eventTime = new Date(event['event-time']);

    const timeDiff = eventTime.getTime() - beforeTime.getTime();
    assert.ok(timeDiff >= 0 && timeDiff < 100, 'Event time should be close to when it was logged, not when released');
  });

  test('user-id from event data takes precedence over state', async () => {
    // Mock state to return 'old-user-id'
    Object.defineProperty(CsExtensionState, 'stateProperties', {
      get: () => ({
        auth: { active: true, status: { user: { id: 'old-user-id' } } },
        legacySession: { userId: 'old-legacy-id' },
        features: { analysis: { state: 'enabled' }, ace: { state: 'enabled' } },
      }),
      configurable: true,
    });

    // Send event with user-id in data
    Telemetry.logUsage('test-event', { 'user-id': 'new-user-id' });
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.strictEqual(capturedEvents.length, 1, 'postTelemetry should be called once');
    const event = capturedEvents[0];
    assert.strictEqual(event['user-id'], 'new-user-id', 'Event data user-id should not be overwritten by state');
  });
});

suite('Telemetry routing with auth', () => {
  const boundMs = 300;
  let capturedEvents: any[] = [];
  let originalIdeServer: any;
  let originalInstance: any;
  let originalStateProperties: PropertyDescriptor | undefined;
  let harness: Harness | undefined;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function startHarness(options: HarnessOptions = {}): Harness {
    harness = createHarness({ ...options, routing: Telemetry.routing });
    return harness;
  }

  function sentNames(): string[] {
    return capturedEvents.map((e) => e['event-name']);
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  setup(() => {
    mockConfiguration('codescene', { enableTelemetry: true });
    capturedEvents = [];

    originalStateProperties = Object.getOwnPropertyDescriptor(CsExtensionState, 'stateProperties');
    Object.defineProperty(CsExtensionState, 'stateProperties', {
      get: () => ({
        auth: { active: true, status: null },
        features: { analysis: { state: 'enabled' }, ace: { state: 'enabled' } },
      }),
      configurable: true,
    });

    originalIdeServer = (DevtoolsAPI as any).ideServer;
    (DevtoolsAPI as any).ideServer = {
      telemetry: async (event: any) => {
        capturedEvents.push(event);
        return { status: 200 };
      },
    };
    originalInstance = (Telemetry as any)._instance;
    (Telemetry as any).sessionId = 'test-session-id';
    const extension = { id: 'codescene.codescene-vscode', packageJSON: { version: '1.0.0' } };
    setMockExtensionForTelemetry(extension);
    Telemetry.resetForTests(boundMs);
    Telemetry.routing.hold();
    (Telemetry as any)._instance = new Telemetry(extension as any);
  });

  teardown(() => {
    harness?.service.dispose();
    harness = undefined;
    Telemetry.resetForTests();
    (DevtoolsAPI as any).ideServer = originalIdeServer;
    (Telemetry as any)._instance = originalInstance;
    (Telemetry as any).sessionId = undefined;
    if (originalStateProperties) {
      Object.defineProperty(CsExtensionState, 'stateProperties', originalStateProperties);
    }
    resetMockExtensionForTelemetry();
    restoreDefaultConfiguration();
  });

  test('routing stays held until a late auth-configure settles', async () => {
    const configure = deferred<unknown>();
    const h = startHarness();
    h.transport.respond('cs-ide/auth-configure', () => configure.promise);

    const loggedFrom = Date.now();
    Telemetry.logUsage('session-started');
    const loggedTo = Date.now();
    const started = h.service.start();
    await wait(20);

    assert.deepStrictEqual(sentNames(), []);
    assert.ok(h.transport.methods().includes('cs-ide/auth-configure'));

    configure.resolve(authStatusFixture('signed-out'));
    await started;
    await flushPromises();

    assert.deepStrictEqual(sentNames(), ['session-started']);
    const eventTime = new Date(capturedEvents[0]['event-time']).getTime();
    assert.ok(eventTime >= loggedFrom && eventTime <= loggedTo, 'the event keeps the time it was logged at');
  });

  test('routing is ready once the start is handled when sign-in is disabled', async () => {
    const h = startHarness({ signInEnabled: false });

    Telemetry.logUsage('session-started');
    await h.service.start();
    await flushPromises();

    assert.ok(!h.transport.methods().includes('cs-ide/auth-configure'));
    assert.deepStrictEqual(sentNames(), ['session-started']);
  });

  test('routing is ready when auth-configure fails', async () => {
    const configure = deferred<unknown>();
    const h = startHarness();
    h.transport.respond('cs-ide/auth-configure', () => configure.promise);

    Telemetry.logUsage('session-started');
    const started = h.service.start();
    await flushPromises();
    assert.deepStrictEqual(sentNames(), []);

    configure.reject(new Error('auth-configure failed'));
    await started;
    await flushPromises();

    assert.deepStrictEqual(sentNames(), ['session-started']);
  });

  test('the bound releases events when auth-configure never settles', async () => {
    const h = startHarness();
    h.transport.respond('cs-ide/auth-configure', () => new Promise(() => {}));

    Telemetry.logUsage('session-started');
    void h.service.start();
    await flushPromises();
    assert.deepStrictEqual(sentNames(), []);

    await wait(boundMs + 100);

    assert.deepStrictEqual(sentNames(), ['session-started']);
  });

  const restarts: Array<{ name: string; restart: (h: Harness) => void }> = [
    { name: 'restart', restart: (h) => void h.transport.restart() },
    {
      name: 'crash then a start',
      restart: (h) => {
        h.transport.crash();
        h.transport.emitRestart();
      },
    },
  ];

  restarts.forEach(({ name, restart }) => {
    test(`a cs-ide ${name} holds events again until the new configure settles`, async () => {
      const h = startHarness();
      await h.service.start();
      await flushPromises();

      const configure = deferred<unknown>();
      h.transport.respond('cs-ide/auth-configure', () => configure.promise);
      restart(h);
      Telemetry.logUsage('after-restart');
      await flushPromises();

      assert.deepStrictEqual(sentNames(), []);

      configure.resolve(authStatusFixture('signed-out'));
      await flushPromises();
      await flushPromises();

      assert.deepStrictEqual(sentNames(), ['after-restart']);
    });
  });

  test('a settings change does not hold events', async () => {
    const h = startHarness();
    await h.service.start();
    await flushPromises();

    const configure = deferred<unknown>();
    h.transport.respond('cs-ide/auth-configure', () => configure.promise);
    h.settings.update({ serverUrl: 'https://cs.example' });
    await flushPromises();
    Telemetry.logUsage('after-settings-change');
    await flushPromises();

    assert.deepStrictEqual(sentNames(), ['after-settings-change']);
    configure.resolve(authStatusFixture('signed-out'));
  });
});

suite('Session lifecycle', () => {
  let capturedEvents: any[] = [];
  let originalIdeServer: any;
  let originalInstance: any;
  let originalStateProperties: PropertyDescriptor | undefined;
  let extension: any;
  let resolvers: Array<() => void> = [];

  setup(() => {
    mockConfiguration('codescene', { enableTelemetry: true });
    capturedEvents = [];
    resolvers = [];

    originalStateProperties = Object.getOwnPropertyDescriptor(CsExtensionState, 'stateProperties');
    Object.defineProperty(CsExtensionState, 'stateProperties', {
      get: () => ({
        auth: { active: true, status: null },
        features: { analysis: { state: 'enabled' }, ace: { state: 'enabled' } },
      }),
      configurable: true,
    });

    originalIdeServer = (DevtoolsAPI as any).ideServer;
    (DevtoolsAPI as any).ideServer = {
      telemetry: async (event: any) => {
        if (resolvers.length > 0) {
          await new Promise<void>((resolve) => {
            resolvers.push(resolve);
          });
        }
        capturedEvents.push(event);
        return { status: 200 };
      },
    };
    originalInstance = (Telemetry as any)._instance;
    (Telemetry as any).sessionId = 'test-session-id';
    extension = { id: 'codescene.codescene-vscode', packageJSON: { version: '1.0.0' } };
    setMockExtensionForTelemetry(extension);
    Telemetry.resetForTests();
    (Telemetry as any).sessionStartSent = true;
    (Telemetry as any)._instance = new Telemetry(extension);
  });

  teardown(() => {
    Telemetry.resetForTests();
    (DevtoolsAPI as any).ideServer = originalIdeServer;
    (Telemetry as any)._instance = originalInstance;
    (Telemetry as any).sessionId = undefined;
    if (originalStateProperties) {
      Object.defineProperty(CsExtensionState, 'stateProperties', originalStateProperties);
    }
    resetMockExtensionForTelemetry();
    restoreDefaultWorkspaceFolders();
    restoreDefaultConfiguration();
    resolvers.forEach((r) => r());
    resolvers = [];
  });

  test('endSession logs session/ended and waits for in-flight events', async () => {
    let eventResolver: () => void;
    const eventPromise = new Promise<void>((resolve) => {
      eventResolver = resolve;
    });

    (DevtoolsAPI as any).ideServer = {
      telemetry: async (event: any) => {
        await eventPromise;
        capturedEvents.push(event);
        return { status: 200 };
      },
    };

    Telemetry.logUsage('test-event');

    const endPromise = Telemetry.endSession(500);
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.strictEqual(capturedEvents.length, 0, 'Events should be in flight');

    eventResolver!();
    await endPromise;

    assert.strictEqual(capturedEvents.length, 2, 'Both events should be captured');
    assert.strictEqual(capturedEvents[0]['event-name'], 'test-event');
    assert.strictEqual(capturedEvents[1]['event-name'], 'session-ended');
  });

  test('endSession times out after the bound when events never settle', async () => {
    (DevtoolsAPI as any).ideServer = {
      telemetry: async (event: any) => {
        await new Promise<void>(() => {});
        capturedEvents.push(event);
        return { status: 200 };
      },
    };

    Telemetry.logUsage('test-event');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const start = Date.now();
    await Telemetry.endSession(50);
    const elapsed = Date.now() - start;

    assert.ok(elapsed >= 45 && elapsed < 150, `Should wait approximately 50ms, waited ${elapsed}ms`);
  });

  test('endSession without an instance closes the gate and returns at once', async () => {
    (Telemetry as any)._instance = undefined;

    const start = Date.now();
    await Telemetry.endSession(500);
    const elapsed = Date.now() - start;

    assert.ok(elapsed < 50, `Should return at once, took ${elapsed}ms`);
  });

  test('endSession does not wait when telemetry is off and nothing is in flight', async () => {
    mockConfiguration('codescene', { enableTelemetry: false });

    const start = Date.now();
    await Telemetry.endSession(500);
    const elapsed = Date.now() - start;

    assert.ok(elapsed < 50, `Should return at once when telemetry is off, took ${elapsed}ms`);
    assert.strictEqual(capturedEvents.length, 0, 'No events should be logged');
  });

  test('endSession releases held events at once', async () => {
    Telemetry.routing.hold();

    Telemetry.logUsage('held-event');
    await new Promise((resolve) => setTimeout(resolve, 10));

    assert.strictEqual(capturedEvents.length, 0, 'Event should be held');

    await Telemetry.endSession(50);

    assert.ok(capturedEvents.length > 0, 'Events should be released');
    assert.strictEqual(capturedEvents[0]['event-name'], 'held-event');
    const endedEvent = capturedEvents.find((e) => e['event-name'] === 'session-ended');
    assert.ok(endedEvent, 'session-ended should be captured');
  });
});

suite('Telemetry setting listener', () => {
  let context: vscode.ExtensionContext;
  let originalInstance: any;
  let originalSessionId: any;

  const cases = [
    { name: 'enabling at runtime creates the logger', initial: false, next: true, key: 'codescene.enableTelemetry', expectInstance: true },
    { name: 'disabling at runtime disposes the logger', initial: true, next: false, key: 'codescene.enableTelemetry', expectInstance: false },
    { name: 'another extension\'s enableTelemetry is ignored', initial: false, next: true, key: 'otherext.enableTelemetry', expectInstance: false },
  ];

  setup(() => {
    if ((Telemetry as any)._instance) {
      (Telemetry as any)._instance.dispose();
    }
    (Telemetry as any)._instance = undefined;
    resetMockExtensionForTelemetry();
    originalInstance = undefined;
    originalSessionId = (Telemetry as any).sessionId;
  });

  cases.forEach(({ name, initial, next, key, expectInstance }) => {
    test(name, async () => {
      resetConfigurationListeners();
      mockConfiguration('codescene', { enableTelemetry: initial });
      context = createMockExtensionContext('/test/telemetry-listener');
      (context as any).extension = { id: 'codescene.codescene-vscode', packageJSON: { version: '1.0.0' } };
      await CsExtensionState.init(context);
      setMockExtensionForTelemetry((context as any).extension);
      await Telemetry.init(context);

      mockConfiguration('codescene', { enableTelemetry: next });
      fireConfigurationChange(key);

      assert.strictEqual((Telemetry as any)._instance !== undefined, expectInstance);
    });
  });

  teardown(() => {
    Telemetry.resetForTests();
    (Telemetry as any)._instance = originalInstance;
    (Telemetry as any).sessionId = originalSessionId;
    restoreDefaultConfiguration();
    resetConfigurationListeners();
    resetMockExtensionForTelemetry();
  });
});

suite('Session rule', () => {
  let capturedEvents: any[] = [];
  let originalIdeServer: any;
  let originalInstance: any;
  let originalSessionId: any;
  let context: vscode.ExtensionContext;

  const names = () => capturedEvents.map((e) => e['event-name']);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  const setTelemetry = (enableTelemetry: boolean) => {
    mockConfiguration('codescene', { enableTelemetry });
    fireConfigurationChange('codescene.enableTelemetry');
  };
  const init = async (enableTelemetry: boolean) => {
    mockConfiguration('codescene', { enableTelemetry });
    await Telemetry.init(context);
  };

  const cases: Array<{ name: string; run: () => Promise<void>; expected: string[] }> = [
    {
      name: 'enabled at start: started first, ended last',
      run: async () => {
        await init(true);
        Telemetry.routing.close();
        Telemetry.logUsage('x');
      },
      expected: ['session-started', 'x', 'session-ended'],
    },
    {
      name: 'disabled for the whole session: nothing',
      run: async () => {
        await init(false);
      },
      expected: [],
    },
    {
      name: 'enabled at runtime: started is sent then',
      run: async () => {
        await init(false);
        Telemetry.routing.close();
        setTelemetry(true);
        Telemetry.logUsage('x');
      },
      expected: ['session-started', 'x', 'session-ended'],
    },
    {
      name: 'off and on again: one start',
      run: async () => {
        await init(true);
        Telemetry.routing.close();
        setTelemetry(false);
        setTelemetry(true);
      },
      expected: ['session-started', 'session-ended'],
    },
    {
      name: 'setting off while the start is held, then on again',
      run: async () => {
        await init(true);
        setTelemetry(false);
        Telemetry.routing.close();
        setTelemetry(true);
      },
      expected: ['session-started', 'session-ended'],
    },
    {
      name: 'VS Code telemetry level off at init: no start, no end',
      run: async () => {
        setMockTelemetryLevel('off');
        await init(true);
        Telemetry.routing.close();
      },
      expected: [],
    },
    {
      name: 'VS Code telemetry turned on later: start then end',
      run: async () => {
        setMockTelemetryLevel('off');
        await init(true);
        Telemetry.routing.close();
        setMockTelemetryLevel('all');
        Telemetry.logUsage('x');
      },
      expected: ['session-started', 'x', 'session-ended'],
    },
  ];

  setup(async () => {
    capturedEvents = [];
    if ((Telemetry as any)._instance) {
      (Telemetry as any)._instance.dispose();
    }
    (Telemetry as any)._instance = undefined;
    resetMockExtensionForTelemetry();
    originalInstance = undefined;
    originalSessionId = (Telemetry as any).sessionId;
    originalIdeServer = (DevtoolsAPI as any).ideServer;
    (DevtoolsAPI as any).ideServer = {
      telemetry: async (event: any) => {
        capturedEvents.push(event);
        return { status: 200 };
      },
    };

    resetConfigurationListeners();
    context = createMockExtensionContext('/test/session-rule');
    (context as any).extension = { id: 'codescene.codescene-vscode', packageJSON: { version: '1.0.0' } };
    await CsExtensionState.init(context);
    setMockExtensionForTelemetry((context as any).extension);
    Telemetry.resetForTests();
  });

  teardown(() => {
    resetMockTelemetryLevel();
    Telemetry.resetForTests();
    (DevtoolsAPI as any).ideServer = originalIdeServer;
    (Telemetry as any)._instance = originalInstance;
    (Telemetry as any).sessionId = originalSessionId;
    restoreDefaultConfiguration();
    resetConfigurationListeners();
    resetMockExtensionForTelemetry();
  });

  cases.forEach(({ name, run, expected }) => {
    test(name, async () => {
      await run();
      await Telemetry.endSession(200);
      await settle();

      assert.deepStrictEqual(names(), expected);
    });
  });

  test('no session/ended when session/started is dropped due to >100 held events', async () => {
    await init(true);
    Telemetry.routing.hold();

    for (let i = 0; i < 105; i++) {
      Telemetry.logUsage(`event-${i}`);
    }

    Telemetry.routing.close();
    await Telemetry.endSession(200);
    await settle();

    const eventNames = names();
    const hasStart = eventNames.includes('session-started');
    const hasEnd = eventNames.includes('session-ended');

    assert.strictEqual(hasStart, false, 'session-started should have been dropped');
    assert.strictEqual(hasEnd, false, 'session-ended should not be sent when start was dropped');
  });
});

suite('Telemetry context for cs-ide', () => {
  const extension = { id: 'codescene.codescene-vscode', packageJSON: { version: '1.2.3' } };
  let originalInstance: any;

  setup(() => {
    originalInstance = (Telemetry as any)._instance;
    mockConfiguration('codescene', { enableTelemetry: true });
    setMockExtensionForTelemetry(extension);
    (Telemetry as any).sessionId = 'context-session';
    (Telemetry as any).extension = extension;
    (Telemetry as any)._instance = new Telemetry(extension as any);
  });

  teardown(() => {
    (Telemetry as any)._instance?.dispose();
    (Telemetry as any)._instance = originalInstance;
    (Telemetry as any).sessionId = undefined;
    (Telemetry as any).extension = undefined;
    delete process.env.X_CODESCENE_INTERNAL;
    resetMockTelemetryLevel();
    resetMockExtensionForTelemetry();
    restoreDefaultConfiguration();
  });

  test('carries the editor info and session id of the extension\'s own events, without ide-product', () => {
    const context = Telemetry.telemetryContext();
    assert.deepStrictEqual(context, {
      'editor-type': 'vscode',
      'editor-version': vscode.version,
      'extension-version': '1.2.3',
      'session-id': 'context-session',
      'telemetry-enabled': true,
    });
    validate('wire.json', 'TelemetryContextParams', context);
  });

  test('marks an internal user as internal', () => {
    process.env.X_CODESCENE_INTERNAL = '1';
    assert.strictEqual(Telemetry.telemetryContext()?.internal, true);
  });

  test('is disabled when VS Code telemetry is off', () => {
    setMockTelemetryLevel('off');
    assert.strictEqual(Telemetry.telemetryContext()?.['telemetry-enabled'], false);
  });

  test('is disabled when the extension\'s telemetry setting is off', () => {
    (Telemetry as any)._instance.dispose();
    (Telemetry as any)._instance = undefined;
    assert.strictEqual(Telemetry.telemetryContext()?.['telemetry-enabled'], false);
  });

  test('is absent before telemetry is initialized', () => {
    (Telemetry as any).sessionId = undefined;
    assert.strictEqual(Telemetry.telemetryContext(), undefined);
  });

  test('signals a change when VS Code telemetry consent changes', () => {
    let changes = 0;
    const subscription = Telemetry.onDidChangeContext(() => changes++);
    try {
      setMockTelemetryLevel('off');
      assert.ok(changes > 0);
    } finally {
      subscription.dispose();
    }
  });

  test('signals a change when the extension\'s telemetry setting changes', async () => {
    resetConfigurationListeners();
    const context = createMockExtensionContext('/test/telemetry-context');
    (context as any).extension = extension;
    await CsExtensionState.init(context);
    await Telemetry.init(context);
    let changes = 0;
    const subscription = Telemetry.onDidChangeContext(() => changes++);
    try {
      mockConfiguration('codescene', { enableTelemetry: false });
      fireConfigurationChange('codescene.enableTelemetry');
      assert.strictEqual(changes, 1);
      assert.strictEqual(Telemetry.telemetryContext()?.['telemetry-enabled'], false);
    } finally {
      subscription.dispose();
      Telemetry.resetForTests();
      resetConfigurationListeners();
    }
  });
});

suite('Catalog event names', () => {
  test('strips only the extension id segment VS Code puts in front', () => {
    assert.strictEqual(catalogEventName('codescene.codescene-vscode', 'codescene.codescene-vscode/auth-sign-in-started'), 'auth-sign-in-started');
    assert.strictEqual(catalogEventName('codescene.codescene-vscode', 'auth-sign-in-started'), 'auth-sign-in-started');
    assert.strictEqual(catalogEventName('codescene.codescene-vscode', 'other.ext/auth-sign-in-started'), 'other.ext/auth-sign-in-started');
    assert.strictEqual(catalogEventName('codescene.codescene-vscode', 'codescene.codescene-vscode/a/b'), 'a/b');
  });
});
