import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuthService } from "../src/auth/auth-service.js";
import { openDb } from "../src/db/client.js";
import { registerAuthRoutes } from "../src/routes/auth.js";
import { registerNotionHookRoutes } from "../src/routes/notion-hook.js";
import { NotionHookService } from "../src/sources/notion-hook.js";

const TOKEN = "secret_test";
const sign = (body: string, token = TOKEN) => `sha256=${createHmac("sha256", token).update(body).digest("hex")}`;
const event = (id: string, over: object = {}) => JSON.stringify({ type: "page.content_updated", entity: { id, type: "page" }, authors: [{ id: "u", type: "person" }], ...over });

describe("Notion webhook", () => {
  let app: FastifyInstance, closeDb: () => void, hook: NotionHookService, url: string;
  beforeEach(async () => {
    const opened = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "clawdesk-hook-")), "panel.sqlite"));
    closeDb = opened.close;
    hook = new NotionHookService(opened.db);
    app = Fastify();
    // Nobody is signed in: only the addresses with their own secret may answer.
    registerAuthRoutes(app, { auth: { check: () => null } as unknown as AuthService });
    registerNotionHookRoutes(app, { db: opened.db });
    await app.ready();
    hook.enable();
    const state = hook.state("https://panel.test", 8080);
    if (!state.enabled) throw new Error("not enabled");
    url = new URL(state.url).pathname;
  });
  afterEach(async () => { await app.close(); closeDb(); });

  const post = (body: string, signature?: string, to = url) => app.inject({ method: "POST", url: to, payload: body, headers: { "content-type": "application/json", ...(signature ? { "x-notion-signature": signature } : {}) } });
  const waiting = async () => (await app.inject(`${url}/changes`)).json() as { until: number; changes: { id: string; event: string; by: string }[] };

  it("keeps the panel's own page behind sign-in and refuses a wrong address", async () => {
    expect((await app.inject("/api/sources/notion/hook")).statusCode).toBe(401);
    expect((await app.inject({ method: "DELETE", url: "/api/sources/notion/hook" })).statusCode).toBe(401);
    expect((await post(event("a"), undefined, "/api/hooks/notion/wrong")).statusCode).toBe(404);
    expect((await app.inject("/api/hooks/notion/wrong/changes")).statusCode).toBe(404);
  });

  it("takes Notion's token, then only signed events, and never another token", async () => {
    expect((await post(event("a"), sign(event("a")))).statusCode).toBe(401);
    expect((await post(JSON.stringify({ verification_token: TOKEN }))).statusCode).toBe(200);
    expect(hook.state("https://panel.test", 8080)).toMatchObject({ token: TOKEN, verified: false });
    expect((await post(event("a"))).statusCode).toBe(401);
    expect((await post(event("a"), sign(event("a"), "other"))).statusCode).toBe(401);
    expect((await post(event("a"), sign(event("a")))).statusCode).toBe(200);
    expect(hook.state("https://panel.test", 8080)).toMatchObject({ token: null, verified: true, waiting: 1 });
    expect((await post(JSON.stringify({ verification_token: "attacker" }))).statusCode).toBe(401);
    expect((await post("not json")).statusCode).toBe(400);
  });

  it("lists a page once and forgets it only after the run confirms", async () => {
    await post(JSON.stringify({ verification_token: TOKEN }));
    for (const body of [event("a"), event("b", { authors: [{ id: "x", type: "bot" }] }), event("a", { type: "page.deleted" }), event("c", { entity: { id: "c", type: "comment" } })]) await post(body, sign(body));
    const first = await waiting();
    expect(first.changes.map((c) => [c.id, c.event, c.by])).toEqual([["b", "page.content_updated", "bot"], ["a", "page.deleted", "person"]]);
    expect((await waiting()).changes).toHaveLength(2);
    expect((await post(JSON.stringify({ until: first.until }), undefined, `${url}/changes`)).statusCode).toBe(200);
    expect((await waiting()).changes).toEqual([]);
  });

  it("turned off, the old address is dead and turning on gives a new one", async () => {
    hook.disable();
    expect(hook.state("https://panel.test", 8080)).toEqual({ enabled: false });
    expect((await post(JSON.stringify({ verification_token: TOKEN }))).statusCode).toBe(404);
    hook.enable();
    expect((await app.inject(`${url}/changes`)).statusCode).toBe(404);
  });
});
