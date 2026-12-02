import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { Command, LinkHandler, MenuItem, Panel, Plugin, Slot, type MountedSession, type PanelTab, type SessionScreen } from "@opencode/plugin/gui"
import { Handoff, type CandidatesResult, type ForkResult, type HandoffGraph, type HandoffNode, type HandoffStatus, type LinkResult, type StageWindowResult, type SubagentList, type SubagentRow, type TagResult, type UnlinkResult, type WindowGroup } from "../rpc"
import { childrenOf, defaultExpanded, visibleRows, type TreeRow } from "./view"

const PANEL = "tree"
const LINK_PREFIX = "handoff://session/"
const [handoffRevision, setHandoffRevision] = createSignal(0)
const LINE = "rgba(128,128,128,.28)"
const DOTTED = "rgba(128,128,128,.4)"
const ACCENT = "#3b82f6"

const COLORS: Record<string, string> = {
  running: ACCENT,
  idle: "#22c55e",
  failed: "#ef4444",
  deleted: "#94a3b8",
}

const BUTTON =
  "border:0;border-radius:4px;padding:2px 6px;font-size:10px;cursor:pointer;color:inherit;background:rgba(128,128,128,.12)"

const STATUSES = ["running", "idle", "failed", "deleted"] as const

const GROUP_COLORS = ["#3b82f6", "#f59e0b", "#22c55e", "#a855f7", "#ec4899", "#06b6d4", "#f97316", "#84cc16"]

