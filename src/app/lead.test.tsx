import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Lead } from "./lead";

const now = new Date("2026-01-01T09:00:00Z");
const fresh = new Date("2026-01-01T08:55:00Z");
const none = { failedJobs: 0, total: 0, succeeded: 0, stopped: 0, unknown: 0 };

const text = (props: Parameters<typeof Lead>[0]) =>
  renderToStaticMarkup(<Lead {...props} />)
    .replace(/<br\/>|<\/h1>|<\/p>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

test("실패가 있으면 잡 종류 수와 실행 수를 보인다", () => {
  const summary = { ...none, failedJobs: 3, total: 1633, succeeded: 1620 };
  expect(text({ recent: { summary, lastCollectedAt: fresh, now } })).toBe(
    "지난 24시간 동안 배치 3개가 멈췄습니다 1,633번 실행해서 1,620번은 끝까지 돌았습니다.",
  );
});

test("실패가 없으면 멈춘 배치가 없다고 한다", () => {
  const summary = { ...none, total: 12, succeeded: 12 };
  expect(text({ recent: { summary, lastCollectedAt: fresh, now } })).toBe(
    "지난 24시간 동안 멈춘 배치가 없습니다 12번 실행했습니다.",
  );
});

test("기록이 없고 수집한 적도 없으면 그렇게 알린다", () => {
  expect(text({ recent: { summary: none, lastCollectedAt: null, now } })).toBe(
    "지난 24시간 동안 수집된 기록이 없습니다 아직 수집을 끝까지 마친 적이 없습니다.",
  );
});

test("수집이 멈췄으면 마지막 수집 시각을 한국 시간으로 보인다", () => {
  const lastCollectedAt = new Date("2026-01-01T08:00:00Z");
  expect(text({ recent: { summary: none, lastCollectedAt, now } })).toContain(
    "수집이 멈췄습니다. 마지막 수집은 1월 1일 17:00입니다.",
  );
});

test.each([
  ["수집을 마친 적이 없으면", null],
  ["수집이 멈췄으면", new Date("2026-01-01T08:00:00Z")],
])("%s 실패가 없어도 멈춘 배치가 없다고 하지 않는다", (_, lastCollectedAt) => {
  const summary = { ...none, total: 104, succeeded: 104 };
  const shown = text({ recent: { summary, lastCollectedAt, now } });
  expect(shown).toContain("기록이 다 모이지 않았습니다 지금까지 모인 104번은 모두 끝까지 돌았습니다.");
  expect(shown).not.toContain("멈춘 배치가 없습니다");
});

test("결과를 모르는 실행이 있으면 방금 수집했어도 알린다", () => {
  const recent = { lastCollectedAt: fresh, now };
  const ok = text({ recent: { ...recent, summary: { ...none, total: 12, succeeded: 12, unknown: 1 } } });
  expect(ok).toBe(
    "지난 24시간 동안 기록이 다 모이지 않았습니다 지금까지 모인 12번은 모두 끝까지 돌았습니다. 1번은 결과를 확인하지 못했습니다.",
  );
  const summary = { ...none, failedJobs: 1, total: 12, succeeded: 11, unknown: 1 };
  expect(text({ recent: { ...recent, summary } })).toMatch(/배치 1개가 멈췄습니다 .*1번은 결과를 확인하지/);
});

test("중지된 실행을 사람이 중지했다고 하지 않는다", () => {
  const summary = { ...none, total: 12, succeeded: 12, stopped: 2 };
  const shown = text({ recent: { summary, lastCollectedAt: fresh, now } });
  expect(shown).toContain("도중에 중지된 2번은 세지 않았습니다.");
  expect(shown).not.toContain("사람");
});

test("중지된 실행만 있으면 기록이 없다고 하지 않는다", () => {
  const summary = { ...none, stopped: 2 };
  expect(text({ recent: { summary, lastCollectedAt: fresh, now } })).toBe(
    "지난 24시간 동안 멈춘 배치가 없습니다 도중에 중지된 2번은 세지 않았습니다.",
  );
});

test("결과를 모르는 실행만 있으면 기록이 없다고 하지 않는다", () => {
  const summary = { ...none, unknown: 1 };
  expect(text({ recent: { summary, lastCollectedAt: fresh, now } })).toBe(
    "지난 24시간 동안 기록이 다 모이지 않았습니다 1번은 결과를 확인하지 못했습니다.",
  );
});

test("조회에 실패하면 기록이 없다고 하지 않는다", () => {
  expect(text({ recent: null })).toContain("불러오지 못했습니다");
});

test("기록을 불러오지 못해도 수집 버튼은 그린다", () => {
  for (const recent of [null, { summary: none, lastCollectedAt: fresh, now }]) expect(text({ recent, children: <button>수집</button> })).toMatch(/수집$/);
});
