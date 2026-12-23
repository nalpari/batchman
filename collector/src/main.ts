import { setTimeout as sleep } from "node:timers/promises";
import { createAws } from "./aws.ts";
import { collectAll } from "./collect.ts";
import { readConfig } from "./config.ts";
import { createStore } from "./store.ts";

const INTERVAL = 10 * 60_000;

const config = readConfig(process.env);
const store = createStore(config.supabaseUrl, config.supabaseSecretKey);
// AWS 로그인이 만료됐다가 다시 로그인해도 이어지도록 클라이언트를 매번 새로 만든다.
const run = () => collectAll(config.envs, createAws(config.region), store);

if (process.argv.includes("--watch")) {
  for (;;) {
    const started = Date.now();
    await run();
    await sleep(Math.max(0, started + INTERVAL - Date.now()));
  }
}

process.exitCode = (await run()) ? 0 : 1;
