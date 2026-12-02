# Handoff 插件与交棒树面板

| 字段 | 值 |
|---|---|
| `goal` | 把 session_handoff 抽成独立插件 handoff，并新增右侧「交棒树」面板（显示上下游/分支/兄弟，可跳转，可展开 subagent 列表） |
| `state` | 设计已定稿（Luna UX + tmp/task.md）；仓库 ~/Codes/oc-plugin-handoff 已在 feat/handoff-panel 上完成插件实现：`session_handoff` 已从 pipeline-auto 搬入并写 `metadata.handoff`，`Handoff.graph` / `Handoff.subagents` 可用，面板已按 ux-design 实现完整交互并构建通过；待桌面端手工验收与 pipeline 回归 |
| `done` | 1) 调研 server/rpc/gui 插件 API 2) 确定 metadata.handoff 关系模型 3) 写 tmp/task.md 4) 保存 tmp/ux-design.md 5) 建空仓库与分支 6) 建 package.json / vite.config.ts / index.ts / rpc.ts / src/gui.tsx / src/view.ts 并构建通过 7) 搬 session_handoff，去重 key 含父会话 id，建会话写 metadata.handoff 8) pipeline-auto 删除 session_handoff 注册，pipeline_handoff 写 kind=pipeline 9) 软链安装并加入 opencode.json 10) 验证工具注册、dedupe、metadata、幽灵节点、subagent 继承过滤、RPC graph/subagents 11) 面板实现垂直树、默认展开、分支折叠、subagent 列表、自动定位、键盘操作与异常态；GUI 类型检查与构建通过 12) 按用户反馈：切换会话自动打开并选中交棒树、状态点图例、展开箭头改用 12px SVG 13) 删除三个工具栏按钮；新增悬停 fork 按钮 + 提示词模态框，走后端 RPC 创建同目录交棒会话并打开 14) 新增「整理到新窗口」：暂存当前树会话，按原生快捷键新建窗口后由新窗口插件认领并打开标签页；已用真实双会话验证新窗口 tab 列表；确认 `window.new` 是菜单 action 而非命令，插件不能直接创建窗口 15) 新增会话标题栏「关联交棒」按钮 + `/handoff-link` 命令：选择上游会话写回 `metadata.handoff`，支持解除、循环校验；已把 `ses_dcb38a36...` 关联到 `ses_dce9ad66...`，原有下游 `ses_dcab527c...` 保持 16) subagent 列表改为按创建时间从早到晚排序，显示启动时间；不再把 running 强制置顶 17) 主会话卡片支持右键原生操作列表：复制标题、复制编号、引用到输入框、新建子会话；自定义浮层菜单点击被桌面端全局事件吞掉，改为原生 select 列表；支持把卡片拖进输入框，用 composer note 生成可点击的会话引用 chip 18) 状态点改为实时执行状态：会话自身或任一子代理在跑就显示蓝色，蓝点带放射光晕脉冲；修复父会话等待子代理时错误显示绿点 19) 卡片时间改用 `time.idle`（最近一次结束/回复时间），不再用 `updated` 的打开时间 20) 顶部 tab 分组标记：当前 3px、同组 1px 同色（按 root hash）；关联交棒 tooltip 改到底部并缩短文案 21) 新建交棒会话由模型按父级上下文写标题（保留 #issue、只写一层短标题）；不再用程序拼前缀 22) 会话卡片右键「标记完成 / 取消完成」，标题旁显示绿色「完成」标签；标签存 `metadata.handoff.tag`，解除关联时保留 23) 已在当前窗口标签页打开的关联会话，标题右侧显示浅灰标签页图标，点击关闭该标签页（官方 `ctx.tabs.list()` 响应式判断，当前会话不重复显示） |
| `todo` | 跑 tmp/task.md 6.4 桌面端手工验收（打开交棒会话、点节点跳转、`▾` 折叠、subagent 列表、删除节点灰占位）与 6.5 回归（pipeline 会话出现在同一棵树、现有插件无报错）；必要时修验收中发现的问题 |
| `branch` | `feat/handoff-panel` |
| `worktree` | `/Users/xiaohui/Codes/oc-plugin-handoff` |
| `acceptance` | `cd ~/Codes/oc-plugin-handoff && npm install && npm run build && test -s gui-experimental.cjs`；`opencode plugin list` 含 handoff；`opencode api get /api/plugin` 含 handoff；关系写入与面板手工检查见 tmp/task.md 6.3–6.5 |
| `forbidden` | 不改 OpenCode 源码/数据库；不动 quota-widget 与 subagent-timeline；不改 pipeline 门禁、marker、Phase B prompt；不给交棒会话设 parentID；不做历史回填/搜索/筛选；不合并 main |
| `next` | 在桌面端按 6.4 手工验收（建议用 `ses_dcafaedb1ffeL4eM4JRU74wbEl` 这条真实交棒会话），再跑 6.5 回归；全部通过后提交并开 PR |
