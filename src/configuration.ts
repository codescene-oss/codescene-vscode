import * as vscode from 'vscode';
import { logOutputChannel } from './log';

function getFirstNonBlankString(config: vscode.WorkspaceConfiguration, section: string, defaultValue: string): string {
  // This fallback logic prevents a bad behavior where a blank (perhaps even unset) Workspace value
  // can take priority over a non-blank User value.
  const inspected = config.inspect<string>(section);
  const sources = [
    config.get<string>(section, defaultValue), // First priority: default VS Code logic
    inspected?.workspaceValue,                 // Second priority: Workspace
    inspected?.globalValue,                    // Last priority: User
  ];

  const trimmed = sources.map((value) => (typeof value === 'string' ? value.trim() : ''));
  return trimmed.find(Boolean) ?? defaultValue;
}

export function getConfiguration<T>(section: string, defaultValue?: T): T | undefined {
  const config = vscode.workspace.getConfiguration('codescene');

  if (defaultValue === '') { // If the requested config is of type String, we can apply the following fallback logic:
    return getFirstNonBlankString(config, section, defaultValue as string) as T;
  }

  if (!defaultValue) {
    return config.get<T>(section);
  }

  return config.get<T>(section, defaultValue);
}

export function setConfiguration(section: string, value: any) {
  const codesceneConfig = vscode.workspace.getConfiguration('codescene');
  codesceneConfig.update(section, value).then(
    () => {},
    (err) => {
      logOutputChannel.error(`setConfiguration(${section}) failed: ${err}`);
    }
  );
}

export function onDidChangeConfiguration(
  section: string,
  listener: (e: { event: vscode.ConfigurationChangeEvent; value: any }) => any
) {
  return vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('codescene.' + section)) {
      listener({ event: e, value: getConfiguration(section) });
    }
  });
}

export function reviewCodeLensesEnabled() {
  return getConfiguration<boolean>('enableReviewCodeLenses');
}

export function toggleReviewCodeLenses() {
  const state = reviewCodeLensesEnabled();
  setConfiguration('enableReviewCodeLenses', !state);
}

export function getAuthToken() {
  return getConfiguration<string>('authToken', '');
}

export function automaticAnalysisEnabled() {
  return getConfiguration<boolean>('enableAutomaticAnalysis', true) !== false;
}

export function setAutomaticAnalysisEnabled(enabled: boolean) {
  const codesceneConfig = vscode.workspace.getConfiguration('codescene');
  const inspected = codesceneConfig.inspect<boolean>('enableAutomaticAnalysis');
  if (inspected?.workspaceValue !== undefined) {
    logOutputChannel.warn(
      'codescene.enableAutomaticAnalysis has a workspace value; clearing it so the user setting takes effect'
    );
    void codesceneConfig.update('enableAutomaticAnalysis', undefined, vscode.ConfigurationTarget.Workspace).then(
      () => {},
      (err) => {
        logOutputChannel.error(`clearing workspace enableAutomaticAnalysis failed: ${err}`);
      }
    );
  }
  void codesceneConfig.update('enableAutomaticAnalysis', enabled, vscode.ConfigurationTarget.Global).then(
    () => {},
    (err) => {
      logOutputChannel.error(`setConfiguration(enableAutomaticAnalysis) failed: ${err}`);
    }
  );
}
