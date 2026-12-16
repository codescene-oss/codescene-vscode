import * as assert from 'assert';
import type { HomeContextViewProps } from '../../centralized-webview-framework/types';
import { isAuthenticated, withAiPrompt } from '../../ai-prompt/ai-prompt-flag';

suite('AI prompt flag', () => {
  const homeProps = (): HomeContextViewProps => ({
    ideType: 'VSCode',
    view: 'home',
    featureFlags: ['onboarding'],
    data: { fileDeltaData: [] },
  });

  [
    { what: 'signed in with the sign-in flow', signedIn: true, token: '', expected: true },
    { what: 'signed out of the sign-in flow, even with an access token', signedIn: false, token: 'pat', expected: false },
    { what: 'no sign-in flow, with an access token', signedIn: undefined, token: 'pat', expected: true },
    { what: 'no sign-in flow, with a blank access token', signedIn: undefined, token: '  ', expected: false },
  ].forEach(({ what, signedIn, token, expected }) => {
    test(`authenticated when ${what}: ${expected}`, () => {
      assert.strictEqual(isAuthenticated(signedIn, token), expected);
    });
  });

  test('adds the ai-prompt flag only when authenticated', () => {
    assert.deepStrictEqual(withAiPrompt(homeProps(), true).featureFlags, ['onboarding', 'ai-prompt']);
    const props = homeProps();
    assert.strictEqual(withAiPrompt(props, false), props);
  });
});
