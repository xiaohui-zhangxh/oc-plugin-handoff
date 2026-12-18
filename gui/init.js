// Desktop Psychoscript GUI for handoff: the handoff-tree side panel, header link button,
// session link handler, commands, and the new-window gather flow. The server part owns the
// handoff graph, fork/link/tag RPCs and the handoff tree data.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const tree = require("./view");

const PANEL = "tree";
const LINK_PREFIX = "handoff://session/";
const STATUSES = ["running", "idle", "failed", "deleted"];

const S = Object.freeze({
  title: { size: 13, weight: "semibold", lineHeight: 18, color: "text-base" },
  node: { size: 12, lineHeight: 16, color: "text-base" },
  meta: { size: 10, lineHeight: 14, color: "text-weaker" },
  hint: { size: 10, lineHeight: 14, color: "text-weaker" },
  tiny: { size: 9, lineHeight: 14 },
  prefix: { size: 10, lineHeight: 16, color: "border-base", mono: true, noWrap: true, shrink: false },
});

const pad2 = (value) => (value < 10 ? `0${value}` : `${value}`);

const tail = (path) => {
  if (!path) return "";
  const parts = String(path).split("/").filter(Boolean);
  return parts.slice(-2).join("/");
};

const errorText = (error) => (error && error.message ? String(error.message) : String(error));

