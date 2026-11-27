import "dotenv/config";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { bridge } from "./bridge/index.js";
import { authRoutes } from "./routes/auth.js";
import { userRoutes } from "./routes/users.js";
import { accessRoutes } from "./routes/access.js";
import { logRoutes } from "./routes/logs.js";
import { initRealtime } from "./realtime.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = Fastify({ logger: true });

app.addContentTypeParser(
  "application/json",
  { parseAs: "string" },
  (_req, body, done) => {
    if (!body || body === "") return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(err as Error, undefined);
    }
  }
);

await app.register(rateLimit, { global: false });

await app.register(cors, {
  origin: [
    "http://localhost:5173", 
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://127.0.0.1:3000"
  ],
  credentials: false,
});

await app.register(helmet, {
  contentSecurityPolicy: false,
});

// API Routes
app.get("/api/health", async () => ({ ok: true }));
app.get("/api/bridge/health", async () => bridge.health());
app.post("/api/bridge/capture", async () => bridge.capture());

await app.register(authRoutes, { prefix: "/api" });
await app.register(userRoutes, { prefix: "/api" });
await app.register(accessRoutes, { prefix: "/api" });
await app.register(logRoutes, { prefix: "/api" });

// Serve the React Frontend (Production Build)
await app.register(fastifyStatic, {
  root: path.join(__dirname, "../../web/dist"), 
  wildcard: false,
  // Do NOT add a custom setHeaders here. Let Fastify handle the MIME types.
});

// Handle React Router (Fallback to index.html for frontend routes ONLY)
app.setNotFoundHandler((req, res) => {
  if (
    req.raw.url?.startsWith("/api") || 
    req.raw.url?.startsWith("/socket.io") ||
    req.raw.url?.includes(".") 
  ) {
    res.status(404).send({ error: "Not found" });
  } else {
    res.sendFile("index.html");
  }
});

await app.ready();

initRealtime(app.server);

app.listen({ port: 3000, host: "127.0.0.1" }).then(() => {
  console.log("API + WebSocket listening on http://127.0.0.1:3000");
});