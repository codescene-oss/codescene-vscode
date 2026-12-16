import { devmode } from '../../../centralized-webview-framework/cwf-html-utils';
import { FileMetaType, DocsContextViewProps } from '../../../centralized-webview-framework/types';
import { getCWFDocType } from './utils';
import { CodeSceneTabPanelState } from './cwf-webview-docs-panel';
import { FunctionRange } from '../../../documentation/commands';

export function getDocsData(state: CodeSceneTabPanelState): Promise<DocsContextViewProps> {
  return Promise.resolve({
    ideType: 'VSCode',
    view: 'docs',
    devmode: devmode,
    data: {
      docType: getCWFDocType(state.issueInfo.category),
      fileData: getFileData(state),
    },
  });
}

function getFileData(state: CodeSceneTabPanelState): FileMetaType | undefined {
  const { issueInfo, document, functionRange } = state;
  if (!document || !issueInfo) return undefined;
  return {
    fileName: document.fileName || '',
    fn: {
      name: issueInfo.fnName || functionRange?.function || '',
      range: getRange(functionRange),
    },
  };
}

function getRange(functionRange?: FunctionRange) {
  if (!functionRange?.range) return undefined;
  return {
    startLine: functionRange.range['start-line'] ?? 0,
    startColumn: 0,
    endLine: functionRange.range['end-line'] ?? 0,
    endColumn: 1,
  };
}
