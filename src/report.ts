import { createHash } from "node:crypto"
import { resolve } from "node:path"

export type HandoffResultStatus = "done" | "blocked" | "needs_review" | "failed" | "unknown"

/**
 * 子会话的结果文件放在 handoff 文件旁边，文件名带 sessionID，避免同一份 handoff
 * 被不同父会话复用时互相覆盖。
 */
export function resultPathFor(handoffPath: string, sessionID: string): string {
  const absolute = resolve(handoffPath)
  const base = /\.md$/i.test(absolute) ? absolute.slice(0, -3) : absolute
  return `${base}.result-${sessionID}.md`
}

/**
 * 结果文件只认一行 `status: ...`；允许 markdown 列表 / 加粗，值必须是固定枚举，
 * 避免模型写「完成了」这种自由文本。
 */
export function parseResultStatus(markdown: string): HandoffResultStatus {
  const match = markdown.match(/^\s*[-*]?\s*\**status\**\s*:\s*`?(done|blocked|needs_review|failed)`?\s*$/im)
  return (match?.[1].toLowerCase() as HandoffResultStatus | undefined) ?? "unknown"
}

export function resultHash(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}
