import { assert } from "jsr:@std/assert@1";
import { curatorDraft, goalsFallback, greeting, KICKOFF, SYSTEM_PROMPT } from "./prompts.ts";
import { REPORTS } from "./reports_data.ts";

const STEP_ID = /\bs\d+\b/;

Deno.test("prompts: правило не показывать номера шагов человеку", () => {
  assert(SYSTEM_PROMPT.includes("Человеку их не показывай"));
  assert(KICKOFF.includes("без номеров"));
});

Deno.test("prompts: шаблоны для человека без номеров шагов", () => {
  for (const r of REPORTS) {
    for (const text of [greeting(r), goalsFallback(r), curatorDraft(r.person.name)]) {
      assert(!STEP_ID.test(text), `${r.id}: ${text}`);
    }
  }
});