const formatTime = (ms) => {
  if (!ms) return "";
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n");
  const Sessions = ctx.GetService("Sessions");
  const Server = ctx.GetService("Server");
  const Servers = ctx.GetService("Servers");
  const Tabs = ctx.GetService("Tabs");
  const Layout = ctx.GetService("Layout");
  const Dialog = ctx.GetService("Dialog");
  const Toast = ctx.GetService("Toast");
  const System = ctx.GetService("System");
  const Composer = ctx.GetService("Composer");
  const App = ctx.GetService("App");

  const changed = ctx.CreateSignal();
  const fire = () => changed.Fire();

  let revision = 0;
  let alive = true;
  let timer = null;
  let refreshTimer = null;
  let claimed = false;
  const states = new Map();
  const linking = new Set();
  let forkBusy = false;
  let forkError = "";
  const forkEditor = ctx.CreateEditor("");
  const forkChanged = ctx.CreateSignal();

  forkEditor.Changed.Connect(() => {
    if (forkError) forkError = "";
    forkChanged.Fire();
  });

  ctx.Disposing.Connect(() => {
    alive = false;
    for (const handle of [timer, refreshTimer]) {
      if (handle == null) continue;
      try {
        task.cancel(handle);
      } catch {
        // already settled
      }
    }
    timer = null;
    refreshTimer = null;
  });

  function notify(title, description, variant) {
    if (variant === "error") Toast.Error(title, description);
    else if (variant === "success") Toast.Success(title, description);
    else Toast.Info(title, description);
  }

  async function rpc(server, method, input) {
    const res = await Server.RpcAsync("handoff", method, input || {}, server ? { server } : undefined);
    if (!res || !res.ok) {
      const reason = res && res.error ? res.error : "请求失败";
      throw new Error(typeof reason === "string" ? reason : String(reason));
    }
    const body = res.json;
    if (body && typeof body === "object" && "output" in body) return body.output;
    return body;
  }

  function statusLabel(status) {
    if (status === "running") return I18n.T("status.running");
    if (status === "failed") return I18n.T("status.failed");
    if (status === "deleted") return I18n.T("status.deleted");
    return I18n.T("status.idle");
  }

  function statusHint(status) {
    if (status === "running") return I18n.T("status.running.hint");
    if (status === "failed") return I18n.T("status.failed.hint");
    if (status === "deleted") return I18n.T("status.deleted.hint");
    return I18n.T("status.idle.hint");
  }

  function statusColor(status) {
    if (status === "running") return "accent";
    if (status === "failed") return "status-danger";
    if (status === "deleted") return "text-weaker";
    return "status-success";
  }

  function ago(at, nowMs) {
    if (!at) return "";
    const diff = Math.max(0, nowMs - at);
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (diff < minute) return I18n.T("now");
    if (diff < hour) return `${Math.floor(diff / minute)} ${I18n.T("minutes")}`;
    if (diff < day) return `${Math.floor(diff / hour)} ${I18n.T("hours")}`;
    return `${Math.floor(diff / day)} ${I18n.T("days")}`;
  }

  function newWindowKey() {
    return App.Platform === "macos" ? "⌘⇧N" : "Ctrl+Shift+N";
  }

  function stateFor(sessionId) {
    let state = states.get(sessionId);
    if (!state) {
      state = {
        graph: undefined,
        expanded: new Set(),
        error: "",
        loading: false,
        staging: false,
        initialized: false,
        started: false,
        visible: false,
        placement: "side",
        serverId: "local",
        revisionSeen: revision,
        selectedId: undefined,
        subagents: {},
        subagentOpen: new Set(),
        subagentAll: new Set(),
        subagentLoading: new Set(),
        subagentErrors: {},
        requests: new Map(),
        generation: 0,
      };
      states.set(sessionId, state);
    }
    return state;
  }

  async function loadState(state, sessionId, serverId) {
    if (!sessionId || !alive) return;
    const request = ++state.generation;
    state.loading = true;
    fire();
    try {
      const response = await rpc(serverId, "graph", { sessionID: sessionId });
      if (!alive || request !== state.generation) return;
      state.graph = response;
      state.error = "";
      if (!state.initialized) {
        state.initialized = true;
        state.expanded = tree.defaultExpanded(response);
        state.selectedId = response.currentID;
        state.subagents = {};
        state.subagentOpen = new Set();
        state.subagentAll = new Set();
        state.subagentLoading = new Set();
        state.subagentErrors = {};
        state.requests.clear();
      } else if (state.subagentOpen.size > 0) {
        const byId = new Map((response.nodes || []).map((node) => [node.id, node]));
        for (const id of [...state.subagentOpen]) {
          const node = byId.get(id);
          if (!node || !node.subagentCount) continue;
          const limit = state.subagentAll.has(id) ? 500 : 50;
          task.spawn(async () => {
            await loadSubagents(state, id, limit, serverId);
          });
        }
      }
    } catch (cause) {
      if (!alive || request !== state.generation) return;
      state.error = errorText(cause);
    } finally {
      if (alive && request === state.generation) {
        state.loading = false;
        fire();
      }
    }
  }

  function ensureLoaded(state, sessionId, serverId, visible, placement) {
    state.serverId = serverId;
    state.placement = placement;
    const wasVisible = state.visible;
    state.visible = visible;
    if (!visible) return;
    if (!state.started || !wasVisible || state.revisionSeen !== revision) {
      state.started = true;
      state.revisionSeen = revision;
      task.spawn(async () => {
        await loadState(state, sessionId, serverId);
      });
    }
  }

  function scheduleRefresh() {
    if (!alive || refreshTimer != null) return;
    refreshTimer = task.delay(0.5, () => {
      refreshTimer = null;
      if (!alive) return;
      for (const [sessionId, state] of states) {
        let active = state.visible;
        if (state.placement !== "mobile") {
          try {
            active = Layout.PanelState(PANEL, sessionId) === "visible";
          } catch {
            // keep the last rendered visibility
          }
        }
        if (!active) continue;
        task.spawn(async () => {
          await loadState(state, sessionId, state.serverId || determineServer(sessionId));
        });
      }
    });
  }

  async function loadSubagents(state, nodeId, limit, serverId) {
    const request = (state.requests.get(nodeId) || 0) + 1;
    state.requests.set(nodeId, request);
    state.subagentLoading = new Set(state.subagentLoading);
    state.subagentLoading.add(nodeId);
    fire();
    try {
      const response = await rpc(serverId, "subagents", { sessionID: nodeId, limit });
      if (!alive || state.requests.get(nodeId) !== request) return;
      state.subagents = { ...state.subagents, [nodeId]: response };
      if (state.subagentErrors[nodeId]) {
        const next = { ...state.subagentErrors };
        delete next[nodeId];
        state.subagentErrors = next;
      }
    } catch (cause) {
      if (!alive || state.requests.get(nodeId) !== request) return;
      state.subagentErrors = { ...state.subagentErrors, [nodeId]: errorText(cause) };
    } finally {
      if (alive && state.requests.get(nodeId) === request) {
        state.subagentLoading = new Set(state.subagentLoading);
        state.subagentLoading.delete(nodeId);
        fire();
      }
    }
  }

  function toggleExpanded(state, id) {
    const next = new Set(state.expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    state.expanded = next;
    fire();
  }

  function toggleSubagents(state, node, serverId) {
    if (!node.subagentCount) return;
    const next = new Set(state.subagentOpen);
    if (next.has(node.id)) {
      next.delete(node.id);
      state.subagentOpen = next;
      fire();
      return;
    }
    next.add(node.id);
    state.subagentOpen = next;
    fire();
    if (!state.subagents[node.id]) {
      task.spawn(async () => {
        await loadSubagents(state, node.id, 50, serverId);
      });
    }
  }

  function showAllSubagents(state, node, serverId) {
    const next = new Set(state.subagentAll);
    next.add(node.id);
    state.subagentAll = next;
    fire();
    const list = state.subagents[node.id];
    if (list && list.rows.length < list.total && list.rows.length < 500) {
      task.spawn(async () => {
        await loadSubagents(state, node.id, 500, serverId);
      });
    }
  }

  function showFirstSubagents(state, id) {
    const next = new Set(state.subagentAll);
    next.delete(id);
    state.subagentAll = next;
    fire();
  }

  function openSession(sessionId, serverId) {
    if (!sessionId) return;
    Tabs.Open({ server: serverId, sessionId, focus: true });
  }

  function determineServer(sessionId) {
    let session = Sessions.Get(sessionId);
    if (!session) {
      const found = Sessions.List({ server: "*" }).find((item) => item.id === sessionId);
      if (found) session = found;
    }
    return (session && session.serverId) || Servers.Current() || "local";
  }

  function liveStatus(node, sessions) {
    if (node.missing) return "deleted";
    for (const session of sessions) {
      if (!session.busy) continue;
      if (session.id === node.id) return "running";
      let current = session;
      let guard = 0;
      while (current && current.parentId && guard++ < 64) {
        if (current.parentId === node.id) return "running";
        const parentId = current.parentId;
        let parent = undefined;
        for (const item of sessions) {
          if (item.id === parentId) {
            parent = item;
            break;
          }
        }
        current = parent;
      }
    }
    return node.status;
  }

  function liveSubagentStatus(row, sessions) {
    if (row.status === "failed") return "failed";
    let info = undefined;
    for (const item of sessions) {
      if (item.id === row.id) {
        info = item;
        break;
      }
    }
    return info && info.busy ? "running" : row.status;
  }

  async function copyNode(value) {
    try {
      System.CopyText(value);
      notify(I18n.T("menu.copied"), undefined, "success");
    } catch (cause) {
      notify(I18n.T("menu.copyFailed"), errorText(cause), "error");
    }
  }

  function referenceNode(node, serverId) {
    if (node.missing) return;
    const subject = `the session "${node.title}" (${node.id})${node.directory ? ` in ${node.directory}` : ""}`;
    try {
      const id = Composer.AttachNote({
        text: subject,
        title: node.title,
        href: `${LINK_PREFIX}${encodeURIComponent(serverId)}/${encodeURIComponent(node.id)}`,
        origin: ctx.id,
      });
      if (!id) {
        notify(I18n.T("menu.referenceFailed"), undefined, "error");
        return;
      }
      Composer.Focus();
      notify(I18n.T("menu.referenced"), undefined, "success");
    } catch (cause) {
      notify(I18n.T("menu.referenceFailed"), errorText(cause), "error");
    }
  }

  async function openActions(node, sessionId, serverId) {
    try {
      const options = [
        { value: "copy-title", label: I18n.T("menu.copyTitle") },
        { value: "copy-id", label: I18n.T("menu.copyID"), description: node.id },
      ];
      if (!node.missing) {
        options.push({ value: "reference", label: I18n.T("menu.reference") });
        options.push({ value: "fork", label: I18n.T("menu.fork"), description: I18n.T("fork.hint") });
        options.push({ value: "tag", label: node.tag ? I18n.T("menu.unmarkDone") : I18n.T("menu.markDone") });
      }
      const choice = await Dialog.SelectAsync({
        title: `${I18n.T("menu.title")} · ${node.title}`,
        placeholder: I18n.T("menu.search"),
        options,
      });
      if (choice == null) return;
      if (choice === "copy-title") await copyNode(node.title);
      else if (choice === "copy-id") await copyNode(node.id);
      else if (choice === "reference") referenceNode(node, serverId);
      else if (choice === "fork") openFork(node, serverId);
      else if (choice === "tag") {
        const tag = node.tag ? "" : "done";
        const result = await rpc(serverId, "tag", { sessionID: node.id, tag });
        if (!result.ok) {
          notify(I18n.T("tag.failed"), result.error, "error");
          return;
        }
        revision += 1;
        fire();
        notify(tag ? I18n.T("tag.marked") : I18n.T("tag.cleared"), undefined, "success");
      }
    } catch (cause) {
      notify(I18n.T("menu.failed"), errorText(cause), "error");
    }
  }

  async function gather(state, sessionId, serverId) {
    const graph = state.graph;
    if (!graph || state.staging) return;
    const sessions = graph.nodes.filter((node) => !node.missing).map((node) => node.id);
    if (sessions.length < 2) return;
    state.staging = true;
    fire();
    try {
      const result = await rpc(serverId, "stageWindow", {
        server: serverId,
        sessions,
        focus: graph.currentID,
      });
      if (!result.ok) {
        notify(result.error || I18n.T("window.failed"), undefined, "error");
        return;
      }
      await Dialog.AlertAsync({
        title: I18n.T("window.ready"),
        body: I18n.T("window.readyHint", { key: newWindowKey() }),
      });
    } catch (cause) {
      notify(I18n.T("window.failed"), errorText(cause), "error");
    } finally {
      state.staging = false;
      fire();
    }
  }

  async function linkSession(sessionId, serverId) {
    try {
      const result = await rpc(serverId, "candidates", { sessionID: sessionId });
      const options = [];
      if (result.parent) {
        options.push({ value: "__unlink__", label: I18n.T("link.clear"), description: I18n.T("link.clear") });
      }
      for (const row of result.rows || []) {
        options.push({
          value: row.id,
          label: row.title,
          description: [tail(row.directory), row.agent].filter(Boolean).join(" · ") || undefined,
        });
      }
      if (options.length === 0) {
        notify(I18n.T("link.empty"));
        return;
      }
      const choice = await Dialog.SelectAsync({
        title: I18n.T("link.title"),
        placeholder: I18n.T("link.search"),
        options,
      });
      if (choice == null) return;
      if (choice === "__unlink__") {
        const response = await rpc(serverId, "unlink", { sessionID: sessionId });
        if (!response.ok) {
          notify(response.error || I18n.T("link.failed"), undefined, "error");
          return;
        }
        revision += 1;
        fire();
        notify(I18n.T("link.unlinked"), undefined, "success");
        return;
      }
      const response = await rpc(serverId, "link", { sessionID: sessionId, parentID: choice });
      if (!response.ok) {
        notify(response.error || I18n.T("link.failed"), undefined, "error");
        return;
      }
      let parentTitle = choice;
      for (const row of result.rows || []) {
        if (row.id === choice) {
          parentTitle = row.title;
          break;
        }
      }
      revision += 1;
      fire();
      notify(I18n.T("link.linked", { title: parentTitle }), undefined, "success");
    } catch (cause) {
      notify(I18n.T("link.failed"), errorText(cause), "error");
    }
  }

  function openFork(node, serverId) {
    if (node.missing) return;
    forkEditor.SetText("");
    forkBusy = false;
    forkError = "";
    forkChanged.Fire();
    Dialog.Open("fork", { sessionID: node.id, title: node.title, serverId });
    task.delay(0.05, () => {
      try {
        forkEditor.Focus();
      } catch {
        // focus when ready
      }
    });
  }

  async function submitFork(data) {
    if (forkBusy || !data || !data.sessionID) return;
    const prompt = forkEditor.Text().trim();
    if (!prompt) return;
    forkBusy = true;
    forkError = "";
    forkChanged.Fire();
    try {
      const result = await rpc(data.serverId, "fork", { sessionID: data.sessionID, prompt });
      if (!result || !result.ok || !result.sessionID) {
        forkError = (result && result.error) || I18n.T("fork.error");
        return;
      }
      Dialog.Close();
      revision += 1;
      fire();
      Tabs.Open({ server: data.serverId, sessionId: result.sessionID, focus: true });
      if (result.error) notify(I18n.T("fork.promptFailed"), result.error, "error");
    } catch (cause) {
      forkError = errorText(cause);
    } finally {
      forkBusy = false;
      forkChanged.Fire();
    }
  }

  function handleKey(state, keyName, serverId) {
    const graph = state.graph;
    if (!graph) return;
    const rows = tree.visibleRows(graph, state.expanded);
    if (rows.length === 0) return;
    let index = -1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].node.id === state.selectedId) {
        index = i;
        break;
      }
    }
    if (index < 0) {
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].node.id === graph.currentID) {
          index = i;
          break;
        }
      }
    }
    if (index < 0) index = 0;
    const row = rows[index];
    const node = row.node;
    const children = tree.childrenOf(graph).get(node.id) || [];

    if (keyName === "ArrowDown") {
      const next = rows[Math.min(rows.length - 1, index + 1)];
      if (next) {
        state.selectedId = next.node.id;
        fire();
      }
    } else if (keyName === "ArrowUp") {
      const previous = rows[Math.max(0, index - 1)];
      if (previous) {
        state.selectedId = previous.node.id;
        fire();
      }
    } else if (keyName === "ArrowRight") {
      if (children.length === 0) return;
      if (!state.expanded.has(node.id)) toggleExpanded(state, node.id);
      else {
        state.selectedId = children[0].id;
        fire();
      }
    } else if (keyName === "ArrowLeft") {
      if (children.length > 0 && state.expanded.has(node.id)) toggleExpanded(state, node.id);
      else if (node.parentID) {
        state.selectedId = node.parentID;
        fire();
      }
    } else if (keyName === "Enter") {
      if (!node.missing) openSession(node.id, serverId);
    } else if (keyName === "Home") {
      state.selectedId = rows[0].node.id;
      fire();
    } else if (keyName === "End") {
      state.selectedId = rows[rows.length - 1].node.id;
      fire();
    }
  }

  function treePrefix(row) {
    let prefix = "";
    for (let i = 0; i < row.depth - 1; i++) prefix += row.lines[i] ? "│ " : "  ";
    if (row.depth > 0) prefix += row.lines[row.depth - 1] ? "├─" : "└─";
    return prefix;
  }

  function nodeTooltip(node, status) {
    const parts = [node.title];
    if (node.agent) parts.push(`agent: ${node.agent}`);
    if (node.directory) parts.push(node.directory);
    if (node.idle) parts.push(`${I18n.T("lastReply")} ${formatTime(node.idle)}`);
    else if (node.updated) parts.push(formatTime(node.updated));
    parts.push(statusLabel(status));
    if (node.kind) parts.push(node.kind);
    parts.push(node.id);
    return parts.filter(Boolean).join("\n");
  }

  function renderSubagents(state, node, row, serverId, sessions, nowMs, reducedMotion) {
    const list = state.subagents[node.id];
    const all = state.subagentAll.has(node.id);
    const loading = state.subagentLoading.has(node.id);
    const error = state.subagentErrors[node.id];
    const children = [];

    if (error) {
      children.push(
        ui.row({ key: "sub-error", w: "full", gap: 6, align: "center", py: 2 }, [
          ui.text(`${I18n.T("subagentFailed")}：${error}`, {
            size: 10,
            lineHeight: 14,
            color: "status-danger",
            grow: 1,
            minW: 0,
            wrap: true,
          }),
          ui.box(
            {
              key: "sub-retry",
              radius: 4,
              px: 4,
              py: 1,
              cursor: "pointer",
              hover: "surface-hover",
              onPress: () => {
                task.spawn(async () => {
                  await loadSubagents(state, node.id, 50, serverId);
                });
              },
            },
            [ui.text(I18n.T("retry"), { size: 10, lineHeight: 14, color: "text-interactive", noWrap: true })]
          ),
        ])
      );
    }

    if (!list) {
      if (!error) {
        children.push(ui.text(I18n.T("loading"), { key: "sub-loading", ...S.meta, wrap: true }));
      }
    } else {
      const shown = all ? list.rows : list.rows.slice(0, 5);
      if (shown.length === 0) {
        children.push(ui.text(I18n.T("subagentsEmpty"), { key: "sub-empty", ...S.meta }));
      } else {
        for (const sub of shown) {
          const status = liveSubagentStatus(sub, sessions);
          children.push(
            ui.row(
              {
                key: `sub-${sub.id}`,
                w: "full",
                gap: 6,
                align: "center",
                py: 2,
                px: 4,
                radius: 4,
                cursor: "pointer",
                hover: "surface-hover",
                hoverTransition: "instant",
                onPress: () => openSession(sub.id, serverId),
              },
              [
                ui.box({
                  key: "dot",
                  w: 6,
                  h: 6,
                  radius: 3,
                  shrink: false,
                  fill: statusColor(status),
                  ...(status === "running" && !reducedMotion ? { loop: "blink:1.8:0.55" } : {}),
                }),
                ui.text(sub.title, {
                  key: "title",
                  size: 10,
                  lineHeight: 14,
                  color: "text-base",
                  grow: 1,
                  minW: 0,
                  noWrap: true,
                  truncate: true,
                }),
                ui.text([sub.agent, ago(sub.created || sub.updated, nowMs)].filter(Boolean).join(" · "), {
                  key: "meta",
                  ...S.meta,
                  noWrap: true,
                  shrink: false,
                }),
              ]
            )
          );
        }
      }

      if (!all && list.total > 5) {
        children.push(
          ui.box(
            {
              key: "sub-all",
              radius: 4,
              px: 4,
              py: 2,
              cursor: "pointer",
              hover: "surface-hover",
              onPress: () => showAllSubagents(state, node, serverId),
            },
            [
              ui.text(`${I18n.T("viewAll")} ${list.total} ${I18n.T("subagents")}`, {
                size: 10,
                lineHeight: 14,
                color: "text-interactive",
                noWrap: true,
              }),
            ]
          )
        );
      }

      if (all) {
        const footer = [];
        if (loading) footer.push(ui.text(I18n.T("loading"), { key: "l", ...S.meta }));
        if (!loading && !error && list.rows.length < list.total) {
          footer.push(ui.text(I18n.T("limited"), { key: "lim", ...S.meta }));
        }
        if (list.total > 5) {
          footer.push(
            ui.box(
              {
                key: "less",
                radius: 4,
                px: 4,
                py: 1,
                cursor: "pointer",
                hover: "surface-hover",
                onPress: () => showFirstSubagents(state, node.id),
              },
              [ui.text(I18n.T("showLess"), { size: 10, lineHeight: 14, color: "text-interactive", noWrap: true })]
            )
          );
        }
        if (footer.length > 0) children.push(ui.row({ key: "sub-footer", w: "full", gap: 8, align: "center", py: 1 }, footer));
      }
    }

    return ui.col(
      {
        key: `subagents-${node.id}`,
        w: "full",
        pl: 8 + row.depth * 14 + 28,
        pr: 10,
        pb: 4,
        gap: 1,
      },
      children
    );
  }

  function renderNode(state, row, sessionId, serverId, tabs, sessions, nowMs, reducedMotion) {
    const node = row.node;
    const graph = state.graph;
    const children = tree.childrenOf(graph).get(node.id) || [];
    const hasKids = children.length > 0;
    const isExpanded = state.expanded.has(node.id);
    const isCurrent = node.id === graph.currentID;
    const isMissing = node.missing === true;
    const status = liveStatus(node, sessions);
    let openTab = undefined;
    if (!isCurrent && !isMissing) {
      for (const tab of tabs) {
        if (tab.sessionId === node.id && tab.server === serverId) {
          openTab = tab;
          break;
        }
      }
    }
    const directory = tail(node.directory);
    const currentDirectory = (function () {
      for (const item of graph.nodes) if (item.id === graph.currentID) return item.directory;
      return undefined;
    })();
    const foreign = Boolean(node.directory && currentDirectory && node.directory !== currentDirectory);
    const inline = [node.agent, ago(node.idle || node.updated, nowMs)].filter(Boolean).join(" · ");
    const hasMeta = Boolean(inline || directory || node.subagentCount > 0);
    const subagentsOpen = state.subagentOpen.has(node.id);

    const titleRowChildren = [
      ui.text(isMissing ? I18n.T("missing") : node.title, {
        key: "title",
        size: 12,
        weight: isCurrent ? "semibold" : "regular",
        lineHeight: 16,
        color: isMissing ? "text-weaker" : "text-base",
        grow: 1,
        minW: 0,
        wrap: true,
        maxLines: 2,
      }),
    ];
    if (isCurrent) {
      titleRowChildren.push(
        ui.box({ key: "current", px: 4, py: 1, radius: 3, fill: "accent", shrink: false }, [
          ui.text(I18n.T("current"), { size: 9, lineHeight: 12, color: "text-on-accent", noWrap: true }),
        ])
      );
    }
    if (node.tag) {
      titleRowChildren.push(
        ui.box(
          {
            key: "tag",
            px: 4,
            py: 1,
            radius: 3,
            fill: "status-success-bg",
            border: "status-success",
            borderWidth: 0.5,
            shrink: false,
            help: node.tag === "done" ? I18n.T("tag.done") : node.tag,
          },
          [
            ui.text(node.tag === "done" ? I18n.T("tag.done") : node.tag, {
              size: 9,
              lineHeight: 12,
              color: "status-success",
              noWrap: true,
            }),
          ]
        )
      );
    }

    const titleRow = ui.frame(
      {
        key: `title-frame-${node.id}`,
        direction: "row",
        w: "full",
        gap: 6,
        align: "start",
        radius: 4,
        cursor: isMissing ? "default" : "pointer",
        onPress: isMissing
          ? undefined
          : () => {
              state.selectedId = node.id;
              fire();
              openSession(node.id, serverId);
            },
        onContextMenu: () => {
          state.selectedId = node.id;
          fire();
          task.spawn(async () => {
            await openActions(node, sessionId, serverId);
          });
        },
      },
      titleRowChildren
    );

    const metaRowChildren = [];
    if (inline) metaRowChildren.push(ui.text(inline, { key: "inline", ...S.meta, noWrap: true }));
    if (directory) {
      if (inline) metaRowChildren.push(ui.text("·", { key: "dot1", ...S.meta, noWrap: true }));
      metaRowChildren.push(
        ui.text(`${foreign ? "↗ " : ""}${directory}`, {
          key: "dir",
          ...S.meta,
          color: foreign ? "text-base" : "text-weaker",
          noWrap: true,
          truncate: true,
          maxW: 150,
          help: node.directory,
        })
      );
    }
    if (node.subagentCount > 0) {
      if (inline || directory) metaRowChildren.push(ui.text("·", { key: "dot2", ...S.meta, noWrap: true }));
      metaRowChildren.push(
        ui.box(
          {
            key: "sub-toggle",
            radius: 4,
            px: 2,
            py: 1,
            cursor: "pointer",
            hover: "surface-hover",
            hoverTransition: "instant",
            onPress: () => toggleSubagents(state, node, serverId),
          },
          [
            ui.text(`${subagentsOpen ? "▾" : "▸"} ${node.subagentCount} ${I18n.T("subagents")}`, {
              size: 10,
              lineHeight: 14,
              color: "text-interactive",
              noWrap: true,
            }),
          ]
        )
      );
    }

    const contentChildren = [titleRow];
    if (hasMeta) {
      contentChildren.push(ui.row({ key: "meta-row", w: "full", gap: 4, align: "center", wrap: true }, metaRowChildren));
    }

    const actions = [];
    if (openTab) {
      actions.push(
        ui.iconButton({
          key: "tab-close",
          icon: "close-small",
          label: I18n.T("tab.close"),
          help: I18n.T("tab.openClose"),
          size: "small",
          variant: "ghost",
          onPress: () => Tabs.Close(openTab.id),
        })
      );
    }
    if (!isMissing) {
      actions.push(
        ui.box({ key: "hover-actions", revealOnHover: true }, [
          ui.row({ gap: 0, align: "center" }, [
            ui.iconButton({
              key: "ref",
              icon: "outline-quote",
              label: I18n.T("menu.reference"),
              help: I18n.T("menu.reference"),
              size: "small",
              variant: "ghost",
              onPress: () => referenceNode(node, serverId),
            }),
            ui.iconButton({
              key: "fork",
              icon: "branch-out",
              label: I18n.T("fork"),
              help: I18n.T("fork.hint"),
              size: "small",
              variant: "ghost",
              onPress: () => openFork(node, serverId),
            }),
          ]),
        ])
      );
    }

    const topRow = ui.row(
      {
        key: `row-${node.id}`,
        w: "full",
        gap: 4,
        align: "start",
        pl: 8 + row.depth * 14,
        pr: 8,
        py: 6,
        radius: 4,
        hoverGroup: true,
        fill: isCurrent ? "accent-subtle" : state.selectedId === node.id ? "surface-1" : undefined,
        hover: isMissing ? undefined : "surface-hover",
        hoverTransition: "instant",
        opacity: isMissing ? 0.65 : 1,
        help: nodeTooltip(node, status),
      },
      [
        ui.text(treePrefix(row), { key: "prefix", ...S.prefix }),
        hasKids
          ? ui.box(
              {
                key: "chevron",
                w: 18,
                h: 18,
                center: true,
                radius: 4,
                shrink: false,
                cursor: "pointer",
                hover: "surface-hover",
                hoverTransition: "instant",
                label: isExpanded ? I18n.T("collapse") : I18n.T("expand"),
                onPress: () => toggleExpanded(state, node.id),
              },
              [ui.icon(isExpanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" })]
            )
          : ui.box({ key: "chevron-space", w: 18, h: 18, shrink: false }),
        ui.box({ key: "status", w: 16, h: 18, center: true, shrink: false, help: statusHint(status) }, [
          ui.box({
            w: 7,
            h: 7,
            radius: 3.5,
            fill: statusColor(status),
            ...(status === "running" && !reducedMotion ? { loop: "blink:1.8:0.55" } : {}),
          }),
        ]),
        ui.col({ key: "content", grow: 1, minW: 0, gap: 1 }, contentChildren),
        ui.row({ key: "actions", align: "center", shrink: false }, actions),
      ]
    );

    const parts = [topRow];
    if (subagentsOpen && node.subagentCount > 0) {
      parts.push(renderSubagents(state, node, row, serverId, sessions, nowMs, reducedMotion));
    }
    return ui.col({ key: `node-${node.id}`, w: "full", gap: 0 }, parts);
  }

  function buildTreeBody(view, state, sessionId, serverId, tabs, sessions, props) {
    const graph = state.graph;
    const nowMs = System.Now();
    const reducedMotion = view.reducedMotion;
    const children = [];

    const headerLeft = [
      ui.text(I18n.T("panel.title"), { key: "title", ...S.title, noWrap: true }),
    ];
    if (graph) {
      headerLeft.push(
        ui.text(`${graph.nodes.length} ${I18n.T("sessions")}`, {
          key: "count",
          size: 10,
          lineHeight: 14,
          color: "text-weaker",
          noWrap: true,
        })
      );
    }

    const headerRight = [];
    if (state.loading) {
      headerRight.push(ui.text(I18n.T("loading"), { key: "loading", size: 10, lineHeight: 14, color: "text-weaker", noWrap: true }));
    }
    if (graph && graph.nodes.length > 1 && App.Platform !== "web") {
      headerRight.push(
        ui.button({
          key: "gather",
          text: state.staging ? I18n.T("window.preparing") : I18n.T("window.gather"),
          size: "small",
          variant: "ghost",
          disabled: state.staging,
          onPress: () => {
            task.spawn(async () => {
              await gather(state, sessionId, serverId);
            });
          },
        })
      );
    }
    headerRight.push(
      ui.button({
        key: "refresh",
        text: I18n.T("refresh"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          task.spawn(async () => {
            await loadState(state, sessionId, serverId);
          });
        },
      })
    );

    children.push(
      ui.row(
        {
          key: "header",
          w: "full",
          px: 12,
          pt: 10,
          pb: 4,
          gap: 8,
          align: "center",
          justify: "between",
        },
        [
          ui.row({ key: "header-left", gap: 8, align: "center", minW: 0 }, headerLeft),
          ui.row({ key: "header-right", gap: 6, align: "center", shrink: false }, headerRight),
        ]
      )
    );

    if (graph) {
      let currentNode = undefined;
      for (const item of graph.nodes) {
        if (item.id === graph.currentID) {
          currentNode = item;
          break;
        }
      }
      if (currentNode) {
        children.push(
          ui.text(`${I18n.T("currentSession")} · ${currentNode.title}`, {
            key: "current-session",
            w: "full",
            px: 12,
            pb: 4,
            size: 10,
            lineHeight: 14,
            color: "text-weaker",
            noWrap: true,
            truncate: true,
          })
        );
      }
    }

    if (graph) {
      const legend = [];
      for (const status of STATUSES) {
        legend.push(
          ui.row(
            {
              key: `legend-${status}`,
              gap: 4,
              align: "center",
              shrink: false,
              help: statusHint(status),
            },
            [
              ui.box({
                w: 6,
                h: 6,
                radius: 3,
                fill: statusColor(status),
                ...(status === "running" && !reducedMotion ? { loop: "blink:1.8:0.55" } : {}),
              }),
              ui.text(statusLabel(status), { size: 10, lineHeight: 14, color: "text-weaker", noWrap: true }),
            ]
          )
        );
      }
      children.push(
        ui.row({ key: "legend", w: "full", px: 12, pb: 6, gap: 10, wrap: true, align: "center" }, legend)
      );
      children.push(
        ui.text(`${I18n.T("drag.hint")} · ${I18n.T("menu.hint")}`, {
          key: "hint",
          w: "full",
          px: 12,
          pb: 6,
          size: 10,
          lineHeight: 14,
          color: "text-weaker",
          wrap: true,
        })
      );
    }

    if (state.error) {
      children.push(
        ui.row(
          {
            key: "error",
            w: "full",
            px: 8,
            py: 6,
            mx: 12,
            mb: 6,
            gap: 8,
            radius: 4,
            align: "center",
            fill: "status-danger-bg",
          },
          [
            ui.text(`${I18n.T("loadFailed")}：${state.error}`, {
              size: 11,
              lineHeight: 16,
              color: "status-danger",
              grow: 1,
              minW: 0,
              wrap: true,
            }),
            ui.box(
              {
                key: "retry",
                radius: 4,
                px: 4,
                py: 1,
                cursor: "pointer",
                hover: "surface-hover",
                onPress: () => {
                  task.spawn(async () => {
                    await loadState(state, sessionId, serverId);
                  });
                },
              },
              [ui.text(I18n.T("retry"), { size: 11, lineHeight: 16, color: "text-interactive", noWrap: true })]
            ),
          ]
        )
      );
    }

    if (!graph) {
      children.push(
        ui.box({ key: "empty", w: "full", px: 24, py: 24, center: true }, [
          ui.text(state.error ? "" : I18n.T("loading"), { size: 11, lineHeight: 16, color: "text-weaker" }),
        ])
      );
    } else {
      const rows = tree.visibleRows(graph, state.expanded);
      const rowNodes = rows.map((row) =>
        renderNode(state, row, sessionId, serverId, tabs, sessions, nowMs, reducedMotion)
      );
      if (graph.edges.length === 0) {
        rowNodes.push(
          ui.text(I18n.T("noHandoffs"), {
            key: "no-handoffs",
            w: "full",
            px: 12,
            pt: 12,
            pb: 4,
            size: 10,
            lineHeight: 14,
            color: "text-weaker",
          })
        );
      }
      if (graph.truncated) {
        rowNodes.push(
          ui.text(I18n.T("truncated"), {
            key: "truncated",
            w: "full",
            px: 12,
            py: 4,
            size: 10,
            lineHeight: 14,
            color: "text-weaker",
          })
        );
      }
      children.push(
        ui.frame(
          {
            key: "tree",
            w: "full",
            grow: 1,
            minH: 0,
            scrollY: true,
            role: "list",
            label: I18n.T("panel.title"),
            focusable: true,
            keys: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Home", "End"],
            onKey: (event) => handleKey(state, event.keyName, serverId),
            pb: 8,
          },
          rowNodes
        )
      );
    }

    return ui.col({ key: "handoff-panel", w: "full", h: "full", gap: 0, minH: 0 }, children);
  }

  ctx.AddPanel({
    id: PANEL,
    title: I18n.T("panel.title"),
    description: I18n.T("description"),
    icon: "file-tree",
    order: 46,
    width: 400,
    mobile: {
      title: I18n.T("panel.title"),
      order: 46,
      kind: "menu",
      icon: "file-tree",
    },
    render(view, props) {
      const sessionId = props.sessionId;
      const serverId = determineServer(sessionId);
      const state = stateFor(sessionId);
      const visible =
        props.placement === "mobile"
          ? props.active !== false
          : Layout.PanelState(PANEL, sessionId) === "visible";
      const tabs = Tabs.List();
      const sessions = Sessions.List({ server: serverId });
      ensureLoaded(state, sessionId, serverId, visible, props.placement);
      const tabSig = tabs.map((tab) => `${tab.id}:${tab.sessionId || ""}:${tab.server}:${tab.active ? 1 : 0}`).join("|");
      const liveSig = sessions
        .map((item) => `${item.id}:${item.busy ? 1 : 0}:${item.updated || 0}:${item.title || ""}`)
        .join("|");
      const version = `${changed.Version()}:${I18n.Locale().id}:${props.width}:${String(props.active)}:${visible ? 1 : 0}:${tabSig}:${liveSig}:${state.initialized ? 1 : 0}:${state.loading ? 1 : 0}:${state.staging ? 1 : 0}`;
      return view.Memo(`handoff-tree-${sessionId}`, version, () =>
        buildTreeBody(view, state, sessionId, serverId, tabs, sessions, props)
      );
    },
  });

  ctx.AddSlot({
    id: "link",
    at: "session.header",
    order: 10,
    render(view, props) {
      const sessionId = props.sessionId;
      const serverId = sessionId ? determineServer(sessionId) : "local";
      const busy = Boolean(sessionId && linking.has(sessionId));
      const version = `${changed.Version()}:${I18n.Locale().id}:${busy ? 1 : 0}:${sessionId || ""}`;
      return view.Memo(`handoff-link-button-${sessionId || "none"}`, version, () =>
        ui.iconButton({
          key: "handoff-link-button",
          icon: "outline-worktree",
          label: I18n.T("link"),
          help: I18n.T("link.hint"),
          size: "small",
          variant: "ghost",
          disabled: !sessionId || busy,
          onPress: () => {
            if (!sessionId || linking.has(sessionId)) return;
            linking.add(sessionId);
            fire();
            task.spawn(async () => {
              try {
                await linkSession(sessionId, serverId);
              } finally {
                linking.delete(sessionId);
                fire();
              }
            });
          },
        })
      );
    },
  });

  ctx.AddLinkHandler({
    id: "session",
    priority: 10,
    match: (link) =>
      Boolean(link && link.origin === ctx.id && typeof link.href === "string" && link.href.startsWith(LINK_PREFIX)),
    open: (link) => {
      const rest = link.href.slice(LINK_PREFIX.length);
      const slash = rest.indexOf("/");
      if (slash <= 0) return;
      const server = decodeURIComponent(rest.slice(0, slash));
      const id = decodeURIComponent(rest.slice(slash + 1));
      if (!server || !id) return;
      Tabs.Open({ server, sessionId: id, focus: true });
    },
  });

  ctx.AddCommand({
    id: "open",
    title: I18n.T("title"),
    description: I18n.T("description"),
    group: I18n.T("group"),
    section: "session",
    requiresSession: true,
    slash: { name: "handoff-graph" },
    run: () => {
      const session = Sessions.Routed();
      if (session) Layout.TogglePanel(PANEL, { sessionId: session.id });
    },
  });

  ctx.AddCommand({
    id: "link",
    title: I18n.T("link"),
    description: I18n.T("link.hint"),
    group: I18n.T("group"),
    section: "session",
    requiresSession: true,
    slash: { name: "handoff-link" },
    run: () => {
      const session = Sessions.Routed();
      if (!session) return;
      const serverId = session.serverId || determineServer(session.id);
      if (linking.has(session.id)) return;
      linking.add(session.id);
      fire();
      task.spawn(async () => {
        try {
          await linkSession(session.id, serverId);
        } finally {
          linking.delete(session.id);
          fire();
        }
      });
    },
  });

  ctx.AddDialog({
    id: "fork",
    title: I18n.T("fork.title"),
    size: "normal",
    radius: 12,
    render(view, props) {
      const data = props.data || {};
      const version = `${forkChanged.Version()}:${forkEditor.Version()}:${I18n.Locale().id}:${forkBusy ? 1 : 0}:${forkError}`;
      return view.Memo("handoff-fork-dialog", version, () => {
        const hasText = forkEditor.Text().trim().length > 0;
        const children = [
          ui.text(`${I18n.T("fork.from")} · ${data.title || ""}`, {
            key: "fork-from",
            w: "full",
            size: 11,
            lineHeight: 16,
            color: "text-weaker",
            truncate: true,
            noWrap: true,
          }),
          ui.field({
            key: "fork-field",
            editor: forkEditor,
            multiline: true,
            w: "full",
            minH: 160,
            placeholder: I18n.T("fork.placeholder"),
            disabled: forkBusy,
            onSubmit: () => {
              task.spawn(async () => {
                await submitFork(data);
              });
            },
          }),
          ui.row({ key: "fork-footer", w: "full", gap: 8, justify: "between", align: "center" }, [
            ui.text(I18n.T("fork.footer"), {
              size: 10,
              lineHeight: 14,
              color: "text-weaker",
              grow: 1,
              minW: 0,
              wrap: true,
            }),
            ui.text(I18n.T("fork.shortcut"), {
              size: 10,
              lineHeight: 14,
              color: "text-weaker",
              noWrap: true,
              shrink: false,
            }),
          ]),
        ];
        if (forkError) {
          children.push(
            ui.box(
              {
                key: "fork-error",
                w: "full",
                px: 8,
                py: 6,
                radius: 4,
                fill: "status-danger-bg",
              },
              [ui.text(`${I18n.T("fork.error")}：${forkError}`, { size: 11, lineHeight: 16, color: "status-danger", wrap: true })]
            )
          );
        }
        children.push(
          ui.row({ key: "fork-actions", w: "full", gap: 8, justify: "end", pt: 4 }, [
            ui.button({
              key: "fork-cancel",
              text: I18n.T("cancel"),
              disabled: forkBusy,
              onPress: () => Dialog.Close(),
            }),
            ui.button({
              key: "fork-confirm",
              text: I18n.T("fork.confirm"),
              variant: "contrast",
              disabled: !hasText || forkBusy,
              loading: forkBusy,
              onPress: () => {
                task.spawn(async () => {
                  await submitFork(data);
                });
              },
            }),
          ])
        );
        return ui.col({ key: "fork-body", w: "full", gap: 8 }, children);
      });
    },
    onDismiss: () => {
      forkBusy = false;
      forkError = "";
      forkChanged.Fire();
    },
  });

  function tryClaimWindow() {
    if (claimed) return;
    const servers = Servers.List();
    if (!servers || servers.length === 0) return;
    claimed = true;
    task.spawn(async () => {
      for (const srv of servers) {
        try {
          const group = await rpc(srv.key, "claimWindow", {});
          if (!group || !Array.isArray(group.sessions) || group.sessions.length === 0) continue;
          const serverID = group.server || srv.key;
          for (const id of group.sessions) {
            Tabs.Open({ server: serverID, sessionId: id, focus: false });
          }
          if (group.focus) Tabs.Open({ server: serverID, sessionId: group.focus, focus: true });
          openPanelFor(group.focus || group.sessions[0]);
          return;
        } catch {
          // try the next server
        }
      }
    });
  }

  function openPanelFor(sessionId, attempt) {
    const tries = attempt === undefined ? 0 : attempt;
    if (!alive) return;
    const tab = Tabs.List().find((item) => item.sessionId === sessionId);
    if (!tab) {
      if (tries < 10) {
        task.delay(0.1, () => openPanelFor(sessionId, tries + 1));
      }
      return;
    }
    const state = Layout.PanelState(PANEL, sessionId);
    if (state === "visible") return;
    if (state === "closed") Layout.TogglePanel(PANEL, { sessionId });
    else Layout.OpenPanel(PANEL, { sessionId, mode: "select" });
  }

  for (const event of [
    "session.created",
    "session.deleted",
    "session.renamed",
    "session.metadata.updated",
    "session.forked",
    "session.moved",
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.status",
  ]) {
    try {
      Server.OnEvent(event).Connect(() => scheduleRefresh());
    } catch {
      // Older hosts may not expose every event; the manual refresh button still works.
    }
  }

  tryClaimWindow();
  Servers.Changed.Connect(() => tryClaimWindow());

  function scheduleTick() {
    if (!alive) return;
    timer = task.delay(30, () => {
      timer = null;
      if (!alive) return;
      if (states.size > 0) fire();
      scheduleTick();
    });
  }
  scheduleTick();
});
