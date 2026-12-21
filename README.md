# oc-plugin-handoff

An OpenCode v2 plugin that moves manual session handoff out of `pipeline-auto` and shows the handoff tree in a side panel.

一个 OpenCode v2 插件：把手动交棒从 `pipeline-auto` 拆出来，并在右侧面板显示当前会话所在的交棒树。

## 状态

当前版本 `v0.4.0`，面向 OpenCode v2（`@opencode/plugin` 2.4.3+，桌面端 2.6.0+ 的 Psychoscript GUI）：

- 已实现 `session_handoff` 工具（9 字段校验、幂等去重、创建 fork 分身会话并写入 `metadata.handoff` 与继续链 pointer）。
- 交棒/接棒按「分身继续工作（fork）」处理：新 fork 会话不需要写结果文件、不向旧会话回传完成结果；旧式派单子会话的完成回报仍保留，并在原回报对象已交棒时转交最新继续会话（更新子会话 `reportTo` 路由）。
- 已实现自动接棒：在上下文压缩触发时拦截 `compaction` 请求（本地占位 summary，跳过摘要模型调用），直接创建干净的新会话、归档并中断旧会话；不再先压缩再等空闲。
- 已实现只读工具 `handoff_status` / `session_status`，用于查看交棒树和单个会话状态。
- 已实现 RPC `Handoff.graph` / `Handoff.subagents`。
- 桌面 GUI 已从旧 Electron `.cjs` 产物迁移到 Psychoscript：`gui/plugin.toml` + `gui/init.js` + `gui/view.js` + `gui/locales/*.json`，不修改服务端与 TUI 契约。
- 面板会监听 session 创建/删除/重命名/metadata/执行状态等事件自动刷新交棒树，切换标签或重新打开面板时也会重新加载；已展开的 subagent 列表随刷新更新。
- 面板已按 `tmp/ux-design.md` 实现：垂直交棒树、根到当前的默认展开、兄弟/下游显示、`▾` 展开收起、当前节点高亮与自动定位、subagent 列表（前 5 条 / 查看全部，按创建时间从早到晚）、幽灵节点、跨 worktree 标记、加载失败保留旧树、键盘上下与展开/跳转。
- 切换会话不会自动打开或选中「交棒树」：右侧面板按会话恢复用户最后选择的面板，插件不会抢走 subagent 等其它面板。「交棒树」只在点击菜单、执行 `/handoff-graph` 或点标签页时打开。树顶有状态点图例（运行中 / 空闲 / 失败 / 已删除）。运行中的蓝点会向外脉冲光晕；会话自身空闲但仍有子代理在跑时，父会话卡片也显示为运行中。
- 卡片上的相对时间取会话最近一次结束（`time.idle`）时间，不再用打开/更新时间；运行中的会话显示上次结束时间，配合蓝点判断是否还在跑。
- 旧版通过 tab DOM/CSS 注入的交棒树分组顶部色条在 Psychoscript GUI 下已移除（无 DOM/CSS 注入接口）。
- 鼠标悬停节点时右侧出现 fork 按钮；点开后输入提示词，确认即创建同目录的新交棒会话并打开。
- 右键任意主会话卡片会弹出可搜索操作列表：复制会话标题、复制会话编号、引用到输入框、新建子会话、标记完成。标记完成后卡片标题旁显示绿色「完成」标签，可再次右键取消；标签写在 `metadata.handoff.tag`，解除交棒关系时保留。原自定义浮层菜单在桌面端点击会被全局事件吞掉，已改成原生列表。
- 悬停卡片右侧有「引用到输入框」按钮，右键菜单也保留「引用到输入框」：点击后输入框出现会话引用 chip，模型读到的是会话标题和编号，点 chip 可打开该会话。旧版从面板直接拖进输入框的手势在 Psychoscript GUI 下不可用，改用悬停按钮/右键入口；引用仍走 composer 的 note attachment。
- 新建交棒子会话时由模型根据父标题和交棒内容写一个新标题：保留父级 `#issue` 便于分组，只写一层短标题，不叠加历次交棒的层级前缀；模型不可用时退回交棒文件的一级标题。
- 关联会话若已在当前窗口的标签页中打开，卡片标题右侧显示一个浅灰标签页图标，点击可直接关闭该标签页；当前会话不重复显示（已有「当前」徽标）。判断用官方 `ctx.tabs.list()`，关闭标签页后图标立即消失。
- 会话标题栏有「关联交棒」按钮（也可用 `/handoff-link`）：选择上游会话后把当前会话写回 `metadata.handoff`，可替换或解除。
- 「整理到新窗口」会把当前树的所有关联会话暂存，然后提示你按 `⌘⇧N`（Windows/Linux 为 `Ctrl+Shift+N`）新建窗口；新窗口里的插件会自动把这些会话打开成标签页。桌面端支持多窗口，但插件 SDK 没有创建窗口的 API，`window.new` 是原生菜单 action，不是可由 `ctx.commands.run` 执行的命令，所以无法做到完全零按键。

