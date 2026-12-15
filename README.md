# oc-plugin-handoff

An OpenCode v2 plugin that moves manual session handoff out of `pipeline-auto` and shows the handoff tree in a side panel.

一个 OpenCode v2 插件：把手动交棒从 `pipeline-auto` 拆出来，并在右侧面板显示当前会话所在的交棒树。

## 状态

当前版本 `v0.3.0`，面向 OpenCode v2（`@opencode/plugin` 2.4.x）：

- 已实现 `session_handoff` 工具（9 字段校验、幂等去重、创建会话并写入 `metadata.handoff`）。
- 已实现完成回报：子会话把结构化结果写到 `metadata.handoff.result`，插件用 `experimental.idle` + `session.execution.failed/interrupted` 自动通知父会话，结果 hash 去重，不做定时巡检。
- 已实现只读工具 `handoff_status` / `session_status`，用于查看交棒树和单个会话状态。
- 已实现 RPC `Handoff.graph` / `Handoff.subagents`。
- 面板已按 `tmp/ux-design.md` 实现：垂直交棒树、根到当前的默认展开、兄弟/下游显示、`▾` 展开收起、当前节点高亮与自动定位、subagent 列表（前 5 条 / 查看全部，按创建时间从早到晚）、幽灵节点、跨 worktree 标记、加载失败保留旧树、键盘上下与展开/跳转。
- 切换会话不会自动打开或选中「交棒树」：右侧面板按会话恢复用户最后选择的面板，插件不会抢走 subagent 等其它面板。「交棒树」只在点击菜单、执行 `/handoff-graph` 或点标签页时打开。树顶有状态点图例（运行中 / 空闲 / 失败 / 已删除）。运行中的蓝点会向外脉冲光晕；会话自身空闲但仍有子代理在跑时，父会话卡片也显示为运行中。
- 卡片上的相对时间取会话最近一次结束（`time.idle`）时间，不再用打开/更新时间；运行中的会话显示上次结束时间，配合蓝点判断是否还在跑。
- 打开会话时，顶部 tab 会按交棒树分组标色：当前 tab 顶部 3px、同组其它 tab 顶部 1px，颜色由根会话固定。标记靠 tab 的 DOM/CSS 实现，不是官方 tab API，桌面端改版后可能失效。
- 鼠标悬停节点时右侧出现 fork 按钮；点开后输入提示词，确认即创建同目录的新交棒会话并打开。
- 右键任意主会话卡片会弹出原生操作列表：复制会话标题、复制会话编号、引用到输入框、新建子会话、标记完成。标记完成后卡片标题旁显示绿色「完成」标签，可再次右键取消；标签写在 `metadata.handoff.tag`，解除交棒关系时保留。原自定义浮层菜单在桌面端点击会被全局事件吞掉，已改成原生列表。
- 卡片可直接拖进输入框：松手后输入框出现会话引用 chip，模型读到的是会话标题和编号（不是普通文本 `@`），点 chip 可打开该会话。app 没有把 `@会话` 解析成引用的接口，所以这里用 composer 的 note attachment 实现等价引用。
- 新建交棒子会话时由模型根据父标题和交棒内容写一个新标题：保留父级 `#issue` 便于分组，只写一层短标题，不叠加历次交棒的层级前缀；模型不可用时退回交棒文件的一级标题。
- 关联会话若已在当前窗口的标签页中打开，卡片标题右侧显示一个浅灰标签页图标，点击可直接关闭该标签页；当前会话不重复显示（已有「当前」徽标）。判断用官方 `ctx.tabs.list()`，关闭标签页后图标立即消失。
- 会话标题栏有「关联交棒」按钮（也可用 `/handoff-link`）：选择上游会话后把当前会话写回 `metadata.handoff`，可替换或解除。截图里的会话标签右键菜单没有插件插槽，所以入口放在标题栏和命令里。
- 「整理到新窗口」会把当前树的所有关联会话暂存，然后提示你按 `⌘⇧N`（Windows/Linux 为 `Ctrl+Shift+N`）新建窗口；新窗口里的插件会自动把这些会话打开成标签页。桌面端支持多窗口，但插件 SDK 没有创建窗口的 API，`window.new` 是原生菜单 action，不是可由 `ctx.commands.run` 执行的命令，所以无法做到完全零按键。

## 完成回报（v0.3）

`session_handoff` 创建子会话时，会在 handoff 文件旁边生成一个结果路径：

```text
<handoff>.result-<child-session-id>.md
```

并把路径写进子会话的 `metadata.handoff.result`；prompt 里要求子会话结束前必须写：

```md
# handoff result
- status: done | blocked | needs_review | failed
- head: <commit sha or none>
- pr: <PR url or none>
- tests: <commands + result>
- artifacts: <paths>
- blocked: <reason or none>
- next: <one action>
```

prompt 同时约定归集流程：除非 handoff 明确要求，子会话不单独开 PR、不 push/合并 `main`、不停在「要不要开 PR」；完成代码后提交到自己的功能分支并在结果里写清 `head` 与测试，父会话负责合进归集分支/PR。父会话判断完成后会发收尾确认，子会话只需回复「收到」。

插件注册 `ctx.session.hook("experimental.idle", ...)`：

- 只在 handoff 子会话、结果文件存在时回报父会话；即使子会话还留着后台进程（如未停的 `bin/dev`），结果文件已写好也会回传；
- 同一个结果 hash 只回报一次，返修后结果文件变化才再次回报；
- idle 时没有结果文件不回报（可能只是停在等用户输入），失败 / 中断仍回报；
- 另监听 `session.execution.failed` / `session.execution.interrupted`，失败 / 中断也能回报；
- 不使用定时器，不做全局巡检；父会话不在时只写 `ctx.storage` 并记录日志。

注意：`experimental.idle` 是实验 API，且不会在 interruption / failure 后触发；失败路径靠上面的 execution 事件兜底。改动后需要重载桌面端窗口才生效。

## 安装

```sh
git clone https://github.com/xiaohui-zhangxh/oc-plugin-handoff.git ~/Codes/oc-plugin-handoff
ln -sfn ~/Codes/oc-plugin-handoff ~/.config/opencode/plugins/handoff
```

在 `~/.config/opencode/opencode.json` 的 `plugins` 数组加 `"./plugins/handoff"`，然后重载桌面端窗口（`Cmd+R`）。

`pipeline-auto` 不再注册 `session_handoff`，只保留 `pipeline_handoff`；它的 Phase B 会话也会写入同结构的 `metadata.handoff`（`kind: "pipeline"`）。

## 开发

```sh
npm install
npm run build   # 产出 gui-experimental.cjs
bun test        # 树计算与 handoff RPC
```

数据模型：交棒关系写在子会话的 `metadata.handoff`，不改 `parentID`：

```json
{
  "handoff": {
    "parent": "ses_abc123",
    "kind": "handoff",
    "at": 1796180000000,
    "result": "/repo/tmp/handoff/task.result-ses_child.md"
  }
}
```

`parentID` 仍只表示 subagent 关系，所以面板能区分两种层级。

## 任务书

设计细节见 `tmp/task.md` 与 `tmp/ux-design.md`。

## License

MIT，见 [LICENSE](LICENSE)。
