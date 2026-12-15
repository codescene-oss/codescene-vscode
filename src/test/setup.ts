/* eslint-disable max-classes-per-file */
import Module from 'module';
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import { DiagnosticStub } from './stubs/diagnostic-stub';
import { EventEmitterStub } from './stubs/event-emitter-stub';
import { RangeStub } from './stubs/range-stub';
import { PositionStub } from './stubs/position-stub';
import { SelectionStub } from './stubs/selection-stub';
import { WorkspaceEditStub } from './stubs/workspace-edit-stub';
import { CodeActionStub } from './stubs/code-action-stub';
import { CodeLensStub } from './stubs/code-lens-stub';
import { ThemeColorStub } from './stubs/theme-color-stub';
import { ThemeIconStub } from './stubs/theme-icon-stub';
import { TreeItemStub } from './stubs/tree-item-stub';
import { DisposableStub } from './stubs/disposable-stub';

export let enableTestLogging = false;
export function setEnableTestLogging(value: boolean) {
  enableTestLogging = value;
}

export type CapturedLogLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace';
export type CapturedLog = { level: CapturedLogLevel; message: string };

let capturedLogs: CapturedLog[] = [];

export function resetCapturedLogs() {
  capturedLogs = [];
}

export function getCapturedLogs(): readonly CapturedLog[] {
  return capturedLogs;
}

export function capturedLogText(level?: CapturedLogLevel): string {
  return capturedLogs
    .filter((entry) => !level || entry.level === level)
    .map((entry) => `[${entry.level}] ${entry.message}`)
    .join('\n');
}

export function assertLogContains(level: CapturedLogLevel, snippet: string) {
  const match = capturedLogs.find((entry) => entry.level === level && entry.message.includes(snippet));
  assert.ok(match, `expected ${level} log containing ${JSON.stringify(snippet)}, got:\n${capturedLogText()}`);
}

export function assertLogOmits(snippet: string) {
  const match = capturedLogs.find((entry) => entry.message.includes(snippet));
  assert.ok(!match, `did not expect any log containing ${JSON.stringify(snippet)}: ${match?.message}`);
}

