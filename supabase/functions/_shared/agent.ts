import type { ChatMsg, LLM, ToolCall } from "./llm.ts";
import { buildContext, EMPTY_FALLBACK, historyToChat, KICKOFF, SYSTEM_PROMPT, wrapUser } from "./prompts.ts";
import { execute, type ToolCtx, TOOLS } from "./tools.ts";
import type { Goal, Message, Step } from "./types.ts";

export type AgentCtx = ToolCtx & { goals: Goal[]; steps: Step[]; history: Message[] };

export const MAX_ITERATIONS = 4;
export const MAX_REPLY = 1000;

const TOOL_NAME = new RegExp(`\\[TOOL_CALL_[A-Z_]*\\]|\\b(${TOOLS.map((t) => t.name).join("|")})\\b`, "g");
const JSON_LINE = /^\s*[{}[\],]*\s*(?:"\w+"\s*:.*)?$/;

function jsonAt(text: string, start: number): string | null {
  if (text[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

function validJson(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

export function textToolCalls(content: string): { calls: ToolCall[]; text: string } {
  const calls: ToolCall[] = [];
  let text = "";
  let pos = 0;
  for (const m of content.matchAll(TOOL_NAME)) {
    if (m.index! < pos) continue;
    text += content.slice(pos, m.index);
    pos = m.index! + m[0].length;
    if (!m[1]) continue;
    const start = pos + (content.slice(pos).match(/^\s*/)![0].length);
    const args = jsonAt(content, start);
    if (!args) continue;
    pos = start + args.length;
    if (validJson(args) && !calls.some((c) => c.name === m[1] && c.arguments === args)) {
      calls.push({ id: `text-${calls.length}`, name: m[1], arguments: args });
    }
  }
  text += content.slice(pos);
  return { calls, text: text.split("\n").filter((l) => !(l.trim() && JSON_LINE.test(l))).join("\n").trim() };
}

export async function runAgent(ctx: AgentCtx, userText: string | null, llm: LLM): Promise<string> {
  const messages: ChatMsg[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "system", content: buildContext(ctx.report, ctx.person, ctx.goals, ctx.steps, ctx.cfg, ctx.now) },
    ...historyToChat(ctx.history),
    { role: "user", content: userText === null ? KICKOFF : wrapUser(userText) },
  ];
  let text = "";
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const r = await llm.chat(messages, TOOLS);
    const parsed = textToolCalls(r.content);
    const calls = r.tool_calls.length ? r.tool_calls : parsed.calls;
    if (!calls.length) {
      text = parsed.text;
      break;
    }
    messages.push({ role: "assistant", content: r.tool_calls.length ? r.content : "", tool_calls: calls });
    for (const call of calls) {
      messages.push({ role: "tool", tool_call_id: call.id, content: await execute(ctx, call) });
    }
  }
  if (!text.trim()) {
    const last = textToolCalls((await llm.chat(messages)).content);
    for (const call of last.calls) {
      await ctx.store.addTrace({
        person_id: ctx.person.id,
        message_id: ctx.messageId,
        kind: "tool",
        tool: call.name,
        args: { raw: call.arguments },
        validation: "rejected",
        reason: "вызов после лимита итераций",
      });
    }
    text = last.text;
  }
  if (!text.trim()) text = EMPTY_FALLBACK;
  return text.trim().slice(0, MAX_REPLY);
}
