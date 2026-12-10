export type ToolCall = { id: string; name: string; arguments: string };
export type ChatMsg = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
export type ChatResult = { content: string; tool_calls: ToolCall[] };
export interface LLM {
  chat(messages: ChatMsg[], tools?: ToolSpec[]): Promise<ChatResult>;
}

const ENDPOINT = "https://llm.api.cloud.yandex.net/v1/chat/completions";
const TIMEOUT_MS = 25_000;

class HttpError extends Error {
  constructor(readonly status: number, body: string) {
    super(`LLM HTTP ${status}: ${body.slice(0, 300)}`);
  }
}

function toOpenAIMessage(m: ChatMsg): Record<string, unknown> {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.tool_call_id, content: m.content };
  if (m.role === "assistant" && m.tool_calls?.length) {
    return {
      role: "assistant",
      content: m.content,
      tool_calls: m.tool_calls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: c.arguments },
      })),
    };
  }
  return { role: m.role, content: m.content };
}

export class YandexLLM implements LLM {
  constructor(private apiKey: string, private folderId: string, private model = "yandexgpt/latest") {}

  async chat(messages: ChatMsg[], tools?: ToolSpec[]): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: `gpt://${this.folderId}/${this.model}`,
      messages: messages.map(toOpenAIMessage),
      temperature: 0.3,
    };
    if (tools?.length) {
      body.tools = tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.send(body);
      } catch (e) {
        lastError = e;
        if (e instanceof HttpError && e.status < 500) throw e;
      }
    }
    throw lastError;
  }

  private async send(body: Record<string, unknown>): Promise<ChatResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Api-Key ${this.apiKey}`,
          "OpenAI-Project": this.folderId,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new HttpError(res.status, await res.text());
      const data = await res.json();
      const msg = data.choices[0].message;
      return {
        content: msg.content ?? "",
        tool_calls: (msg.tool_calls ?? []).map((c: { id: string; function: { name: string; arguments: string } }) => ({
          id: c.id,
          name: c.function.name,
          arguments: c.function.arguments,
        })),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export type MockReply = { content?: string; tool_calls?: ToolCall[] };

export class MockLLM implements LLM {
  requests: { messages: ChatMsg[]; tools?: ToolSpec[] }[] = [];

  constructor(private queue: MockReply[] = []) {}

  chat(messages: ChatMsg[], tools?: ToolSpec[]): Promise<ChatResult> {
    this.requests.push({ messages, tools });
    const next = this.queue.shift();
    if (!next) return Promise.reject(new Error("MockLLM: очередь ответов пуста"));
    return Promise.resolve({ content: next.content ?? "", tool_calls: next.tool_calls ?? [] });
  }
}

export function makeLLM(): LLM {
  if (Deno.env.get("LLM_PROVIDER") === "mock") return new MockLLM();
  return new YandexLLM(Deno.env.get("YANDEX_API_KEY")!, Deno.env.get("YANDEX_FOLDER_ID")!);
}