function groupColor(id: string): string {
  let hash = 2166136261
  for (let index = 0; index < id.length; index++) {
    hash = (hash ^ id.charCodeAt(index)) >>> 0
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return GROUP_COLORS[hash % GROUP_COLORS.length]
}

function tail(path?: string): string {
  if (!path) return ""
  return path.split("/").filter(Boolean).slice(-2).join("/")
}

function sameLines(left: boolean[], right: boolean[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function Chevron(props: { open: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d={props.open ? "M2.5 4.25L6 7.75L9.5 4.25" : "M4.25 2.5L7.75 6L4.25 9.5"}
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  )
}

// A browser-window outline reads as "this session has a tab" without adding another text badge.
function TabIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="8" height="7" rx="1.2" stroke="currentColor" stroke-width="1.1" />
      <path d="M2 4.6H10" stroke="currentColor" stroke-width="1.1" />
    </svg>
  )
}

export default Plugin.define({
  i18n: {
    en: {
      title: "Handoff tree",
      "panel.title": "Handoff tree",
      description: "Upstream, downstream, branches and subagents of the current session",
      group: "Handoff",
      current: "current",
      currentSession: "Current session",
      sessions: "sessions",
      link: "Link handoff",
      "link.hint": "Link to an upstream session",
      "link.title": "Choose the upstream session",
      "link.search": "Search session title or directory",
      "link.clear": "Remove handoff link",
      "link.linked": "Linked to {{title}}",
      "link.unlinked": "Handoff link removed",
      "link.failed": "Could not link the session",
      "link.empty": "No sessions to link",
      "window.gather": "Gather in new window",
      "window.preparing": "Preparing…",
      "window.ready": "Ready for a new window",
      "window.readyHint": "Press {{key}} to open a new window. The related sessions will open there automatically. Valid for 5 minutes.",
      "window.failed": "Could not prepare the new window",
      loading: "Reading…",
      refresh: "Refresh",
      loadFailed: "Could not load the tree",
      retry: "Retry",
      expand: "Expand",
      collapse: "Collapse",
      subagents: "subagents",
      subagentsEmpty: "No subagents.",
      subagentFailed: "Could not load subagents",
      viewAll: "Show all",
      showLess: "Show first 5",
      limited: "Showing the first 500.",
      fork: "Fork from this session",
      "fork.hint": "Create a new handoff session from this node",
      "fork.title": "Hand off to a new session",
      "fork.from": "From",
      "fork.placeholder": "Write the prompt for the new session…",
      "fork.confirm": "Create session",
      "fork.footer": "The new session opens in a new tab and uses this session's directory.",
      "fork.shortcut": "⌘+Enter to create",
      "fork.error": "Could not create the session",
      "fork.promptFailed": "Session created, but the prompt failed",
      cancel: "Cancel",
      "menu.copyTitle": "Copy session title",
      "menu.copyID": "Copy session ID",
      "menu.title": "Session actions",
      "menu.search": "Search actions",
      "menu.failed": "Could not open session actions",
      "menu.reference": "Reference in prompt",
      "menu.referenced": "Session referenced",
      "menu.fork": "Start a child session",
      "menu.markDone": "Mark as done",
      "menu.unmarkDone": "Clear done mark",
      "tag.done": "Done",
      "tag.marked": "Marked as done",
      "tag.cleared": "Done mark cleared",
      "tag.failed": "Could not update the session tag",
      "tab.openClose": "Open in a tab; click to close it",
      "tab.close": "Close tab",
      "menu.copied": "Copied",
      "menu.copyFailed": "Could not copy",
      "menu.referenceFailed": "Could not reference the session",
      "menu.hint": "Right-click for more actions",
      "drag.hint": "Drag a session into the prompt to reference it",
      "lastReply": "Last reply",
      missing: "Session deleted",
      deleted: "deleted",
      truncated: "Tree truncated.",
      noHandoffs: "This session has no handoff yet.",
      now: "just now",
      minutes: "min ago",
      hours: "h ago",
      days: "d ago",
      "status.running": "running",
      "status.idle": "idle",
      "status.failed": "failed",
      "status.deleted": "deleted",
      "status.running.hint": "Last execution is still running",
      "status.idle.hint": "Last execution finished",
      "status.failed.hint": "Last execution failed",
      "status.deleted.hint": "Session no longer exists",
    },
    zh: {
      title: "交棒树",
      "panel.title": "交棒树",
      description: "当前会话的上游、下游、分支与子代理",
      group: "交棒",
      current: "当前",
      currentSession: "当前会话",
      sessions: "个会话",
      link: "关联交棒",
      "link.hint": "关联到上游会话",
      "link.title": "选择上游会话",
      "link.search": "搜索会话标题或目录",
      "link.clear": "解除交棒关系",
      "link.linked": "已关联到 {{title}}",
      "link.unlinked": "已解除交棒关系",
      "link.failed": "关联会话失败",
      "link.empty": "没有可关联的会话",
      "window.gather": "整理到新窗口",
      "window.preparing": "准备中…",
      "window.ready": "已准备到新窗口",
      "window.readyHint": "按 {{key}} 新建窗口，插件会在新窗口自动打开这些关联会话。5 分钟内有效。",
      "window.failed": "准备新窗口失败",
      loading: "读取中…",
      refresh: "刷新",
      loadFailed: "交棒树加载失败",
      retry: "重试",
      expand: "展开",
      collapse: "收起",
      subagents: "个 subagent",
      subagentsEmpty: "没有子代理。",
      subagentFailed: "子代理加载失败",
      viewAll: "查看全部",
      showLess: "只看前 5 个",
      limited: "仅显示前 500 个。",
      fork: "从这个会话交棒",
      "fork.hint": "从这个节点交棒到新会话",
      "fork.title": "交接到新会话",
      "fork.from": "来源",
      "fork.placeholder": "写一段提示词，确认后会创建新会话并发送…",
      "fork.confirm": "创建会话",
      "fork.footer": "新会话会在新标签页打开，并沿用当前会话的目录。",
      "fork.shortcut": "⌘+Enter 创建",
      "fork.error": "创建会话失败",
      "fork.promptFailed": "会话已创建，但提示词发送失败",
      cancel: "取消",
      "menu.copyTitle": "复制会话标题",
      "menu.copyID": "复制会话编号",
      "menu.title": "会话操作",
      "menu.search": "搜索操作",
      "menu.failed": "打开会话操作失败",
      "menu.reference": "引用到输入框",
      "menu.referenced": "已引用会话",
      "menu.fork": "新建子会话",
      "menu.markDone": "标记完成",
      "menu.unmarkDone": "取消完成标记",
      "tag.done": "完成",
      "tag.marked": "已标记完成",
      "tag.cleared": "已取消完成标记",
      "tag.failed": "更新标签失败",
      "tab.openClose": "已在标签页打开，点击关闭",
      "tab.close": "关闭标签页",
      "menu.copied": "已复制",
      "menu.copyFailed": "复制失败",
      "menu.referenceFailed": "引用会话失败",
      "menu.hint": "右键更多操作",
      "drag.hint": "拖动会话到输入框可引用",
      "lastReply": "最后回复",
      missing: "会话已删除",
      deleted: "已删除",
      truncated: "树已截断。",
      noHandoffs: "该会话还没有交棒记录。",
      now: "刚刚",
      minutes: "分钟前",
      hours: "小时前",
      days: "天前",
      "status.running": "运行中",
      "status.idle": "空闲",
      "status.failed": "失败",
      "status.deleted": "已删除",
      "status.running.hint": "最近一次执行尚未结束",
      "status.idle.hint": "最近一次执行已结束",
      "status.failed.hint": "最近一次执行失败",
      "status.deleted.hint": "会话已不存在，只保留占位",
    },
  },
  setup(ctx) {
    const key = `${ctx.id}:${PANEL}`

    const open = () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.toggle(key, session)
    }

    const tab: PanelTab = {
      id: PANEL,
      get title() {
        return ctx.t("panel.title")
      },
      closable: "compact",
    }

    const statusLabel = (status: string) => {
      if (status === "running") return ctx.t("status.running")
      if (status === "failed") return ctx.t("status.failed")
      if (status === "deleted") return ctx.t("status.deleted")
      return ctx.t("status.idle")
    }

    const statusHint = (status: string) => {
      if (status === "running") return ctx.t("status.running.hint")
      if (status === "failed") return ctx.t("status.failed.hint")
      if (status === "deleted") return ctx.t("status.deleted.hint")
      return ctx.t("status.idle.hint")
    }

    // Switching sessions should keep the handoff tree in view: open the side region and select this
    // panel for the newly routed session. Closing it while staying in the same session is respected;
    // routing away and back opens it again. `autoFor` stops the state change caused by opening from
    // running the effect a second time.
    let autoFor = ""
    createEffect(() => {
      // Read the active tab rather than sessions.current(): a brand-new window may have its tabs
      // opened by the gather flow before the screen has routed a current session.
      const session = ctx.tabs.list().find((tab) => tab.active)?.session
      if (!session || autoFor === session.key) return
      autoFor = session.key
      const state = ctx.layout.state(key, session)
      if (state === "visible") return
      // `toggle` is the reliable first open: `list` only reports the tab once it is stored, so
      // `open` can be rejected for a tab the panel has never listed. Use `open` only to select an
      // existing tab.
      if (state === "closed") ctx.layout.toggle(key, session)
      else ctx.layout.open(key, session, { tab: "select" })
    })

    // A new app window's plugin instance claims the staged list once and opens each session as a tab.
    // Existing windows only run this at app start; on a normal gather the list is staged afterwards, so
    // they do not claim it.
    const openPanelFor = (sessionID: string, attempt = 0) => {
      if (ctx.signal.aborted) return
      const session = ctx.tabs.list().find((tab) => tab.session?.id === sessionID)?.session
      if (!session) {
        if (attempt < 10) setTimeout(() => openPanelFor(sessionID, attempt + 1), 100)
        return
      }
      const state = ctx.layout.state(key, session)
      if (state === "visible") return
      if (state === "closed") ctx.layout.toggle(key, session)
      else ctx.layout.open(key, session, { tab: "select" })
    }

    let claimed = false
    createEffect(() => {
      if (claimed) return
      const servers = ctx.servers
        .list()
        .flatMap((id) => {
          const server = ctx.servers.get(id)
          return server ? [server] : []
        })
      if (servers.length === 0) return
      claimed = true
      void (async () => {
        for (const server of servers) {
          try {
            const group = (await server.client.rpc(Handoff).claimWindow({})) as WindowGroup
            if (!group.sessions || group.sessions.length === 0) continue
            const serverID = group.server ?? server.id
            for (const id of group.sessions) {
              ctx.tabs.open({ server: serverID, id }, { focus: false })
            }
            if (group.focus) ctx.tabs.open({ server: serverID, id: group.focus }, { focus: true })
            openPanelFor(group.focus ?? group.sessions[0])
            return
          } catch {}
        }
      })()
    })

    const TreeBody = (props: { session: MountedSession; screen: SessionScreen }) => {
      const [view, setView] = createSignal<HandoffGraph>()
      const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set<string>())
      const [error, setError] = createSignal<string>()
      const [loading, setLoading] = createSignal(false)
      const [staging, setStaging] = createSignal(false)
      const [focused, setFocused] = createSignal<string>()
      const [hovered, setHovered] = createSignal<string>()
      const [now, setNow] = createSignal(Date.now())
      const [dragging, setDragging] = createSignal<string>()

      const [subagents, setSubagents] = createSignal<Record<string, SubagentList>>({})
      const [subagentOpen, setSubagentOpen] = createSignal<ReadonlySet<string>>(new Set<string>())
      const [subagentAll, setSubagentAll] = createSignal<ReadonlySet<string>>(new Set<string>())
      const [subagentLoading, setSubagentLoading] = createSignal<ReadonlySet<string>>(new Set<string>())
      const [subagentErrors, setSubagentErrors] = createSignal<Record<string, string>>({})

      const rowEls = new Map<string, HTMLElement>()
      const rowCache = new Map<string, TreeRow>()
      const requests = new Map<string, number>()
      let rowCacheGraph: HandoffGraph | undefined
      let scroller: HTMLDivElement | undefined
      let dragNode: HandoffNode | undefined
      let dragBlocked = false
      let alive = true
      let generation = 0
      let viewFor = ""
      let expansionFor = ""
      let autoScrollFor = ""

      const ago = (at?: number) => {
        if (!at) return ""
        const diff = Math.max(0, now() - at)
        const minute = 60_000
        const hour = 60 * minute
        const day = 24 * hour
        if (diff < minute) return ctx.t("now")
        if (diff < hour) return `${Math.floor(diff / minute)} ${ctx.t("minutes")}`
        if (diff < day) return `${Math.floor(diff / hour)} ${ctx.t("hours")}`
        return `${Math.floor(diff / day)} ${ctx.t("days")}`
      }

      const children = createMemo(() => {
        const graph = view()
        return graph ? childrenOf(graph) : new Map<string, HandoffNode[]>()
      })

      // ctx.tabs.list() is reactive, so opening or closing a tab updates the cards without polling.
      // Only this window's tabs count; a session open in another window is not in this strip.
      // Values are the tab keys, so the indicator can close the tab it points at.
      const openTabs = createMemo(() => {
        const tabs = new Map<string, string>()
        const serverID = props.session.server.id
        for (const tab of ctx.tabs.list()) {
          if (tab.session && tab.session.server.id === serverID) tabs.set(tab.session.id, tab.key)
        }
        return tabs
      })

      const rows = createMemo(() => {
        const graph = view()
        if (!graph) {
          rowCache.clear()
          rowCacheGraph = undefined
          return []
        }
        // Reuse row objects while only the expansion state changes: `<For>` keys by identity, so a new
        // object per row would rebuild the DOM and drop keyboard focus on every expand/collapse.
        if (rowCacheGraph !== graph) {
          rowCache.clear()
          rowCacheGraph = graph
        }
        const next = visibleRows(graph, expanded())
        const present = new Set(next.map((row) => row.node.id))
        for (const id of rowCache.keys()) if (!present.has(id)) rowCache.delete(id)
        return next.map((row) => {
          const previous = rowCache.get(row.node.id)
          if (previous && previous.depth === row.depth && sameLines(previous.lines, row.lines)) return previous
          rowCache.set(row.node.id, row)
          return row
        })
      })

      const currentNode = createMemo(() => {
        const graph = view()
        return graph ? graph.nodes.find((node) => node.id === graph.currentID) : undefined
      })

      const currentDirectory = () => currentNode()?.directory

      // The server's graph is a snapshot. The app's session data knows the live runner state and
      // which subagents are still running, so prefer it and keep the dot moving without a refresh.
      // Only upgrade a snapshot; a running card must never be downgraded because the client data
      // has not synced a child yet.
      const liveStatus = (node: HandoffNode): HandoffStatus => {
        if (node.missing) return "deleted"
        const data = props.session.server.data.session
        if (data.status(node.id) === "running") return "running"
        if (data.family(node.id).some((id) => data.status(id) === "running")) return "running"
        if (data.active().some((id) => id !== node.id && data.root(id) === node.id)) return "running"
        return node.status
      }

      const liveSubagentStatus = (row: SubagentRow): SubagentRow["status"] => {
        if (row.status === "failed") return "failed"
        return props.session.server.data.session.status(row.id) === "running" ? "running" : row.status
      }

      // Mark the routed tab with a 3px top edge, and every other tab in the handoff tree with
      // the same color at 1px. The tab DOM exposes its session id in the link's href, so one
      // generated rule per related session covers tabs opened after this graph loaded.
      const tabGroupCss = createMemo(() => {
        const graph = view()
        if (!graph || graph.nodes.length === 0) return ""
        const color = groupColor(graph.rootID)
        const active = ctx.tabs.list().find((tab) => tab.active)?.session?.id
        const current = active && graph.nodes.some((node) => node.id === active) ? active : graph.currentID
        const rules = graph.nodes
          .filter((node) => !node.missing && node.id !== current)
          .map(
            (node) =>
              `[data-slot="titlebar-tab-item"]:has(a[data-slot="tab-link"][href$="/session/${node.id}"]) { box-shadow: inset 0 1px 0 0 ${color}; }`,
          )
        rules.push(
          `[data-slot="titlebar-tab-item"]:has(a[data-slot="tab-link"][href$="/session/${current}"]) { box-shadow: inset 0 3px 0 0 ${color}; }`,
        )
        return rules.join("\n")
      })

      const scrollCurrent = (smooth: boolean) => {
        const id = view()?.currentID
        if (!id || !scroller) return
        const element = rowEls.get(id)
        if (!element) return
        const box = scroller.getBoundingClientRect()
        const rect = element.getBoundingClientRect()
        const top = scroller.scrollTop + rect.top - box.top - Math.max(0, (scroller.clientHeight - rect.height) / 2)
        scroller.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" })
      }

      const focusRow = (id: string) => {
        rowEls.get(id)?.focus()
      }

      const openSession = (id: string) => {
        ctx.tabs.open({ server: props.session.server.id, id }, { focus: true })
      }

      const openNode = (node: HandoffNode) => {
        if (node.missing) return
        openSession(node.id)
      }

      const copyNode = async (value: string) => {
        try {
          await ctx.system.copy(value)
          ctx.toast.show({ title: ctx.t("menu.copied"), variant: "success" })
        } catch (cause) {
          ctx.toast.show({
            title: ctx.t("menu.copyFailed"),
            description: cause instanceof Error ? cause.message : String(cause),
            variant: "error",
          })
        }
      }

      // A session reference travels as an attached note: the composer shows a chip, and the model reads
      // the subject as "The user referenced …". The app has no API to insert an @ mention as parsed text.
      // Target the routed composer the user can see; the panel's owning screen can be a different,
      // hidden session when the side panel stays open across tabs.
      const referenceComposer = () => {
        const active = ctx.screen.current()?.composer
        if (active?.quotable()) return active
        const owned = props.screen.composer
        if (owned.quotable()) return owned
        return undefined
      }

      const referenceNode = (node: HandoffNode) => {
        if (node.missing) return
        const composer = referenceComposer()
        if (!composer) {
          ctx.toast.show({ title: ctx.t("menu.referenceFailed"), variant: "error" })
          return
        }
        const serverID = props.session.server.id
        try {
          composer.attach({
            type: "note",
            origin: ctx.id,
            commentID: `handoff:${node.id}:${Date.now().toString(36)}`,
            label: node.title,
            title: node.title,
            subtitle: ctx.t("title"),
            icon: "status",
            subject: `the session "${node.title}" (${node.id})${node.directory ? ` in ${node.directory}` : ""}`,
            comment: "",
            href: `${LINK_PREFIX}${encodeURIComponent(serverID)}/${encodeURIComponent(node.id)}`,
          })
          composer.focus()
          ctx.toast.show({ title: ctx.t("menu.referenced"), variant: "success" })
        } catch (cause) {
          ctx.toast.show({
            title: ctx.t("menu.referenceFailed"),
            description: cause instanceof Error ? cause.message : String(cause),
            variant: "error",
          })
        }
      }

      const onDragStart = (event: DragEvent, node: HandoffNode) => {
        if (dragBlocked || node.missing) {
          event.preventDefault()
          return
        }
        dragNode = node
        setDragging(node.id)
        if (!event.dataTransfer) return
        event.dataTransfer.effectAllowed = "copy"
        event.dataTransfer.setData("text/plain", `@${node.title}`)
      }

      const clearDrag = () => {
        dragNode = undefined
        setDragging(undefined)
      }

      const onDocumentDragOver = (event: DragEvent) => {
        if (!dragNode) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
      }

      const onDocumentDrop = (event: DragEvent) => {
        const node = dragNode
        if (!node) return
        clearDrag()
        event.preventDefault()
        event.stopPropagation()
        referenceNode(node)
      }

      document.addEventListener("dragover", onDocumentDragOver, true)
      document.addEventListener("drop", onDocumentDrop, true)
      document.addEventListener("dragend", clearDrag, true)
      onCleanup(() => {
        document.removeEventListener("dragover", onDocumentDragOver, true)
        document.removeEventListener("drop", onDocumentDrop, true)
        document.removeEventListener("dragend", clearDrag, true)
      })

      const openActions = async (event: MouseEvent, node: HandoffNode) => {
        event.preventDefault()
        event.stopPropagation()
        try {
          const choice = await ctx.dialogs.select<string>({
            title: `${ctx.t("menu.title")} · ${node.title}`,
            placeholder: ctx.t("menu.search"),
            options: [
              { title: ctx.t("menu.copyTitle"), value: "copy-title" },
              { title: ctx.t("menu.copyID"), value: "copy-id", description: node.id },
              ...(node.missing
                ? []
                : [
                    { title: ctx.t("menu.reference"), value: "reference" },
                    { title: ctx.t("menu.fork"), value: "fork", description: ctx.t("fork.hint") },
                    { title: node.tag ? ctx.t("menu.unmarkDone") : ctx.t("menu.markDone"), value: "tag" },
                  ]),
            ],
          })
          if (choice === "copy-title") await copyNode(node.title)
          else if (choice === "copy-id") await copyNode(node.id)
          else if (choice === "reference") referenceNode(node)
          else if (choice === "fork") openFork(node)
          else if (choice === "tag") {
            const tag = node.tag ? "" : "done"
            const result = (await props.session.server.client
              .rpc(Handoff)
              .tag({ sessionID: node.id, tag })) as TagResult
            if (!result.ok) {
              ctx.toast.show({
                title: ctx.t("tag.failed"),
                description: result.error,
                variant: "error",
              })
              return
            }
            setHandoffRevision((value) => value + 1)
            ctx.toast.show({
              title: tag ? ctx.t("tag.marked") : ctx.t("tag.cleared"),
              variant: "success",
            })
          }
        } catch (cause) {
          ctx.toast.show({
            title: ctx.t("menu.failed"),
            description: cause instanceof Error ? cause.message : String(cause),
            variant: "error",
          })
        }
      }

      const newWindowKey = () => (ctx.desktop?.os === "macos" ? "⌘⇧N" : "Ctrl+Shift+N")

      const gather = async () => {
        const graph = view()
        const session = props.session
        if (!graph || !session || staging()) return

        const sessions = graph.nodes.filter((node) => !node.missing).map((node) => node.id)
        if (sessions.length < 2) return

        setStaging(true)
        try {
          const result = (await session.server.client.rpc(Handoff).stageWindow({
            server: session.server.id,
            sessions,
            focus: graph.currentID,
          })) as StageWindowResult
          if (!result.ok) {
            ctx.toast.show({ title: result.error ?? ctx.t("window.failed"), variant: "error" })
            return
          }

          await ctx.dialogs.alert({
            title: ctx.t("window.ready"),
            description: ctx.t("window.readyHint", { key: newWindowKey() }),
          })
        } catch (cause) {
          ctx.toast.show({
            title: ctx.t("window.failed"),
            description: cause instanceof Error ? cause.message : String(cause),
            variant: "error",
          })
        } finally {
          setStaging(false)
        }
      }

      const toggle = (id: string) => {
        const next = new Set(expanded())
        if (next.has(id)) next.delete(id)
        else next.add(id)
        setExpanded(next)
      }

      const applyView = (graph: HandoffGraph, sessionID: string) => {
        setView(graph)
        if (expansionFor !== sessionID) {
          expansionFor = sessionID
          setExpanded(defaultExpanded(graph))
          setSubagentOpen(new Set<string>())
          setSubagentAll(new Set<string>())
          setSubagents({})
          setSubagentErrors({})
          setSubagentLoading(new Set<string>())
          requests.clear()
        }
        if (autoScrollFor !== sessionID) {
          autoScrollFor = sessionID
          requestAnimationFrame(() => scrollCurrent(false))
        }
      }

      const load = async () => {
        const sessionID = props.session.id
        if (!sessionID || !alive) return
        const request = ++generation
        setLoading(true)
        try {
          const response = (await props.session.server.client.rpc(Handoff).graph({ sessionID })) as HandoffGraph
          if (!alive || request !== generation) return
          applyView(response, sessionID)
          setError(undefined)
        } catch (cause) {
          if (!alive || request !== generation) return
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          if (alive && request === generation) setLoading(false)
        }
      }

      const loadSubagents = async (id: string, limit: number) => {
        const request = (requests.get(id) ?? 0) + 1
        requests.set(id, request)
        setSubagentLoading((prev) => new Set(prev).add(id))
        try {
          const response = (await props.session.server.client
            .rpc(Handoff)
            .subagents({ sessionID: id, limit })) as SubagentList
          if (!alive || requests.get(id) !== request) return
          setSubagents((prev) => ({ ...prev, [id]: response }))
          setSubagentErrors((prev) => {
            const next = { ...prev }
            delete next[id]
            return next
          })
        } catch (cause) {
          if (!alive || requests.get(id) !== request) return
          setSubagentErrors((prev) => ({
            ...prev,
            [id]: cause instanceof Error ? cause.message : String(cause),
          }))
        } finally {
          if (alive && requests.get(id) === request) {
            setSubagentLoading((prev) => {
              const next = new Set(prev)
              next.delete(id)
              return next
            })
          }
        }
      }

      const toggleSubagents = (node: HandoffNode) => {
        if (node.subagentCount === 0) return
        const next = new Set(subagentOpen())
        if (next.has(node.id)) {
          next.delete(node.id)
          setSubagentOpen(next)
          return
        }
        next.add(node.id)
        setSubagentOpen(next)
        if (!subagents()[node.id]) void loadSubagents(node.id, 50)
      }

      const showAllSubagents = (node: HandoffNode) => {
        const next = new Set(subagentAll())
        next.add(node.id)
        setSubagentAll(next)
        const list = subagents()[node.id]
        if (list && list.rows.length < list.total && list.rows.length < 500) void loadSubagents(node.id, 500)
      }

      const showFirstSubagents = (id: string) => {
        const next = new Set(subagentAll())
        next.delete(id)
        setSubagentAll(next)
      }

      const onKey = (event: KeyboardEvent, row: TreeRow) => {
        const list = rows()
        const index = list.findIndex((item) => item.node.id === row.node.id)
        const node = row.node
        const kids = children().get(node.id) ?? []

        if (event.key === "ArrowDown") {
          event.preventDefault()
          const next = list[Math.min(list.length - 1, index + 1)]
          if (next) focusRow(next.node.id)
        } else if (event.key === "ArrowUp") {
          event.preventDefault()
          const previous = list[Math.max(0, index - 1)]
          if (previous) focusRow(previous.node.id)
        } else if (event.key === "ArrowRight") {
          event.preventDefault()
          if (kids.length === 0) return
          if (!expanded().has(node.id)) toggle(node.id)
          else focusRow(kids[0].id)
        } else if (event.key === "ArrowLeft") {
          event.preventDefault()
          if (kids.length > 0 && expanded().has(node.id)) toggle(node.id)
          else if (node.parentID) focusRow(node.parentID)
        } else if (event.key === "Enter") {
          event.preventDefault()
          if (event.shiftKey) toggleSubagents(node)
          else openNode(node)
        } else if (event.key === " ") {
          event.preventDefault()
          if (kids.length > 0) toggle(node.id)
        } else if (event.key === "Home") {
          event.preventDefault()
          if (list[0]) focusRow(list[0].node.id)
        } else if (event.key === "End") {
          event.preventDefault()
          const last = list[list.length - 1]
          if (last) focusRow(last.node.id)
        }
      }

      const ForkDialog = (props: {
        parent: HandoffNode
        session: MountedSession
        dialog: { close(): void }
      }) => {
        const [text, setText] = createSignal("")
        const [busy, setBusy] = createSignal(false)
        const [error, setError] = createSignal<string>()

        const submit = async () => {
          const prompt = text().trim()
          if (!prompt || busy()) return
          setBusy(true)
          setError(undefined)
          try {
            const result = (await props.session.server.client
              .rpc(Handoff)
              .fork({ sessionID: props.parent.id, prompt })) as ForkResult
            if (!result.ok || !result.sessionID) {
              setError(result.error ?? ctx.t("fork.error"))
              return
            }
            props.dialog.close()
            ctx.tabs.open({ server: props.session.server.id, id: result.sessionID }, { focus: true })
            if (result.error) {
              ctx.toast.show({
                title: ctx.t("fork.promptFailed"),
                description: result.error,
                variant: "error",
              })
            }
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause))
          } finally {
            setBusy(false)
          }
        }

        return (
          <ctx.ui.Dialog
            title={ctx.t("fork.title")}
            description={`${ctx.t("fork.from")} · ${props.parent.title}`}
            footer={
              <>
                <ctx.ui.Button onClick={() => props.dialog.close()}>{ctx.t("cancel")}</ctx.ui.Button>
                <ctx.ui.Button
                  variant="contrast"
                  busy={busy()}
                  disabled={!text().trim()}
                  onClick={() => void submit()}
                >
                  {ctx.t("fork.confirm")}
                </ctx.ui.Button>
              </>
            }
          >
            <textarea
              ref={(element) => {
                requestAnimationFrame(() => element.focus())
              }}
              aria-label={ctx.t("fork.title")}
              value={text()}
              onInput={(event) => setText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault()
                  void submit()
                }
              }}
              placeholder={ctx.t("fork.placeholder")}
              style="width:100%;min-height:160px;box-sizing:border-box;resize:vertical;border:1px solid rgba(128,128,128,.3);border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:1.55;padding:8px;outline:none"
            />
            <div style="display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-size:10px;opacity:.5">
              <span>{ctx.t("fork.footer")}</span>
              <span style="white-space:nowrap">{ctx.t("fork.shortcut")}</span>
            </div>
            <Show when={error()}>
              <div style="margin-top:8px;padding:6px 8px;border-radius:4px;background:rgba(239,68,68,.12);color:#ef4444;font-size:11px">
                {`${ctx.t("fork.error")}：${error()}`}
              </div>
            </Show>
          </ctx.ui.Dialog>
        )
      }

      const openFork = (node: HandoffNode) => {
        if (node.missing) return
        ctx.dialogs.open(
          (dialog) => <ForkDialog parent={node} session={props.session} dialog={dialog} />,
          { replace: true },
        )
      }

      createEffect(() => {
        const sessionID = props.session.id
        handoffRevision()
        if (!sessionID || ctx.layout.state(key, props.session) !== "visible") return
        if (viewFor !== sessionID) {
          viewFor = sessionID
          expansionFor = ""
          autoScrollFor = ""
          setView(undefined)
          setExpanded(new Set<string>())
          setError(undefined)
          setFocused(undefined)
          setHovered(undefined)
          setSubagentOpen(new Set<string>())
          setSubagentAll(new Set<string>())
          setSubagents({})
          setSubagentErrors({})
          setSubagentLoading(new Set<string>())
          requests.clear()
          rowEls.clear()
        }
        void load()
      })

      createEffect(() => {
        if (ctx.layout.state(key, props.session) !== "visible") return
        const timer = setInterval(() => setNow(Date.now()), 30_000)
        onCleanup(() => clearInterval(timer))
      })

      onCleanup(() => {
        alive = false
      })

      const tooltip = (node: HandoffNode) => {
        const parts = [node.title]
        if (node.agent) parts.push(`agent: ${node.agent}`)
        if (node.directory) parts.push(node.directory)
        if (node.idle) parts.push(`${ctx.t("lastReply")} ${new Date(node.idle).toLocaleString()}`)
        else if (node.updated) parts.push(new Date(node.updated).toLocaleString())
        parts.push(statusLabel(liveStatus(node)))
        if (node.kind) parts.push(node.kind)
        parts.push(node.id)
        return parts.filter(Boolean).join("\n")
      }

      const renderSubagent = (row: SubagentRow) => {
        const status = liveSubagentStatus(row)
        return (
          <div
            onClick={(event) => {
              event.stopPropagation()
              openSession(row.id)
            }}
            style="display:flex;align-items:center;gap:6px;padding:2px 0;cursor:pointer;font-size:10px"
          >
            <span
              class={status === "running" ? "handoff-status-pulse" : undefined}
              style={`flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:${COLORS[status] ?? COLORS.idle}`}
            />
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">{row.title}</span>
            <span style="opacity:.5;white-space:nowrap">
              {[row.agent, ago(row.created || row.updated)].filter(Boolean).join(" · ")}
            </span>
          </div>
        )
      }

      const renderSubagents = (node: HandoffNode) => {
        const list = () => subagents()[node.id]
        const all = () => subagentAll().has(node.id)
        const shown = () => {
          const value = list()
          if (!value) return []
          return all() ? value.rows : value.rows.slice(0, 5)
        }
        return (
          <div
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            style={`margin:4px 0 2px 2px;padding-left:10px;border-left:1px dashed ${DOTTED};${
              all() ? "max-height:240px;overflow:auto;" : ""
            }`}
          >
            <Show when={subagentErrors()[node.id]}>
              {(message) => (
                <div style="font-size:10px;color:#ef4444;padding:2px 0">
                  {`${ctx.t("subagentFailed")}：${message()}`}
                  <button
                    onClick={() => void loadSubagents(node.id, 50)}
                    style="margin-left:6px;border:0;background:transparent;color:inherit;text-decoration:underline;cursor:pointer;font-size:10px"
                  >
                    {ctx.t("retry")}
                  </button>
                </div>
              )}
            </Show>
            <Show
              when={list()}
              fallback={
                <div style="font-size:10px;opacity:.5;padding:2px 0">
                  {subagentErrors()[node.id] ? "" : ctx.t("loading")}
                </div>
              }
            >
              {(value) => (
                <>
                  <For each={shown()}>{(row) => renderSubagent(row)}</For>
                  <Show when={shown().length === 0}>
                    <div style="font-size:10px;opacity:.5;padding:2px 0">{ctx.t("subagentsEmpty")}</div>
                  </Show>
                  <Show when={!all() && value().total > 5}>
                    <button
                      onClick={() => showAllSubagents(node)}
                      style="border:0;background:transparent;color:inherit;text-decoration:underline;cursor:pointer;font-size:10px;padding:2px 0;opacity:.65"
                    >
                      {`${ctx.t("viewAll")} ${value().total} ${ctx.t("subagents")}`}
                    </button>
                  </Show>
                  <Show when={all()}>
                    <div style="display:flex;align-items:center;gap:8px;padding:2px 0;font-size:10px;opacity:.55">
                      <Show when={subagentLoading().has(node.id)}>
                        <span>{ctx.t("loading")}</span>
                      </Show>
                      <Show
                        when={
                          !subagentLoading().has(node.id) &&
                          !subagentErrors()[node.id] &&
                          value().rows.length < value().total
                        }
                      >
                        <span>{ctx.t("limited")}</span>
                      </Show>
                      <Show when={value().total > 5}>
                        <button
                          onClick={() => showFirstSubagents(node.id)}
                          style="border:0;background:transparent;color:inherit;text-decoration:underline;cursor:pointer;font-size:10px;padding:0"
                        >
                          {ctx.t("showLess")}
                        </button>
                      </Show>
                    </div>
                  </Show>
                </>
              )}
            </Show>
          </div>
        )
      }

      const renderNode = (row: TreeRow) => {
        const node = row.node
        const kids = () => children().get(node.id) ?? []
        const hasKids = () => kids().length > 0
        const isExpanded = () => expanded().has(node.id)
        const isCurrent = () => node.id === view()?.currentID
        const isMissing = () => node.missing === true
        const open = () => openTabs().has(node.id) && !isCurrent() && !isMissing()
        const closeTab = (event: MouseEvent) => {
          event.preventDefault()
          event.stopPropagation()
          const key = openTabs().get(node.id)
          if (key) ctx.tabs.close(key)
        }
        const status = () => liveStatus(node)
        const directory = () => tail(node.directory)
        const foreign = () => Boolean(node.directory && currentDirectory() && node.directory !== currentDirectory())
        const inline = () => [node.agent, ago(node.idle || node.updated)].filter(Boolean).join(" · ")
        const hasMeta = () => Boolean(inline() || directory() || node.subagentCount > 0)
        const subagentsOpen = () => subagentOpen().has(node.id)

        return (
          <div
            ref={(element) => {
              rowEls.set(node.id, element)
            }}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={hasKids() ? isExpanded() : undefined}
            aria-selected={isCurrent()}
            tabIndex={0}
            title={tooltip(node)}
            onClick={() => openNode(node)}
            onContextMenu={(event) => void openActions(event, node)}
            draggable={!isMissing()}
            onDragStart={(event) => onDragStart(event, node)}
            onDragEnd={clearDrag}
            onPointerDown={(event) => {
              dragBlocked = event.target instanceof Element && Boolean(event.target.closest("button"))
            }}
            onKeyDown={(event) => onKey(event, row)}
            onMouseEnter={() => setHovered(node.id)}
            onMouseLeave={() => setHovered((id) => (id === node.id ? undefined : id))}
            onFocus={() => setFocused(node.id)}
            onBlur={() => setFocused((id) => (id === node.id ? undefined : id))}
            style={`position:relative;display:flex;align-items:flex-start;gap:6px;padding:6px 10px 6px ${
              row.depth * 14 + 22
            }px;border-radius:4px;background:${isCurrent() ? "rgba(59,130,246,.08)" : "transparent"};cursor:${
              isMissing() ? "default" : "pointer"
            };opacity:${isMissing() ? 0.5 : dragging() === node.id ? 0.65 : 1};outline:${
              focused() === node.id ? `2px solid ${ACCENT}` : "none"
            };outline-offset:-2px`}
          >
            <Show when={isCurrent()}>
              <span style={`position:absolute;left:0;top:0;bottom:0;width:2px;background:${ACCENT}`} />
            </Show>

            <div style="position:absolute;left:0;top:0;bottom:0;pointer-events:none">
              {row.lines.slice(0, row.depth - 1).map((continues, level) =>
                continues ? (
                  <span
                    style={`position:absolute;left:${level * 14 + 7}px;top:0;bottom:0;width:1px;background:${LINE}`}
                  />
                ) : null,
              )}
              <Show when={row.depth > 0}>
                <span
                  style={`position:absolute;left:${(row.depth - 1) * 14 + 7}px;top:0;height:16px;width:1px;background:${LINE}`}
                />
                <Show when={row.lines[row.depth - 1]}>
                  <span
                    style={`position:absolute;left:${(row.depth - 1) * 14 + 7}px;top:16px;bottom:0;width:1px;background:${LINE}`}
                  />
                </Show>
                <span
                  style={`position:absolute;left:${(row.depth - 1) * 14 + 7}px;top:16px;width:38px;height:1px;background:${LINE}`}
                />
              </Show>
              <Show when={hasKids() && isExpanded()}>
                <span
                  style={`position:absolute;left:${row.depth * 14 + 7}px;top:16px;bottom:0;width:1px;background:${LINE}`}
                />
              </Show>
            </div>

            <div style="flex:0 0 auto;width:18px;height:18px;margin-top:-1px;display:flex;align-items:center;justify-content:center">
              <Show when={hasKids()}>
                <button
                  tabIndex={-1}
                  aria-label={isExpanded() ? ctx.t("collapse") : ctx.t("expand")}
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    toggle(node.id)
                  }}
                  style="border:0;background:transparent;color:inherit;padding:0;width:18px;height:18px;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:.75"
                >
                  <Chevron open={isExpanded()} />
                </button>
              </Show>
            </div>

            <span
              title={statusHint(status())}
              class={status() === "running" ? "handoff-status-pulse" : undefined}
              style={`flex:0 0 auto;width:7px;height:7px;margin-top:5px;border-radius:50%;background:${
                COLORS[status()] ?? COLORS.idle
              }`}
            />

            <div style="min-width:0;flex:1">
              <div style="display:flex;align-items:flex-start;gap:6px;min-width:0">
                <span
                  style={`overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:16px;font-weight:${
                    isCurrent() ? 600 : 400
                  };${isMissing() ? "text-decoration:line-through;" : ""}`}
                >
                  {isMissing() ? ctx.t("missing") : node.title}
                </span>
                <Show when={isCurrent()}>
                  <span style="flex:0 0 auto;padding:0 4px;border-radius:3px;font-size:9px;line-height:14px;background:#3b82f6;color:#fff">
                    {ctx.t("current")}
                  </span>
                </Show>
                <Show when={node.tag}>
                  <span
                    title={node.tag === "done" ? ctx.t("tag.done") : node.tag}
                    style="flex:0 0 auto;padding:0 4px;border-radius:3px;font-size:9px;line-height:14px;background:rgba(34,197,94,.16);color:#22c55e;border:1px solid rgba(34,197,94,.35)"
                  >
                    {node.tag === "done" ? ctx.t("tag.done") : node.tag}
                  </span>
                </Show>
                <Show when={open()}>
                  <span style="margin-left:auto;flex:0 0 auto;display:inline-flex;align-items:center;padding-top:2px">
                    <ctx.ui.Tooltip value={ctx.t("tab.openClose")} placement="bottom">
                      <button
                        type="button"
                        class="handoff-tab-close"
                        aria-label={ctx.t("tab.close")}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={closeTab}
                      >
                        <TabIcon />
                      </button>
                    </ctx.ui.Tooltip>
                  </span>
                </Show>
              </div>

              <Show when={hasMeta()}>
                <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;font-size:10px;line-height:14px;opacity:.5;margin-top:1px">
                  <Show when={inline()}>
                    <span>{inline()}</span>
                  </Show>
                  <Show when={directory()}>
                    <Show when={inline()}>
                      <span>·</span>
                    </Show>
                    <span title={node.directory} style={foreign() ? "opacity:1" : "opacity:.5"}>
                      {foreign() ? "↗ " : ""}
                      {directory()}
                    </span>
                  </Show>
                  <Show when={node.subagentCount > 0}>
                    <Show when={inline() || directory()}>
                      <span>·</span>
                    </Show>
                    <button
                      tabIndex={-1}
                      onKeyDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        toggleSubagents(node)
                      }}
                      style="border:0;background:transparent;color:inherit;padding:0;font:inherit;font-size:10px;cursor:pointer;text-decoration:underline dotted;opacity:.9"
                    >
                      {`${subagentsOpen() ? "▾" : "▸"} ${node.subagentCount} ${ctx.t("subagents")}`}
                    </button>
                  </Show>
                </div>
              </Show>

              <Show when={subagentsOpen() && node.subagentCount > 0}>{renderSubagents(node)}</Show>
            </div>

            <div style="flex:0 0 auto;width:22px;align-self:flex-start;margin-top:-2px;display:flex;justify-content:flex-end">
              <Show when={!isMissing() && (hovered() === node.id || focused() === node.id)}>
                <ctx.ui.Tooltip value={ctx.t("fork.hint")}>
                  <ctx.ui.IconButton
                    icon="fork"
                    label={ctx.t("fork")}
                    size="small"
                    variant="ghost"
                    onClick={(event) => {
                      event.stopPropagation()
                      openFork(node)
                    }}
                  />
                </ctx.ui.Tooltip>
              </Show>
            </div>
          </div>
        )
      }

      return (
        <div style="display:flex;flex-direction:column;height:100%;min-height:0;font-size:12px">
          <style>{`
            @keyframes handoff-status-pulse {
              0% { box-shadow: 0 0 0 0 rgba(59,130,246,.55); }
              70% { box-shadow: 0 0 0 6px rgba(59,130,246,0); }
              100% { box-shadow: 0 0 0 0 rgba(59,130,246,0); }
            }
            .handoff-status-pulse { animation: handoff-status-pulse 1.8s ease-out infinite; }
            @media (prefers-reduced-motion: reduce) { .handoff-status-pulse { animation: none; } }
            [data-motion="reduce"] .handoff-status-pulse { animation: none; }
            .handoff-tab-close {
              display: inline-flex; align-items: center; justify-content: center;
              width: 14px; height: 14px; padding: 0; border: 0; border-radius: 3px;
              background: transparent; color: inherit; opacity: .45; cursor: pointer;
            }
            .handoff-tab-close:hover, .handoff-tab-close:focus-visible { opacity: .9; }
            ${tabGroupCss()}
          `}</style>
          <div style="padding:10px 12px 4px;display:flex;justify-content:space-between;align-items:center;gap:8px">
            <div style="display:flex;align-items:baseline;gap:8px;min-width:0">
              <strong style="font-size:13px;font-weight:600">{ctx.t("panel.title")}</strong>
              <Show when={view()}>
                <span style="font-size:10px;opacity:.45;white-space:nowrap">
                  {`${view()?.nodes.length ?? 0} ${ctx.t("sessions")}`}
                </span>
              </Show>
            </div>
            <div style="display:flex;align-items:center;gap:6px">
              <Show when={loading()}>
                <span style="font-size:10px;opacity:.45">{ctx.t("loading")}</span>
              </Show>
              <Show when={(view()?.nodes.length ?? 0) > 1 && ctx.app.platform === "desktop"}>
                <button
                  onClick={() => void gather()}
                  disabled={staging()}
                  style={`${BUTTON};white-space:nowrap;opacity:${staging() ? 0.5 : 1}`}
                >
                  {staging() ? ctx.t("window.preparing") : ctx.t("window.gather")}
                </button>
              </Show>
              <button onClick={() => void load()} style={BUTTON}>
                {ctx.t("refresh")}
              </button>
            </div>
          </div>

          <Show when={currentNode()}>
            {(node) => (
              <div style="padding:0 12px 4px;font-size:10px;opacity:.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                {`${ctx.t("currentSession")} · ${node().title}`}
              </div>
            )}
          </Show>

          <Show when={view()}>
            <div style="padding:0 12px 6px;display:flex;gap:10px;flex-wrap:wrap;font-size:10px;opacity:.55">
              <For each={STATUSES}>
                {(status) => (
                  <span title={statusHint(status)} style="display:inline-flex;align-items:center;gap:4px">
                    <span
                      class={status === "running" ? "handoff-status-pulse" : undefined}
                      style={`width:6px;height:6px;border-radius:50%;background:${COLORS[status]}`}
                    />
                    {statusLabel(status)}
                  </span>
                )}
              </For>
            </div>
            <div style="padding:0 12px 6px;font-size:10px;opacity:.4">
              {`${ctx.t("drag.hint")} · ${ctx.t("menu.hint")}`}
            </div>
          </Show>

          <Show when={error()}>
            <div style="margin:0 12px 6px;padding:6px 8px;border-radius:4px;background:rgba(239,68,68,.12);color:#ef4444;font-size:11px">
              {`${ctx.t("loadFailed")}：${error()}`}
              <button
                onClick={() => void load()}
                style="margin-left:8px;border:0;background:transparent;color:inherit;text-decoration:underline;cursor:pointer;font-size:11px"
              >
                {ctx.t("retry")}
              </button>
            </div>
          </Show>

          <Show
            when={view()}
            fallback={
              <div style="padding:24px;text-align:center;opacity:.5;font-size:11px">
                {error() ? "" : ctx.t("loading")}
              </div>
            }
          >
            <div
              ref={(element) => {
                scroller = element
              }}
              role="tree"
              aria-label={ctx.t("panel.title")}
              style="flex:1;min-height:0;overflow:auto;padding-bottom:8px"
            >
              <For each={rows()}>{(row) => renderNode(row)}</For>

              <Show when={(view()?.edges.length ?? 0) === 0}>
                <div style="padding:12px 12px 4px;font-size:10px;opacity:.45">{ctx.t("noHandoffs")}</div>
              </Show>
              <Show when={view()?.truncated}>
                <div style="padding:4px 12px;font-size:10px;opacity:.45">{ctx.t("truncated")}</div>
              </Show>
            </div>
          </Show>
        </div>
      )
    }

    const linkSession = async (session: MountedSession) => {
      try {
        const result = (await session.server.client
          .rpc(Handoff)
          .candidates({ sessionID: session.id })) as CandidatesResult
        const options = [
          ...(result.parent
            ? [{ title: ctx.t("link.clear"), value: "", description: ctx.t("link.clear") }]
            : []),
          ...result.rows.map((row) => ({
            title: row.title,
            value: row.id,
            description: [tail(row.directory), row.agent].filter(Boolean).join(" · "),
          })),
        ]
        if (options.length === 0) {
          ctx.toast.show({ title: ctx.t("link.empty") })
          return
        }

        const choice = await ctx.dialogs.select<string>({
          title: ctx.t("link.title"),
          placeholder: ctx.t("link.search"),
          options,
        })
        if (choice === undefined) return

        if (choice === "") {
          const response = (await session.server.client
            .rpc(Handoff)
            .unlink({ sessionID: session.id })) as UnlinkResult
          if (!response.ok) {
            ctx.toast.show({ title: response.error ?? ctx.t("link.failed"), variant: "error" })
            return
          }
          setHandoffRevision((value) => value + 1)
          ctx.toast.show({ title: ctx.t("link.unlinked"), variant: "success" })
          return
        }

        const response = (await session.server.client
          .rpc(Handoff)
          .link({ sessionID: session.id, parentID: choice })) as LinkResult
        if (!response.ok) {
          ctx.toast.show({ title: response.error ?? ctx.t("link.failed"), variant: "error" })
          return
        }
        const parentTitle = result.rows.find((row) => row.id === choice)?.title ?? choice
        setHandoffRevision((value) => value + 1)
        ctx.toast.show({ title: ctx.t("link.linked", { title: parentTitle }), variant: "success" })
      } catch (cause) {
        ctx.toast.show({
          title: ctx.t("link.failed"),
          description: cause instanceof Error ? cause.message : String(cause),
          variant: "error",
        })
      }
    }

    const LinkButton = (props: { session: MountedSession }) => {
      const [busy, setBusy] = createSignal(false)
      const run = async () => {
        if (busy()) return
        setBusy(true)
        try {
          await linkSession(props.session)
        } finally {
          setBusy(false)
        }
      }
      return (
        <ctx.ui.Tooltip value={ctx.t("link.hint")} placement="bottom">
          <ctx.ui.IconButton
            icon="link"
            label={ctx.t("link")}
            size="small"
            variant="ghost"
            busy={busy()}
            onClick={() => void run()}
          />
        </ctx.ui.Tooltip>
      )
    }

    ctx.add(Panel, {
      id: PANEL,
      region: "side",
      width: 400,
      mobile: {
        get title() {
          return ctx.t("panel.title")
        },
        order: 46,
        kind: "menu",
        icon: "status",
      },
      list: (input) => (input.open.includes(PANEL) ? [tab] : []),
      closed: () => ({ title: ctx.t("panel.title"), icon: "status" as const }),
      render: (props) => <TreeBody session={props.session} screen={props.screen} />,
    })

    ctx.add(Slot, {
      at: "session.header",
      order: 10,
      render: (input) => <LinkButton session={input.session} />,
    })

    ctx.add(LinkHandler, {
      priority: 10,
      match: (link) => link.origin === ctx.id && link.href.startsWith(LINK_PREFIX),
      open: (link) => {
        const rest = link.href.slice(LINK_PREFIX.length)
        const slash = rest.indexOf("/")
        if (slash <= 0) return
        const server = decodeURIComponent(rest.slice(0, slash))
        const id = decodeURIComponent(rest.slice(slash + 1))
        if (!server || !id) return
        ctx.tabs.open({ server, id }, { focus: true })
      },
    })

    ctx.add(
      Command,
      (): Command => ({
        id: "open",
        title: ctx.t("title"),
        description: ctx.t("description"),
        group: ctx.t("group"),
        section: "session",
        slash: { name: "handoff-graph" },
        run: open,
      }),
    )

    ctx.add(
      Command,
      (): Command => ({
        id: "link",
        title: ctx.t("link"),
        description: ctx.t("link.hint"),
        group: ctx.t("group"),
        section: "session",
        slash: { name: "handoff-link" },
        run: () => {
          const session = ctx.sessions.current()
          if (session) void linkSession(session)
        },
      }),
    )

    ctx.add(MenuItem, (): MenuItem => {
      const session = ctx.sessions.current()
      return {
        menu: "session.panel",
        id: "open",
        title: ctx.t("panel.title"),
        icon: "status",
        opened: !!session && ctx.layout.state(key, session) !== "closed",
        run: () => {
          if (session) ctx.layout.open(key, session)
        },
      }
    })
  },
})
