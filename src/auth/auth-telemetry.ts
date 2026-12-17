import type { AuthErrorCode, AuthStatus } from '../centralized-webview-framework/types/auth';

export const GATE_SHOWN = 'auth/gate-shown';

export interface AuthTelemetryEvent {
  name: string;
  data?: Record<string, unknown>;
}

export function signInFailed(code: AuthErrorCode | undefined): AuthTelemetryEvent {
  return { name: 'auth-sign-in-failed', data: { 'error-code': code ?? 'unknown' } };
}

export function serverChosen(kind: 'cloud' | 'onprem'): AuthTelemetryEvent {
  return { name: 'auth-server-chosen', data: { kind } };
}

export function serverCheckFailed(code: AuthErrorCode | undefined): AuthTelemetryEvent {
  return { name: 'auth-server-check-failed', data: { 'error-code': code ?? 'unknown' } };
}

export function reauthorizeFailed(code: AuthErrorCode | undefined): AuthTelemetryEvent {
  return { name: 'auth-reauthorize-failed', data: { 'error-code': code ?? 'unknown' } };
}

function signedInData(status: AuthStatus): Record<string, unknown> | undefined {
  return status.user?.id ? { 'user-id': status.user.id } : undefined;
}

export function signInOutcome(previous: AuthStatus | null, next: AuthStatus): AuthTelemetryEvent | undefined {
  if (previous?.state !== 'signing-in' || next.state === 'signing-in') return undefined;
  const code = next.error?.code;
  if (code === 'auth/cancelled') return { name: 'auth-sign-in-cancelled' };
  if (code || next.state !== 'signed-in') return signInFailed(code);
  return { name: 'auth-sign-in-completed', data: signedInData(next) };
}
