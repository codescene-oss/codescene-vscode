import * as assert from 'assert';
import type { HomeContextViewProps } from '../../centralized-webview-framework/types';
import { aiPromptSettingEnabled, isAuthenticated, withAiPrompt } from '../../ai-prompt/ai-prompt-flag';
import { mockConfiguration, restoreDefaultConfiguration } from '../setup';

suite('AI prompt flag', () => {
  const homeProps = (): HomeContextViewProps => ({
    ideType: 'VSCode',
    view: 'home',
    featureFlags: ['onboarding'],
    data: { fileDeltaData: [] },
  });

  teardown(() => restoreDefaultConfiguration());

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

  [
    { what: 'unset', config: {}, expected: true },
    { what: 'on', config: { 'aiPrompt.enabled': true }, expected: true },
    { what: 'off', config: { 'aiPrompt.enabled': false }, expected: false },
  ].forEach(({ what, config, expected }) => {
    test(`setting enabled when ${what}: ${expected}`, () => {
      mockConfiguration('codescene', config);
      assert.strictEqual(aiPromptSettingEnabled(), expected);
    });
  });

  test('omits the ai-prompt flag when the setting is off, even when signed in', () => {
    mockConfiguration('codescene', { 'aiPrompt.enabled': false, authToken: 'pat' });
    assert.deepStrictEqual(withAiPrompt(homeProps()).featureFlags, ['onboarding']);
  });
});
