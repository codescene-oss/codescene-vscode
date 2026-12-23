import * as assert from 'assert';
import type { ObjectivesSnapshot } from '../../centralized-webview-framework/types/objectives';
import { activateObjectives } from '../../objectives/objectives-feature';
import { GOAL_WORK_SESSIONS_CAPABILITY, OBJECTIVES_CAPABILITY, ObjectivesService } from '../../objectives/objectives-service';
import { fixture } from '../contract/contract';
import { flushPromises } from '../fakes/fake-auth-transport';
import { FakeObjectivesTransport } from '../fakes/fake-objectives-transport';
import { authStatusFixture, type AuthStatusFixture } from '../fixtures/auth/auth-fixtures';

const REPO_A = '/work/repo-a';
const REPO_B = '/work/repo-b';
const GOAL_ID = 7;
const SIGNED_IN = { active: true, signedIn: true, settled: true, repoPath: REPO_A };
const SIGNED_OUT = { active: true, signedIn: false, settled: false, repoPath: REPO_A };

function snapshotFor(repoRoot: string, state: ObjectivesSnapshot['state'] = 'ok'): ObjectivesSnapshot {
  return { ...fixture('objectives-snapshot', 'full', 'entity'), 'repo-root': repoRoot, state };
}

function withGoal(snapshot: ObjectivesSnapshot): ObjectivesSnapshot {
  return { ...snapshot, objectives: [{ ...snapshot.objectives[0], kind: 'goal', id: GOAL_ID }] };
}