function formatLogArg(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function captureLog(name: string, level: CapturedLogLevel, message: string, extraArgs: unknown[]) {
  const extras = extraArgs.map(formatLogArg).filter((part) => part.length > 0).join(' ');
  const text = extras ? `${message} ${extras}` : String(message);
  capturedLogs.push({ level, message: text });
  if (!enableTestLogging) return;
  const line = `[${name}] ${level.toUpperCase()}: ${text}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

const defaultWorkspaceFolders = [
  {
    uri: { fsPath: '/Users/vemv/ext', scheme: 'file', authority: '', path: '/Users/vemv/ext', query: '', fragment: '' },
    name: 'ext',
    index: 0,
  },
];

export function mockWorkspaceFolders(workspaceFolders: any[] | undefined | null) {
  vscodeStub.workspace.workspaceFolders = workspaceFolders as any;
}

export function createMockWorkspaceFolder(fsPath: string, name: string = 'test-workspace', index: number = 0) {
  return {
    uri: { fsPath, scheme: 'file', authority: '', path: fsPath, query: '', fragment: '' },
    name,
    index,
  };
}

export function restoreDefaultWorkspaceFolders() {
  vscodeStub.workspace.workspaceFolders = defaultWorkspaceFolders as any;
}

export function setMockVisibleTextEditors(editors: any[]) {
  vscodeStub.window.visibleTextEditors = editors;
}

export function setMockTabGroups(tabGroups: any[]) {
  vscodeStub.window.tabGroups.all = tabGroups;
}

export function resetMockWindow() {
  vscodeStub.window.visibleTextEditors = [];
  vscodeStub.window.tabGroups.all = [];
  resetMockEvents();
  resetMockProgress();
}

function filterMatchesFile(filter: { pattern?: string }, fileName: string): boolean {
  const extension = filter.pattern?.match(/\*\*\/\*\.(\w+)$/)?.[1];
  return extension !== undefined && fileName.endsWith(`.${extension}`);
}

type MockProgress ={ title?: string; cancellable?: boolean; cancel: () => void };
const mockProgress: MockProgress[] = [];

export function getMockProgress(): MockProgress[] {
  return mockProgress;
}

export function resetMockProgress() {
  mockProgress.length = 0;
}

function withMockProgress(options: { title?: string; cancellable?: boolean }, task: (progress: any, token: any) => any) {
  const cancelled = createMockEvent<void>();
  const token = { isCancellationRequested: false, onCancellationRequested: cancelled.event };
  mockProgress.push({
    title: options.title,
    cancellable: options.cancellable,
    cancel: () => {
      token.isCancellationRequested = true;
      cancelled.fire();
    },
  });
  return Promise.resolve(task({ report: () => {} }, token));
}

function createMockEvent<T = any>() {
  const listeners: Array<(e: T) => any> = [];
  return {
    event: (listener: (e: T) => any) => {
      listeners.push(listener);
      return {
        dispose: () => {
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        },
      };
    },
    fire: (data?: T) => {
      listeners.slice().forEach((listener) => listener(data as T));
    },
    reset: () => {
      listeners.length = 0;
    },
  };
}

const didSaveTextDocument = createMockEvent();
const didCloseTextDocument = createMockEvent();
const didChangeTextDocument = createMockEvent();
const didChangeVisibleTextEditors = createMockEvent();
const didChangeActiveTextEditor = createMockEvent();
const didChangeTabs = createMockEvent();

export function fireDidSaveTextDocument(document: any) {
  didSaveTextDocument.fire(document);
}

export function fireDidCloseTextDocument(document: any) {
  didCloseTextDocument.fire(document);
}

export function fireDidChangeVisibleTextEditors() {
  didChangeVisibleTextEditors.fire(undefined);
}

export function fireDidChangeTabs() {
  didChangeTabs.fire(undefined);
}

export function resetMockEvents() {
  didSaveTextDocument.reset();
  didCloseTextDocument.reset();
  didChangeTextDocument.reset();
  didChangeVisibleTextEditors.reset();
  didChangeActiveTextEditor.reset();
  didChangeTabs.reset();
}

let mockGitRepositories: any[] = [];
let mockFindFilesResults: any[] = [];

const appliedEdits: WorkspaceEditStub[] = [];
let editsAccepted = true;

export function refuseEdits(refuse = true) {
  editsAccepted = !refuse;
}

export function getAppliedEdits(): readonly WorkspaceEditStub[] {
  return appliedEdits;
}

export function resetAppliedEdits() {
  appliedEdits.length = 0;
  editsAccepted = true;
}

function createMockTextEditor(documentOrUri: any) {
  return {
    document: documentOrUri,
    selection: undefined as any,
    viewColumn: 1,
    revealRange: () => {},
  };
}

export function setMockFindFilesResults(results: any[]) {
  mockFindFilesResults = results;
}

export function clearMockFindFilesResults() {
  mockFindFilesResults = [];
}

export type MockWebviewPanel = {
  visible: boolean;
  webview: {
    onDidReceiveMessage: (
      callback: (message: unknown) => void,
      thisArg?: unknown
    ) => { dispose: () => void };
    postMessage: (message: unknown) => Promise<boolean>;
    html: string;
    cspSource: string;
    asWebviewUri: (uri: { toString: () => string }) => string;
  };
  onDidDispose: (callback: () => void) => { dispose: () => void };
  dispose: () => void;
  reveal: (viewColumn?: unknown, preserveFocus?: boolean) => void;
};

let messageHandler: ((message: unknown) => void) | undefined;
let disposeHandler: (() => void) | undefined;
const postMessageCalls: unknown[] = [];

export function getWebviewMessageHandler(): ((message: unknown) => void) | undefined {
  return messageHandler;
}

export function getWebviewPostMessageCalls(): unknown[] {
  return postMessageCalls;
}

export function resetWebviewPanelMocks() {
  messageHandler = undefined;
  disposeHandler = undefined;
  postMessageCalls.length = 0;
}

function createMockWebviewPanel(): MockWebviewPanel {
  const panel: MockWebviewPanel = {
    visible: false,
    webview: {
      onDidReceiveMessage: (callback: (message: unknown) => void, thisArg?: unknown) => {
        messageHandler = thisArg ? callback.bind(thisArg) : callback;
        return { dispose: () => {} };
      },
      postMessage: async (message: unknown) => {
        postMessageCalls.push(message);
        return true;
      },
      html: '',
      cspSource: 'vscode-resource:',
      asWebviewUri: (uri: { toString: () => string }) => uri.toString(),
    },
    onDidDispose: (callback: () => void) => {
      disposeHandler = callback;
      return { dispose: () => {} };
    },
    dispose: () => {
      disposeHandler?.();
    },
    reveal: () => {
      panel.visible = true;
    },
  };
  return panel;
}

export type MockWebviewView = {
  visible: boolean;
  webview: MockWebviewPanel['webview'] & { options?: unknown };
  onDidChangeVisibility: (listener: () => void) => { dispose: () => void };
  setVisible: (visible: boolean) => void;
};

export function createMockWebviewView(): MockWebviewView {
  const visibility = createMockEvent<void>();
  const view: MockWebviewView = {
    visible: true,
    webview: createMockWebviewPanel().webview,
    onDidChangeVisibility: visibility.event,
    setVisible: (visible: boolean) => {
      view.visible = visible;
      visibility.fire();
    },
  };
  return view;
}

export function setMockGitRepositories(repos: any[]) {
  mockGitRepositories = repos;
}

export function clearMockGitRepositories() {
  mockGitRepositories = [];
}

function createMockGitApi() {
  return {
    repositories: mockGitRepositories,
    getRepository: (uri: { fsPath?: string; path?: string }) => {
      const fsPath = uri.fsPath || uri.path || '';
      return mockGitRepositories.find((repo) => fsPath.startsWith(repo.rootUri.fsPath)) || null;
    },
    onDidOpenRepository: () => ({ dispose: () => {} }),
    onDidCloseRepository: () => ({ dispose: () => {} }),
  };
}

export class TelemetryTrustedValueStub {
  constructor(public readonly value: any) {}
}

type TelemetryLevel = 'all' | 'error' | 'crash' | 'off';
let mockTelemetryLevel: TelemetryLevel = 'all';
let mockExtensionForTelemetry: { id: string } | undefined;
const telemetryEnableStatesEmitter = new EventEmitterStub<void>();

export function setMockTelemetryLevel(level: TelemetryLevel) {
  if (mockTelemetryLevel === level) return;
  mockTelemetryLevel = level;
  telemetryEnableStatesEmitter.fire();
}

export function resetMockTelemetryLevel() {
  setMockTelemetryLevel('all');
}

export function setMockExtensionForTelemetry(extension: { id: string }) {
  mockExtensionForTelemetry = extension;
}

export function resetMockExtensionForTelemetry() {
  mockExtensionForTelemetry = undefined;
}

function cleanTelemetryString(value: string): string {
  const homeDir = os.homedir();
  return homeDir && value.includes(homeDir) ? '<REDACTED: user-file-path>' : value;
}

function deepCleanTelemetryData(data: any): any {
  if (data instanceof TelemetryTrustedValueStub) return data.value;
  if (typeof data === 'string') return cleanTelemetryString(data);
  if (Array.isArray(data)) return data.map(deepCleanTelemetryData);
  if (data && typeof data === 'object') {
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, deepCleanTelemetryData(value)]));
  }
  return data;
}

class TabInputTextStub {
  constructor(public uri: any) {}
}

const vscodeStub = {
  TelemetryTrustedValue: TelemetryTrustedValueStub,
  // The editor version is always a string in VS Code; telemetry sends it as editor-version.
  version: '1.112.0',
  TabInputText: TabInputTextStub,
  extensions: {
    getExtension: (id: string) => {
      if (id === 'vscode.git') {
        return {
          exports: {
            getAPI: (version: number) => {
              void version;
              return createMockGitApi();
            },
          },
        };
      }
      return undefined;
    },
  },
  window: {
    visibleTextEditors: [] as any[],
    tabGroups: { all: [] as any[], onDidChangeTabs: didChangeTabs.event },
    state: {
      focused: true,
    },
    onDidChangeWindowState: (listener: any) => {
      void listener;
      return { dispose: () => {} };
    },
    onDidChangeActiveTextEditor: didChangeActiveTextEditor.event,
    onDidChangeVisibleTextEditors: didChangeVisibleTextEditors.event,
    registerUriHandler: () => ({ dispose: () => {} }),
    createOutputChannel: (name: string) => ({
      append: (text: string) => captureLog(name, 'info', text, []),
      appendLine: (text: string) => captureLog(name, 'info', text, []),
      clear: () => {},
      show: () => {},
      hide: () => {},
      dispose: () => {},
      error: (text: string, ...args: unknown[]) => captureLog(name, 'error', text, args),
      warn: (text: string, ...args: unknown[]) => captureLog(name, 'warn', text, args),
      info: (text: string, ...args: unknown[]) => captureLog(name, 'info', text, args),
      debug: (text: string, ...args: unknown[]) => captureLog(name, 'debug', text, args),
      trace: (text: string, ...args: unknown[]) => captureLog(name, 'trace', text, args),
    }),
    setStatusBarMessage: (text: string, timeout?: number) => ({ dispose: () => {} }),
    withProgress: withMockProgress,
    showErrorMessage: (message: string, ...items: any[]) => Promise.resolve(undefined),
    showInformationMessage: (message: string, ...items: any[]) => Promise.resolve(undefined),
    showWarningMessage: (message: string, ...items: any[]) => Promise.resolve(undefined),
    showQuickPick: (items: any, options?: any) => Promise.resolve(undefined),
    showInputBox: (options?: any) => Promise.resolve(undefined),
    registerWebviewViewProvider: (id: string, provider: any) => {
      void id;
      void provider;
      return { dispose: () => {} };
    },
    registerFileDecorationProvider: (provider: any) => {
      void provider;
      return { dispose: () => {} };
    },
    createTreeView: (id: string, opts: any) => {
      void id;
      void opts;
      return {
        visible: false,
        selection: [],
        badge: undefined,
        message: undefined,
        title: undefined,
        description: undefined,
        onDidChangeSelection: () => ({ dispose: () => {} }),
        onDidChangeVisibility: () => ({ dispose: () => {} }),
        onDidCollapseElement: () => ({ dispose: () => {} }),
        onDidExpandElement: () => ({ dispose: () => {} }),
        reveal: () => Promise.resolve(),
        dispose: () => {},
      };
    },
    createStatusBarItem: () => ({
      text: '',
      tooltip: '',
      command: '',
      backgroundColor: undefined,
      show: () => {},
      hide: () => {},
      dispose: () => {},
    }),
    createWebviewPanel: () => createMockWebviewPanel(),
    showTextDocument: async (documentOrUri: any) => createMockTextEditor(documentOrUri),
  },
  ViewColumn: { Beside: 2, Active: 1, One: 1, Two: 2, Three: 3 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  commands: {
    registerCommand: () => ({ dispose: () => {} }),
    executeCommand: () => Promise.resolve(),
  },
  workspace: {
    workspaceFolders: defaultWorkspaceFolders as any,
    findFiles: async () => {
      return mockFindFilesResults;
    },
    applyEdit: async (edit: WorkspaceEditStub) => {
      if (!editsAccepted) return false;
      appliedEdits.push(edit);
      return true;
    },
    openTextDocument: async (pathOrUri: string | { fsPath: string }) => {
      const filePath = typeof pathOrUri === 'string' ? pathOrUri : pathOrUri.fsPath;
      const content = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : '';
      const lines = content.split('\n');
      return {
        uri: {
          scheme: 'file',
          authority: '',
          path: filePath,
          query: '',
          fragment: '',
          fsPath: filePath,
          with: () => ({}),
          toString: () => filePath,
          toJSON: () => ({ scheme: 'file', path: filePath }),
        },
        fileName: filePath,
        isUntitled: false,
        languageId: filePath.endsWith('.ts') ? 'typescript' : filePath.endsWith('.js') ? 'javascript' : 'plaintext',
        version: 1,
        isDirty: false,
        isClosed: false,
        eol: 1,
        lineCount: lines.length,
        getText: (range?: any) => {
          if (!range) return content;
          const startLine = range.start?.line ?? 0;
          const endLine = range.end?.line ?? lines.length - 1;
          return lines.slice(startLine, endLine + 1).join('\n');
        },
        lineAt: (lineOrPosition: number | { line: number }) => {
          const lineNum = typeof lineOrPosition === 'number' ? lineOrPosition : lineOrPosition.line;
          const text = lines[lineNum] || '';
          return {
            lineNumber: lineNum,
            text,
            range: { start: { line: lineNum, character: 0 }, end: { line: lineNum, character: text.length } },
            rangeIncludingLineBreak: { start: { line: lineNum, character: 0 }, end: { line: lineNum + 1, character: 0 } },
            firstNonWhitespaceCharacterIndex: text.search(/\S/),
            isEmptyOrWhitespace: text.trim().length === 0,
          };
        },
        offsetAt: (position: { line: number; character: number }) => {
          let offset = 0;
          for (let i = 0; i < position.line && i < lines.length; i++) {
            offset += lines[i].length + 1;
          }
          return offset + position.character;
        },
        positionAt: (offset: number) => {
          let remaining = offset;
          for (let i = 0; i < lines.length; i++) {
            if (remaining <= lines[i].length) {
              return { line: i, character: remaining };
            }
            remaining -= lines[i].length + 1;
          }
          return { line: lines.length - 1, character: lines[lines.length - 1]?.length || 0 };
        },
        getWordRangeAtPosition: () => undefined,
        validateRange: (range: any) => range,
        validatePosition: (position: any) => position,
        save: () => Promise.resolve(true),
      };
    },
    onDidChangeConfiguration: (listener: any) => {
      configurationListeners.push(listener);
      return {
        dispose: () => {
          const index = configurationListeners.indexOf(listener);
          if (index !== -1) {
            configurationListeners.splice(index, 1);
          }
        },
      };
    },
    onDidCloseTextDocument: didCloseTextDocument.event,
    onDidSaveTextDocument: didSaveTextDocument.event,
    onDidChangeTextDocument: didChangeTextDocument.event,
    onDidChangeWorkspaceFolders: (listener: any) => {
      void listener;
      return { dispose: () => {} };
    },
    textDocuments: [],
    registerTextDocumentContentProvider: () => ({ dispose: () => {} }),
    createFileSystemWatcher: () => ({
      onDidCreate: () => ({ dispose: () => {} }),
      onDidChange: () => ({ dispose: () => {} }),
      onDidDelete: () => ({ dispose: () => {} }),
      dispose: () => {},
    }),
    getConfiguration: (section?: string) => ({
      get: () => undefined,
      has: () => false,
      inspect: () => undefined,
      update: () => Promise.resolve(),
    }),
    fs: {
      stat: async (uri: any) => {
        const fsPath = uri.fsPath || uri.path;
        return new Promise((resolve, reject) => {
          fs.stat(fsPath, (err: any, stats: any) => {
            if (err) {
              reject(err);
            } else {
              resolve({
                type: stats.isFile() ? 1 : stats.isDirectory() ? 2 : 0,
                ctime: stats.ctimeMs,
                mtime: stats.mtimeMs,
                size: stats.size,
              });
            }
          });
        });
      },
    },
  },
  languages: {
    setTextDocumentLanguage: async (document: any) => document,
    match: (selector: any, document: any) => {
      if (!document?.fileName || !Array.isArray(selector)) {
        return 0;
      }
      return selector.some((filter) => filterMatchesFile(filter, document.fileName)) ? 1 : 0;
    },
    createDiagnosticCollection: (name?: string) => ({
      name: name || 'default',
      set: () => {},
      delete: () => {},
      clear: () => {},
      forEach: () => {},
      get: () => undefined,
      has: () => false,
      dispose: () => {},
    }),
    registerCodeActionsProvider: () => ({
      dispose: () => {}
    }),
    registerCodeLensProvider: () => ({
      dispose: () => {}
    }),
  },
  Diagnostic: DiagnosticStub,
  EventEmitter: EventEmitterStub,
  Range: RangeStub,
  Position: PositionStub,
  Selection: SelectionStub,
  TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
  WorkspaceEdit: WorkspaceEditStub,
  CodeAction: CodeActionStub,
  CodeLens: CodeLensStub,
  DiagnosticSeverity: {
    Error: 0,
    Warning: 1,
    Information: 2,
    Hint: 3,
  },
  ThemeColor: ThemeColorStub,
  TreeItem: TreeItemStub,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: ThemeIconStub,
  CodeActionKind: {
    QuickFix: 'quickfix',
    Refactor: 'refactor',
    RefactorExtract: 'refactor.extract',
    RefactorInline: 'refactor.inline',
    RefactorRewrite: 'refactor.rewrite',
    Source: 'source',
    SourceOrganizeImports: 'source.organizeImports',
    Empty: '',
  },
  Disposable: DisposableStub,
  authentication: {
    registerAuthenticationProvider: () => ({ dispose: () => {} }),
    getSession: async () => undefined,
  },
  env: {
    appName: 'Visual Studio Code',
    get isTelemetryEnabled() {
      return mockTelemetryLevel !== 'off';
    },
    onDidChangeTelemetryEnabled: telemetryEnableStatesEmitter.event,
    createTelemetryLogger: (sender: any, options?: any) => {
      const capturedOptions = options;
      const extensionId = mockExtensionForTelemetry?.id || 'unknown';
      return {
        logUsage: (name: string, data?: Record<string, any>) => {
          if (mockTelemetryLevel === 'off') {
            return;
          }
          const cleaned = data ? deepCleanTelemetryData(data) : undefined;
          sender.sendEventData(`${extensionId}/${name}`, cleaned);
        },
        logError: (error: Error, data?: Record<string, any>) => {
          if (mockTelemetryLevel !== 'all' && mockTelemetryLevel !== 'error') {
            return;
          }
          sender.sendErrorData(error, data);
        },
        get isUsageEnabled() {
          return mockTelemetryLevel !== 'off';
        },
        onDidChangeEnableStates: telemetryEnableStatesEmitter.event,
        dispose: () => {},
        _capturedOptions: capturedOptions,
      };
    },
  },
  Uri: {
    parse: (value: string) => ({
      scheme: 'file',
      authority: '',
      path: value,
      query: '',
      fragment: '',
      fsPath: value,
      with: () => ({}),
      toString: () => value,
      toJSON: () => ({ scheme: 'file', path: value }),
    }),
    file: (path: string) => ({
      scheme: 'file',
      authority: '',
      path,
      query: '',
      fragment: '',
      fsPath: path,
      with: () => ({}),
      toString: () => path,
      toJSON: () => ({ scheme: 'file', path }),
    }),
    from: ({ scheme, path = '', query = '' }: { scheme: string; path?: string; query?: string }) => ({
      scheme,
      authority: '',
      path,
      query,
      fragment: '',
      fsPath: path,
      with: () => ({}),
      toString: () => `${scheme}:${path}`,
      toJSON: () => ({ scheme, path }),
    }),
    joinPath: (base: any, ...segments: string[]) => {
      const joined = [base.toString(), ...segments].join('/');
      return {
        scheme: 'file',
        authority: '',
        path: joined,
        query: '',
        fragment: '',
        fsPath: joined,
        with: () => ({}),
        toString: () => joined,
        toJSON: () => ({ scheme: 'file', path: joined }),
      };
    },
  },
};

const defaultGetConfiguration = vscodeStub.workspace.getConfiguration;

let configurationListeners: Array<(event: any) => void> = [];

export function fireConfigurationChange(...keys: string[]): void {
  const event = {
    affectsConfiguration: (section: string) =>
      keys.some((k) => k === section || k.startsWith(section + '.')),
  };
  configurationListeners.forEach((listener) => listener(event));
}

export function resetConfigurationListeners(): void {
  configurationListeners = [];
}

export function mockConfiguration(section: string, config: Record<string, any>) {
  const originalGetConfiguration = vscodeStub.workspace.getConfiguration;
  vscodeStub.workspace.getConfiguration = ((configSection?: string) => {
    if (configSection === section) {
      return {
        get: (key: string, defaultValue?: any) => {
          if (key in config) {
            return config[key];
          }
          return defaultValue;
        },
        has: () => false,
        inspect: () => undefined,
        update: () => Promise.resolve(),
      };
    }
    return originalGetConfiguration(configSection);
  }) as any;
}

export function restoreDefaultConfiguration() {
  vscodeStub.workspace.getConfiguration = defaultGetConfiguration;
}

const originalRequire = Module.prototype.require;
(Module.prototype.require as any) = function (this: any, id: string) {
  if (id === 'vscode') {
    return { ...vscodeStub, default: vscodeStub };
  }
  return originalRequire.apply(this, arguments as any);
};

export const mochaHooks = {
  beforeEach() {
    resetCapturedLogs();
  },
  async afterAll() {
    const api = await import('../devtools-api');
    api.DevtoolsAPI.dispose();
  },
};
