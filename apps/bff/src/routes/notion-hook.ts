import { ConfirmNotionChangesRequest, type NotionHookDto } from "@clawdesk/shared";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { NotionHookService } from "../sources/notion-hook.js";
import { panelOrigin } from "./sources.js";

/** Called by Notion and by the agent, neither of which has a panel session: the secret key in the address is the pass. */
const HOOK_PREFIX = "/api/hooks/";

export function registerNotionHookRoutes(app: FastifyInstance, deps: { db: Db }): void {
  const hook = new NotionHookService(deps.db);

  app.get("/api/sources/notion/hook", async (request): Promise<NotionHookDto> => hook.state(panelOrigin(request), request.socket.localPort ?? 8080));
  app.post("/api/sources/notion/hook", async (request): Promise<NotionHookDto> => {
    hook.enable();
    return hook.state(panelOrigin(request), request.socket.localPort ?? 8080);
  });
  app.delete("/api/sources/notion/hook", async (): Promise<NotionHookDto> => {
    hook.disable();
    return { enabled: false };
  });

  // Own scope: the signature covers the raw bytes, so here JSON is not parsed by Fastify.
  app.register(async (scope) => {
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 256 * 1024 }, (_request, body, done) => done(null, body));

    scope.post<{ Params: { key: string } }>(`${HOOK_PREFIX}notion/:key`, async (request, reply) => {
      const signature = request.headers["x-notion-signature"];
      const status = hook.receive(request.params.key, Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0), typeof signature === "string" ? signature : undefined);
      return reply.status(status).send({ ok: status === 200 });
    });
    scope.get<{ Params: { key: string } }>(`${HOOK_PREFIX}notion/:key/changes`, async (request, reply) => hook.changes(request.params.key) ?? reply.status(404).send({ ok: false }));
    scope.post<{ Params: { key: string } }>(`${HOOK_PREFIX}notion/:key/changes`, async (request, reply) => {
      let body: unknown;
      try { body = JSON.parse(String(request.body)); } catch { return reply.status(400).send({ ok: false }); }
      const ok = hook.confirm(request.params.key, ConfirmNotionChangesRequest.parse(body).until);
      return reply.status(ok ? 200 : 404).send({ ok });
    });
  });
}
