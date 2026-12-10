import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type ChatMsg, MockLLM, makeLLM, type ToolSpec, YandexLLM } from "./llm.ts";

const tools: ToolSpec[] = [{
  name: "mark_step",
  description: "Отметить шаг",
  parameters: { type: "object", properties: { plan_step_id: { type: "string" } } },
}];

Deno.test("MockLLM отдаёт ответы по очереди и записывает запросы", async () => {
  const llm = new MockLLM([
    { tool_calls: [{ id: "c1", name: "mark_step", arguments: "{}" }] },
    { content: "Готово" },
  ]);
  const msgs: ChatMsg[] = [{ role: "user", content: "привет" }];
  const a = await llm.chat(msgs, tools);
  assertEquals(a, { content: "", tool_calls: [{ id: "c1", name: "mark_step", arguments: "{}" }] });
  const b = await llm.chat(msgs);
  assertEquals(b, { content: "Готово", tool_calls: [] });
  assertEquals(llm.requests.length, 2);
  assertEquals(llm.requests[0].tools, tools);
  assertEquals(llm.requests[1].tools, undefined);
  await assertRejects(() => llm.chat(msgs));
});

Deno.test("makeLLM: mock по LLM_PROVIDER", () => {
  Deno.env.set("LLM_PROVIDER", "mock");
  assert(makeLLM() instanceof MockLLM);
  Deno.env.set("LLM_PROVIDER", "yandex");
  Deno.env.set("YANDEX_API_KEY", "k");
  Deno.env.set("YANDEX_FOLDER_ID", "f");
  assert(makeLLM() instanceof YandexLLM);
});

function withFetch(handler: (url: string, init: RequestInit) => Response) {
  const orig = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    return Promise.resolve(handler(String(url), init!));
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = orig) };
}

const okBody = {
  choices: [{
    message: {
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "mark_step", arguments: '{"plan_step_id":"s2"}' } }],
    },
  }],
};

Deno.test("YandexLLM: формат запроса и разбор tool_calls", async () => {
  const f = withFetch(() => Response.json(okBody));
  try {
    const llm = new YandexLLM("KEY", "FOLDER");
    const msgs: ChatMsg[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "я сделал шаг s2" },
      { role: "assistant", content: "", tool_calls: [{ id: "call_0", name: "mark_step", arguments: "{}" }] },
      { role: "tool", content: "ok", tool_call_id: "call_0" },
    ];
    const res = await llm.chat(msgs, tools);
    assertEquals(res, { content: "", tool_calls: [{ id: "call_1", name: "mark_step", arguments: '{"plan_step_id":"s2"}' }] });
    assertEquals(f.calls.length, 1);
    const { url, init } = f.calls[0];
    assertEquals(url, "https://llm.api.cloud.yandex.net/v1/chat/completions");
    const h = init.headers as Record<string, string>;
    assertEquals(h["Authorization"], "Api-Key KEY");
    assertEquals(h["OpenAI-Project"], "FOLDER");
    const body = JSON.parse(init.body as string);
    assertEquals(body.model, "gpt://FOLDER/yandexgpt/latest");
    assertEquals(body.tools, [{
      type: "function",
      function: { name: "mark_step", description: "Отметить шаг", parameters: tools[0].parameters },
    }]);
    assertEquals(body.messages[2], {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "call_0", type: "function", function: { name: "mark_step", arguments: "{}" } }],
    });
    assertEquals(body.messages[3], { role: "tool", tool_call_id: "call_0", content: "ok" });
  } finally {
    f.restore();
  }
});

Deno.test("YandexLLM: без tools поле не передаётся", async () => {
  const f = withFetch(() => Response.json({ choices: [{ message: { content: "привет" } }] }));
  try {
    const res = await new YandexLLM("K", "F").chat([{ role: "user", content: "x" }]);
    assertEquals(res, { content: "привет", tool_calls: [] });
    assertEquals("tools" in JSON.parse(f.calls[0].init.body as string), false);
  } finally {
    f.restore();
  }
});

Deno.test("YandexLLM: ретрай на 500", async () => {
  let n = 0;
  const f = withFetch(() => (++n === 1 ? new Response("boom", { status: 500 }) : Response.json(okBody)));
  try {
    const res = await new YandexLLM("K", "F").chat([{ role: "user", content: "x" }], tools);
    assertEquals(res.tool_calls[0].name, "mark_step");
    assertEquals(f.calls.length, 2);
  } finally {
    f.restore();
  }
});

Deno.test("YandexLLM: второй 500 подряд — ошибка, без третьей попытки", async () => {
  const f = withFetch(() => new Response("boom", { status: 503 }));
  try {
    await assertRejects(() => new YandexLLM("K", "F").chat([{ role: "user", content: "x" }]), Error, "503");
    assertEquals(f.calls.length, 2);
  } finally {
    f.restore();
  }
});

Deno.test("YandexLLM: 4xx без ретрая", async () => {
  const f = withFetch(() => new Response("bad", { status: 400 }));
  try {
    await assertRejects(() => new YandexLLM("K", "F").chat([{ role: "user", content: "x" }]), Error, "400");
    assertEquals(f.calls.length, 1);
  } finally {
    f.restore();
  }
});
