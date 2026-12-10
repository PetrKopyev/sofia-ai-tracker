const API = "https://ruuhqebefwscsrljaktj.supabase.co/functions/v1/curator-api";
const POLL_MS = 4000;

const hashToken = new URLSearchParams(location.hash.slice(1)).get("t");
if (hashToken) {
  sessionStorage.setItem("curatorToken", hashToken);
  history.replaceState(null, "", location.pathname + location.search);
}
const token = sessionStorage.getItem("curatorToken");

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const state = {
  selected: null,
  rows: new Map(),
  flags: new Map(),
  firstLoad: true,
  filter: "all",
  people: [],
  card: { id: null, parts: {}, alertId: null, dirty: false },
};

class AuthError extends Error {}

async function api(path, body) {
  const res = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) throw new AuthError();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Ошибка ${res.status}`);
  return data;
}

function showGate() {
  $("app").hidden = true;
  $("gate").hidden = false;
  document.querySelector(".actions").hidden = true;
}

let toastTimer;
function toast(text, bad = false) {
  const t = $("toast");
  t.textContent = text;
  t.classList.toggle("bad", bad);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3500);
}

function fail(e) {
  if (e instanceof AuthError) return showGate();
  toast(e.message || "Не получилось связаться с сервером", true);
}

const pad = (n) => String(n).padStart(2, "0");
function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${hm}`;
}
function ago(iso) {
  if (!iso) return "ещё не писал";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (min < 1) return "только что";
  if (min < 60) return `${min} мин назад`;
  if (min < 60 * 24) return `${Math.round(min / 60)} ч назад`;
  return `${Math.round(min / 60 / 24)} дн. назад`;
}
const daysText = (n) => (n === 0 ? "продление сегодня" : `продление через ${n} дн.`);
const FLAG_TEXT = { red: "высокий риск", yellow: "средний риск", none: "без риска" };
const CHANNEL_TEXT = { telegram: "Telegram", web: "веб-чат" };
const channelBadge = (c) =>
  c ? `<span class="chip channel ${c}">${c === "telegram" ? "✈ Telegram" : "веб"}</span>` : "";
const liveBadge = (p) => (p.is_demo === false ? `<span class="chip live">живой</span>` : `<span class="chip demo">демо</span>`);
const displayName = (p) => (p.is_demo === false && p.tg_name ? `${p.name} · ${p.tg_name}` : p.name);
const FILTERS = { all: () => true, live: (p) => p.is_demo === false, demo: (p) => p.is_demo !== false };

function rowHtml(p) {
  const pct = p.progress.total ? Math.round((p.progress.done / p.progress.total) * 100) : 0;
  return `
    <span class="flag ${p.risk_flag}" title="${FLAG_TEXT[p.risk_flag]}"></span>
    <div class="row-main">
      <div class="row-top">
        <span class="name">${esc(displayName(p))}</span>
        <span class="renew ${p.days_to_renewal <= 3 ? "soon" : ""}">${daysText(p.days_to_renewal)}</span>
      </div>
      <div class="badges">
        ${liveBadge(p)}${channelBadge(p.channel)}
        ${p.has_draft ? `<span class="chip draft">черновик готов</span>` : ""}
      </div>
      <div class="situation">${esc(p.situation)}</div>
      <div class="row-bottom">
        <div class="bar" title="Шагов выполнено: ${p.progress.done} из ${p.progress.total}"><i style="width:${pct}%"></i></div>
        <span class="steps-count">${p.progress.done}/${p.progress.total}</span>
        <span class="reason">${esc(p.reasons[0] ?? "Всё по плану")}</span>
      </div>
    </div>`;
}

