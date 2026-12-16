import type { LocalFileResult, ObjectiveRecommendation, ObjectivesSnapshot } from '../centralized-webview-framework/types/objectives';
import type { FixGoalTarget, GoalFinding } from './goal-target';

type Objective = ObjectivesSnapshot['objectives'][number];

function findGoalObjective(
  snapshot: ObjectivesSnapshot | undefined,
  goalId: number
): Objective | 'goal-not-found' {
  if (!snapshot) return 'goal-not-found';
  const objective = snapshot.objectives.find((obj) => obj.kind === 'goal' && obj.id === goalId);
  return objective ?? 'goal-not-found';
}

function findingOf(recommendation: ObjectiveRecommendation | undefined, line: number | undefined): GoalFinding | undefined {
  const issues = recommendation?.evidence['code-health-issues'] ?? [];
  if (issues.length === 0 || line === undefined) return undefined;
  const fn = recommendation?.scope === 'function' ? { function: recommendation.target.replace(/:\d+$/, '') } : {};
  return { ...fn, issues, line };
}

function findingTarget(objective: Objective, file: LocalFileResult, repoRoot: string, goalId: number): FixGoalTarget | string {
  const finding = findingOf(objective.subject.recommendation, file.line);
  if (!finding) return 'no-finding';
  return { goalId, repoRoot, path: file.path, finding };
}

function validateFileEntry(
  objective: Objective,
  path: string,
  repoRoot: string,
  goalId: number
): FixGoalTarget | string {
  const file = objective.local?.files?.find((f) => f.path === path);
  if (!file) return 'file-not-in-goal';
  if (file.result !== 'violated') return 'not-violated';
  if (objective.subject.type === 'recommendation') return findingTarget(objective, file, repoRoot, goalId);
  if (file.value === undefined || file['comparison-value'] === undefined) return 'no-scores';

  return {
    goalId,
    metricId: objective['metric-id'],
    operator: objective.threshold.operator,
    target: file['comparison-value'],
    baseline: file.value,
    repoRoot,
    path,
  };
}

export function resolveFixGoalTarget(
  snapshot: ObjectivesSnapshot | undefined,
  goalId: number,
  path: string
): FixGoalTarget | string {
  const objective = findGoalObjective(snapshot, goalId);
  if (typeof objective === 'string') return objective;

  return validateFileEntry(objective, path, snapshot!['repo-root'], goalId);
}

export interface GoalPromptTarget {
  target: FixGoalTarget;
  why?: string;
}

export function resolveGoalPromptTarget(
  snapshot: ObjectivesSnapshot | undefined,
  goalId: number,
  path: string
): GoalPromptTarget | string {
  const target = resolveFixGoalTarget(snapshot, goalId, path);
  if (typeof target === 'string') return target;
  const objective = findGoalObjective(snapshot, goalId);
  const why = typeof objective === 'string' ? undefined : objective.subject.recommendation?.text;
  return { target, why };
}
