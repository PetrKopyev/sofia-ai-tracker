import type { RiskFlag } from "./types.ts";

export type RiskInput = {
  unanswered_checkins: number;
  hours_since_user_msg: number;
  stuck_steps: number;
  done_steps: number;
  total_steps: number;
  negative_flags_7d: number;
  crisis: boolean;
};

export type RiskResult = { score: number; flag: RiskFlag; reasons: string[]; positives: string[] };

const SILENCE_HOURS = 72;

export function computeRisk(p: RiskInput): RiskResult {
  const positives: string[] = [];
  if (p.total_steps > 0 && p.done_steps / p.total_steps >= 0.5) positives.push("Больше половины плана выполнено");
  if (p.crisis) return { score: 100, flag: "red", reasons: ["Кризисное сообщение"], positives };
  let score = 0;
  const reasons: string[] = [];
  if (p.unanswered_checkins > 0) {
    score += Math.min(60, p.unanswered_checkins * 20);
    reasons.push(`Неотвеченных чек-инов: ${p.unanswered_checkins}`);
  }
  if (p.hours_since_user_msg > SILENCE_HOURS) {
    score += 15;
    reasons.push("Молчит больше 3 дней");
  }
  if (p.stuck_steps > 0) {
    score += Math.min(20, p.stuck_steps * 10);
    reasons.push(`Застрявших шагов: ${p.stuck_steps}`);
  }
  if (p.negative_flags_7d > 0) {
    score += 15;
    reasons.push("Негативные сообщения за неделю");
  }
  if (positives.length) score -= 10;
  score = Math.max(0, Math.min(100, score));
  const flag: RiskFlag = score >= 60 ? "red" : score >= 30 ? "yellow" : "none";
  return { score, flag, reasons, positives };
}

export function queuePriority(score: number, daysToRenewal: number): number {
  return score * (1 + 10 / Math.max(1, daysToRenewal));
}