suite('ObjectivesService', () => {
  let transport: FakeObjectivesTransport;
  let service: ObjectivesService;
  let changes: number;
  let answerState: ObjectivesSnapshot['state'];

  async function startService(capabilities: string[] = [OBJECTIVES_CAPABILITY]): Promise<void> {
    answerState = 'ok';
    transport = new FakeObjectivesTransport({ sha: 'sha', version: 'version', capabilities }, (repoPath) => withGoal(snapshotFor(repoPath, answerState)));
    service = new ObjectivesService(transport);
    changes = 0;
    service.onDidChange(() => changes++);
    await service.start();
  }

  function requestedRepos(): string[] {
    return transport.requests.map((request) => (request.params as Record<string, string>)['repo-path']);
  }

  teardown(() => service.dispose());

  const unavailableCases: Array<{ name: string; capabilities: string[]; active: boolean; repoPath: string | undefined }> = [
    { name: 'the server lacks objectives-v1', capabilities: [], active: true, repoPath: REPO_A },
    { name: 'sign-in is not active', capabilities: [OBJECTIVES_CAPABILITY], active: false, repoPath: REPO_A },
    { name: 'there is no repository', capabilities: [OBJECTIVES_CAPABILITY], active: true, repoPath: undefined },
  ];

  for (const { name, capabilities, active, repoPath } of unavailableCases) {
    test(`publishes nothing and asks for nothing when ${name}`, async () => {
      await startService(capabilities);
      service.setContext({ active, signedIn: true, settled: true, repoPath });
      await flushPromises();
      assert.deepStrictEqual(
        { requests: transport.requests, current: service.current, changes },
        { requests: [], current: undefined, changes: 0 }
      );
    });
  }

  test('requests the snapshot of the repository once it is active and publishes it', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    assert.deepStrictEqual(
      { requests: transport.requests, current: service.current, changes },
      { requests: [{ method: 'cs-ide/objectives', params: { 'repo-path': REPO_A } }], current: withGoal(snapshotFor(REPO_A)), changes: 1 }
    );
  });

  test('requests again when the repository changes, not when it stays the same', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_B });
    await flushPromises();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_B });
    await flushPromises();
    assert.deepStrictEqual({ requested: requestedRepos(), repo: service.current?.['repo-root'], changes }, { requested: [REPO_A, REPO_B], repo: REPO_B, changes: 3 });
  });

  test('publishes a pushed snapshot of the current repository and keeps one of another repository silent', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    transport.notify(snapshotFor(REPO_B));
    const afterOther = changes;
    transport.notify(snapshotFor(REPO_A, 'unavailable'));
    assert.deepStrictEqual({ afterOther, state: service.current?.state, changes }, { afterOther: 1, state: 'unavailable', changes: 2 });
  });

  test('does not publish an identical pushed snapshot twice', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    transport.notify(withGoal(snapshotFor(REPO_A)));
    assert.strictEqual(changes, 1);
  });

  test('asks again when the server restarts', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    transport.emitRestart();
    await flushPromises();
    assert.deepStrictEqual({ requested: requestedRepos(), current: service.current }, { requested: [REPO_A, REPO_A], current: withGoal(snapshotFor(REPO_A)) });
  });

  test('stops publishing when the restarted server lacks the capability', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    transport.emitRestart({ sha: 'sha', version: 'version', capabilities: [] });
    await flushPromises();
    assert.deepStrictEqual({ current: service.current, changes }, { current: undefined, changes: 2 });
  });

  test('asks and publishes nothing, even for a pushed snapshot, until sign-in has settled', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: false, repoPath: REPO_A });
    transport.notify(snapshotFor(REPO_A, 'no-project'));
    await flushPromises();
    assert.deepStrictEqual(
      { requests: transport.requests, current: service.current, changes },
      { requests: [], current: undefined, changes: 0 }
    );
  });

  test('requests and publishes once sign-in settles, and keeps publishing while it settles again', async () => {
    await startService();
    service.setContext({ active: true, signedIn: true, settled: false, repoPath: REPO_A });
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    service.setContext({ active: true, signedIn: true, settled: false, repoPath: REPO_A });
    assert.deepStrictEqual(
      { requested: requestedRepos(), current: service.current, changes },
      { requested: [REPO_A], current: withGoal(snapshotFor(REPO_A)), changes: 1 }
    );
  });

  test('keeps running when the request fails', async () => {
    await startService();
    transport.failRequests(new Error('boom'));
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    assert.deepStrictEqual({ current: service.current, changes }, { current: undefined, changes: 0 });
  });

  const loadingCases: Array<{ name: string; fail: boolean }> = [
    { name: 'the snapshot arrives', fail: false },
    { name: 'the request fails', fail: true },
  ];

  for (const { name, fail } of loadingCases) {
    test(`reports loading while the snapshot request is pending and stops when ${name}`, async () => {
      await startService();
      const transitions: boolean[] = [];
      service.onDidChangeLoading(() => transitions.push(service.loading));
      transport.holdRequests();
      if (fail) transport.failRequests(new Error('boom'));
      service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
      await flushPromises();
      const whilePending = service.loading;
      transport.releaseRequests();
      await flushPromises();
      assert.deepStrictEqual(
        { whilePending, after: service.loading, transitions, published: service.current !== undefined },
        { whilePending: true, after: false, transitions: [true, false], published: !fail }
      );
    });
  }

  const abandonedCases: Array<{ name: string; abandon: () => void }> = [
    { name: 'sign-in is no longer active', abandon: () => service.setContext({ active: false, signedIn: true, settled: true, repoPath: REPO_A }) },
    { name: 'the restarted server lacks the capability', abandon: () => transport.emitRestart({ sha: 'sha', version: 'version', capabilities: [] }) },
  ];

  for (const { name, abandon } of abandonedCases) {
    test(`stops reporting loading for a pending request as soon as ${name}`, async () => {
      await startService();
      const transitions: boolean[] = [];
      service.onDidChangeLoading(() => transitions.push(service.loading));
      transport.holdRequests();
      service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
      await flushPromises();
      abandon();
      await flushPromises();
      const whilePending = service.loading;
      transport.releaseRequests();
      await flushPromises();
      assert.deepStrictEqual({ whilePending, after: service.loading, transitions }, { whilePending: false, after: false, transitions: [true, false] });
    });
  }

  test('is not loading when it asks for nothing', async () => {
    await startService([]);
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    assert.strictEqual(service.loading, false);
  });

  test('sets workSessionsCapable to true when server advertises goal-work-sessions-v1', async () => {
    await startService([OBJECTIVES_CAPABILITY, GOAL_WORK_SESSIONS_CAPABILITY]);
    assert.strictEqual(service.workSessionsCapable, true);
  });

  test('sets workSessionsCapable to false when server lacks goal-work-sessions-v1', async () => {
    await startService([OBJECTIVES_CAPABILITY]);
    assert.strictEqual(service.workSessionsCapable, false);
  });

  test('resets workSessionsCapable to false when server restarts without the capability', async () => {
    await startService([OBJECTIVES_CAPABILITY, GOAL_WORK_SESSIONS_CAPABILITY]);
    assert.strictEqual(service.workSessionsCapable, true);
    transport.emitRestart({ sha: 'sha', version: 'version', capabilities: [OBJECTIVES_CAPABILITY] });
    await flushPromises();
    assert.strictEqual(service.workSessionsCapable, false);
  });

  test('findSnapshotWithGoal prefers current when the same goal id is in multiple cached snapshots', async () => {
    await startService();
    // Load REPO_A first
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_A });
    await flushPromises();
    // Push updated REPO_A snapshot with goal 123
    const snapshotA = snapshotFor(REPO_A);
    snapshotA.objectives = [{ ...snapshotA.objectives[0], kind: 'goal', id: 123 }];
    transport.notify(snapshotA);
    // Switch to REPO_B and load it
    service.setContext({ active: true, signedIn: true, settled: true, repoPath: REPO_B });
    await flushPromises();
    // Push updated REPO_B snapshot with the same goal id 123
    const snapshotB = snapshotFor(REPO_B);
    snapshotB.objectives = [{ ...snapshotB.objectives[0], kind: 'goal', id: 123 }];
    transport.notify(snapshotB);
    // Verify REPO_B is current
    assert.strictEqual(service.current?.['repo-root'], REPO_B, 'REPO_B should be current');
    // Verify current has goal 123
    const currentHasGoal = service.current?.objectives.some(obj => obj.kind === 'goal' && obj.id === 123);
    assert.strictEqual(currentHasGoal, true, 'Current snapshot should have goal 123');
    // Now REPO_B is current and both snapshots have goal 123
    // findSnapshotWithGoal should return REPO_B (current), not REPO_A (cached first in insertion order)
    const found = service.findSnapshotWithGoal(123);
    assert.strictEqual(found?.['repo-root'], REPO_B, 'Should prefer current snapshot over cached ones');
  });
  test('drops the snapshots of the session on sign-out', async () => {
    await startService();
    service.setContext(SIGNED_IN);
    await flushPromises();
    service.setContext(SIGNED_OUT);
    assert.deepStrictEqual(
      { current: service.current, found: service.findSnapshotWithGoal(GOAL_ID), changes },
      { current: undefined, found: undefined, changes: 2 }
    );
  });

  test('stores neither a late response nor a pushed snapshot of the previous session after sign-out', async () => {
    await startService();
    transport.holdRequests();
    service.setContext(SIGNED_IN);
    await flushPromises();
    service.setContext(SIGNED_OUT);
    transport.releaseRequests();
    await flushPromises();
    transport.notify(withGoal(snapshotFor(REPO_A)));
    assert.deepStrictEqual({ found: service.findSnapshotWithGoal(GOAL_ID), changes }, { found: undefined, changes: 0 });
  });

  test('requests and publishes a fresh snapshot when signing in again', async () => {
    await startService();
    service.setContext(SIGNED_IN);
    await flushPromises();
    service.setContext(SIGNED_OUT);
    answerState = 'no-project';
    service.setContext(SIGNED_IN);
    await flushPromises();
    assert.deepStrictEqual({ requested: requestedRepos(), state: service.current?.state }, { requested: [REPO_A, REPO_A], state: 'no-project' });
  });
});

