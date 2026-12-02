# oc-plugin-handoff

An OpenCode v2 plugin that moves manual session handoff out of `pipeline-auto` and shows the handoff tree in a side panel.

一个 OpenCode v2 插件：把手动交棒从 `pipeline-auto` 拆出来，并在右侧面板显示当前会话所在的交棒树。

## 状态

当前分支 `feat/handoff-panel` 的实现状态：

- 已实现 `session_handoff` 工具（9 字段校验、幂等去重、创建会话并写入 `metadata.handoff`）。
- 已实现 RPC `Handoff.graph` / `Handoff.subagents`。
- 面板已按 `tmp/ux-design.md` 实现：垂直交棒树、根到当前的默认展开、兄弟/下游显示、`▾` 展开收起、当前节点高亮与自动定位、subagent 列表（前 5 条 / 查看全部）、幽灵节点、跨 worktree 标记、加载失败保留旧树、键盘上下与展开/跳转。
- 切换会话时自动打开右侧面板并选中「交棒树」；树顶有状态点图例（运行中 / 空闲 / 失败 / 已删除）。
- 鼠标悬停节点时右侧出现 fork 按钮；点开后输入提示词，确认即创建同目录的新交棒会话并打开。
- 「整理到新窗口」会把当前树的所有关联会话暂存，然后提示你按 `⌘⇧N`（Windows/Linux 为 `Ctrl+Shift+N`）新建窗口；新窗口里的插件会自动把这些会话打开成标签页。桌面端支持多窗口，但插件 SDK 没有创建窗口的 API，`window.new` 是原生菜单 action，不是可由 `ctx.commands.run` 执行的命令，所以无法做到完全零按键。

## 安装

```sh
ln -sfn ~/Codes/oc-plugin-handoff ~/.config/opencode/plugins/handoff
```

在 `~/.config/opencode/opencode.json` 的 `plugins` 数组加 `"./plugins/handoff"`，然后重载桌面端窗口（`Cmd+R`）。

`pipeline-auto` 不再注册 `session_handoff`，只保留 `pipeline_handoff`；它的 Phase B 会话也会写入同结构的 `metadata.handoff`（`kind: "pipeline"`）。

## 开发

```sh
npm install
npm run build   # 产出 gui-experimental.cjs
bun test        # src/view.ts 的树计算测试
```

数据模型：交棒关系写在子会话的 `metadata.handoff`，不改 `parentID`：

```json
{
  "handoff": {
    "parent": "ses_abc123",
    "kind": "handoff",
    "at": 1796180000000
  }
}
```

`parentID` 仍只表示 subagent 关系，所以面板能区分两种层级。

## 任务书

设计细节见 `tmp/task.md` 与 `tmp/ux-design.md`。
