import { readFileSync } from "node:fs";
import { type AiChoice, modelOf } from "./ai-models";
import { stateFile, writeState } from "./aws-choice";

const FILE = "ai.json";

/** 목록에 있는 값이면 필요한 이름만 담아 돌려준다. 아니면 null. */
function parse(value: unknown): AiChoice | null {
  const { ai, model, effort } = (value ?? {}) as AiChoice;
  const known = modelOf(ai, model);
  if (!known) return null;
  return (known.efforts.length ? known.efforts.includes(effort!) : effort === null) ? { ai, model, effort } : null;
}

type Saved = { choice: AiChoice | null; auto: boolean };
const FIRST: Saved = { choice: null, auto: true };

/**
 * 이 PC에서 고른 AI와 자동 분석 여부. 깨졌거나 목록에 없는 값이면 고르지 않은 것으로 본다. 자동 분석을 껐는지 알 수 없는 파일도 그렇다.
 * 파일이 있는데 읽지 못하면 던진다. 저장할 때 처음 상태로 잘못 알고 꺼 둔 자동 분석을 켜지 않게 한다.
 */
export function loadAi(): Saved {
  let text;
  try {
    text = readFileSync(stateFile(FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return FIRST;
    throw error;
  }
  try {
    const saved = JSON.parse(text);
    return typeof saved?.auto === "boolean" ? { choice: parse(saved.choice), auto: saved.auto } : FIRST;
  } catch {
    return FIRST;
  }
}

/**
 * `loadAi()`와 같지만, 읽지 못해도 고르지 않은 것으로 본다. 그러면 분석하지 않는다.
 * 화면을 만들 때도 부르므로 파일을 `await`하지 않는다(`aws.ts`의 `askAws` 참고).
 */
export function readAi(): Saved {
  try {
    return loadAi();
  } catch {
    return FIRST;
  }
}

/** 목록에 없는 값이면 쓰지 않고 false. */
export function writeAi(value: unknown) {
  const { choice, auto } = (value ?? {}) as { choice?: unknown; auto?: unknown };
  const chosen = parse(choice);
  if (typeof auto !== "boolean" || (!chosen && choice !== null)) return false;
  writeState(FILE, { choice: chosen, auto });
  return true;
}
