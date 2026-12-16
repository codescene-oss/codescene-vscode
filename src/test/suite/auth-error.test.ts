import * as assert from 'assert';
import { isAuthError } from '../../auth-error';
import { DevtoolsError } from '../../devtools-api/devtools-error';

suite('Auth error Test Suite', () => {
  const errorCases: Array<{ name: string; error: unknown; auth: boolean }> = [
    { name: 'DevtoolsError 401', error: new DevtoolsError({ message: 'Unauthorized', status: 401 }), auth: true },
    { name: 'DevtoolsError 500', error: new DevtoolsError({ message: 'Server error', status: 500 }), auth: false },
    { name: 'generic Error', error: new Error('Unauthorized'), auth: false },
  ];

  for (const { name, error, auth } of errorCases) {
    test(`isAuthError for ${name}`, () => assert.strictEqual(isAuthError(error), auth));
  }
});
