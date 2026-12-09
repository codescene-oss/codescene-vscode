import { DevtoolsError } from './devtools-api/devtools-error';
import { MissingAuthTokenError } from './missing-auth-token-error';

export class AgentAuthError extends Error {}

const agentAuthFailure = /CodeScene authentication failed: access token is (?:invalid or expired|missing)\./;

export function agentAuthError(output: string): AgentAuthError | undefined {
  const match = agentAuthFailure.exec(output);
  return match ? new AgentAuthError(match[0]) : undefined;
}

export function isAuthError(error: unknown): boolean {
  if (error instanceof MissingAuthTokenError || error instanceof AgentAuthError) return true;
  return error instanceof DevtoolsError && error.status === 401;
}
