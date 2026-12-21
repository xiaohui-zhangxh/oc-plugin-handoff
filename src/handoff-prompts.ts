export type HandoffForkPromptInput = {
  handoff: string
  next: string
  oldSessionID: string
}

/** Prompt for manual handoffs, which are forks of the current work rather than dispatched orders. */
export function handoffForkText(input: HandoffForkPromptInput): string {
  return [
    `读取 handoff：${input.handoff}`,
    `你是原会话的分身（fork），继续同一份工作，不是向旧会话汇报的下级；原会话已停止，不要向它回传完成结果。`,
    `先复述 goal / state / todo，再继续：${input.next}`,
    `不要重复已完成；遇到边界停下并说明；用中文汇报进度和结论；代码、命令、路径、标识符保留原文。`,
    "归集/PR：按 handoff 与 next 执行；除非 handoff 明确要求，不要单独开 PR、不要 push/合并 main、不要停在「要不要开 PR」。完成代码后提交到自己的功能分支，在汇报里写清 head 与测试；归集按 handoff 约定或由控制会话处理。",
    "结束前停掉自己启动的长驻进程（如 ./bin/dev 用 ./bin/stop-dev 停掉），不要留后台进程挂着。",
    "不需要写结果文件，也不需要向原会话回传完成结果；完成后直接向操作者汇报。",
    `发起交棒的原会话：${input.oldSessionID}`,
  ].join("\n")
}
