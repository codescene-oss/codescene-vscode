import { DevtoolsError } from './devtools-api/devtools-error';

export function isAuthError(error: unknown): boolean {
  return error instanceof DevtoolsError && error.status === 401;
}
