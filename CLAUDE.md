All commands for building, testing, linting etc are maintained at the Makefile. Do favor those over `npm` or `npx` commands.

Use `make test1 TEST='<test name>'` to run a single test. Do not run the entire test suite unless asked to.

The check targets (`lint`, `tsc`, `build`, `pretest`, `test1`, `test`) run through `scripts/run.js`. Each prints one line when a step starts and one when it finishes, plus a `still running` heartbeat every 30 seconds. The full output of each step goes to `.logs/<step>.log` and is never printed on success. On failure or timeout the runner prints the last 60 lines of that step's log and its path. Read the log file itself only if those lines are not enough, and use `tail` or `grep` on it, not `cat`.

Every step has a hard timeout and the runner kills the whole process tree when it expires, so a target never hangs indefinitely. A heartbeat showing `no output for` several minutes on a step that normally prints (mocha, downloads) means that step is stuck; inspect the end of its log.

The Bash tool shows output only when a command finishes. Run `make test1` and `make pretest` with a Bash timeout of 600000 ms. Run `make test` in the background and wait for it to finish, as it can take longer than the Bash timeout allows.

The pinned CLI and contract bundle are downloaded once per `requiredDevtoolsVersion` and skipped afterwards. Delete `.logs/stamps/` to force a fresh download.

From Git Bash on Windows, a `TEST` value that starts with `/` is rewritten into a Windows path before `make` sees it. Prefix the command with `MSYS_NO_PATHCONV=1` in that case.

If a linting issue is found, you must prioritize fixing it before resuming your previous intent.

Don't add comments to any code you add, however keep any existing comments you find.

Testing practices: see [TESTING.md](.claude/TESTING.md).

Validate your work using `make lint`. Satifying all linter faults is mandatory - they must be addressed before proceeding with other work.

If you find an issue at any stage, you must fix it immediately, regardless of whether you think it's pre-existing.

This project is a VS Code extension. You might need to study the VS Code accordingly. It might be cloned at `../vscode`.
This project uses CWF for rendering views, and can typically be found at `../cs-webview`.
This project uses cs-agent for performing refactorings, and can typically be found at `../cs-agent`.
This project uses the CodeScene CLI for performing various code analysis tasks, and can typically be found at `../codescene/cli`.
This project used in the past ACE where cs-agent is now used, and can typically be found at `../automated-refactoring`.

When querying external projects, please use subagents.

Commit messages follow Conventional Commits. Keep the subject line (`type: imperative summary`) to at most 100 characters and do not end it with a period. Put the why in the body after a blank line, wrapped near 80 columns. The commit-msg hook rejects messages that fail commitlint. `make lint` checks every commit from `main` to `HEAD`.
