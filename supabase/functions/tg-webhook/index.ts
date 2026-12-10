import { type Deps, defaultDeps, handleUserMessage, reofferGoals, startPerson } from "../_shared/core.ts";
import { db, reportById, windowStart } from "../_shared/db.ts";
import { REPORTS } from "../_shared/reports_data.ts";
import { secretEquals } from "../_shared/secret.ts";
import { answerCallbackQuery, type Button, sendMessage, sendTyping } from "../_shared/telegram.ts";
import type { StepStatus } from "../_shared/types.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

type Chat = { id: number };
type From = { first_name?: string };
type Update = {
  update_id: number;
  message?: { chat: Chat; from?: From; text?: string };
  callback_query?: { id: string; from?: From; data?: string; message?: { chat: Chat } };
};

const SECRET = Deno.env.get("TELEGRAM_WEBHOOK_SECRET")!;
const MAX_TEXT = 1000;
const WINDOW_MS = 10 * 60 * 1000;
const MESSAGE_LIMIT = 20;
const PICK_LIMIT = 3;
const TOO_OFTEN = "Слишком часто, давайте сделаем паузу на несколько минут";
const WELCOME =
  "Это демо ИИ-трекера SOFIA. Все отчёты выдуманные. Не пишите настоящие личные данные: переписку видит куратор демо.\n\nВыберите, чей отчёт примерить:";
const ICON: Record<StepStatus, string> = { done: "✅", doing: "◐", stuck: "⚠️", todo: "○" };

const clip = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + "…" : s;
const PICK: Button[][] = REPORTS.map((r) => [{
  text: clip(`${r.person.name}, ${r.person.age}: ${r.person.situation}`, 64),
  data: `pick:${r.id}`,
}]);

async function progress(deps: Deps, personId: string): Promise<string> {
  const steps = await deps.store.steps(personId);
  const done = steps.filter((s) => s.status === "done").length;
  return [
    `Сделано ${done} из ${steps.length}:`,
    ...steps.map((s) => `${ICON[s.status]} ${s.title}${s.blocker ? ` — мешает: ${s.blocker}` : ""}`),
  ].join("\n");
}

async function allowed(deps: Deps, chatId: number, key: string, limit: number): Promise<boolean> {
  const count = await deps.store.rateHit(key, windowStart(deps.now(), WINDOW_MS));
  if (count === limit + 1) await sendMessage(chatId, TOO_OFTEN);
  return count <= limit;
}

async function send(chatId: number, replies: string[]) {
  for (const r of replies) await sendMessage(chatId, r);
}

async function onPick(deps: Deps, cq: NonNullable<Update["callback_query"]>) {
  await answerCallbackQuery(cq.id);
  const chatId = cq.message?.chat.id;
  const reportId = cq.data?.startsWith("pick:") ? cq.data.slice(5) : "";
  if (!chatId || !reportById(reportId)) return;
  if (await deps.store.personByChat(chatId)) {
    return sendMessage(chatId, "Отчёт уже выбран. Чтобы начать заново, отправьте /reset.");
  }
  if (!(await allowed(deps, chatId, `tg:${chatId}:pick`, PICK_LIMIT))) return;
  await sendTyping(chatId);
  const tg_name = cq.from?.first_name ?? null;
  const { replies } = await startPerson("telegram", reportId, { tg_chat_id: chatId, tg_name }, deps);
  await send(chatId, replies);
}

async function onMessage(deps: Deps, msg: NonNullable<Update["message"]>) {
  const chatId = msg.chat.id;
  if (!(await allowed(deps, chatId, `tg:${chatId}`, MESSAGE_LIMIT))) return;
  const text = msg.text?.trim();
  if (!text) return sendMessage(chatId, "Пока понимаю только текст.");
  const command = text.startsWith("/") ? text.split(/[\s@]/)[0] : "";
  const person = await deps.store.personByChat(chatId);
  const tgName = msg.from?.first_name ?? null;
  if (person && tgName && person.tg_name !== tgName) await deps.store.updatePerson(person.id, { tg_name: tgName });
  if (command === "/reset") {
    if (person) await deps.store.deletePerson(person.id);
    return sendMessage(chatId, WELCOME, PICK);
  }
  if (!person) return sendMessage(chatId, WELCOME, PICK);
  if ((command === "/start" || command === "/progress") && person.onboarding !== "active") {
    return sendMessage(chatId, await reofferGoals(deps, person));
  }
  if (command === "/start") {
    return sendMessage(chatId, `С возвращением, ${person.display_name}! Напишите, как продвигается план, или отправьте /progress.`);
  }
  if (command === "/progress") return sendMessage(chatId, await progress(deps, person.id));
  await sendTyping(chatId);
  const { replies } = await handleUserMessage(person.id, text.slice(0, MAX_TEXT), "telegram", deps);
  await send(chatId, replies);
}

async function handle(update: Update) {
  const deps = defaultDeps();
  if (update.callback_query) await onPick(deps, update.callback_query);
  else if (update.message) await onMessage(deps, update.message);
}

Deno.serve(async (req) => {
  if (!(await secretEquals(req.headers.get("X-Telegram-Bot-Api-Secret-Token"), SECRET))) {
    return new Response("unauthorized", { status: 401 });
  }
  const update: Update = await req.json();
  const { error } = await db().from("tg_updates").insert({ update_id: update.update_id });
  if (error?.code === "23505") return new Response("duplicate");
  if (error) throw new Error(error.message);
  EdgeRuntime.waitUntil(handle(update).catch((e) => console.error("tg-webhook", update.update_id, e)));
  return new Response("ok");
});
