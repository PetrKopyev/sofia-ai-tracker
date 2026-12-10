export type Button = { text: string; data: string };

export class TelegramError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call(method: string, body: Record<string, unknown>): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${Deno.env.get("TELEGRAM_BOT_TOKEN")}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new TelegramError(`Telegram ${method}: сетевая ошибка`, 0);
  }
  if (!res.ok) throw new TelegramError(`Telegram ${method}: ${res.status} ${(await res.json()).description}`, res.status);
}

export function sendMessage(chatId: number, text: string, buttons?: Button[][]): Promise<void> {
  return call("sendMessage", {
    chat_id: chatId,
    text,
    ...(buttons && {
      reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) },
    }),
  });
}

export function sendTyping(chatId: number): Promise<void> {
  return call("sendChatAction", { chat_id: chatId, action: "typing" });
}

export function answerCallbackQuery(id: string): Promise<void> {
  return call("answerCallbackQuery", { callback_query_id: id });
}
