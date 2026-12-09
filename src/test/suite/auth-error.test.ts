import * as assert from 'assert';
import { AgentAuthError, agentAuthError, isAuthError } from '../../auth-error';
import { MissingAuthTokenError } from '../../missing-auth-token-error';
import { DevtoolsError } from '../../devtools-api/devtools-error';
import { aceErrorType } from '../../codescene-tab/webview/ace/cwf-webview-ace-panel';

const invalidToken = '[cs-agent] CodeScene authentication failed: access token is invalid or expired.';
const missingToken = '[cs-agent] CodeScene authentication failed: access token is missing.';
const unreachable = '[cs-agent] CodeScene authentication failed: could not reach the CodeScene API.';
const httpStatus = '[cs-agent] CodeScene authentication failed: API returned HTTP 500.';

suite('Auth error Test Suite', () => {
  const outputCases = [
    { name: 'invalid or expired token', output: `starting\n${invalidToken}\nopencode failed`, expected: 'CodeScene authentication failed: access token is invalid or expired.' },
    { name: 'missing token', output: missingToken, expected: 'CodeScene authentication failed: access token is missing.' },
    { name: 'unreachable API', output: unreachable, expected: undefined },
    { name: 'other HTTP status', output: httpStatus, expected: undefined },
    { name: 'no auth failure', output: 'opencode failed with exit code 1', expected: undefined },
  ];

  for (const { name, output, expected } of outputCases) {
    test(`agentAuthError for ${name}`, () => {
      const error = agentAuthError(output);
      assert.strictEqual(error?.message, expected);
      assert.strictEqual(error === undefined || error instanceof AgentAuthError, true);
    });
  }

  const errorCases: Array<{ name: string; error: unknown; auth: boolean }> = [
    { name: 'MissingAuthTokenError', error: new MissingAuthTokenError(), auth: true },
    { name: 'AgentAuthError', error: new AgentAuthError('CodeScene authentication failed: access token is invalid or expired.'), auth: true },
    { name: 'DevtoolsError 401', error: new DevtoolsError({ message: 'Unauthorized', status: 401 }), auth: true },
    { name: 'DevtoolsError 500', error: new DevtoolsError({ message: 'Server error', status: 500 }), auth: false },
    { name: 'generic Error', error: new Error(`Agent exited with code 1: ${unreachable}`), auth: false },
  ];

  for (const { name, error, auth } of errorCases) {
    test(`isAuthError for ${name}`, () => assert.strictEqual(isAuthError(error), auth));
    test(`aceErrorType for ${name}`, () => assert.strictEqual(aceErrorType(error), auth ? 'auth' : 'generic'));
  }
});