suite('activateObjectives', () => {
  const settledCases: Array<{ status: AuthStatusFixture; syncing: boolean; requested: string[] }> = [
    { status: 'signed-in-oauth', syncing: false, requested: [REPO_A] },
    { status: 'signed-in-network-error', syncing: false, requested: [REPO_A] },
    { status: 'signed-in-oauth', syncing: true, requested: [] },
    { status: 'signed-in-refused', syncing: false, requested: [] },
    { status: 'signed-in-offline-expired', syncing: false, requested: [] },
    { status: 'signed-out', syncing: false, requested: [] },
  ];

  for (const { status, syncing, requested } of settledCases) {
    test(`${requested.length ? 'loads' : 'does not load'} objectives when ${status}${syncing ? ' and syncing' : ''}`, async () => {
      const transport = new FakeObjectivesTransport(
        { sha: 'sha', version: 'version', capabilities: [OBJECTIVES_CAPABILITY] },
        (repoPath) => snapshotFor(repoPath)
      );
      const feature = activateObjectives(transport);
      await flushPromises();

      feature.update({ active: true, status: authStatusFixture(status), syncing, repo: { path: REPO_A, name: 'repo-a' } });
      await flushPromises();

      assert.deepStrictEqual(
        transport.requests.map((request) => (request.params as Record<string, string>)['repo-path']),
        requested
      );
      feature.disposables.forEach((disposable) => disposable.dispose());
    });
  }
});
