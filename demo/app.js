const API = "https://ruuhqebefwscsrljaktj.supabase.co/functions/v1/web-chat";
const POLL_MS = 5000;
const ROLE = { user: "Вы", bot: "Трекер Sofia AI", curator: "Куратор" };

const $ = (id) => document.getElementById(id);
const store = {
  get: (id) => localStorage.getItem(`sofia-session-${id}`),
  set: (id, s) => localStorage.setItem(`sofia-session-${id}`, s),
  del: (id) => localStorage.removeItem(`sofia-session-${id}`),
};

const state = { persona: null, session: null, personas: [], waiting: false, shown: "" };
let pollTimer = null;
let toastTimer = null;

async function api(path, body) {
  const res = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Ошибка ${res.status}`), { status: res.status });
  return data;
}

function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 5000);
}

function bubble(role, text) {
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  const head = document.createElement("div");
  head.className = "msg-head";
  head.textContent = ROLE[role] ?? role;
  const body = document.createElement("div");
  body.className = "msg-text";
  body.textContent = text;
  el.append(head, body);
  return el;
}

function render(messages) {
  const key = JSON.stringify(messages.map((m) => [m.role, m.text, m.created_at]));
  if (key === state.shown) return;
  state.shown = key;
  const box = $("messages");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  box.replaceChildren(...messages.map((m) => bubble(m.role, m.text)));
  if (state.waiting) box.append(typingBubble());
  if (atBottom) box.scrollTop = box.scrollHeight;
}

function typingBubble() {
  const el = bubble("bot", "печатает…");
  el.classList.add("typing");
  return el;
}

function setWaiting(on) {
  state.waiting = on;
  $("send").disabled = on;
  const box = $("messages");
  box.querySelector(".typing")?.remove();
  if (on) {
    box.append(typingBubble());
    box.scrollTop = box.scrollHeight;
  }
}

async function loadHistory() {
  if (!state.session || state.waiting) return;
  try {
    const { messages } = await api(`/history?session=${state.session}`);
    if (!state.waiting) render(messages);
  } catch (e) {
    if (e.status === 404) {
      store.del(state.persona.id);
      openPicker(true);
    }
  }
}

function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(loadHistory, POLL_MS);
}

function showChat(persona) {
  state.persona = persona;
  state.shown = "";
  $("who-name").textContent = `${persona.name}, ${persona.age}`;
  $("who-sub").textContent = `${persona.city} · ${persona.situation}`;
  $("messages").replaceChildren();
  $("pick").hidden = true;
  $("chat").hidden = false;
  $("input").focus();
}

function openPicker(expired = false) {
  clearInterval(pollTimer);
  state.session = null;
  state.persona = null;
  $("chat").hidden = true;
  $("pick").hidden = false;
  if (expired) toast("Сессия не найдена. Выберите человека заново.");
}

async function choose(persona, button) {
  const saved = store.get(persona.id);
  if (saved) {
    state.session = saved;
    showChat(persona);
    await loadHistory();
    if (state.session) startPolling();
    return;
  }
  button.disabled = true;
  showChat(persona);
  setWaiting(true);
  try {
    const { session, replies } = await api("/start", { persona: persona.id });
    store.set(persona.id, session);
    state.session = session;
    setWaiting(false);
    render(replies.map((text) => ({ role: "bot", text })));
    startPolling();
  } catch (e) {
    setWaiting(false);
    openPicker();
    toast(e.message);
  } finally {
    button.disabled = false;
  }
}

async function send(text) {
  const box = $("messages");
  box.append(bubble("user", text));
  state.shown = "";
  setWaiting(true);
  try {
    const { replies } = await api("/message", { session: state.session, text });
    setWaiting(false);
    const { messages } = await api(`/history?session=${state.session}`);
    render(messages.length ? messages : replies.map((t) => ({ role: "bot", text: t })));
  } catch (e) {
    setWaiting(false);
    if (e.status === 404) {
      store.del(state.persona.id);
      return openPicker(true);
    }
    toast(e.message);
    const input = $("input");
    if (!input.value) {
      input.value = text;
      input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
    }
    input.focus();
    await loadHistory();
  }
}

function renderCards(personas) {
  $("cards").replaceChildren(...personas.map((p) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "card";
    btn.type = "button";
    btn.innerHTML = '<span class="card-name"></span><span class="card-meta"></span><span class="card-situation"></span><span class="badge violet">Для себя</span>';
    btn.children[0].textContent = p.name;
    btn.children[1].textContent = `${p.age} · ${p.city}`;
    btn.children[2].textContent = p.situation;
    btn.addEventListener("click", () => choose(p, btn));
    li.append(btn);
    return li;
  }));
}

$("switch").addEventListener("click", () => openPicker());

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("input");
  const text = input.value.trim();
  if (!text || state.waiting) return;
  input.value = "";
  input.style.height = "";
  send(text);
});

$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("form").requestSubmit();
  }
});

$("input").addEventListener("input", (e) => {
  e.target.style.height = "";
  e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
});

api("/personas").then(({ personas }) => {
  state.personas = personas;
  renderCards(personas);
}).catch((e) => toast(e.message));
