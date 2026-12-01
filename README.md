# dsh-taskboard

A sidebar **task board** for [DeepSeek Harness](https://github.com/deepseek-ai) sessions.

The model files what it is about to do as task cards; you see them in the right sidebar, confirm them, reorder them, and watch them finish. Every card carries its own *why*, *how*, and *definition of done*, so "done" is something you can actually judge.

> Status: **1.0.0**. 27 acceptance checks: 26 pass, 1 long-running observation, 0 fail — all 12 blocking (P0) checks pass. See [ACCEPTANCE.md](ACCEPTANCE.md).

## What it does

- **Cards, not chat scrollback.** Multi-step work turns into cards with steps, so a long turn stops being a wall of text.
- **One board per conversation.** Each chat owns its cards; the `对话` / *Conversation* dropdown at the top lets you peek at another chat's board (read-only there).
- **Confirm / start / finish / reorder** from the panel — no prompt needed.
- **One writer.** The panel buttons and the model's tool both go through the same store, so a click and a tool call can never interleave into a lost update.
- **Plain JSON on disk.** Survives restarts, readable and editable by hand, costs no session-log events.

## Requirements

- DeepSeek Harness desktop or web build with the `sidebarRight` client services.
- Node 20+ (the plugin and its tests are ESM).
- A workspace directory per project; the board lives inside it.

## Install

This packages as a DSH bundle. Point DSH's plugin manager at the checkout:

```js
plugin_manager({ action: 'install_bundle', target: '<absolute path to this folder>' })
```

That links the folder into the profile (`dsh.profile.bundles` + a `link:` dependency), so edits are live. To force the host module to be re-imported after editing:

```js
plugin_manager({ action: 'set_bundle', target: '@local/dsh-taskboard', enabled: false })
plugin_manager({ action: 'set_bundle', target: '@local/dsh-taskboard', enabled: true })
```

Then refresh the app (`Ctrl+R`) and open the **任务栏 / Tasks** tab in the right sidebar (rightmost tab strip, or the guide capsule on an empty right panel). The board does not open itself.

## Usage

Panel header: progress, refresh, *collapse finished*. Press `确认` / `开始` / `完成` on a card to accept, start, or finish it; `▲▼` moves a card inside its status group.

The same actions are available as a slash command:

| Command | Meaning |
| --- | --- |
| `/task` | show the whole board |
| `/task next` | what to pick up next |
| `/task start <id>` | mark in progress |
| `/task done <id>` | mark done (its steps finish too) |
| `/task accept <id>` | you accept the result |
| `/task block <id>` | mark stalled |
| `/task up <id>` / `/task down <id>` | reorder inside the group |
| `/task clear-done` | drop finished cards, keep open ones |
| `/task clear` | empty the board |

The model gets the same board through the `task_board` tool (`add`, `update`, `step`, `move`, `reorder`, `done`, `start`, `accept`, `block`, `list`, `clear`, `clear_done`).

## Where the data lives

```
<workspace>/.dsh-taskboard/board.json
```

```jsonc
{
  "version": 2,
  "updatedAt": "2026-12-02T03:44:00.000Z",
  "sessions": {
    "<session id>": {
      "label": "",          // shown in the dropdown once a card gets a short title
      "seq": 4,             // last task number handed out
      "tasks": [ /* cards */ ]
    }
  }
}
```

Writes are atomic (`write tmp` → `rename`), so a reader never sees half a document. A corrupt file is recovered into an empty board instead of crashing the session, and a `version: 1` file is migrated on first read (cards move into the conversation that opens it).

## Tests

```bash
node tests/run.mjs            # 68 checks, exit 0 = pass
node tests/run.mjs --verbose  # print every passing check
```

The suite drives the host half through a fake plugin context: registration, card lifecycle, ordering, dependency gating, error messages, per-conversation isolation, the `/task` surface, persistence across reloads, corrupt-file recovery, and the v1 → v2 migration. The client bundle is checked statically (parse, module loader, every `t()` key present in both dictionaries).

The acceptance rules themselves are in [ACCEPTANCE.md](ACCEPTANCE.md); design notes are in [docs/DESIGN.zh.md](docs/DESIGN.zh.md).

## Wire schema (why `wireParameters` exists)

`ctx.tools.register()` forwards `parameters` to the provider **verbatim** — the
Messages serializer sends it as `input_schema`, so a flat author-facing map
(`{ title: { type: 'string' } }`) would reach the API as the schema *root*.
Lenient providers ignore that; a strict validator (the official DeepSeek
Messages endpoint, for one) reads the property names as JSON Schema keywords
and rejects the whole request:

```
Invalid schema for function 'task_board': at '/title':
{"type":"string","description":"任务标题，一句话"} is not of type "string"
```

`defineTool()` compiles the flat map (`parameterSchemaSpecToJsonSchema`);
this bundle registers a plain definition, so it compiles it itself:
`wireParameters(PARAMETERS)` hoists each `required: true` into the root
`required` array and returns `{ type: 'object', properties, required }`.
`node _probe/schema-check.mjs` asserts the registered shape stays object-rooted.

## Uninstall

```js
plugin_manager({ action: 'remove_bundle', target: '@local/dsh-taskboard' })
```

Then delete `<workspace>/.dsh-taskboard` if you want the cards gone.

## Known limits

- The panel never writes files: buttons hand a `/task ...` command to the host, and the host is the only writer.
- Cards are human-facing progress, not model memory; whether the model files cards depends on the `task-board` prompt section this bundle registers.
- Finishing a card does not compress context by itself — the tool reminds the model to fold the consumed turn.
- The right sidebar only exists inside a session page; settings and plugin pages have no conversation, so no board.

---

## 中文说明

把「对话里要做的事」变成右侧栏里可点、可排序的任务卡，每张卡自带**为什么 / 怎么做 / 完成判据**。

- **每个对话一份看板**：顶部「对话」下拉框能切到别的对话看（只读，要推进得切过去）。
- **按钮直接写盘**：面板按钮和模型调用走同一个写入者 `/task`，不会互相覆盖。
- **纯 JSON 存档**：`<工作区>\.dsh-taskboard\board.json`，重启不丢，坏了自动重建，旧版自动迁移。

安装：`plugin_manager({ action: 'install_bundle', target: '<本目录绝对路径>' })`，刷新页面后从右侧栏最右边打开「任务栏」。

命令：`/task`、`/task next`、`/task start|done|accept|block <id>`、`/task up|down <id>`、`/task clear-done`、`/task clear`。

自家验收：`node tests/run.mjs`（68 项）；验收标准与逐条结果见 [ACCEPTANCE.md](ACCEPTANCE.md)。

## License

MIT