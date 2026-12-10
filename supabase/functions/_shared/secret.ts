import { timingSafeEqual } from "jsr:@std/crypto@1/timing-safe-equal";

const sha256 = (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));

export async function secretEquals(given: string | null, expected: string | undefined): Promise<boolean> {
  if (!expected) return false;
  return timingSafeEqual(await sha256(given ?? ""), await sha256(expected));
}
