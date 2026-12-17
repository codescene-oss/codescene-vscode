import { FunctionInfoExternal, FunctionToRefactor } from './delta';
import { IdeContextType, WebViewPropsType } from './index';

export type MessageType = {
  messageType: 'update-renderer';
  payload: IdeContextType;
};

export type OpenDocsMessage = {
  messageType: 'open-docs-for-function';
  payload: {
    docType: string;
    fileName: string;
    fn?: FunctionInfoExternal;
  };
};

export type AiPromptTarget =
  | { kind: 'function'; fileName: string; fn?: FunctionInfoExternal; fnToRefactor?: FunctionToRefactor }
  | { kind: 'file'; fileName: string }
  | { kind: 'goal'; goalId: number; path: string };

export type AiPromptPayload = {
  target: AiPromptTarget;
  smells?: { category: string; details?: string; line?: number; guidance?: string }[];
  smellGuidance?: { category: string; guidance: string }[];
};

export type AiPromptMessage =
  | { messageType: 'open-ai-chat'; payload: AiPromptPayload }
  | { messageType: 'copy-ai-prompt'; payload: AiPromptPayload };

export type MessageToIDEType =
  | { messageType: 'init'; payload: WebViewPropsType['view'] }
  | {
      messageType: 'goto-function-location';
      payload: { fileName: string; fn?: FunctionInfoExternal };
    }
  | { messageType: 'open-settings' }
  | OpenDocsMessage
  | {
      messageType: 'request-and-present-refactoring';
      payload: {
        fileName: string;
        fn?: FunctionInfoExternal;
      };
    }
  | {
      messageType: 'close-onboarding';
      payload: { userCompletedOnboarding: boolean };
    }
  | {
      messageType: 'open-home';
    }
  | {
      messageType: 'show-onboarding';
    }
  | {
      messageType: 'apply';
    }
  | {
      messageType: 'close';
    }
  | {
      messageType: 'retry';
    }
  | {
      messageType: 'reject';
    }
  | {
      messageType: 'copyCode';
      payload?: { code: string };
    }
  | {
      messageType: 'acknowledged';
    }
  | {
      messageType: 'retry';
    }
  | {
      messageType: 'showDiff';
    }
  | {
      messageType: 'showLogoutput';
    }
  | {
      messageType: 'cancel';
    }
  | {
      messageType: 'stop-analysis';
    }
  | {
      messageType: 'start-analysis';
    }
  | { messageType: 'open-auth'; payload?: { screen?: 'account' | 'project' } }
  | { messageType: 'auth-close' }
  | { messageType: 'auth-skip-project' }
  | { messageType: 'auth-sign-in' }
  | { messageType: 'auth-open-browser-again' }
  | { messageType: 'auth-sign-out' }
  | { messageType: 'auth-retry' }
  | { messageType: 'auth-select-account'; payload: { accountId: string } }
  | { messageType: 'auth-link-project'; payload: { projectId: string | null } }
  | { messageType: 'auth-set-access-token'; payload: { token: string } }
  | { messageType: 'auth-remove-access-token' }
  | { messageType: 'auth-open-server-setting' }
  | { messageType: 'auth-choose-server'; payload: { url: string; signIn: boolean } }
  | { messageType: 'auth-use-env-server' }
  | { messageType: 'auth-cancel-server-change' }
  | { messageType: 'auth-open-pat-page' }
  | { messageType: 'goal-work-session-start'; payload: { goalId: number } }
  | AiPromptMessage
  | { messageType: 'auth-reauthorize' };
