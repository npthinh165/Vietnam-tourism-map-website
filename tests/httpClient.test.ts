import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { ApiError, request } from "../src/services/httpClient.ts";

test("reads recover from Render cold-start gateway responses", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const statuses = [502, 503, 504, 200];
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    const status = statuses.shift()!;
    return new Response(status === 200 ? '{"status":"ok"}' : "Waking up", {
      status,
    });
  });
  const pending = request("/health");
  for (let i = 0; i < 3; i++) {
    await setImmediate();
    t.mock.timers.tick(3000);
  }
  assert.deepEqual(await pending, { status: "ok" });
  assert.equal(fetch.mock.callCount(), 4);
});

test("POST failures are never replayed", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("Unavailable", { status: 503 }),
  );
  await assert.rejects(
    request("/auth/signup", { method: "POST", body: {} }),
    (error: ApiError) => error.status === 503,
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test("validation failures are not retried", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "Invalid input" }, { status: 400 }),
  );
  await assert.rejects(
    request("/v1/places"),
    (error: ApiError) => error.status === 400,
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test("aborting a read cancels its pending retry", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("Unavailable", { status: 502 }),
  );
  const controller = new AbortController();
  const pending = request("/health", { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await setImmediate();
  controller.abort();
  await rejected;
  assert.equal(fetch.mock.callCount(), 1);
});

test("read retries stop at the total cold-start deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("Unavailable", { status: 503 }),
  );
  const pending = request("/health");
  const rejected = assert.rejects(
    pending,
    (error: ApiError) =>
      error.status === 0 && error.message.includes("thời gian chờ"),
  );
  await setImmediate();
  t.mock.timers.tick(90000);
  await rejected;
  assert.equal(fetch.mock.callCount(), 1);
});
