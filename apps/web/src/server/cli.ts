import { startCompanionProxy } from "./companion-proxy.js";

const port = Number(process.env.SURGE_COMPANION_PORT ?? "6179");
const host = process.env.SURGE_COMPANION_HOST ?? "127.0.0.1";
const allowedOrigin =
  process.env.SURGE_COMPANION_ORIGIN ?? "http://localhost:5173";

const instance = await startCompanionProxy({
  host,
  port,
  allowedOrigin,
});

console.info(
  `Surge Dashboard Companion Proxy listening on http://${instance.host}:${instance.port}`,
);
console.info(`Allowed Origin: ${instance.allowedOrigin}`);
console.info(`X-Companion-Token: ${instance.token}`);
console.info("Zero X-Key or X-Companion-Token values are logged per request.");

const shutdown = async () => {
  await instance.close();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
