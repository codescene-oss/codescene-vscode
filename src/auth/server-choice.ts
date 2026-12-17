import type { AuthError, AuthStatus, ServerCheck } from '../centralized-webview-framework/types/auth';
import { authErrorCode, type AuthRpc, type ServerCheckResult } from './auth-rpc';

export const UNREACHABLE_SERVER_MESSAGE = 'Could not reach a CodeScene server at this address.';

const UNREACHABLE: AuthError = { code: 'auth/network', message: UNREACHABLE_SERVER_MESSAGE };

function errorMessage(error: unknown): string | undefined {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message ? message : undefined;
}

function thrownError(error: unknown): AuthError {
  const code = authErrorCode(error);
  if (!code) return UNREACHABLE;
  return { code, message: errorMessage(error) ?? UNREACHABLE_SERVER_MESSAGE };
}

export async function checkServer(rpc: Pick<AuthRpc, 'checkServer'>, url: string): Promise<ServerCheckResult> {
  try {
    return await rpc.checkServer(url);
  } catch (error) {
    return { url, reachable: false, 'oauth-supported': null, error: thrownError(error) };
  }
}

export function checkingServer(url: string): ServerCheck {
  return { url, state: 'checking', error: null };
}

export function failedServerCheck(url: string, result?: ServerCheckResult): ServerCheck {
  return { url, state: 'failed', error: result?.error ?? UNREACHABLE };
}

export function serverKind(url: string, status: AuthStatus | null): 'cloud' | 'onprem' {
  return url === status?.server['cloud-url'] ? 'cloud' : 'onprem';
}

export function startsBrowserSignIn(signIn: boolean, result: ServerCheckResult, status: AuthStatus | null): boolean {
  return signIn && result['oauth-supported'] !== false && status?.['env-token-present'] !== true && status?.state === 'signed-out';
}
