import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { LaneRow } from "@/lib/run-lanes";
import { Night } from "./night";

const now = new Date("2026-01-02T01:30:00Z");
const at = now.getTime() / 1000 - 3600;
const failure = { exit_code: 1, stop_code: null, stop_reason: null };
const ok: LaneRow = { job: "orderJob", runs: [["SUCCEEDED", at, at]], last_failure: null };
const bad: LaneRow = {
  job: "payJob",
  runs: [["SUCCEEDED", at, at], ["FAILED", at, at], ["FAILED", at, at]],
  last_failure: failure,
};
const html = (rows: LaneRow[]) => renderToStaticMarkup(<Night rows={rows} now={now} lastCollectedAt={now} />);

test("멈춘 배치는 펼쳐 두고 나머지는 접어 둔다", () => {
  const [open, folded] = html([ok, bad]).split("<details>");
  expect(open).toContain("payJob");
  expect(open).toContain("09:30 종료 코드 1");
  expect(open).toContain("3번 중 2번 실패");
  expect(open).not.toContain("orderJob");
  expect(folded).toContain("정상 배치 1개");
  expect(folded).toContain(">1번 끝까지 돌았습니다<");
  expect(folded).toContain("orderJob");
});

test("중지됐거나 결과를 모르는 실행이 있으면 모두 돌았다고 하지 않는다", () => {
  const runs: LaneRow["runs"] = [
    ["SUCCEEDED", at, at],
    ["STOPPED", at, at],
    ["STOPPED", at, at],
    ["UNKNOWN", at, at],
  ];
  const shown = html([{ job: "orderJob", runs, last_failure: null }]);
  expect(shown).toContain(">1번 끝까지 돌았습니다. 2번은 중지됐습니다. 1번은 결과를 확인하지 못했습니다<");
  expect(shown).not.toContain("모두");
});

test("배치마다 키보드로 살펴볼 수 있고, 처음에는 가장 최근 실패를 가리킨다", () => {
  const shown = html([bad]);
  expect(shown).toContain('role="slider"');
  expect(shown).toContain('aria-valuetext="09:30~10:00 · 3번 실행, 2번 실패"');
});

test("기록이 없으면 아무것도 그리지 않는다", () => {
  expect(html([])).not.toMatch(/<details|<i|시</);
});
