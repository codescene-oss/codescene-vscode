---
name: add-ai-chat
description: Use when adding support for another AI chat extension (Cline, Continue, Gemini Code Assist, Codex, Roo, ...) to the CodeScene "Send to chat" button, or when an existing chat integration (Copilot Chat, Claude Code) stops receiving prompts after the chat extension updates.
---

# Add an AI chat to "Send to chat"

**Send to chat** builds a CodeScene prompt and hands it to an AI chat with the prompt
typed in but **not sent**, in a **new** chat/session. If no chat takes it, the prompt is
copied to the clipboard. Everything chat-specific lives in `src/ai-prompt/index.ts`.

## How it fits together

- `src/ai-prompt/ai-prompt-messages.ts` — pure logic. `ChatTarget` is the setting's value
  set; `OpenChatTarget` excludes `clipboard`. `handleAiPromptMessage` calls
  `deps.openChat(prompt, target)` and falls back to `deps.copy` when it returns `false`.
- `src/ai-prompt/index.ts` — VS Code glue:
  - `ChatId` names each chat; `chatOpeners` maps it to a `ChatOpener`
    `(prompt, commands) => Promise<boolean>`. `commands` is
    `vscode.commands.getCommands(true)`, fetched once per send.
  - An opener returns `false` when its chat is not available, `true` once the prompt is
    handed over. Throwing is fine: `tryOpen` logs `Could not open the AI chat (<id>)`
    and moves on.
  - `chatOrder(target)` decides which openers `auto` tries and in what order. An explicit
    target tries only that chat.
  - `chatTargetSetting` validates `codescene.aiPrompt.sendToChat` against `chatTargets`;
    unknown values become `auto`.

## Step 1: find the chat's "open with a prompt" entry point

Install the extension and inspect it under `~/.vscode/extensions/<publisher>.<name>-<version>/`.
Look, in this order of preference, for something that opens a **new** chat with the
text **pre-filled, not submitted**:

1. **Commands** in `package.json` `contributes.commands`. List them:
   `node -e "const p=require('./package.json');console.log(p.contributes.commands.map(c=>c.command+' | '+c.title).join('\n'))"`
   Then find how the command's arguments are used in the bundle, e.g.
   `grep -o '.\{100\}"<command-id>".\{600\}' extension.js`. Contributed command titles
   do not show arguments; the registration in the bundle does.
2. **URI handlers**: `grep -o 'registerUriHandler.\{0,1500\}' extension.js`. A
   `vscode://<publisher>.<name>/<path>?prompt=` handler is often the documented,
   stable route, but `vscode.env.openExternal` cannot tell whether it worked, so the
   clipboard fallback becomes unreliable. Prefer a command when there is one.
3. **Exported API**: `vscode.extensions.getExtension(id)?.exports`.

Check the vendor's docs for the entry point too; note whether the argument shape is
documented. Verify by hand in the Extension Development Host (F5, **Run Extension**)
that the prompt lands where users keep that chat (Claude Code was first wired to an
editor-tab command, which surprised side bar users) and is not sent.

Watch for side effects in the command's registration: some "open" commands also
write user settings, such as a preferred location.

Reject entry points that submit the prompt immediately: the user must be able to edit it.

## Step 2: add the opener

In `src/ai-prompt/index.ts`:

1. Add the id to `ChatId` and an exported constant for the command or extension id.
2. Write `open<Chat>(prompt, commands)`: return `false` unless its command is in
   `commands` (or its extension is installed), then invoke it and return `true`.
3. Register it in `chatOpeners`.
4. Decide its place in `chatOrder('auto')`. Copilot Chat stays first when
   `GitHub.copilot-chat` is installed. Do not gate a chat on `workbench.action.chat.open`
   alone: recent VS Code registers it even without Copilot. `chat.disableAIFeatures`
   gates only VS Code's own chat, not third-party extensions.

In `src/ai-prompt/ai-prompt-messages.ts`, add the id to `ChatTarget`, and in
`index.ts` add it to `chatTargets`.

## Step 3: setting and docs

- `package.json` → `codescene.aiPrompt.sendToChat`: add the value to `enum` and a
  matching `enumDescriptions` entry (keep the arrays aligned). Update the `auto`
  description if the order changed, and remove the chat from the `clipboard`
  description's examples.
- `README.md`: the **AI Prompt: Send To Chat** settings row, the "Send to chat works
  with these AI chats" table (chat, marketplace link, where the prompt goes), and the
  paragraph below it that says which setting picks which chat.

## Step 4: tests

`src/test/suite/ai-prompt-vscode.test.ts` stubs `getCommands`, `executeCommand` and
`extensions.getExtension` (`available`, `executed`, `installed`). Add cases that:

- pin the **exact** `executeCommand` arguments for the new chat (this is what catches
  an upstream argument change),
- the explicit target opens only that chat, and reports `false` when it is missing,
- `auto` reaches it in the intended order, including when an earlier chat throws,
- `defaultAiPromptDeps.chatTarget()` returns the new value.

`src/test/suite/ai-prompt.test.ts` covers the pure handler; extend it only if the
handler's behaviour changes. Run `make test1 TEST='AI prompt'`, then `make lint`.

## Telemetry

`ai-prompt-sent-to-chat` / `ai-prompt-copied` are validated against the cs-ide contract
(`cs-ide-contract/schemas/telemetry-events.json`, `additionalProperties: false`). Adding
a property such as which chat was used needs a contract change in the `codescene` repo
first; do not add it here alone.

## Known integrations

| Chat | `ChatId` | Entry point | Notes |
|------|----------|-------------|-------|
| GitHub Copilot Chat | `copilot` | `workbench.action.chat.open` → `workbench.action.chat.newChat` → `workbench.action.chat.open({ query, isPartialQuery: true })` | VS Code API. Gated by `chat.disableAIFeatures`. |
| Claude Code (`anthropic.claude-code`) | `claude-code` | `claude-vscode.sidebar.open({ prompt })` | **Argument shape is undocumented** (read from the 2.1.352 bundle). Opens the Claude Code view in the (secondary) side bar with the prompt in its input, and leaves `claudeCode.preferredLocation` alone when a prompt is given. Avoid `claude-vscode.editor.open(undefined, prompt)`: it opens an editor tab and, without its 6th `{ programmatic }` argument, silently switches the user's preferred location to the tab. If prompts stop arriving, re-inspect the registration in `extension.js`. Fallback route: `vscode://anthropic.claude-code/open?prompt=<encoded>`, which shows an "external link" notice. |
