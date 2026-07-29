import { once } from "node:events";
import { resolve } from "node:path";

import { createSitegeistApp } from "../src/server/app.js";

const { app, investigations } = createSitegeistApp({
  development: true,
  artifactDir: resolve("var/artifacts"),
});
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");

const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("데모 서버 포트를 확인하지 못했습니다.");
}

try {
  const fixtureUrl = `http://127.0.0.1:${address.port}/fixture`;
  const started = await investigations.start(fixtureUrl);
  const result = await investigations.waitForCompletion(started.id);

  console.log(`Status: ${result.status}`);
  console.log(`Target: ${result.targetUrl}`);
  console.log(
    `Experiments: ${result.experiments.length}/${result.totalCombinations}`,
  );
  console.log(`Behaviors: ${result.behaviors.length}`);
  console.log("Minimal trigger:");
  for (const condition of result.minimalTrigger ?? []) {
    console.log(`- ${condition.key} = ${String(condition.value)}`);
  }

  if (result.status !== "completed" || !result.minimalTrigger) {
    process.exitCode = 1;
    if (result.error) {
      console.error(result.error);
    }
  }
} finally {
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => {
      if (error) {
        rejectClose(error);
      } else {
        resolveClose();
      }
    });
  });
}
