import { beforeEach, expect, test, vi } from "vitest";
import { accountOf, batchEnv, ENVS, envOf, findEnv, hrefFor, isConfigured, isOwnProfile, missingVars, profileOf } from "./envs";

const [QD, QA, LIVE] = ENVS;
const NAMES = ["CLUSTER", "FAMILY", "CONTAINER", "LOG_GROUP"];
const fill = (key: string) => {
  for (const name of NAMES) vi.stubEnv(`BATCH_${key}_${name}`, `${key}-${name}`);
};
beforeEach(() => {
  vi.unstubAllEnvs();
  for (const key of ["QD", "QA", "LIVE"]) for (const name of [...NAMES, "PROFILE", "ACCOUNT"]) vi.stubEnv(`BATCH_${key}_${name}`, undefined);
  vi.stubEnv("AWS_REGION", "us-east-1");
  vi.stubEnv("AWS_PROFILE", "sample-default");
});

test("주소의 값으로 환경을 찾고, 없거나 모르는 값이면 QA를 본다", () => {
  expect([envOf("qd"), envOf("qa"), envOf("live")]).toEqual([QD, QA, LIVE]);
  for (const odd of [undefined, "", "prd", "LIVE", "x", ["live", "qa"], "__proto__"]) expect(envOf(odd)).toBe(QA);
  expect(findEnv("prd")).toBeUndefined();
});

test("링크에 환경을 담되 QA는 주소를 그대로 둔다", () => {
  expect([hrefFor("/", QA), hrefFor("/", QD), hrefFor("/runs/t1", LIVE)]).toEqual(["/", "/?env=qd", "/runs/t1?env=live"]);
});

test("라이브는 설정을 BATCH_LIVE_*에서 읽고, 기록은 데이터베이스의 prd로 남긴다", () => {
  fill("LIVE");
  expect(batchEnv(LIVE)).toEqual({ code: "prd", cluster: "LIVE-CLUSTER", family: "LIVE-FAMILY", container: "LIVE-CONTAINER", logGroup: "LIVE-LOG_GROUP" });
});

test("네 값이 모두 없으면 설정하지 않은 환경이고, 일부만 있으면 빠진 이름을 알린다", () => {
  expect(ENVS.map(isConfigured)).toEqual([false, false, false]);
  fill("QA");
  vi.stubEnv("BATCH_QD_CLUSTER", "c");
  vi.stubEnv("BATCH_LIVE_PROFILE", "sample-live");
  expect(ENVS.map(isConfigured)).toEqual([true, true, false]);
  expect(missingVars(QA)).toEqual([]);
  expect(missingVars(QD)).toEqual(["BATCH_QD_FAMILY", "BATCH_QD_CONTAINER", "BATCH_QD_LOG_GROUP"]);
  vi.stubEnv("AWS_REGION", " ");
  expect(missingVars(QA)).toEqual(["AWS_REGION"]);
});

test("환경에 정한 프로필은 기본 프로필과 같아도 그 환경의 것이고, 기본 프로필은 다른 환경도 쓴다", () => {
  expect(profileOf(LIVE)).toBeUndefined();
  vi.stubEnv("BATCH_LIVE_PROFILE", " sample-live ");
  expect(profileOf(LIVE)).toBe("sample-live");
  expect(["sample-live", "sample-default", "other", undefined].map(isOwnProfile)).toEqual([true, false, false, false]);
  vi.stubEnv("BATCH_LIVE_PROFILE", "sample-default");
  expect(profileOf(LIVE)).toBe("sample-default");
  expect(isOwnProfile("sample-default")).toBe(false);
  vi.stubEnv("BATCH_LIVE_PROFILE", " ");
  expect(profileOf(LIVE)).toBeUndefined();
});

test("환경에 정한 계정 번호를 읽는다", () => {
  expect(accountOf(QA)).toBeUndefined();
  vi.stubEnv("BATCH_QA_ACCOUNT", " 1111-1111-1111 ");
  expect(accountOf(QA)).toBe("111111111111");
  vi.stubEnv("BATCH_QA_ACCOUNT", " \t");
  expect(accountOf(QA)).toBeUndefined();
});

test("계정 번호가 12자리 숫자가 아니면 대조를 끄지 않고, 고쳐야 할 설정으로 이름만 알린다", () => {
  fill("QA");
  for (const wrong of ["-", " - - ", "11111111111", "1111111111111", '"111111111111"', "11111111111a", "１１１１１１１１１１１１"]) {
    vi.stubEnv("BATCH_QA_ACCOUNT", wrong);
    expect(accountOf(QA)).toBeNull();
    expect(missingVars(QA)).toEqual(["BATCH_QA_ACCOUNT (12자리 숫자가 아님)"]);
  }
  // 계정 번호만 적은 환경은 여전히 설정하지 않은 것이다.
  vi.stubEnv("BATCH_LIVE_ACCOUNT", "-");
  expect(isConfigured(LIVE)).toBe(false);
});
