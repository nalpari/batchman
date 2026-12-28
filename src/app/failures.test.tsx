import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Failures } from "./failures";
import { Cause } from "./runs/[task]/cause";

const stoppedAt = new Date("2026-01-01T09:00:00Z");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("실패한 실행마다 원인 한 줄이나 상태를 보이고 상세로 잇는다", () => {
  const item = { id: "t1", name: "aJob", stoppedAt, analysis: { state: "done", title: "<b>원인</b>" } as const };
  const failures = { items: [item, { ...item, id: "t2", analysis: { state: "analyzing" } as const }], more: true, unread: false };
  const html = renderToStaticMarkup(<Failures failures={failures} />);
  expect(html).toContain('href="/runs/t1"');
  expect(html).toContain("&lt;b&gt;원인&lt;/b&gt;");
  expect(text(html)).toContain("1월 1일 18:00 aJob 분석 중 최근 50건만 보입니다.");
  expect(renderToStaticMarkup(<Failures failures={{ ...failures, items: [] }} />)).toBe("");
  expect(text(renderToStaticMarkup(<Failures failures={{ ...failures, unread: true }} />))).toContain("분석 결과를 불러오지 못했습니다.");
  expect(renderToStaticMarkup(<Failures failures={null} />)).toContain("불러오지 못했습니다");
});

const failure: Parameters<typeof Cause>[0]["failure"] = {
  name: "aJob",
  stoppedAt,
  ended: { exit_code: 1, stop_code: null, stop_reason: null },
  analysis: { state: "done", title: "원인" },
  unread: false,
  points: [{ text: "설명 하나.", lines: [12, 40] }],
  unknowns: ["이유는 알 수 없습니다."],
  evidence: [
    { n: 12, time: "14:05:06", level: "WARN", logger: "Sample", text: "<script>x</script>", cause: true },
    { n: 40, time: "14:05:07", text: "java.lang.IllegalStateException" },
  ],
  model: "sample/model",
  analyzedAt: stoppedAt,
};

test("원인, 근거 번호, 최초 원인, 확인하지 못한 점을 글자로만 보인다", () => {
  const html = renderToStaticMarkup(<Cause failure={failure} blocked={null} />);
  expect(html).toContain('href="#line-40" aria-label="근거 2 로그 보기"');
  expect(html).toContain('id="line-12"');
  expect(html).toContain("&lt;script&gt;");
  expect(text(html)).toMatch(/aJob 1월 1일 18:00에 멈춤, 종료 코드 1 원인 설명 하나\. 1 2 .*로그로 확인하지 못한 점 이유는.*로그 근거.*최초 원인/);
  expect(text(html)).toContain("AI가 쓴 설명입니다. 다시 실행할지는 직접 확인하고 판단하세요.");
});

test.each([
  [{ state: "analyzing" }, null, "로그에서 원인을 찾고 있습니다"],
  [{ state: "waiting" }, null, "다음 수집이 끝나면 분석합니다."],
  [{ state: "waiting" }, "nokey", "이 PC에는 AI 분석 키가 없습니다."],
  [{ state: "failed", error: "credit", final: false }, null, "OpenRouter 잔액이 부족합니다. 다음 수집이"],
  [{ state: "failed", error: "constructor", final: true }, null, "분석하는 중에 문제가 생겼습니다. 더 분석하지 않습니다."],
  [{ state: "waiting" }, "key", "이 PC의 AI 분석 키가 거절됐습니다."],
  [{ state: "waiting" }, "credit", "이 PC의 키로 쓸 수 있는 OpenRouter 잔액이 없습니다."],
  [{ state: "nolog" }, null, "시작하지 못해 로그가 없습니다"],
  [{ state: "old" }, null, "지난 24시간 안에 실패한 실행만 분석합니다."],
] as const)("결과가 없으면 이유를 말한다: %j, 막힌 이유 %s", (analysis, blocked, expected) => {
  const shown = text(renderToStaticMarkup(<Cause failure={{ ...failure, analysis }} blocked={blocked} />));
  expect(shown).toContain(expected);
  expect(shown).not.toContain("로그 근거 ");
});
