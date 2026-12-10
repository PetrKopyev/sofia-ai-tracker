import { recomputeRisk } from "./core.ts";
import { type DB, dayMs, getConfig, must, shift, SupabaseStore, upsertReports } from "./db.ts";
import { curatorDraft } from "./prompts.ts";
import { REPORTS } from "./reports_data.ts";
import type { Report, StepStatus } from "./types.ts";

export const GOALS: Record<string, [string, string]> = {
  "r-alina": ["Упаковать портфолио и посчитать финансы", "Выйти на работодателей с командным опытом"],
  "r-anna": ["Собрать опыт из продаж и основы клиентского сервиса", "Выйти на рынок: профиль, CRM и первые отклики"],
  "r-denis": ["Восстановить силы и понять, что истощает", "Обсудить нагрузку и узнать о других сферах"],
  "r-elena": ["Освоить базовые инструменты аналитика", "Получить обратную связь на учебном проекте"],
  "r-igor": ["Разобраться в продуктовом менеджменте", "Сделать первый продуктовый артефакт"],
  "r-maria": ["Пройти основы UX и провести первое исследование", "Собрать первый UX-кейс"],
  "r-timur": ["Попробовать веб-разработку руками", "Узнать профессии изнутри"],
};
const FEMALE = new Set(["Анна", "Алина", "Елена", "Мария"]);

type Line = { role: "user" | "bot"; text: string };
type Scenario = {
  statuses: StepStatus[];
  blocker?: string;
  lastUserDaysAgo: number;
  unanswered: number;
  dialog: Line[];
  flagReason?: string;
};

function scenario(r: Report, activeIndex: number): Scenario {
  const a = FEMALE.has(r.person.name) ? "а" : "";
  const plan = r.actionPlan;
  const [g1, g2] = GOALS[r.id];
  const opening: Line[] = [
    {
      role: "bot",
      text: `Здравствуйте, ${r.person.name}! Я ИИ-трекер SOFIA. Предлагаю две цели на месяц: «${g1}» и «${g2}». Подходят?`,
    },
    { role: "user", text: "Да, подходят, давайте" },
    { role: "bot", text: `Отлично, записал. Начнём с шага «${plan[0].title}». ${plan[0].hint}` },
  ];
  const user = (text: string): Line => ({ role: "user", text });
  const bot = (text: string): Line => ({ role: "bot", text });
  switch (r.behavior) {
    case "active": {
      const done = activeIndex % 2 ? 4 : 3;
      return {
        statuses: plan.slice(0, 6).map((_, i) => i < done ? "done" : i === done ? "doing" : "todo"),
        lastUserDaysAgo: 0.5,
        unanswered: 0,
        dialog: [
          ...opening,
          user(`Первый шаг готов, оказалось проще, чем думал${a}.`),
          bot(`Здорово! Следующий шаг — «${plan[1].title}». Когда планируете за него взяться?`),
          user(`Сделал${a} второй и третий${done === 4 ? ", и четвёртый тоже" : ""}.`),
          bot(`Отличный темп! Дальше «${plan[done].title}». Какой день на этой неделе для него выберете?`),
          user("Возьмусь в выходные."),
        ],
      };
    }
    case "fading":
      return {
        statuses: ["done", "done", "doing", "todo", "todo", "todo"],
        lastUserDaysAgo: 6,
        unanswered: 2,
        dialog: [
          ...opening,
          user(`Сделал${a} первый шаг.`),
          bot(`Здорово! Дальше «${plan[1].title}».`),
          user("Второй тоже готов, но сейчас завал на работе."),
          bot(`Понимаю. Давайте шаг «${plan[2].title}» разобьём на кусочек на 15 минут?`),
          bot(`${r.person.name}, как продвигается шаг «${plan[2].title}»?`),
          bot("Напомню о плане: даже 15 минут на этой неделе сдвинут дело. Как у вас дела?"),
        ],
      };
    case "stuck":
      return {
        statuses: ["done", "stuck", "todo", "todo", "todo", "todo"],
        blocker: "Не понимаю, с чего начать, и кажется, что не хватит времени",
        lastUserDaysAgo: 4,
        unanswered: 1,
        dialog: [
          ...opening,
          user(`Первый шаг сделал${a}.`),
          bot(`Отлично! Теперь «${plan[1].title}». ${plan[1].hint}`),
          user(`Застрял${a} на «${plan[1].title}»: не понимаю, с чего начать, и кажется, что не хватит времени.`),
          bot("Давайте возьмём самую маленькую часть: 20 минут на первую задачу. Получится выделить их завтра?"),
          bot(`${r.person.name}, как дела со шагом «${plan[1].title}»? Получилось начать?`),
        ],
      };
    case "negative":
      return {
        statuses: ["done", "doing", "todo", "todo", "todo", "todo"],
        lastUserDaysAgo: 2,
        unanswered: 1,
        flagReason: "Раздражение: считает занятия бесполезными, сомневается в подписке",
        dialog: [
          ...opening,
          user(`Сделал${a} первый шаг.`),
          bot(`Хорошо! Дальше «${plan[1].title}».`),
          user("Честно, это всё бесполезно. Зачем я плачу за подписку, если ничего не меняется?"),
          bot("Понимаю ваше раздражение: когда результата не видно, руки опускаются. Я передал куратору, он свяжется с вами."),
          user("Да ничего не поможет, только время трачу."),
          bot("Слышу вас. Давайте пока без нагрузки: куратор подберёт с вами шаг, который даст заметный результат."),
          bot(`${r.person.name}, как вы? Готовы обсудить план с куратором?`),
        ],
      };
    default:
      return {
        statuses: ["todo", "todo", "todo", "todo", "todo", "todo"],
        lastUserDaysAgo: 30 - r.renewalInDays,
        unanswered: 3,
        dialog: [
          ...opening,
          bot(`${r.person.name}, удалось начать шаг «${plan[0].title}»?`),
          bot("Напомню о плане: первый шаг займёт около часа. Как у вас дела?"),
          bot("Давно вас не слышно. Если план не подходит, скажите — подберём другой шаг."),
        ],
      };
  }
}