function renderQueue(all) {
  state.people = all;
  const people = all.filter(FILTERS[state.filter]);
  const list = $("rows");
  const seen = new Set();
  people.forEach((p, i) => {
    seen.add(p.id);
    let entry = state.rows.get(p.id);
    if (!entry) {
      const li = document.createElement("li");
      li.className = "row";
      li.tabIndex = 0;
      li.addEventListener("click", () => select(p.id));
      li.addEventListener("keydown", (e) => e.key === "Enter" && select(p.id));
      entry = { li, html: "" };
      state.rows.set(p.id, entry);
    }
    const html = rowHtml(p);
    if (html !== entry.html) {
      entry.li.innerHTML = html;
      entry.html = html;
    }
    entry.li.classList.toggle("active", p.id === state.selected);
    entry.li.classList.toggle("is-red", p.risk_flag === "red");
    const prev = state.flags.get(p.id);
    if (!state.firstLoad && p.risk_flag === "red" && prev !== "red") {
      entry.li.classList.remove("flash");
      void entry.li.offsetWidth;
      entry.li.classList.add("flash");
      setTimeout(() => entry.li.classList.remove("flash"), 3000);
    }
    state.flags.set(p.id, p.risk_flag);
    if (list.children[i] !== entry.li) list.insertBefore(entry.li, list.children[i] ?? null);
  });
  for (const [id, entry] of state.rows) {
    if (!seen.has(id)) {
      entry.li.remove();
      state.rows.delete(id);
      state.flags.delete(id);
    }
  }
  list.querySelector(".empty-row")?.remove();
  if (!people.length) {
    list.innerHTML = `<li class="empty-row">${
      all.length ? "В этом списке никого." : "В очереди пока никого. Нажмите «Сбросить демо», чтобы загрузить демо-людей."
    }</li>`;
  }
  state.firstLoad = false;
  $("updated").textContent = `обновлено в ${fmtTime(new Date().toISOString())}`;
}

$("filter").addEventListener("click", (e) => {
  const f = e.target.closest("[data-filter]")?.dataset.filter;
  if (!f) return;
  state.filter = f;
  $("filter").querySelectorAll(".pill").forEach((b) => b.classList.toggle("active", b.dataset.filter === f));
  renderQueue(state.people);
});

async function loadQueue() {
  try {
    const { people } = await api("/queue");
    renderQueue(people);
  } catch (e) {
    fail(e);
  }
}

const STATUS_TEXT = { todo: "не начат", doing: "в работе", done: "сделан", stuck: "застрял" };
const ROLE_TEXT = { user: "Человек", bot: "Трекер", curator: "Куратор", system: "Система" };
const VALID_TEXT = { ok: "принято", rejected: "отклонено", error: "ошибка", "n/a": "" };

function shortArgs(args) {
  if (!args) return "";
  const s = Object.entries(args)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
  return s.length > 140 ? s.slice(0, 140) + "…" : s;
}

function headHtml(d) {
  const p = d.person;
  const r = d.report;
  return `
    <button class="back" data-act="back">← Очередь</button>
    <div class="card-title">
      <span class="flag ${p.risk_flag}"></span>
      <h2>${esc(p.display_name)}</h2>
      ${liveBadge({ is_demo: p.is_demo })}
      <span class="score">риск ${p.risk_score}</span>
    </div>
    <div class="meta">
      ${r ? `<span>Тариф «${esc(r.tariff)}»</span><span>${esc(r.age)} лет, ${esc(r.city)}</span>` : ""}
      <span class="${p.days_to_renewal <= 3 ? "soon" : ""}">${daysText(p.days_to_renewal)}</span>
      ${p.channel ? `<span>${channelBadge(p.channel)}</span>` : ""}
      ${p.tg_name ? `<span>${esc(p.tg_name)}</span>` : ""}
    </div>
    ${r ? `<p class="situation-full">${esc(r.situation)}</p>` : ""}`;
}

