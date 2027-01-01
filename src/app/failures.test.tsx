import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { PROMPT_WITHHELD } from "@/lib/diagnose";
import { ENVS } from "@/lib/envs";
import { Failures } from "./failures";
import { Cause } from "./runs/[task]/cause";

const stoppedAt = new Date("2026-01-01T09:00:00Z");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("실패한 실행마다 원인 한 줄이나 상태를 보이고 상세로 잇는다", () => {
  const item = { id: "t1", name: "aJob", stoppedAt, analysis: { state: "done", title: "<b>원인</b>" } as const };
  const failures = { items: [item, { ...item, id: "t2", analysis: { state: "analyzing" } as const }], more: true, unread: false };
  const html = renderToStaticMarkup(<Failures env={ENVS[1]} failures={failures} />);
  expect(html).toContain('href="/runs/t1"');
  expect(html).toContain("&lt;b&gt;원인&lt;/b&gt;");
  expect(text(html)).toContain("1월 1일 18:00 aJob 분석 중 최근 50건만 보입니다.");
  expect(renderToStaticMarkup(<Failures env={ENVS[1]} failures={{ ...failures, items: [] }} />)).toBe("");
  for (const [blocked, expected] of [["nochoice", "AI를 고르지 않았습니다. AI를 고른 PC에서 분석하면 여기에 나옵니다. AI를 골라 주세요"], ["limit", "한도가 찼습니다. 다른 AI를 고르거나 나중에 설정에서 다시 확인하세요. AI 설정 열기"]] as const) {
    expect(text(renderToStaticMarkup(<Failures env={ENVS[1]} failures={failures} blocked={blocked} />))).toContain(expected);
  }
  expect(renderToStaticMarkup(<Failures env={ENVS[1]} failures={failures} blocked="sql" />)).not.toContain("<button");
  expect(text(renderToStaticMarkup(<Failures env={ENVS[1]} failures={{ ...failures, unread: true }} />))).toContain("분석 결과를 불러오지 못했습니다.");
  expect(renderToStaticMarkup(<Failures env={ENVS[1]} failures={null} />)).toContain("불러오지 못했습니다");
});

const failure: Parameters<typeof Cause>[0]["failure"] = {
  name: "aJob",
  stoppedAt,
  ended: { exit_code: 1, stop_code: null, stop_reason: null },
  analysis: { state: "done", title: "원인" },
  unread: false,
  points: [{ text: "설명 하나.", lines: [12, 40] }],
  unknowns: ["이유는 알 수 없습니다."],
  confirmed: null,
  prompt: "고쳐 <b>주세요</b>.",
  source: null,
  evidence: [
    { n: 12, time: "14:05:06", level: "WARN", logger: "Sample", text: "<script>x</script>", cause: true },
    { n: 40, time: "14:05:07", text: "java.lang.IllegalStateException" },
  ],
  model: "sample/model",
  analyzedAt: stoppedAt,
  redo: { running: false, error: null, since: null },
  hasLog: true,
};

test("원인, 근거 번호, 최초 원인, 확인하지 못한 점을 글자로만 보인다", () => {
  const html = renderToStaticMarkup(<Cause failure={failure} blocked={null} />);
  expect(html).toContain('href="#line-40" aria-label="근거 2 로그 보기"');
  expect(html).toContain('id="line-12"');
  expect(html).toContain("&lt;script&gt;");
  expect(text(html)).toMatch(/aJob 1월 1일 18:00에 멈춤, 종료 코드 1 원인 설명 하나\. 1 2 .*로그로 확인하지 못한 점 이유는.*로그 근거.*최초 원인/);
  expect(text(html)).toContain("*는 가린 글자이고");
  expect(text(html)).toContain("AI가 쓴 설명입니다. 다시 실행할지는 직접 확인하고 판단하세요.");
});

test("소스를 봤으면 확인한 점과 그 줄, 본 커밋을 보이고, 확인하지 못한 점은 보이지 않는다", () => {
  const source = { kind: "github", repo: "sample-org/app", ref: "abcdef12".repeat(5), built: false } as const;
  const confirmed = [{ text: "빈 값을 확인하지 않습니다.", refs: [{ file: "src/A.java", line: 38 }] }];
  const shown = text(renderToStaticMarkup(<Cause failure={{ ...failure, unknowns: [], confirmed, source }} blocked={null} />));
  expect(shown).toMatch(/확인한 점 빈 값을 확인하지 않습니다\. src\/A\.java:38/);
  expect(shown).toContain("GitHub · sample-org/app, 커밋 abcdef12 (기본 브랜치의 최신 커밋이라 줄 번호가 다를 수 있음)");
  expect(shown).not.toContain("로그로 확인하지 못한 점");
  const none = text(renderToStaticMarkup(<Cause failure={{ ...failure, source: { ...source, ref: null } }} blocked={null} />));
  expect(none).toMatch(/로그로 확인하지 못한 점.*sample-org\/app에서 이 로그의 코드를 찾지 못해/);
});

