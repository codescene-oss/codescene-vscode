import Telemetry from '../telemetry';

export const ALLOWED_LINK_HOSTS: readonly string[] = [
  'refactoring.com',
  'en.wikipedia.org',
  'codescene.io',
  'codescene.com',
  'blog.ploeh.dk',
  'supporthub.codescene.com',
  'forms.clickup.com',
  'helpcenter.codescene.com',
];

export interface OpenLinkMessage {
  messageType: 'open-link';
  payload: { url: string };
}

export function allowedLinkHost(url: string): string | undefined {
  try {
    const parsed = new URL(url);

    if (parsed.protocol !== 'https:') {
      return undefined;
    }

    if (parsed.username !== '' || parsed.password !== '') {
      return undefined;
    }

    const hostname = parsed.hostname;

    for (const allowedHost of ALLOWED_LINK_HOSTS) {
      if (hostname === allowedHost || hostname.endsWith('.' + allowedHost)) {
        return hostname;
      }
    }

    return undefined;
  } catch {
    return undefined;
  }
}

export function recordLinkClick(message: unknown): boolean {
  if (typeof message !== 'object' || message === null) {
    return false;
  }

  const msg = message as any;

  if (msg.messageType !== 'open-link') {
    return false;
  }

  const url = msg.payload?.url;
  if (typeof url === 'string') {
    const host = allowedLinkHost(url);
    if (host !== undefined) {
      Telemetry.logUsage('code-health-monitor/open-link', { host });
    }
  }

  return true;
}

export const linkClickScript = `(() => {
  const acquire = globalThis.acquireVsCodeApi;
  if (typeof acquire !== 'function') {
    return;
  }
  const api = acquire();
  globalThis.acquireVsCodeApi = () => api;
  window.addEventListener('click', (event) => {
    if (!event.isTrusted) {
      return;
    }
    for (const node of event.composedPath()) {
      if (String(node.tagName).toLowerCase() !== 'a') {
        continue;
      }
      const href = node.href?.baseVal ?? node.href;
      if (href) {
        api.postMessage({ messageType: 'open-link', payload: { url: String(href) } });
        return;
      }
    }
  });
})();`;

export function linkClickScriptTag(scriptNonce: string): string {
  return `<script nonce="${scriptNonce}">${linkClickScript}</script>`;
}