function whyHtml(d) {
  const reasons = d.person.risk_reasons;
  return `<h3>Почему в зоне риска</h3>${
    reasons.length
      ? `<ul class="reasons">${reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
      : `<p class="muted">Причин для беспокойства нет.</p>`
  }`;
}

function goodHtml(d) {
  const good = d.person.positives ?? [];
  return good.length ? `<h3>Что идёт хорошо</h3><ul class="positives">${good.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
}

function planHtml(d) {
  const goals = d.goals.length
    ? `<ul class="goals">${d.goals.map((g) => `<li>${esc(g.title)}</li>`).join("")}</ul>`
    : `<p class="muted">Цели ещё не выбраны.</p>`;
  const steps = d.steps.length
    ? `<ul class="steps">${d.steps.map((s) => `
        <li class="step ${s.status}">
          <span class="check" aria-hidden="true">${s.status === "done" ? "✓" : s.status === "stuck" ? "!" : ""}</span>
          <div>
            <div class="step-title">${esc(s.title)}</div>
            <div class="step-status">${STATUS_TEXT[s.status]}${s.blocker ? ` · мешает: ${esc(s.blocker)}` : ""}</div>
          </div>
        </li>`).join("")}</ul>`
    : `<p class="muted">Шагов пока нет.</p>`;
  return `<h3>Цели</h3>${goals}<h3>Шаги плана</h3>${steps}`;
}

function chatHtml(d) {
  if (!d.messages.length) return `<p class="muted">Переписки пока нет.</p>`;
  return d.messages
    .map((m) => `
      <div class="msg ${m.role}">
        <div class="msg-head">${ROLE_TEXT[m.role]} · ${fmtTime(m.created_at)}</div>
        <div class="msg-text">${esc(m.text)}</div>
      </div>`)
    .join("");
}

function tracesHtml(d) {
  if (!d.traces.length) return `<p class="muted">Агент ещё ничего не решал.</p>`;
  return `<ul class="traces">${d.traces.map((t) => `
    <li class="trace ${t.kind} ${t.validation}">
      <span class="t-time">${fmtTime(t.created_at)}</span>
      <span class="t-tool">${esc(t.kind === "safety" ? "safety" : t.tool ?? t.kind)}</span>
      <span class="t-val">${VALID_TEXT[t.validation] ?? ""}</span>
      <span class="t-args">${esc(shortArgs(t.args))}</span>
      ${t.reason ? `<span class="t-reason">${esc(t.reason)}</span>` : ""}
    </li>`).join("")}</ul>`;
}

function cardSkeleton() {
  $("card").innerHTML = `
    <div class="card-head" data-part="head"></div>
    <div class="card-body">
      <div class="col">
        <section class="panel why" data-part="why"></section>
        <section class="panel good" data-part="good"></section>
        <section class="panel draft-panel">
          <h3>Черновик сообщения</h3>
          <div data-part="draft"></div>
        </section>
        <section class="panel">
          <h3>Переписка</h3>
          <div class="chat" data-part="chat"></div>
        </section>
      </div>
      <div class="col">
        <section class="panel" data-part="plan"></section>
        <section class="panel">
          <h3>Решения агента</h3>
          <div class="trace-wrap" data-part="traces"></div>
        </section>
      </div>
    </div>`;
}

function setPart(name, html) {
  if (state.card.parts[name] === html) return;
  state.card.parts[name] = html;
  const el = $("card").querySelector(`[data-part="${name}"]`);
  if (name === "chat") {
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    el.innerHTML = html;
    if (atBottom) el.scrollTop = el.scrollHeight;
  } else {
    const top = el.scrollTop;
    el.innerHTML = html;
    el.scrollTop = top;
  }
}

function renderDraft(alert) {
  const el = $("card").querySelector('[data-part="draft"]');
  const id = alert?.id ?? null;
  if (id !== state.card.alertId && alert && state.card.alertId && state.card.dirty && el.childElementCount) {
    el.querySelector(".newsig").hidden = false;
    return;
  }
  if (id === state.card.alertId && el.childElementCount) {
    if (alert && !state.card.dirty && $("draft").value !== (alert.draft ?? "")) $("draft").value = alert.draft ?? "";
    return;
  }
  state.card.alertId = id;
  state.card.dirty = false;
  if (!alert) {
    el.innerHTML = `<p class="muted">Новых сигналов нет. Когда трекер заметит риск, здесь появится черновик от ИИ.</p>`;
    return;
  }
  el.innerHTML = `
    <div class="newsig" hidden>
      <span>Пришёл новый сигнал — обновить черновик?</span>
      <button class="btn primary" data-act="refresh">Обновить</button>
    </div>
    <p class="alert-reason">${esc(alert.reason)}</p>
    <textarea id="draft" rows="6" maxlength="2000" placeholder="Напишите сообщение от своего имени"></textarea>
    <div class="draft-foot">
      <span class="hint">ИИ подготовил текст, решение за вами: поправьте и отправьте или отклоните.</span>
      <span class="counter" id="counter"></span>
    </div>
    <div class="draft-actions">
      <button class="btn primary" data-act="send">Отправить</button>
      <button class="btn ghost" data-act="dismiss">Отклонить</button>
    </div>`;
  const ta = $("draft");
  ta.value = alert.draft ?? "";
  const count = () => ($("counter").textContent = `${ta.value.length} / 2000`);
  count();
  ta.addEventListener("input", () => {
    state.card.dirty = true;
    count();
  });
}

function renderCard(d) {
  if (state.card.id !== d.person.id) {
    cardSkeleton();
    state.card = { id: d.person.id, parts: {}, alertId: undefined, dirty: false };
  }
  setPart("head", headHtml(d));
  setPart("why", whyHtml(d));
  setPart("good", goodHtml(d));
  setPart("plan", planHtml(d));
  setPart("chat", chatHtml(d));
  setPart("traces", tracesHtml(d));
  renderDraft(d.alerts.find((a) => a.status === "new"));
}

async function loadCard() {
  if (!state.selected) return;
  const id = state.selected;
  try {
    const d = await api(`/person/${id}`);
    if (state.selected === id) renderCard(d);
  } catch (e) {
    fail(e);
  }
}

function select(id) {
  state.selected = id;
  for (const [pid, entry] of state.rows) entry.li.classList.toggle("active", pid === id);
  document.body.classList.add("card-open");
  window.scrollTo(0, 0);
  if (state.card.id !== id) {
    state.card = { id: null, parts: {}, alertId: undefined, dirty: false };
    $("card").innerHTML = `<div class="empty">Загружаю карточку…</div>`;
  }
  loadCard();
}

$("card").addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act) return;
  if (act === "back") {
    document.body.classList.remove("card-open");
    return;
  }
  if (act === "refresh") {
    state.card.alertId = undefined;
    state.card.dirty = false;
    loadCard();
    return;
  }
  const alertId = state.card.alertId;
  const btns = $("card").querySelectorAll(".draft-actions .btn");
  btns.forEach((b) => (b.disabled = true));
  try {
    if (act === "send") {
      const text = $("draft").value.trim();
      if (!text) throw new Error("Сообщение пустое");
      await api(`/alerts/${alertId}/send`, { text });
      toast("Сообщение отправлено");
    } else {
      await api(`/alerts/${alertId}/dismiss`, {});
      toast("Сигнал отклонён");
    }
    state.card.alertId = undefined;
    await Promise.all([loadCard(), loadQueue()]);
  } catch (err) {
    fail(err);
    btns.forEach((b) => (b.disabled = false));
  }
});

async function action(btn, path, done) {
  btn.disabled = true;
  try {
    const res = await api(path, {});
    toast(typeof done === "function" ? done(res) : done);
    await Promise.all([loadQueue(), loadCard()]);
  } catch (e) {
    fail(e);
  } finally {
    btn.disabled = false;
  }
}

$("reset").addEventListener("click", (e) => {
  if (!confirm("Сбросить демо? Переписка и прогресс демо-людей вернутся к исходным.")) return;
  state.selected = null;
  state.card = { id: null, parts: {}, alertId: null, dirty: false };
  document.body.classList.remove("card-open");
  $("card").innerHTML = `<div class="empty">Выберите человека слева, чтобы увидеть, почему он в зоне риска, и ответить ему.</div>`;
  action(e.currentTarget, "/demo/reset", "Демо сброшено");
});
$("tick").addEventListener("click", (e) => action(e.currentTarget, "/demo/tick", (r) =>
  r.processed === undefined ? "Чек-ин запущен" : `Чек-ин: обработано ${r.processed}, новых сигналов ${r.alerts ?? 0}`));

if (!token) showGate();
else {
  $("app").hidden = false;
  loadQueue();
  setInterval(loadQueue, POLL_MS);
  setInterval(loadCard, POLL_MS);
}
