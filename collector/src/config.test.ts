import { expect, test } from "vitest";
import { readConfig } from "./config.ts";

const vars = { SUPABASE_URL: "http://localhost:1", SUPABASE_SECRET_KEY: "test", AWS_REGION: "us-east-1" };

test.each([",", " , "])("BATCH_ENVS에 환경 이름이 없으면(%j) 아무것도 수집하지 않고 끝내는 대신 알린다", (BATCH_ENVS) => {
  expect(() => readConfig({ ...vars, BATCH_ENVS })).toThrow("BATCH_ENVS");
});