## 交棒语义：fork 分身，不是派单

`handoff` / `session_handoff` / 自动接棒本质是「分身继续工作（fork）」，用于避免多次上下文压缩造成信息丢失，不是上下级派单：

- 新的 `session_handoff`、面板 fork 按钮和自动接棒创建的新会话写入 `metadata.handoff.fork: true`；prompt 按「原会话的分身」措辞，不要求写结果文件、不要求向旧会话回传完成结果，也不再提「父会话负责归集 / 父会话收不到完成回报」。
- `reportHandoff` 对 fork 型会话（`metadata.handoff.fork === true`）抑制旧会话回报；`pipeline` 等非 fork 类型按原设计保留。
- 已有/旧式带结果文件的派单子会话（没有 fork 标记，含旧版本 `session_handoff` 派出的子会话和 `kind: "pipeline"`）仍走完成回报，规则见下节；它们不会因为升级成 fork 语义而丢回执。

旧式派单子会话的完成回报仍注册 `ctx.session.hook("experimental.idle", ...)` 并监听 `session.execution.failed` / `session.execution.interrupted`：只在结果文件存在或失败 / 中断时回报；同一个结果 hash 按目标会话去重；idle 没写结果文件不回报；不使用定时器巡检。`experimental.idle` 是实验 API，interruption / failure 后不触发，由 execution 事件兜底。改动后需重载桌面端窗口。

## 继续链与子单回执改路

- 交棒成功时在**旧会话** `metadata.handoff.continuation = { to, at }` 写旧 → 新 pointer（手动 `session_handoff` 与自动接棒都会写；旧版自动接棒只写 `autoHandoff.to`，读取时兼容）。沿 pointer 递归可找到最新继续会话（带环和缺失保护）。
- 旧会话同时写入 OpenCode core 认得的 `metadata.codemodeAgent = { childID: 旧会话id, structured: false, closed: true }`（closed worker 标记），让 core 的子代理完成投递跳过已交棒的旧会话，不再向它投递通知或唤醒它。
- 插件 `reportHandoff` 来源：旧式子会话回传时从原回报对象沿继续链找到最新会话 L；回执发给 L，并把子会话 `metadata.handoff.reportTo = L` 改路，后续回传直接走新路由（若 L 以后又交棒，继续沿链追到更新会话）。旧父会话不会被唤醒；按结果 hash + 目标去重避免重复回报。
- core subagent `background-result` 来源：插件监听 `experimental.job.updated`。当 subagent 作业结束且其 `sessionID`（原父会话）/子会话 `reportTo` 沿链指向新的继续会话时，读取子会话最后一条 assistant 文本，向最新继续会话投递 `<background-result kind="subagent">` 格式回执，并把子会话 `metadata.handoff.reportTo` 改路到该会话。
- **未覆盖 / 限制**：
  - 插件 SDK 没有修改 core Job recovery `parentSessionID` 或 session `parentID` 的 API，因此 `background-result` 改路不是修改 core 原生路由，而是「旧会话 closed worker 标记（阻止 core 投递/唤醒）+ `experimental.job.updated` 事件转发」的组合，依赖 core 当前识别 `codemodeAgent.closed` 与发出 `experimental.job.updated` 的行为；这两项属 core 内部契约，升级 OpenCode 后需回归测试。
  - 已交棒且没有 continuation pointer 的旧会话无法改路；旧会话 `metadata` 写入失败时无法阻止 core 向它投递。
  - 插件 storage 去重只在当前插件实例/持久化 storage 生效；重启窗口期间若有已在飞回执且事件丢失，可能需要人工查看子会话。
  - 仅在子代理结束事件到达且目标会话存在时转发；子会话已被删除、消息解码失败或没有 assistant 文本时用简短兜底文本，不重放原始工具输出。

## 安装

需要 OpenCode Desktop 2.6.0+（支持 Psychoscript GUI 插件）。

```sh
git clone https://github.com/xiaohui-zhangxh/oc-plugin-handoff.git ~/Codes/oc-plugin-handoff
ln -sfn ~/Codes/oc-plugin-handoff ~/.config/opencode/plugins/handoff
```

