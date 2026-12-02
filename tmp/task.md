# Handoff 插件（独立）任务书

> 目标读者：没有参加讨论、第一次接手这个任务的实现者。
> 读完这一份就能独立开工；设计细节见同目录 `ux-design.md`。

## 0. 一句话

把 `session_handoff` 从 `pipeline-auto` 抽成独立插件 `handoff`，并新增右侧面板「交棒树」：显示当前会话所在的交棒关系（上游、下游、分支、兄弟），可点击跳转；每个会话节点可展开查看它派生的 subagent 列表。

## 1. 为什么做

现在的情况：

- `session_handoff` 和 `pipeline_handoff` 都写在 `~/.config/opencode/plugins/pipeline-auto/index.ts` 里。
- `session_handoff` 建新会话时只传 `title` / `agent` / `location`，**没有记录父会话**；父 id 只写进了给新会话的第一条 prompt 文本（`发起交棒的 session：<id>`）。
- 所以数据层不知道会话之间谁交棒给谁。打开一个会话，看不到它所在的交棒链。

要做的是：交棒时把关系记进子会话的 `metadata`，再用一个 GUI 面板把整棵树画出来。不改 OpenCode 内核。

## 2. 范围

### 2.1 这一版要做

1. 新建仓库 `~/Codes/oc-plugin-handoff`（已 `git init`，分支 `feat/handoff-panel`）。
2. 插件 id：`handoff`；包名：`oc-plugin-handoff`。
3. 把 `session_handoff` 工具从 `pipeline-auto` 搬到新插件，行为保持不变：
   - 读通用 handoff 的 9 个字段（`goal` / `state` / `done` / `todo` / `branch` / `worktree` / `acceptance` / `forbidden` / `next`）；
   - 校验字段非空、`branch` / `worktree` 为 `N/A` 时必须写明理由、`worktree` 是绝对路径时必须存在；
   - 同一份 handoff + 同一个 `next` 幂等，重复调用返回同一个会话；
   - 建会话后发 prompt，失败时返回可重试的提示，不重复建会话。
4. **去重 key 加父会话 id**：现在的 key 是 `session-handoff:${handoff 内容哈希}:${next}`，两个不同会话用同一份 handoff 会撞到同一个子会话。改成 `session-handoff:${发起交棒的 sessionID}:${内容哈希}:${next}`。
5. 建子会话时写入 `metadata`（见第 3 节）。
6. `pipeline_handoff` 留在 `pipeline-auto`，但建 Phase B 会话时写同一结构的 metadata（`kind: "pipeline"`）。
7. 删除 `pipeline-auto` 里的 `session_handoff` 注册，避免两个插件抢同一个工具名。
8. 新增 RPC `Handoff.graph` 和 `Handoff.subagents`，供面板读数据。
9. 新增 GUI：右侧 Panel「交棒树」+ 「+」菜单项 + 命令（斜杠 `/handoff-graph`）。
10. 安装：把仓库软链到 `~/.config/opencode/plugins/handoff`，并加入 `~/.config/opencode/opencode.json` 的 `plugins` 数组。

### 2.2 这一版不做

- 历史会话回填（旧链从下一棒开始才有）。
- 搜索、筛选、按 agent / 目录 / 时间排序。
- 成本、token 统计（可放 hover，但第一版不做汇总）。
- 节点拖拽、编辑交棒关系、在面板里重试失败会话。
- 跨服务器、跨项目的全局交棒图。
- 图形缩放、虚拟滚动。

## 3. 数据模型

### 3.1 关系的存储

交棒关系写在**子会话**的 `metadata.handoff` 里，不写 `parentID`。

原因：OpenCode 把带 `parentID` 的会话当 subagent 子会话（折叠在父会话时间线里），而交棒出来的会话是独立会话，必须能单独开 tab。

结构：

```json
{
  "handoff": {
    "parent": "ses_abc123",
    "kind": "handoff",
    "at": 1796180000000
  }
}
```

- `parent`：发起交棒的会话 id。
- `kind`：`"handoff"`（手工交棒）或 `"pipeline"`（pipeline Phase A→B）。
- `at`：创建时间，epoch 毫秒。用于排序兜底；正常排序用 `session.time.created`。
- 根会话没有这条 metadata。

写入位置：

