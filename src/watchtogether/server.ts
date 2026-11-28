import { existsSync } from "node:fs";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { healthStatus } from "../health.js";
import { logger } from "../logger.js";
import { registerAuth } from "./auth.js";
import { sourceOf, pageUrl, thumbUrl } from "./media.js";
import { roomsReply } from "./roomsApi.js";
import { wrappedReply } from "./wrappedApi.js";
import { attachSocket } from "./ws.js";

const WEB_DIST = path.resolve(process.cwd(), "web/dist");

export async function startServer(port: number): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  // The whole session goes out on every change, and a long queue is very
  // repetitive JSON: compressed it shrinks several times over.
  await app.register(websocket, { options: { perMessageDeflate: true } });
  // 503 while the Discord connection is down, so Docker shows the container as unhealthy.
  app.get("/health", async (_req, reply) => {
    const status = healthStatus();
    return reply.code(status.ok ? 200 : 503).send(status);
  });
  app.get("/ws", { websocket: true }, (socket) => attachSocket(socket));
  // SoundCloud and Vimeo tracks' stills and pages, for the site (YouTube's it builds itself).
  app.get<{ Params: { id: string } }>("/media/:id/thumb", async (req, reply) => {
    const url = sourceOf(req.params.id) === "youtube" ? undefined : thumbUrl(req.params.id);
    if (!url) return reply.code(404).send({ error: "not found" });
    return reply.header("cache-control", "public, max-age=86400").redirect(url);
  });
  app.get<{ Params: { id: string } }>("/media/:id/open", async (req, reply) => {
    if (sourceOf(req.params.id) === "youtube") return reply.code(404).send({ error: "not found" });
    return reply.redirect(pageUrl(req.params.id));
  });

  // A Wrapped page's data; POST so the browser's join tokens stay out of URLs and logs.
  app.post("/api/wrapped", async (req, reply) => {
    const { status, body } = await wrappedReply(req.body);
    return reply.code(status).header("cache-control", "no-store").send(body);
  });

  // Signing in with Discord, and the signed-in start page's rooms (POST: the token stays out of URLs).
  registerAuth(app);
  app.post("/api/rooms", async (req, reply) => {
    const { status, body } = await roomsReply(req.body);
    return reply.code(status).header("cache-control", "no-store").send(body);
  });

  if (existsSync(path.join(WEB_DIST, "index.html"))) {
    await app.register(fastifyStatic, { root: WEB_DIST, wildcard: false });
    // SPA fallback: the session id lives in the URL hash, so any GET serves the app.
    app.setNotFoundHandler((req, reply) => {
      if (req.method !== "GET") return reply.code(404).send({ error: "not found" });
      return reply.sendFile("index.html");
    });
  } else {
    logger.info({ distPath: WEB_DIST }, "web/dist not built — skipping static serving");
  }

  await app.listen({ port, host: "0.0.0.0" });
  logger.info({ port: (app.server.address() as { port: number }).port }, "server: listening");
  return app;
}
