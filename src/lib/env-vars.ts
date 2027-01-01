import { parseCodeCommit, REGION } from "./code-repo.ts";

/** Supabase의 `env` 표에 넣는 이름. `supabase/migrations/*_env.sql`의 제약과 같다. */
export const NAMES = ["AWS_REGION", ...["QD", "QA", "LIVE"].flatMap((env) => ["CLUSTER", "FAMILY", "CONTAINER", "LOG_GROUP", "ACCOUNT"].map((field) => `BATCH_${env}_${field}`)), "CODE_REPO"];

/** AWS의 이름 규칙. 클러스터는 ARN으로도 적는다. */
const SHAPES: [RegExp, RegExp][] = [
  [/^AWS_REGION$/, REGION],
  [/_ACCOUNT$/, /^\d{12}$/],
  [/_CLUSTER$/, /^(?:arn:aws[a-z-]*:ecs:[a-z0-9-]+:\d{12}:cluster\/)?[\w-]{1,255}$/],
  [/_(?:FAMILY|CONTAINER)$/, /^[\w-]{1,255}$/],
  [/_LOG_GROUP$/, /^[\w./#-]{1,512}$/],
];

/** 앞뒤 공백을 뺀 값. 비었거나 모양이 틀리면 null. */
export function clean(name: string, written: unknown): string | null {
  if (typeof written !== "string") return null;
  const value = name.endsWith("_ACCOUNT") ? written.replace(/[\s-]/g, "") : written.trim();
  const ok = name === "CODE_REPO" ? parseCodeCommit(value, "us-east-1") !== null : SHAPES.some(([of, shape]) => of.test(name) && shape.test(value));
  return ok ? value : null;
}

/**
 * 배치 설정. 이름을 주면 값을 돌려주고, 없거나 모양이 틀렸으면 없다.
 * 객체로 만들지 않는다. `next dev`는 화면을 만들며 넘기거나 `await`한 값을 브라우저에 보내는데, 함수는 소스만 나간다.
 */
export type Vars = (name: string) => string | undefined;

export function varsOf(written: Record<string, unknown>): Vars {
  const values = new Map(NAMES.map((name) => [name, clean(name, written[name]) ?? undefined]));
  return (name) => values.get(name);
}