test("수정 프롬프트는 확인하지 못한 점 아래에 글자로만 보이고, 예전 분석에는 없다", () => {
  const html = renderToStaticMarkup(<Cause failure={failure} blocked={null} />);
  expect(html.indexOf("수정 프롬프트")).toBeGreaterThan(html.indexOf("로그로 확인하지 못한 점"));
  expect(html).toContain("고쳐 &lt;b&gt;주세요&lt;/b&gt;.");
  expect(html).toContain("AI가 쓴 설명입니다.");
  expect(renderToStaticMarkup(<Cause failure={{ ...failure, prompt: null }} blocked={null} />)).not.toContain("수정 프롬프트");
  const withheld = renderToStaticMarkup(<Cause failure={{ ...failure, prompt: PROMPT_WITHHELD }} blocked={null} />);
  expect(withheld).toContain(PROMPT_WITHHELD);
  expect(withheld).not.toContain("<button");
});

test.each([
  [{ state: "analyzing" }, null, "로그에서 원인을 찾고 있습니다"],
  [{ state: "waiting" }, null, "다음 수집이 끝나면 분석합니다."],
  [{ state: "waiting" }, "nochoice", "이 PC에서 분석할 AI를 고르지 않았습니다."],
  [{ state: "failed", error: "credit", final: false }, null, "분석하던 AI 구독의 한도가 찼습니다. 다음 수집이"],
  [{ state: "failed", error: "constructor", final: true }, null, "분석하는 중에 문제가 생겼습니다. 더 분석하지 않습니다."],
  [{ state: "waiting" }, "install", "고른 AI 프로그램을 이 PC에서 찾지 못했습니다."],
  [{ state: "waiting" }, "login", "고른 AI에 구독 계정으로 로그인해야 합니다. API 키로 로그인한 것은 쓰지 않습니다."],
  [{ state: "waiting" }, "limit", "고른 AI의 구독 한도가 찼습니다."],
  [{ state: "waiting" }, "sql", "SQL Editor에서"],
  [{ state: "nolog" }, null, "시작하지 못해 로그가 없습니다"],
  [{ state: "old" }, null, "지난 24시간 안에 실패한 실행만 자동으로 분석합니다."],
] as const)("결과가 없으면 이유를 말한다: %j, 막힌 이유 %s", (analysis, blocked, expected) => {
  const shown = text(renderToStaticMarkup(<Cause failure={{ ...failure, analysis }} blocked={blocked} />));
  expect(shown).toContain(expected);
  expect(shown).not.toContain("로그 근거 ");
});

test("막힌 자리에는 이 PC에서 켠 앱일 때만 설정을 여는 버튼을 둔다", () => {
  const has = (more: object) => renderToStaticMarkup(<Cause failure={{ ...failure, analysis: { state: "waiting" } }} blocked="login" local {...more} />).includes("AI 설정 열기");
  expect([has({}), has({ local: false }), has({ blocked: null }), has({ blocked: "sql" }), has({ failure })]).toEqual([true, false, false, false, false]);
  expect(has({ failure: { ...failure, analysis: { state: "old" } } })).toBe(false);
});

test("자동 분석을 껐으면 다음 수집 때 분석한다고 하지 않는다", () => {
  const shown = text(renderToStaticMarkup(<Cause failure={{ ...failure, analysis: { state: "waiting" } }} blocked={null} auto={false} />));
  expect(shown).toContain("이 PC의 자동 분석이 꺼져 있습니다.");
  expect(shown).not.toContain("다음 수집이 끝나면");
});

test("다시 받지 못했으면 이유를 말하고 이전 결과를 그대로 보인다", () => {
  const shown = text(renderToStaticMarkup(<Cause failure={{ ...failure, redo: { running: false, error: "withheld", since: null } }} blocked={null} redo={<b>버튼</b>} />));
  expect(shown).toContain("새 결과를 받지 못해 이전 결과를 보입니다. AI의 답에 다시 실행하라는 말이 있어 보류했습니다.");
  expect(shown).toMatch(/원인 설명 하나.*버튼.*이유는 알 수 없습니다/);
});

test("다시 실행하라는 문장을 뺐으면 몇 개인지 알린다", () => {
  const shown = (points: object[]) => text(renderToStaticMarkup(<Cause failure={{ ...failure, points: points as typeof failure.points }} blocked={null} />));
  expect(shown([{ text: "설명", lines: [12], dropped: 2 }])).toContain("다시 실행하라거나 위험한 지시로 보이는 문장 2개를 뺐습니다.");
  for (const point of [{ text: "설명", lines: [12] }, { text: "설명", lines: [12], dropped: "x" }]) expect(shown([point])).not.toContain("뺐습니다");
});
