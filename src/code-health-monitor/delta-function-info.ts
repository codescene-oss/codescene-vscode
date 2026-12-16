import vscode from 'vscode';
import { vscodeRange } from '../review/utils';
import { FileWithIssues } from './file-with-issues';
import { DeltaIssue } from './delta-issue';
import { Function } from '../devtools-api/delta-model';
import { Range } from '../devtools-api/review-model';

export class DeltaFunctionInfo {
  readonly fnName: string;
  readonly range?: vscode.Range;
  readonly reviewRange?: Range;
  readonly children: Array<DeltaIssue> = [];

  constructor(readonly parent: FileWithIssues, fnMeta: Function) {
    this.fnName = fnMeta.name;
    this.range = vscodeRange(fnMeta.range);
    this.reviewRange = fnMeta.range;
  }
}
