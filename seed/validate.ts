type Factor = { code: string; name: string; percent: number; low: string; high: string };
type Report = {
  id: string;
  person: { name: string; age: number; city: string; tariff: "Для себя"; situation: string };
  factors: Factor[];
  strengths: string[];
  values: string[];
  motivation: string[];
  careerProfile: { title: string; fit: number; why: string }[];
  actionPlan: { id: string; title: string; hint: string }[];
  nextSteps: string[];
  behavior: "active" | "fading" | "negative" | "stuck" | "silent" | "new";
  renewalInDays: number;
};

const CODES = ["A", "B", "C", "E", "F", "G", "H", "I", "L", "M", "N", "O", "Q1", "Q2", "Q3", "Q4"];
const BEHAVIORS = ["active", "fading", "negative", "stuck", "silent", "new"];
const errors: string[] = [];
const isStr = (v: unknown) => typeof v === "string" && v.trim() !== "";
const inRange = (v: unknown, min: number, max: number) => typeof v === "number" && v >= min && v <= max;

function check(r: Report, file: string) {
  const e = (m: string) => errors.push(`${file}: ${m}`);
  if (!isStr(r.id)) e("id");
  const p = r.person;
  if (!p || !isStr(p.name) || !inRange(p.age, 14, 99) || !isStr(p.city) || p.tariff !== "Для себя" || !isStr(p.situation)) e("person");
  if (!Array.isArray(r.factors) || r.factors.length !== 16) e("factors: нужно ровно 16");
  else {
    const codes = r.factors.map((f) => f.code);
    if (new Set(codes).size !== 16 || !CODES.every((c) => codes.includes(c))) e("factors: коды не совпадают с A,B,C,E,F,G,H,I,L,M,N,O,Q1–Q4");
    for (const f of r.factors) {
      if (!inRange(f.percent, 0, 100)) e(`factor ${f.code}: percent вне 0–100`);
      if (!isStr(f.name) || !isStr(f.low) || !isStr(f.high)) e(`factor ${f.code}: пустые тексты`);
    }
  }
  const lens: [string, unknown, number, number][] = [
    ["strengths", r.strengths, 4, 6], ["values", r.values, 3, 5], ["motivation", r.motivation, 2, 4],
    ["careerProfile", r.careerProfile, 3, 5], ["actionPlan", r.actionPlan, 6, 8],
  ];
  for (const [n, a, min, max] of lens) {
    if (!Array.isArray(a) || a.length < min || a.length > max) e(`${n}: нужно ${min}–${max}`);
  }
  if (!Array.isArray(r.nextSteps) || r.nextSteps.length === 0) e("nextSteps пуст");
  for (const c of r.careerProfile ?? []) if (!isStr(c.title) || !inRange(c.fit, 0, 100) || !isStr(c.why)) e(`careerProfile: ${c.title}`);
  const ids = (r.actionPlan ?? []).map((s) => s.id);
  if (new Set(ids).size !== ids.length) e("actionPlan: id не уникальны");
  ids.forEach((id, i) => { if (id !== `s${i + 1}`) e(`actionPlan: ожидался s${i + 1}, а не ${id}`); });
  for (const s of r.actionPlan ?? []) if (!isStr(s.title) || !isStr(s.hint)) e(`actionPlan ${s.id}: пустые тексты`);
  if (!BEHAVIORS.includes(r.behavior)) e("behavior");
  if (!inRange(r.renewalInDays, 1, 25)) e("renewalInDays вне 1–25");
}

const dir = new URL("./reports/", import.meta.url);
const reports: Report[] = [];
for (const f of Deno.readDirSync(dir)) {
  if (!f.name.endsWith(".json")) continue;
  const r = JSON.parse(Deno.readTextFileSync(new URL(f.name, dir)));
  check(r, f.name);
  reports.push(r);
}
const ids = reports.map((r) => r.id);
if (new Set(ids).size !== ids.length) errors.push("id отчётов не уникальны");

if (errors.length) {
  console.error(errors.join("\n"));
  Deno.exit(1);
}
console.log(`ОК: ${reports.length} отчётов`);
