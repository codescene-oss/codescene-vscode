# CodeScene - Code Analysis and Refactoring
[![CodeScene Code Health](https://codescene.io/projects/36131/status-badges/code-health)](https://codescene.io/projects/36131)

## What is CodeScene for Visual Studio Code? ##
[CodeScene](http://www.codescene.com) is the only code analysis tool with a **proven business impact**. It serves as a **safeguard** against introducing code changes that could negatively affect your business outcomes.

CodeScene promotes **healthy, maintainable code** by providing clear, actionable insights and guidance on how to improve your codebase.

By using CodeScene, developers can spend less time deciphering and refactoring code, and more time focusing on what truly matters: **solving problems and delivering value**.

## The CodeScene CodeHealth™ metric ##
CodeScene’s [CodeHealth™](https://codescene.io/docs/guides/technical/code-health.html) metric is the software industry’s only code-level metric with proven business impact, measured through fact-based, winning research. It’s a metric that you can trust. The extension analyses and scores your code as you type, and adds diagnostic items that highlights any [code smells](#code-smells).
CodeScene supports [most popular languages](https://codescene.io/docs/usage/language-support.html#supported-programming-languages).

## Safeguarding your code changes ##
Instant feedback is vital for maintaining high-quality code during development. By analyzing code as it’s written, developers may identify issues immediately. This interactive feedback loop encourages better coding habits, speeds up learning, and reduces the need for extensive rework later. 

Continuous feedback fosters a sense of flow and confidence, as you instantly can see the impact of your changes on overall code health. In short, interactive monitoring turns code quality from a delayed review process into a **continuous, integrated part of writing code**, ensuring long-term maintainability and faster, safer development.

The **Code Health Monitor** flags for drops in code health in real time and offers instant recommendations to keep your code maintainable.

<img style="margin: 10px 10px 10px 10px;" src="screenshots/monitor.gif" width="500">

> **_NOTE:_** _The Code Health Monitor is currently available to all users for a limited time period. However, this capability will become accessible only to CodeScene customers in future_.

## Overview of Available Features ##
| Feature | Description | What it looks like |
|---------|-------------|--------------------|
| **Code Health Monitor*** | The Code Health Monitor continuously tracks changes in your code, highlighting any improvements or degradations you introduce. Each file displays both its previous and current Code Health score, along with a clear delta value showing the overall change. You can easily see the impact of your modifications at the file or function level, including the status of any associated Code Smells—whether you’ve introduced new ones or resolved existing issues. With this level of visibility, there’s no longer any excuse for allowing Code Health to decline in your codebase. | <img style="margin: 10px 10px 10px 10px;" src="screenshots/monitor.png" alt="Monitor" width="2000px"/> |
| **Inline Code Smell detection** | Code smells often lead to issues such as increased technical debt, more bugs, and reduced overall quality of the software. You can find detailed information for each code smell by either clicking the corresponding inline action notation in the editor, by examining the diagnostics (squigglies or in the Problems view), or by using the Quick Fix action menu (light bulb).| <img style="margin: 10px 10px 10px 10px;" src="screenshots/codesmells.png" alt="Code Smells" width="2000px"/> |
| **Refactoring Guidance** | Our mission is to educate and raise awareness about Code Health and its impact on your efficiency as a developer. The CodeScene extension equips you with rich insights into Code Smells and provides clear, actionable guidance on how to address issues that may exist in your codebase. We include relevant examples that illustrate the essence of Code Smells, along with common patterns and practical solutions to help you write cleaner, more maintainable code. | <img style="margin: 10px 10px 10px 10px;" src="screenshots/documentation.png" alt="Code Smell Documentation" width="2000px"/> |
| **Fix with your AI assistant** | Hand a code smell or a Goal to your own AI assistant. **Send to chat** opens your IDE's AI chat with a prompt that names the file, the function, the code smells and CodeScene's guidance for them. **Copy prompt to clipboard** copies the same prompt for any other assistant. See [Fixing issues with your AI assistant](#fixing-issues-with-your-ai-assistant). | <img style="margin: 10px 10px 10px 10px;" src="screenshots/ai-prompt.png" alt="Send to chat" width="2000px"/> |
| **Problems View** | When a file is opened in the editor, it is instantly scanned for existing Code Health issues. All discovered issues are then listed in the IDE Problems View. This way you instantly get an overview of all opportunities a file has for improvements. | <img style="margin: 10px 10px 10px 10px;" src="screenshots/problems.png" alt="Problem View" width="2000px"/> |
| **Custom Code Health rules** | To customize the code analysis you can either use local [Code Comment Directives](https://codescene.io/docs/guides/technical/code-health.html#disable-local-smells-via-code-comment-directives) or create a `code-health-rules.json` file which applies to the entire project. | <img style="margin: 10px 10px 10px 10px;" src="screenshots/custom_directive.png" alt="ACR" width="2000px"/> |

## Release notes ##

See the [GitHub Releases](https://github.com/codescene-oss/codescene-vscode/releases) page for the release notes of every version.

## Configuration ##

You can add configuration files to the git repository to customize and control behavior in the Extension. They should be located in a `.codescene` folder, at the repository root. In addition, we also have a Settings page for personalized configuration of the extension.

### code-health-rules.json ###

Location: `.codescene/code-health-rules.json`

You can find more documentation on its content [here](https://codescene.io/docs/guides/technical/code-health.html#customize-the-code-health-rules-via-json)

### config.json ###

Location: `.codescene/config.json`

The bundled CLI (since 0.29.0) picks the Git merge base used for delta analysis. See [Baseline resolution](docs/baseline-resolution.md) for the full algorithm, examples, and troubleshooting.

Example configuration:
```json
{
  "baseline_branch": "develop"
}
```
| Property | Type | Default | Description |
|----------|------|---------|-------------|
| **baseline_branch** | String | Automatic (see [Baseline resolution](docs/baseline-resolution.md)) | Branch name used to resolve the merge base with `HEAD` (remote `origin/<branch>` preferred over local). Replaces the default ref list entirely when set.

### Settings ###

Location: `Code Health Monitor` > `Extension Settings`

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| **Enable Review Code Lenses** | Boolean | true | Enables/Disables showing Code Health Score and Code Smells in the active documents |
| **Server URL** | String | - | CodeScene server for browser sign-in. Empty uses `CS_ONPREM_URL`, then CodeScene Cloud. Used when Experimental: Sign In is on. |
| **Auth Token** | String | - | Personal access token — an alternative to signing in, for WSL, remote and headless environments. Browser sign-in is recommended. |
| **Experimental: Sign In** | Boolean | false | Sign in to CodeScene in the browser (experimental). Requires a CodeScene IDE server with sign-in support. |
| **AI Prompt: Personal Instructions** | String | - | Your own instructions, added to every prompt from **Send to chat** and **Copy prompt to clipboard**. See [Fixing issues with your AI assistant](#fixing-issues-with-your-ai-assistant). |
| **AI Prompt: Send To Chat** | `auto`, `copilot`, `claude-code`, `kiro`, `devin`, `clipboard` | `auto` | Let CodeScene [choose a chat](#fixing-issues-with-your-ai-assistant), select a specific chat, or always copy the prompt to the clipboard. |
| **Enable Telemetry** | Boolean | true | Enable/Disable collecting anonymized telemetry for tracking usage and feature engagement. |

### Fixing issues with your AI assistant ###

When you are signed in to CodeScene, or have set an **Auth Token**, two buttons appear next to code smells in the Code Health Monitor, in the code smell documentation and on Goals:

- **Send to chat** opens a new chat in Copilot Chat, Claude Code, Kiro or Devin Desktop with a prompt that names the file, the function, the code smells and CodeScene's guidance for them. The prompt is typed in but not sent, so you can edit it first. If no chat is available, the prompt is copied to the clipboard instead.
- **Copy prompt to clipboard** only copies the prompt, for use with any other AI assistant.

**Send to chat** works with these AI chats in Visual Studio Code:

| AI chat | Extension or IDE | Where the prompt goes |
|---------|-----------|-----------------------|
| **GitHub Copilot Chat** | [GitHub Copilot Chat](https://marketplace.visualstudio.com/items?itemName=GitHub.copilot-chat) | The **Chat** view opens a new chat with the prompt in its input. |
| **Claude Code** | [Claude Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code) | The **Claude Code** view in the side bar opens with the prompt in its input. |
| **Kiro** | Built into Kiro IDE or [Kiro for VS Code](https://marketplace.visualstudio.com/items?itemName=kiro.kiro-for-vscode) | A new sidebar chat opens with the prompt ready to edit. Pinned Agent Focus windows reuse the pinned session. |
| **Devin** | Built into [Devin Desktop](https://docs.devin.ai/desktop/chat/overview) (formerly Windsurf) | A new conversation opens with the prompt ready to edit, even if another conversation is active. |

In Kiro IDE and Devin Desktop, `auto` prefers the IDE's own chat. In VS Code, `auto` tries installed Copilot Chat first, then Claude Code, then Kiro, and finally VS Code's built-in chat. Set **AI Prompt: Send To Chat** to `copilot`, `claude-code`, `kiro`, or `devin` to use only that chat. If no chat opens, CodeScene copies the prompt to the clipboard. Select `clipboard` to always copy it, including for the Windsurf plugin for VS Code.

To add your own instructions to every prompt, use **AI Prompt: Personal Instructions**. For instructions everyone working in a repository should share, commit them to `.codescene/ai-prompt.md`; they are added before your personal instructions. Each is limited to 4000 characters, and neither replaces CodeScene's own instructions.

If the [CodeScene CodeHealth MCP server](https://github.com/codescene-oss/codescene-mcp-server) is installed, the prompt asks your AI assistant to use it to check the result.

### Debug logging ###

CodeScene writes diagnostics to the **CodeScene Log** output channel and follows Visual Studio Code's log level (`info`, `debug`, `warn`, and `error`). CLI process lifecycle and JSON-RPC request/response summaries are logged at **Info**. To see workspace, repository, and review decision logs as well, run `Developer: Set Log Level...` and choose **Debug**.

Source code, auth tokens, device IDs, and telemetry user identifiers are not written to the log.

_* Available time-limited for non CodeScene customers._