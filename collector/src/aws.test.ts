import type { FilteredLogEvent, FilterLogEventsCommandInput } from "@aws-sdk/client-cloudwatch-logs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createAws } from "./aws.ts";

type Page = { events: FilteredLogEvent[] };
const fake = vi.hoisted(() => ({
  /** CloudWatch가 돌려줄 쪽들. */
  pages: (() => []) as (filter?: string) => Iterable<object>,
  /** 스트림을 읽을 때 나는 오류의 이름. */
  gone: "",
}));
vi.mock("@aws-sdk/client-cloudwatch-logs", async (original) => ({
  ...(await original<typeof import("@aws-sdk/client-cloudwatch-logs")>()),
  async *paginateFilterLogEvents(_: unknown, { filterPattern }: FilterLogEventsCommandInput) {
    yield* fake.pages(filterPattern);
  },
  async *paginateGetLogEvents() {
    if (fake.gone) throw Object.assign(new Error(), { name: fake.gone });
    yield { events: [{ timestamp: 1, message: "found" }] };
  },
}));

const ENV = { code: "qa", cluster: "c", family: "f", container: "app", logGroup: "g" };
const [SINCE, UNTIL] = [new Date(0), new Date(1)];
const line = (id: string, message = "x"): FilteredLogEvent => ({ logStreamName: `p/app/${id}`, timestamp: 1, message });

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  fake.gone = "";
  vi.useRealTimers();
});

test("다른 실행의 줄만 끝없이 나와도 정해 둔 시간이 지나면 조건 없는 검색으로 넘어간다", async () => {
  let asked = 0;
  fake.pages = function* (filter): Iterable<Page> {
    if (!filter) return void (yield { events: [line("mine")] });
    for (; asked < 1000; asked++) {
      vi.setSystemTime(Date.now() + 10_000);
      yield { events: [line("other")] };
    }
  };
  expect(await createAws("us-east-1").runLog(ENV, "mine", SINCE, UNTIL)).toEqual([{ at: 1, message: "found" }]);
  // 분석의 제한 시간은 5분이다. 두 번째 검색과 읽기에도 시간이 남아야 한다.
  expect(asked).toBeLessThanOrEqual(12);
});

test("찾은 스트림이 보관 기간이 지나 없어졌으면 로그가 없는 것이고, 로그 그룹이 없거나 권한이 없으면 던진다", async () => {
  const read = () => createAws("us-east-1").runLog(ENV, "mine", SINCE, UNTIL);
  fake.pages = () => [{ events: [line("mine")] }];
  fake.gone = "ResourceNotFoundException";
  expect(await read()).toBeNull();
  fake.gone = "AccessDeniedException";
  await expect(read()).rejects.toMatchObject({ name: "AccessDeniedException" });
  fake.pages = () => {
    throw Object.assign(new Error(), { name: "ResourceNotFoundException" });
  };
  await expect(read()).rejects.toMatchObject({ name: "ResourceNotFoundException" });
});

test("24시간의 로그가 너무 많으면 일부만 읽은 채 판정하지 않고 멈춘다", async () => {
  const many = Array.from({ length: 10_000 }, () => line("noisy"));
  let read = 0;
  fake.pages = function* (): Iterable<Page> {
    for (; read < 100; read++) yield { events: many };
  };
  await expect(createAws("us-east-1").logEvents(ENV, SINCE, UNTIL)).rejects.toMatchObject({ name: "LogTooLong" });
  expect(read).toBeLessThan(50);

  const long = [line("noisy", "x".repeat(1024 * 1024))];
  read = 0;
  fake.pages = function* (): Iterable<Page> {
    for (; read < 1000; read++) yield { events: long };
  };
  await expect(createAws("us-east-1").logEvents(ENV, SINCE, UNTIL)).rejects.toMatchObject({ name: "LogTooLong" });
  expect(read).toBeLessThan(200);
});

test("보통 양의 로그는 모두 돌려준다", async () => {
  fake.pages = () => [{ events: [line("a")] }, {}, { events: [line("b")] }];
  expect(await createAws("us-east-1").logEvents(ENV, SINCE, UNTIL)).toEqual([line("a"), line("b")]);
});
