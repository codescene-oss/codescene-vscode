import * as vscode from 'vscode';
import { DeltaFunctionInfo } from '../code-health-monitor/delta-function-info';
import { DeltaIssue } from '../code-health-monitor/delta-issue';
import { FnToRefactor } from '../devtools-api/refactor-models';
import Telemetry from '../telemetry';
import { CodeSceneCWFDocsTabPanel } from '../codescene-tab/webview/documentation/cwf-webview-docs-panel';
import { CodeSmell, Range, Review } from '../devtools-api/review-model';
import { findFunctionForCodeSmell } from '../review/utils';
import Reviewer from '../review/reviewer';

/**
 * Maps docs keys (e.g., "docs_issues_complex_method") to their display names (e.g., "Complex Method").
 * Keys with no mapping are returned unchanged.
 */
const DOCS_KEY_TO_DISPLAY_NAME: Record<string, string> = {
  'docs_issues_brain_class': 'Brain Class',
  'docs_issues_brain_method': 'Brain Method',
  'docs_issues_bumpy_road_ahead': 'Bumpy Road Ahead',
  'docs_issues_code_duplication': 'Code Duplication',
  'docs_issues_complex_conditional': 'Complex Conditional',
  'docs_issues_complex_method': 'Complex Method',
  'docs_issues_constructor_over_injection': 'Constructor Over-Injection',
  'docs_issues_deep_global_nested_complexity': 'Deep, Global, Nested Complexity',
  'docs_issues_deep_nested_complexity': 'Deep, Nested Complexity',
  'docs_issues_duplicated_assertion_blocks': 'Duplicated Assertion Blocks',
  'docs_issues_duplicated_function_blocks': 'Duplicated Function Blocks',
  'docs_issues_excess_number_of_function_arguments': 'Excess Number of Function Arguments',
  'docs_issues_file_size_issue': 'File Size Issue',
  'docs_issues_global_conditionals': 'Global Conditionals',
  'docs_issues_high_degree_of_code_duplication': 'High Degree of Code Duplication',
  'docs_issues_large_assertion_blocks': 'Large Assertion Blocks',
  'docs_issues_large_embedded_code_block': 'Large Embedded Code Block',
  'docs_issues_large_method': 'Large Method',
  'docs_issues_lines_of_code_in_a_single_file': 'Lines of Code in a Single File',
  'docs_issues_lines_of_declarations_in_a_single_file': 'Lines of Declarations in a Single File',
  'docs_issues_low_cohesion': 'Low Cohesion',
  'docs_issues_missing_arguments_abstractions': 'Missing Arguments Abstractions',
  'docs_issues_modularity_issue': 'Modularity Issue',
  'docs_issues_number_of_functions_in_a_single_module': 'Number of Functions in a Single Module',
  'docs_issues_overall_code_complexity': 'Overall Code Complexity',
  'docs_issues_potentially_low_cohesion': 'Potentially Low Cohesion',
  'docs_issues_primitive_obsession': 'Primitive Obsession',
  'docs_issues_string_heavy_function_arguments': 'String-Heavy Function Arguments',
};

/**
 * Converts a docs key to its display name. If the key is not found in the mapping,
 * the key is returned unchanged.
 */
export function docsKeyToDisplayName(key: string): string {
  return DOCS_KEY_TO_DISPLAY_NAME[key] ?? key;
}

/**
 * Properties of the docs-open-interactive-panel event. The catalog requires a category,
 * so a missing one is sent as 'unknown' rather than left out.
 */
export function docsPanelTelemetryProps(source: string, category: string | undefined) {
  return { source, category: category || 'unknown' };
}

