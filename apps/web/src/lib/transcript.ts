import type { ChatMessage, ToolActivity } from "@talorys/shared";

type TranscriptMessage = Pick<ChatMessage, "role" | "content" | "tools" | "status" | "error"> & { created_at?: string };

function toolBlock(tool: ToolActivity): string {
  const lines = [`Tool: ${tool.name} (${tool.status})`, `Label: ${tool.label}`];
  if (tool.input !== undefined) lines.push(`Arguments: ${tool.input}`);
  if (tool.output !== undefined) lines.push(`Result: ${tool.output}`);
  if (tool.error) lines.push(`Error: ${tool.error}`);
  if (tool.approval) {
    lines.push(`Approval: ${tool.approval.status}, ${tool.approval.summary}`);
    if (tool.approval.result) lines.push(`Approval result: ${tool.approval.result}`);
    if (tool.approval.error) lines.push(`Approval error: ${tool.approval.error}`);
  }
  return lines.join("\n");
}

/** Plain-text transcript of a conversation, including tool calls and errors, for debugging. */
export function formatTranscript(title: string, messages: TranscriptMessage[]): string {
  const blocks = messages.map((m) => {
    const head = [m.role === "user" ? "User" : "Assistant", m.created_at, m.status === "complete" ? "" : m.status].filter(Boolean).join(" | ");
    const parts = [`## ${head}`, ...m.tools.map(toolBlock)];
    if (m.content) parts.push(m.content);
    if (m.error) parts.push(`Message error: ${m.error}`);
    return parts.join("\n\n");
  });
  return [`# ${title}`, ...blocks].join("\n\n") + "\n";
}