- 新插件 `session_handoff` 的 `ctx.session.create({ ..., metadata: { handoff: { parent: context.sessionID, kind: "handoff", at: Date.now() } } })`。
- `pipeline-auto` 的 `pipeline_handoff` 同样处理，`kind: "pipeline"`。

### 3.2 拼树算法（RPC `graph`）

输入 `{ sessionID }`，返回当前会话所在的整棵树。

1. `const current = await ctx.session.get({ sessionID })`。
2. `const all = await ctx.session.list({})` 拿全部会话。若服务端要求按目录查，退回按 `current.location.directory` 查，再从父链补齐；不要因为一次查询失败就返回空树。
3. 建 `Map<id, SessionInfo>`。
4. 从 `current` 向上走：`parent = info.metadata?.handoff?.parent`。走到没有 parent 或 parent 不在 map 里为止。最后一个有效节点是根。
5. 从根向下 BFS：子节点 = 所有 `metadata.handoff.parent === node.id` 的会话；按 `time.created` 升序。
6. 每个节点附带 `subagentCount` = `all.filter(s => s.parentID === node.id).length`。
7. 父节点在 map 里不存在时，返回一个 ghost 节点：
   ```json
   { "id": "ses_missing", "title": "会话已删除", "status": "deleted", "missing": true }
   ```
   保留边，面板画灰色占位。
8. 返回：
   ```ts
   {
     rootID: string
     currentID: string
     nodes: Array<{
       id: string
       parentID?: string       // handoff 上游；根节点没有
       title: string
       agent?: string
       directory?: string
       created: number
       updated?: number
       status: "idle" | "running" | "failed" | "deleted"
       subagentCount: number
       missing?: boolean
       kind?: "handoff" | "pipeline"
     }>
     edges: Array<{ from: string; to: string; at: number }>
     truncated?: boolean
   }
   ```
9. 状态来源：`ctx.session` 没有直接的 running 字段时，用 `ctx.data` 等价的服务端状态；拿不到就统一 `idle`，不要编造。

### 3.3 子代理列表（RPC `subagents`）

输入 `{ sessionID, limit? }`，返回：

```ts
{
  rows: Array<{
    id: string
    title: string
    agent?: string
    status: "idle" | "running" | "failed"
    updated?: number
  }>
  total: number
}
```

实现：`ctx.session.list({ parentID: sessionID })`，按 running 优先、再按 `time.updated` 降序，默认最多 50 条。面板默认只显示前 5 条，点「查看全部」再显示剩余。

## 4. 面板 UX（实现硬规则）

完整设计见 `tmp/ux-design.md`，实现时遵守这些：

1. **垂直树**，从上到下；不做横向布局。
2. 默认展开：根到当前的完整路径、当前的直接子节点、当前的兄弟节点；其他分支折叠。
3. **点节点主体 = 跳转会话**；点左侧 `▾` = 展开/收起交棒分支；点 `N 个 subagent` = 展开/收起子代理列表。三个热区互不重叠。
4. 交棒关系用实线连接线；subagent 用缩进 + 虚线/点线，不接进交棒树。
5. 节点静止态：标题（最多两行）、状态点、`当前` 标签、agent 名、相对时间、目录尾段、subagent 数量。
6. 当前节点：左边框 + 轻背景 + `当前` 标签，不只靠颜色。
7. 打开面板时把当前节点滚到可见区域；用户手动滚动后不抢滚动位置。
8. 异常：删除节点灰色占位、不可点；孤儿节点当根；跨 worktree 在节点上标目录；加载失败保留旧树并给重试。
9. 第一版不做搜索、筛选、拖拽、缩放。

## 5. 文件与改动清单

### 5.1 新仓库结构（照 `~/Codes/oc-plugin-subagent-timeline`）

```text
oc-plugin-handoff/
├── package.json          name: oc-plugin-handoff, type: module
├── index.ts              server 部分：Plugin.define + session_handoff + rpc.register
├── rpc.ts                Rpc.define：graph / subagents
├── src/gui.tsx           GUI 部分：Panel / MenuItem / Command
├── src/view.ts           格式化与拼树的纯函数（可选，建议拆出来便于测试）
├── vite.config.ts        gui({ entry: "src/gui.tsx", outFile: "gui-experimental.cjs" })
├── gui-experimental.cjs  构建产物，提交进仓库（本机插件直接加载）
├── README.md
└── tmp/task.md           本文件
```

