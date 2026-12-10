import { assertEquals } from "jsr:@std/assert@1";
import { secretEquals } from "./secret.ts";

Deno.test("secret: сравнение секретов", async () => {
  assertEquals(await secretEquals("abc", "abc"), true);
  assertEquals(await secretEquals("abd", "abc"), false);
  assertEquals(await secretEquals(null, "abc"), false);
  assertEquals(await secretEquals("", "abc"), false);
});

Deno.test("secret: незаданный ожидаемый секрет никогда не совпадает", async () => {
  assertEquals(await secretEquals("", ""), false);
  assertEquals(await secretEquals(null, undefined), false);
  assertEquals(await secretEquals("", undefined), false);
});
