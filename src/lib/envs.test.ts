import { expect, test } from "vitest";
import { varsOf } from "./env-vars";
import { accountOf, batchEnv, ENVS, envOf, findEnv, hrefFor, isConfigured, missingVars, repoAccount } from "./envs";

const [QD, QA, LIVE] = ENVS;
const [A, B, C] = ["1", "2", "3"].map((n) => n.repeat(12));
const NAMES = ["CLUSTER", "FAMILY", "CONTAINER", "LOG_GROUP"];
const fill = (key: string, account?: string) => ({
  ...Object.fromEntries(NAMES.map((name) => [`BATCH_${key}_${name}`, `${key}-${name}`])),
  ...(account && { [`BATCH_${key}_ACCOUNT`]: account }),
});
const REGION = { AWS_REGION: "us-east-1" };

test("주소의 값으로 환경을 찾고, 없거나 모르는 값이면 QA를 본다", () => {
  expect([envOf("qd"), envOf("qa"), envOf("live")]).toEqual([QD, QA, LIVE]);
  for (const odd of [undefined, "", "prd", "LIVE", "x", ["live", "qa"], "__proto__"]) expect(envOf(odd)).toBe(QA);
  expect(findEnv("prd")).toBeUndefined();
});

test("링크에 환경을 담되 QA는 주소를 그대로 둔다", () => {
  expect([hrefFor("/", QA), hrefFor("/", QD), hrefFor("/runs/t1", LIVE)]).toEqual(["/", "/?env=qd", "/runs/t1?env=live"]);
});

test("라이브는 설정을 BATCH_LIVE_*에서 읽고, 기록은 데이터베이스의 prd로 남긴다", () => {
  expect(batchEnv(LIVE, varsOf(fill("LIVE")))).toEqual({ code: "prd", cluster: "LIVE-CLUSTER", family: "LIVE-FAMILY", container: "LIVE-CONTAINER", logGroup: "LIVE-LOG_GROUP" });
});

test("네 값이 모두 없으면 설정하지 않은 환경이고, 빠졌거나 모양이 틀린 이름을 알린다", () => {
  const none = varsOf({ BATCH_LIVE_ACCOUNT: A });
  expect(ENVS.map((env) => isConfigured(env, none))).toEqual([false, false, false]);
  const some = varsOf({ ...REGION, ...fill("QA", A), BATCH_QD_CLUSTER: "c", BATCH_QD_FAMILY: "모양 틀림" });
  expect(ENVS.map((env) => isConfigured(env, some))).toEqual([true, true, false]);
  expect(missingVars(QA, some)).toEqual([]);
  expect(missingVars(QD, some)).toEqual(["BATCH_QD_FAMILY", "BATCH_QD_CONTAINER", "BATCH_QD_LOG_GROUP", "BATCH_QD_ACCOUNT"]);
  expect(missingVars(QA, varsOf({ ...fill("QA", "1234"), AWS_REGION: " " }))).toEqual(["AWS_REGION", "BATCH_QA_ACCOUNT"]);
});

test("계정 번호가 없거나 틀리면 다른 환경의 것으로 채우지 않는다", () => {
  const vars = varsOf({ BATCH_QA_ACCOUNT: A, BATCH_LIVE_ACCOUNT: "잘못" });
  expect(ENVS.map((env) => accountOf(env, vars))).toEqual([undefined, A, undefined]);
});

test("저장소는 적힌 계정, 없으면 QA나 QD의 계정으로 읽고 라이브에만 쓰는 계정은 쓰지 않는다", () => {
  const of = (values: object, written?: string) => repoAccount(varsOf({ ...values }), written);
  const all = { BATCH_QD_ACCOUNT: B, BATCH_QA_ACCOUNT: A, BATCH_LIVE_ACCOUNT: C };
  expect([of(all), of(all, B), of(all, C)]).toEqual([A, B, undefined]);
  expect(of({ BATCH_QD_ACCOUNT: B })).toBe(B);
  // 어느 환경에도 없는 계정에 저장소만 있을 수 있다.
  expect(of({ BATCH_QA_ACCOUNT: A, BATCH_LIVE_ACCOUNT: B }, C)).toBe(C);
  // 라이브와 같은 계정을 쓰는 환경이 있으면 라이브에만 쓰는 계정이 아니다.
  expect(of({ BATCH_QA_ACCOUNT: C, BATCH_LIVE_ACCOUNT: C }, C)).toBe(C);
  // 라이브의 계정을 모르면 그것이 라이브의 계정이 아니라고 할 수 없다.
  expect(of({ BATCH_QA_ACCOUNT: A, BATCH_LIVE_CLUSTER: "c" }, C)).toBeUndefined();
  expect(of({ BATCH_LIVE_ACCOUNT: C })).toBeUndefined();
});
