import vscode from 'vscode';
import { canReauthorize } from '../auth/auth-commands';
import type { AuthSnapshot } from '../auth/auth-payload';
import { isLicensed } from '../auth/license-gate';
import { logOutputChannel } from '../log';
import { setCwfObjectives } from './cwf-objectives';
import { ObjectivesService, type ObjectivesContext } from './objectives-service';
import type { ObjectivesTransport } from './objectives-transport';
import { GoalWorkSessionRpc } from './goal-work-session-rpc';
import { handleGoalWorkSessionStart } from './goal-work-session-messages';
import { resolveGoalPromptTarget } from './goal-prompt-target';
import { registerAiPromptGoalResolver } from '../ai-prompt';
import { registerObjectivesMessages } from '../code-health-monitor/home/cwf-message-handlers';

export interface ObjectivesFeature {
  disposables: vscode.Disposable[];
  update(snapshot: ObjectivesAuth): void;
  startWorkSession(goalId: number): Promise<void>;
}

type ObjectivesAuth = Pick<AuthSnapshot, 'active' | 'status' | 'syncing' | 'repo'>;

export function objectivesContext({ active, status, syncing, repo }: ObjectivesAuth): ObjectivesContext {
  const signedIn = status?.state === 'signed-in';
  return { active, signedIn, settled: isLicensed({ active, status }) && !syncing, repoPath: repo?.path };
}

export function activateObjectives(transport: ObjectivesTransport): ObjectivesFeature {
  const service = new ObjectivesService(transport);
  const rpc = new GoalWorkSessionRpc(transport);
  let reauthorizable = false;

  const startWorkSession = async (goalId: number) => {
    await handleGoalWorkSessionStart(goalId, {
      rpc,
      snapshot: () => service.findSnapshotWithGoal(goalId),
      capable: () => service.workSessionsCapable,
      canReauthorize: () => reauthorizable,
      notify: {
        warn: (message, ...actions) => vscode.window.showWarningMessage(message, ...actions),
        info: (message) => vscode.window.showInformationMessage(message).then(() => {}),
      },
      executeCommand: (id) => vscode.commands.executeCommand(id),
      log: (message) => logOutputChannel.info(message),
    });
  };

  const publish = () => setCwfObjectives(service.current, { workSessions: service.workSessionsCapable, loading: service.loading });
  const disposables: vscode.Disposable[] = [
    service,
    service.onDidChange(publish),
    service.onDidChangeLoading(publish),
    registerObjectivesMessages({ startWorkSession }),
    registerAiPromptGoalResolver((goalId, path) =>
      resolveGoalPromptTarget(service.findSnapshotWithGoal(goalId), goalId, path)
    ),
  ];
  void service.start().catch((error: unknown) => logOutputChannel.warn(`[objectives] start failed: ${String(error)}`));
  return {
    disposables,
    update: (auth) => {
      reauthorizable = canReauthorize(auth);
      service.setContext(objectivesContext(auth));
    },
    startWorkSession,
  };
}
