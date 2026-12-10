import { claimDue, checkinPerson, type Send } from "../_shared/checkin.ts";
import { defaultDeps } from "../_shared/core.ts";
import { secretEquals } from "../_shared/secret.ts";
import { sendMessage } from "../_shared/telegram.ts";

const SECRET = Deno.env.get("CRON_SECRET")!;

const send: Send = async (person, text) => {
  if (person.channel === "telegram") await sendMessage(person.tg_chat_id!, text);
};

Deno.serve(async (req) => {
  if (!(await secretEquals(req.headers.get("x-cron-secret"), SECRET))) return new Response("unauthorized", { status: 401 });
  const deps = defaultDeps();
  const people = await claimDue(deps.store, deps.now(), await deps.store.config());
  const results = await Promise.all(people.map(async (person) => {
    try {
      return await checkinPerson(person, deps, send);
    } catch (e) {
      console.error("checkin-tick", person.id, e);
      return null;
    }
  }));
  return Response.json({
    processed: results.filter((r) => r).length,
    alerts: results.filter((r) => r?.alert).length,
    summaries: results.filter((r) => r?.summary).length,
  });
});