export function register(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'codescene.openInteractiveDocsPanel',
      (params: InteractiveDocsParams, source: string) => {
        Telemetry.logUsage('docs-open-interactive-panel', docsPanelTelemetryProps(source, params?.issueInfo?.category));
        CodeSceneCWFDocsTabPanel.show(params);
      }
    ),
    // A query param friendly version of openInteractiveDocsPanel
    vscode.commands.registerCommand('codescene.openInteractiveDocsFromDiagnosticTarget', async (queryParams) => {
      const { category, lineNo, charNo, documentUri, codeSmell } = queryParams;
      Telemetry.logUsage('docs-open-interactive-panel', docsPanelTelemetryProps('diagnostic-item', category));
      const document = await findOrOpenDocument(documentUri);
      
      // Try to get review result to extract function range info
      let functionRange: FunctionRange | undefined;
      const cacheItem = Reviewer.instance.reviewCache.get(document, "any");
      if (cacheItem) {
        const reviewResult = await cacheItem.review.reviewResult;
        if (reviewResult && codeSmell) {
          const functionInfo = findFunctionForCodeSmell(reviewResult, codeSmell);
          if (functionInfo) {
            functionRange = {
              function: functionInfo.function,
              range: functionInfo.range,
            };
          }
        }
      }
      
      const params: InteractiveDocsParams = {
        issueInfo: {
          category,
          position: new vscode.Position(lineNo, charNo),
          range: getVsCodeRangeByCodeSmell(codeSmell),
          fnName: functionRange?.function,
        },
        document,
        codeSmell,
        functionRange,
      };
      CodeSceneCWFDocsTabPanel.show(params);
    }),
    vscode.commands.registerCommand('codescene.openCodeHealthDocs', (args) => {
      Telemetry.logUsage('docs-open-code-health');

      const params: InteractiveDocsParams = {
        issueInfo: { category: 'docs_general_code_health', position: new vscode.Position(0, 0) },
        document: args,
      };
      CodeSceneCWFDocsTabPanel.show(params);
    })
  );
}

export async function findOrOpenDocument(uri: vscode.Uri) {
  let document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
  if (!document) {
    document = await vscode.workspace.openTextDocument(uri);
  }
  return document;
}

export interface IssueInfo {
  category: string;
  position?: vscode.Position;
  fnName?: string;
  range?: vscode.Range;
}

export interface FunctionRange {
  function: string;
  range: Range;
}

export interface InteractiveDocsParams {
  issueInfo: IssueInfo;
  document?: vscode.TextDocument;
  fnToRefactor?: FnToRefactor;
  codeSmell?: CodeSmell;
  functionRange?: FunctionRange;
}

export function isInteractiveDocsParams(obj: unknown): obj is InteractiveDocsParams {
  if (!obj) return false;
  if (typeof obj === 'object') {
    Object.hasOwnProperty.call(obj, 'issueInfo');
    return obj.hasOwnProperty('issueInfo') && obj.hasOwnProperty('document');
  }
  return false;
}

export function issueToDocsParams(issue: DeltaIssue, fnInfo?: DeltaFunctionInfo) {
  const params = toDocsParams(issue.changeDetail.category, issue.parentDocument, issue.position);
  params.issueInfo.fnName = fnInfo?.fnName;
  params.fnToRefactor = fnInfo?.fnToRefactor;
  return params;
}

export interface ToDocsParamsRangedOptions {
  fnToRefactor?: FnToRefactor;
  reviewResult?: Review;
}

export function toDocsParamsRanged(
  category: string,
  document: vscode.TextDocument,
  codeSmell: CodeSmell,
  options?: ToDocsParamsRangedOptions
): InteractiveDocsParams {
  const { fnToRefactor, reviewResult } = options || {};
  let functionRange: FunctionRange | undefined;
  
  // If we don't have fnToRefactor but have a review result, try to find the function range from function-level-code-smells
  if (!fnToRefactor && reviewResult) {
    const functionInfo = findFunctionForCodeSmell(reviewResult, codeSmell);
    if (functionInfo) {
      functionRange = {
        function: functionInfo.function,
        range: functionInfo.range,
      };
    }
  }

  return {
    issueInfo: {
      category,
      position: new vscode.Position(
        codeSmell['highlight-range']['start-line'] - 1, // vscode.Position is 0-based, while code smell range is 1-based.
        codeSmell['highlight-range']['start-column'] - 1
      ),
      range: getVsCodeRangeByCodeSmell(codeSmell),
      fnName: fnToRefactor?.name ?? functionRange?.function ?? '',
    },
    document,
    fnToRefactor,
    codeSmell,
    functionRange,
  };
}

export function getVsCodeRangeByCodeSmell(codeSmell: CodeSmell) {
  return new vscode.Range(
    new vscode.Position(codeSmell['highlight-range']['start-line'], codeSmell['highlight-range']['start-column']),
    new vscode.Position(codeSmell['highlight-range']['end-line'], codeSmell['highlight-range']['end-column'])
  );
}

export function toDocsParams(
  category: string,
  document: vscode.TextDocument,
  position?: vscode.Position,
  fnToRefactor?: FnToRefactor
): InteractiveDocsParams {
  return { issueInfo: { category, position, fnName: fnToRefactor?.name }, document, fnToRefactor };
}