- 参考实现：`~/Codes/oc-plugin-subagent-timeline` 的 `index.ts` / `rpc.ts` / `src/gui.tsx` / `vite.config.ts` / `package.json`。
- 依赖：`@opencode/plugin`（与参考实现同版本 `^2.4.3`）、`solid-js`、`vite`、`vite-plugin-solid`。

### 5.2 `pipeline-auto` 的改动

文件：`~/.config/opencode/plugins/pipeline-auto/index.ts`

1. 删除 `session_handoff` 的 `editor.add({...})` 整段。
2. 删除只被它使用的 `GENERIC_KEYS`、`parseGenericHandoff`、`validateGeneric`、`handoffText`、`firstHeading`（若 `firstHeading` 没被 `pipeline_handoff` 使用）。
3. 在 `pipeline_handoff` 的 `ctx.session.create` 入参加：
   ```ts
   metadata: { handoff: { parent: context.sessionID, kind: "pipeline", at: Date.now() } }
   ```
4. 不要改 pipeline 的门禁逻辑（11 字段、plan hash、review/open 校验）、marker 路径、Phase B prompt。

### 5.3 安装

```sh
ln -sfn ~/Codes/oc-plugin-handoff ~/.config/opencode/plugins/handoff
```

在 `~/.config/opencode/opencode.json` 的 `plugins` 数组加 `"./plugins/handoff"`（保留现有三项）。

## 6. 验收

按顺序执行，全部通过才算完成。

### 6.1 构建

```sh
cd ~/Codes/oc-plugin-handoff
npm install
npm run build
test -s gui-experimental.cjs
```

预期：退出码 0，`gui-experimental.cjs` 存在且非空。

### 6.2 插件加载

```sh
opencode plugin list
opencode api get /api/plugin | grep -o '"id":"handoff"' | head -1
```

预期：能看到 `handoff`；日志里没有该插件的加载错误。

### 6.3 关系写入

在一个测试会话里调用 `session_handoff`，然后：

```sh
opencode api get /api/session | python3 -c "import json,sys; d=json.load(sys.stdin)['data']; print([s.get('metadata') for s in d if s.get('metadata')][:5])"
```

预期：新会话带 `handoff.parent`、`handoff.kind`、`handoff.at`。

再在同一父会话里用另一份 handoff（或不同 `next`）交棒一次，确认生成第二个会话而不是复用第一个。

### 6.4 面板（手工）

1. 打开桌面端，打开一个交棒过的会话。
2. 右栏出现「交棒树」tab；从「+」菜单也能打开。
3. 当前节点高亮；上游、兄弟、下游按创建时间排列。
4. 点节点能跳到对应会话；点 `▾` 只展开/收起，不跳转。
5. 点 `N 个 subagent` 能展开列表，点子项能跳到子会话。
6. 删除一个中间会话后，树里保留灰色占位，不崩。

### 6.5 回归

- `/handoff` 命令仍可用（工具名不变）。
- `pipeline_handoff` 仍能建 Phase B 会话，并出现在同一棵树里。
- 现有 `quota-widget`、`subagent-timeline`、`pipeline-auto` 启动无报错。

## 7. 禁区

- 不改 OpenCode 源码、数据库、内置 UI。
- 不动 `quota-widget`、`subagent-timeline` 两个插件。
- 不改 `pipeline-auto` 的 pipeline 门禁、marker、Phase B prompt；只删 `session_handoff`、加 metadata。
- 不为交棒会话设置 `parentID`。
- 不把历史回填、搜索、筛选塞进这一版。
- 不在 `main` 上直接开发；本仓库在 `feat/handoff-panel` 分支。

## 8. 参考

- 插件文档：https://opencode.ai/docs/build/plugins 、`/build/plugins/gui` 、`/build/plugins/rpc`
- 参考实现：`~/Codes/oc-plugin-subagent-timeline`
- UX 设计：`tmp/ux-design.md`
- 现有工具实现：`~/.config/opencode/plugins/pipeline-auto/index.ts`
- 通用 handoff 格式：`~/.config/opencode/instructions/handoff-generic-template.md`
