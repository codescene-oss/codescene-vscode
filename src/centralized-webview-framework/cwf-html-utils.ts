import { Webview } from 'vscode';
import { IdeContextType } from './types';
import { getUri, nonce } from '../webview-utils';
import { FeatureFlags } from './types/cwf-feature';
import { withCwfAuth } from '../auth/cwf-auth';
import { withAiPrompt } from '../ai-prompt/ai-prompt-flag';
import type { MessageType } from './types/messages';
import { linkClickScriptTag } from './link-telemetry';
export const ideType = 'VSCode';

// Enable Webview devmode with alot of logging
export const devmode = process.env.DEVMODE === 'true';
// The webview declares no flag the extension turns on (CS-5597: removed 'commit-baseline'; 'jobs' and 'open-settings' are no longer flags)
export const featureFlags: FeatureFlags[] = [];
const opacityHexLookup = {
  '1': {
    hex: '03',
  },
  '3': {
    hex: '08',
  },
  '7': {
    hex: '12',
  },
  '10': {
    hex: '1A',
  },
  '20': {
    hex: '33',
  },
  '30': {
    hex: '4D',
  },
  '40': {
    hex: '66',
  },
  '50': {
    hex: '80',
  },
  '60': {
    hex: '99',
  },
  '70': {
    hex: 'B3',
  },
  '75': {
    hex: 'BF',
  },
  '80': {
    hex: 'CC',
  },
  '85': {
    hex: 'D9',
  },
  '90': {
    hex: 'E6',
  },
};

export const ideStylesVars = `
  <style>
    :root {
      --cs-theme-editor-background: var(--vscode-editor-background);
      --cs-theme-editor-foreground: var(--vscode-editor-foreground);
      --cs-theme-textLink-foreground: var(--vscode-textLink-foreground);
      --cs-theme-scroll-bar-thumb: var(--vscode-scrollbarSlider-background);

      --cs-theme-foreground: var(--vscode-foreground);
      ${Object.keys(opacityHexLookup)
        .map(
          (opacity) =>
            `--cs-theme-foreground-${opacity}: color-mix(in srgb, var(--vscode-foreground) ${opacity}%, transparent);`,
        )
        .join('\n      ')}

      --cs-theme-panel-background: var(--vscode-panel-background);
      --cs-theme-textCodeBlock-background: var(--vscode-textCodeBlock-background);
      --cs-theme-font-family: var(--vscode-font-family);
      --cs-theme-font-size: var(--vscode-font-size);
      --cs-theme-editor-font-family: var(--vscode-editor-font-family);
      --cs-theme-editor-font-size: var(--vscode-editor-font-size);

      --cs-theme-button-foreground: var(--vscode-button-foreground);
      ${Object.keys(opacityHexLookup)
        .map(
          (opacity) =>
            `--cs-theme-button-foreground-${opacity}: color-mix(in srgb, var(--vscode-button-foreground) ${opacity}%, transparent);`,
        )
        .join('\n      ')}

      --cs-theme-button-background: var(--vscode-button-background);
      ${Object.keys(opacityHexLookup)
        .map(
          (opacity) =>
            `--cs-theme-button-background-${opacity}: color-mix(in srgb, var(--vscode-button-background) ${opacity}%, transparent);`,
        )
        .join('\n      ')}
      --cs-theme-button-secondaryForeground: var(--vscode-button-secondaryForeground);

      --cs-theme-button-secondaryBackground: var(--vscode-button-secondaryBackground);
      ${Object.keys(opacityHexLookup)
        .map(
          (opacity) =>
            `--cs-theme-button-secondaryBackground-${opacity}: color-mix(in srgb, var(--vscode-button-secondaryBackground) ${opacity}%, transparent);`,
        )
        .join('\n      ')}

      --cs-theme-success: var(--vscode-charts-green);
      --cs-theme-warning: var(--vscode-editorWarning-foreground);
      --cs-theme-issue: #EE9D28;
    }

    /* Not --vscode-charts-orange: it defaults to the translucent find-match highlight (#EA5C0055), which reads as brown. */
    body.vscode-light,
    body.vscode-high-contrast-light {
      --cs-theme-issue: #A15C00;
    }
  </style>
`;

function safeJsonStringify(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function updateRendererMessage(payload: IdeContextType): MessageType {
  return { messageType: 'update-renderer', payload: withAiPrompt(withCwfAuth(payload)) };
}

export const initialDataContextScriptTag = (ideContext: IdeContextType, scriptNonce: string) => /*html*/ `
  <script nonce="${scriptNonce}">
    function setContext() {
      window.ideContext = ${safeJsonStringify(ideContext)}
    }
    setContext();
  </script>
`;

export const generateContextScriptTag = (ideContext: IdeContextType, scriptNonce: string) => {
  return `
  <script nonce="${scriptNonce}">
    function setContext() {
      window.ideContext = ${safeJsonStringify(ideContext)}
    }
    setContext();
  </script>`;
};

export const getCsp = (webview: Webview, scriptNonce: string) => [
  `default-src 'none';`,
  `script-src ${webview.cspSource} 'nonce-${scriptNonce}'`,
  `style-src ${webview.cspSource} 'unsafe-inline'`,
  `img-src ${webview.cspSource} data:`,
  `font-src ${webview.cspSource}`,
  `connect-src ${webview.cspSource}`,
];

export function initBaseContent(webView: Webview, initialIdeContext: IdeContextType) {
  const scriptNonce = nonce();
  const scriptUri = getUri(webView, 'cs-cwf', 'assets', 'index.js');
  const stylesUri = getUri(webView, 'cs-cwf', 'assets', 'index.css');
  const csp = getCsp(webView, scriptNonce);

  // The full html with all previous varaibles included
  return /*html*/ `<!DOCTYPE html>
  <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta http-equiv="Content-Security-Policy" content="${csp.join('; ')}">
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <link rel="stylesheet" type="text/css" href="${stylesUri}">
      <title>VSCode React Webview</title>
      ${ideStylesVars}
      ${initialDataContextScriptTag(withAiPrompt(withCwfAuth(initialIdeContext)), scriptNonce)}
      ${linkClickScriptTag(scriptNonce)}
    </head>
    <body>
      <div id="root"></div>
      <script type="module" nonce="${scriptNonce}" src="${scriptUri}"></script>
    </body>
  </html>`;
}
