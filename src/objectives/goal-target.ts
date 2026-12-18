interface GoalFile {
  goalId: number;
  repoRoot: string;
  path: string;
}

export interface ScoreGoalTarget extends GoalFile {
  metricId: string;
  operator: string;
  target: number;
  baseline: number;
}

export interface GoalFinding {
  function?: string;
  issues: string[];
  line: number;
}

export interface FindingGoalTarget extends GoalFile {
  finding: GoalFinding;
}

export type GoalTarget = ScoreGoalTarget | FindingGoalTarget;

export function isFindingGoal(goal: GoalTarget): goal is FindingGoalTarget {
  return 'finding' in goal;
}
