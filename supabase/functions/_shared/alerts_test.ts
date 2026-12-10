import { assertEquals } from "jsr:@std/assert@1";
import { raiseAlert } from "./alerts.ts";
import { MemoryStore } from "./memstore.ts";

Deno.test("alerts: один открытый алерт — приоритет max, причины без повторов, черновик при приоритете не ниже", async () => {
  const store = new MemoryStore();
  const { id } = await raiseAlert(store, "p", "молчит", 2, "первый");
  assertEquals(await raiseAlert(store, "p", "молчит; злится", 1, "второй"), { id, created: false });
  assertEquals(store.alerts.map((a) => [a.priority, a.reason, a.draft]), [[2, "молчит; злится", "первый"]]);
  await raiseAlert(store, "p", "застрял", 2, "третий");
  assertEquals([store.alerts[0].priority, store.alerts[0].draft], [2, "третий"]);
  await raiseAlert(store, "p", "уже без черновика", 3, null);
  assertEquals([store.alerts[0].priority, store.alerts[0].draft], [3, "третий"]);
  store.alerts[0].status = "sent";
  await raiseAlert(store, "p", "новое", 1, null);
  assertEquals(store.alerts.length, 2);
});

Deno.test("alerts: причина того же вида заменяет старую, порядок сохраняется", async () => {
  const store = new MemoryStore();
  await raiseAlert(store, "p", "Неотвеченных чек-инов: 2", 1, null);
  await raiseAlert(store, "p", "Молчит больше 3 дней", 1, null);
  await raiseAlert(store, "p", "Неотвеченных чек-инов: 3", 1, null);
  await raiseAlert(store, "p", "Молчит больше 4 дней; застрял", 1, null);
  assertEquals(store.alerts[0].reason, "Неотвеченных чек-инов: 3; Молчит больше 4 дней; застрял");
});

Deno.test("alerts: гонка на создании — уникальный индекс, алерт сливается с уже созданным", async () => {
  const store = new MemoryStore();
  const first = await raiseAlert(store, "p", "молчит", 2, null);
  const real = store.latestNewAlert.bind(store);
  let calls = 0;
  store.latestNewAlert = (id) => calls++ ? real(id) : Promise.resolve(null);
  const second = await raiseAlert(store, "p", "Кризисное сообщение", 100, "кризис");
  assertEquals([first.created, second.created, second.id], [true, false, first.id]);
  assertEquals(store.alerts.map((a) => [a.priority, a.reason, a.draft]), [[100, "молчит; Кризисное сообщение", "кризис"]]);
});

Deno.test("alerts: открытый — с наибольшим приоритетом, затем последний", async () => {
  const store = new MemoryStore();
  const id = await store.addAlert("p", "a", 3, null);
  store.alerts.push({ ...store.alerts[0], id: 99, priority: 2 });
  assertEquals((await store.latestNewAlert("p"))!.id, id);
});
