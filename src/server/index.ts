import { resolve } from "node:path";

import express from "express";

import { createSitegeistApp } from "./app.js";

const development = process.env.NODE_ENV !== "production";
const port = Number(process.env.SITEGEIST_PORT ?? process.env.PORT ?? 4173);
const host =
  process.env.SITEGEIST_HOST ?? (development ? "127.0.0.1" : "0.0.0.0");
const { app } = createSitegeistApp({ development });

let closeDevelopmentServer: (() => Promise<void>) | undefined;

if (development) {
  const { createServer: createViteServer } = await import("vite");
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: "spa",
  });
  app.use(vite.middlewares);
  closeDevelopmentServer = () => vite.close();
} else {
  const clientDir = resolve("dist/client");
  app.use(express.static(clientDir));
  app.use((request, response, next) => {
    if (request.method !== "GET" || !request.accepts("html")) {
      next();
      return;
    }
    response.sendFile(resolve(clientDir, "index.html"));
  });
}

const server = app.listen(port, host, () => {
  console.log(`Sitegeist is running at http://${host}:${port}`);
});

async function shutdown(): Promise<void> {
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => {
      if (error) {
        rejectClose(error);
      } else {
        resolveClose();
      }
    });
  });
  await closeDevelopmentServer?.();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void shutdown().finally(() => process.exit(0));
  });
}
