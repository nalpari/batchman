import { expect, test } from "vitest";
import { clean, NAMES, varsOf } from "./env-vars";

test("정해 둔 이름 17개만 받고, 다른 이름의 값은 버린다", () => {
  expect(NAMES).toHaveLength(17);
  expect(NAMES).toEqual(expect.arrayContaining(["AWS_REGION", "CODE_REPO", "BATCH_QD_CLUSTER", "BATCH_LIVE_ACCOUNT"]));
  const vars = varsOf({ AWS_REGION: " us-east-1 ", AWS_SECRET_ACCESS_KEY: "sample", BATCH_LIVE_PROFILE: "x", BATCH_PRD_CLUSTER: "c" });
  expect(vars("AWS_REGION")).toBe("us-east-1");
  for (const name of ["AWS_SECRET_ACCESS_KEY", "BATCH_LIVE_PROFILE", "BATCH_PRD_CLUSTER", "__proto__", "constructor"]) expect(vars(name)).toBeUndefined();
});

test.each([
  ["AWS_REGION", ["us-east-1", "ap-northeast-2", "us-gov-west-1"], ["seoul", "US-EAST-1", "us-east-1.evil.example", "us-east-1\nx"]],
  ["BATCH_QA_ACCOUNT", ["111111111111"], ["-", "11111111111", "1111111111111", "11111111111a", '"111111111111"', "１１１１１１１１１１１１"]],
  ["BATCH_QA_CLUSTER", ["sample-cluster", "arn:aws:ecs:us-east-1:111111111111:cluster/sample"], ["a b", "a/b", "a'b", "a\nb"]],
  ["BATCH_QA_FAMILY", ["sample_batch-1"], ["a:1", "a'b", "가"]],
  ["BATCH_QA_CONTAINER", ["app"], ["a/b", "a".repeat(256)]],
  ["BATCH_QA_LOG_GROUP", ["/sample/log-group", "a.b_c#d"], ["a b", "a'; drop table env; --", "a\nb"]],
  ["CODE_REPO", ["arn:aws:codecommit:us-east-1:111111111111:sample-app", "sample-app", "https://git-codecommit.us-east-1.amazonaws.com/v1/repos/sample-app"], ["arn:aws:codecommit:us-east-1:1:sample-app", "arn:aws:s3:us-east-1:111111111111:sample-app", "https://evil.example/sample-app", "a/b"]],
])("%s: 모양이 틀린 값은 없는 것으로 본다", (name, good, bad) => {
  for (const value of good) expect(clean(name, ` ${value} `)).toBe(value);
  for (const value of [...bad, "", " \t", null, undefined, 3, {}]) expect(clean(name, value)).toBeNull();
});

test("계정 번호의 공백과 하이픈은 빼고 읽는다", () => {
  expect(clean("BATCH_QA_ACCOUNT", " 1111-1111-1111 ")).toBe("111111111111");
});

// `next dev`는 화면을 만들며 넘긴 값을 브라우저에 보낸다. 함수는 소스만 나간다.
test("설정은 직렬화해도 값이 나오지 않는 함수다", () => {
  const vars = varsOf({ BATCH_QA_ACCOUNT: "111111111111" });
  expect(typeof vars).toBe("function");
  expect([String(vars), JSON.stringify({ vars }), Object.keys(vars).length]).toEqual([expect.not.stringContaining("1111"), "{}", 0]);
});
