const PAGES_ORIGIN = Deno.env.get("PAGES_ORIGIN") ?? "https://petrkopyev.github.io";
const LOCALHOST = /^http:\/\/localhost(:\d+)?$/;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function corsHeaders(origin: string | null, allowHeaders: string): Record<string, string> {
  const local = Deno.env.get("ALLOW_LOCALHOST") === "1" && LOCALHOST.test(origin ?? "");
  if (!origin || !(origin === PAGES_ORIGIN || local)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": allowHeaders,
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}