function spread(n: number, from: number, to: number): number[] {
  return Array.from({ length: n }, (_, i) => n === 1 ? to : from + (to - from) * i / (n - 1));
}

async function seedPerson(sb: DB, r: Report, activeIndex: number, day: number, now: Date, checkinAt: string) {
  const sc = scenario(r, activeIndex);
  const at = (daysAgo: number) => shift(now, -daysAgo * day);
  const startAgo = 30 - r.renewalInDays;
  const person = must(
    await sb.from("people").insert({
      report_id: r.id,
      display_name: r.person.name,
      channel: "web",
      web_session: null,
      onboarding: "active",
      renewal_at: at(-r.renewalInDays),
      next_checkin_at: checkinAt,
      last_user_msg_at: at(sc.lastUserDaysAgo),
      last_bot_msg_at: at(0.2),
      unanswered_checkins: sc.unanswered,
      is_demo_seed: true,
      created_at: at(startAgo),
    }).select("id").single(),
  );
  const id: string = person.id;

  const goals: { id: string }[] = must(
    await sb.from("goals").insert(
      GOALS[r.id].map((title) => ({ person_id: id, title, due_at: at(-r.renewalInDays), created_at: at(startAgo) })),
    ).select("id"),
  );
  must(
    await sb.from("steps").insert(sc.statuses.map((status, i) => ({
      person_id: id,
      goal_id: goals[i < 3 ? 0 : 1].id,
      plan_step_id: r.actionPlan[i].id,
      title: r.actionPlan[i].title,
      status,
      blocker: status === "stuck" ? sc.blocker : null,
    }))),
  );

  const talk = sc.dialog.slice(0, sc.dialog.length - sc.unanswered);
  const talkTimes = spread(talk.length, startAgo, sc.lastUserDaysAgo);
  const checkinTimes = spread(sc.unanswered, sc.lastUserDaysAgo - 0.3, 0.2);
  must(
    await sb.from("messages").insert([
      ...talk.map((l, i) => ({ person_id: id, role: l.role, text: l.text, channel: "web", created_at: at(talkTimes[i]) })),
      ...sc.dialog.slice(talk.length).map((l, i) => ({
        person_id: id,
        role: l.role,
        text: l.text,
        channel: "web",
        created_at: at(checkinTimes[i]),
      })),
    ]),
  );
  must(
    await sb.from("checkins").insert([
      { person_id: id, kind: "weekly", sent_at: at(talkTimes[3] ?? startAgo), replied_at: at(talkTimes[3] ?? startAgo) },
      ...checkinTimes.map((t) => ({ person_id: id, kind: "weekly", sent_at: at(t) })),
    ]),
  );

  const doneTimes = spread(sc.statuses.length, startAgo - 1, sc.lastUserDaysAgo);
  const traces: Record<string, unknown>[] = sc.statuses.flatMap((status, i) =>
    status === "todo" ? [] : [{
      person_id: id,
      kind: "tool",
      tool: "mark_step",
      args: { plan_step_id: r.actionPlan[i].id, status, ...(status === "stuck" ? { blocker: sc.blocker } : {}) },
      validation: "ok",
      result: { plan_step_id: r.actionPlan[i].id, status },
      created_at: at(doneTimes[i]),
    }]
  );
  if (sc.flagReason) {
    traces.push({
      person_id: id,
      kind: "tool",
      tool: "flag_curator",
      args: { reason: sc.flagReason, priority: 2 },
      validation: "ok",
      result: { alert_id: 0 },
      created_at: at(sc.lastUserDaysAgo),
    });
  }
  if (traces.length) must(await sb.from("agent_traces").insert(traces));

  const risk = await recomputeRisk(new SupabaseStore(sb), id, now);
  if (risk.flag !== "none") {
    must(
      await sb.from("curator_alerts").insert({
        person_id: id,
        reason: risk.reasons.join("; "),
        priority: risk.flag === "red" ? 3 : 2,
        draft: curatorDraft(r.person.name),
      }),
    );
  }
}

export async function seedDemo(sb: DB): Promise<void> {
  const cfg = await getConfig(sb);
  const now = new Date();
  must(await sb.from("people").delete().eq("is_demo_seed", true));
  await upsertReports(sb, REPORTS);
  const seeded = REPORTS.filter((r) => r.behavior !== "new");
  const actives = seeded.filter((r) => r.behavior === "active");
  const checkinMinutes = spread(seeded.length, 1, 5);
  await Promise.all(
    seeded.map((r, i) => seedPerson(sb, r, actives.indexOf(r), dayMs(cfg), now, shift(now, checkinMinutes[i] * 60_000))),
  );
}
