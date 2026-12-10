import type { ChatMsg, LLM } from "./llm.ts";
import { buildContext, EMPTY_FALLBACK, historyToChat, KICKOFF, SYSTEM_PROMPT, wrapUser } from "./prompts.ts";
import { execute, type ToolCtx, TOOLS } from "./tools.ts";
import type { Goal, Message, Step } from "./types.ts";

export type AgentCtx = ToolCtx & { goals: Goal[]; steps: Step[]; history: Message[] };

export const MAX_ITERATIONS = 4;
export const MAX_REPLY = 1000;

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
    if (!r.tool_calls.length) {
      text = r.content;
      break;
    }
    messages.push({ role: "assistant", content: r.content, tool_calls: r.tool_calls });
    for (const call of r.tool_calls) {
      messages.push({ role: "tool", tool_call_id: call.id, content: await execute(ctx, call) });
    }
  }
  if (!text.trim()) text = (await llm.chat(messages)).content;
  if (!text.trim()) text = EMPTY_FALLBACK;
  return text.trim().slice(0, MAX_REPLY);
}