在 `~/.config/opencode/opencode.json` 的 `plugins` 数组加 `"./plugins/handoff"`，然后重载桌面端窗口（`Cmd+R`）。首次加载或修改 GUI 文件后，桌面端会弹出插件信任确认，需要启用 `server-write` 能力。

`pipeline-auto` 不再注册 `session_handoff`，只保留 `pipeline_handoff`；它的 Phase B 会话也会写入同结构的 `metadata.handoff`（`kind: "pipeline"`）。

## 开发

```sh
bun test        # 树计算、handoff RPC、自动接棒压缩拦截、继续链与回执改路 helpers
```

桌面 GUI 直接加载 `gui/plugin.toml` 与 `gui/init.js`，无需构建；`src/gui.tsx`、`gui-experimental.cjs`、`vite.config.ts` 是旧 Electron GUI 的遗留文件，当前桌面端不再加载。

数据模型：交棒关系写在子会话的 `metadata.handoff`，不改 `parentID`：

```json
{
  "handoff": {
    "parent": "ses_abc123",
    "kind": "handoff",
    "at": 1796180000000,
    "fork": true
  }
}
```

旧会话上的继续链与旧式回报路由：

```json
{
  "handoff": {
    "continuation": { "to": "ses_child", "at": 1796180000000 },
    "autoHandoff": { "to": "ses_child", "at": 1796180000000 }
  },
  "codemodeAgent": { "childID": "ses_abc123", "structured": false, "closed": true }
}
```

旧式派单子会话的改路字段是 `metadata.handoff.reportTo = "ses_latest"`，保留原 `parent` 用于交棒树关系。`parentID` 仍只表示 subagent 关系，所以面板能区分两种层级。

## 任务书

设计细节见 `tmp/task.md` 与 `tmp/ux-design.md`。

## License

MIT，见 [LICENSE](LICENSE)。

## 自动接棒（压缩触发时拦截并直接交棒）

在 `opencode.json` 用对象形式加载 handoff 插件并配置 `options.autoHandoff`。插件用 `ctx.session.hook("compaction", ...)` 在上下文压缩请求准备阶段拦截：`session.compaction.ended` 记录已完成压缩次数，当「已完成次数 + 1 >= afterCompactions」时给 `event.result` 填入本地占位 summary（无需调用摘要模型），立即创建干净的新 fork 会话、发恢复 prompt、把旧会话 `archived: true` 并写入 `metadata.handoff.autoHandoff` / `continuation` / closed worker 标记，然后中断旧会话，避免先压缩再等空闲浪费 token。回滚保护：创建/发 prompt 失败时删除 `event.result` 和临时 marker、移除新会话并清除拦截标记，让旧会话继续正常压缩。

```jsonc
{
  "plugins": [
    {
      "package": "./plugins/handoff",
      "options": {
        "autoHandoff": {
          "afterCompactions": 3,
          "resumeFiles": [],
          "instructions": "",
          "directoryRules": [
            {
              "directory": "/path/to/worktree",
              "resumeFiles": ["~/ledger.md"],
              "instructions": "只在该目录生效的恢复说明"
            }
          ]
        }
      }
    }
  ]
}
```

- 计数保存在插件 storage，按会话记录最近一次压缩事件去重（被拦截的压缩 ended 事件不重复计数）；只对顶层会话（非 subagent 子会话）、未归档且未交棒过的会话生效。
- 自动新会话标题带「· 自动续接」，`metadata.handoff` 指向旧会话并带 `fork: true`；提示词说明旧会话在压缩触发时已立即停止、可能正做到一半，要求先检查 `git status` / 未提交改动、任务目录文件，再读当前工作区根 `AGENTS.md` 及其指向的规则、设计文档与 `resumeFiles` / 目录规则说明（缺省提示读 `task.md` / `handoff.md`），最后复述状态并待命。
- 旧会话完成后写 `metadata.handoff.autoHandoff` / `continuation`、`codemodeAgent.closed`、置 `archived: true`，并调用 `ctx.session.interrupt` 停止旧会话；`session_status` 返回当前 `compactions` 计数。
- 空闲钩子保留兜底：若旧版本/配置变化导致已完成计数已 `>= afterCompactions`，在会话空闲时仍按旧方式自动接棒一次（不中断）。
- 拦截发生在 OpenCode `compaction` 请求钩子（含自动压缩与背景预摘要请求，按阈值触发）；若 `compaction` 配置关闭自动压缩或模型使用 native compaction，则不会触发该 hook。
- `directoryRules` 按最长目录前缀匹配，避免把某项目的台账路径带到其他项目。
