import { type Store, UniqueViolation } from "./db.ts";
import type { Alert } from "./types.ts";

export const CRISIS_PRIORITY = 100;

const mergeReasons = (a: string, b: string) => [...new Set([...a.split("; "), ...b.split("; ")])].join("; ");

export async function raiseAlert(
  store: Store,
  personId: string,
  reason: string,
  priority: number,
  draft: string | null,
): Promise<{ id: number; created: boolean }> {
  const open = await store.latestNewAlert(personId);
  if (!open) {
    try {
      return { id: await store.addAlert(personId, reason, priority, draft), created: true };
    } catch (e) {
      if (!(e instanceof UniqueViolation)) throw e;
      return raiseAlert(store, personId, reason, priority, draft);
    }
  }
  const patch: Partial<Pick<Alert, "reason" | "priority" | "draft">> = {
    reason: mergeReasons(open.reason, reason),
    priority: Math.max(open.priority, priority),
  };
  if (draft && priority >= open.priority) patch.draft = draft;
  await store.updateAlert(open.id, patch);
  return { id: open.id, created: false };
}
