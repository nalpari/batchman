/** 분석에 쓸 수 있는 AI와 모델. 화면과 서버가 함께 읽는다. 프로그램에는 여기에 적은 값만 넘긴다. */
export type AiId = "claude" | "gpt" | "gemini" | "grok";
export type Effort = "low" | "medium" | "high";
type Model = { id: string; name: string; efforts: Effort[] };
/** `effort`는 생각 깊이. 조절되지 않는 모델이면 null. */
export type AiChoice = { ai: AiId; model: string; effort: Effort | null };

const ALL: Effort[] = ["low", "medium", "high"];
const model = (id: string, name: string, efforts = ALL): Model => ({ id, name, efforts });

/** 모델의 이름에는 회사 이름이 들어가야 한다. 분석 결과에 이 이름을 남긴다. */
export const AIS: { id: AiId; name: string; models: Model[] }[] = [
  { id: "claude", name: "Claude", models: [model("opus", "Claude Opus"), model("sonnet", "Claude Sonnet"), model("haiku", "Claude Haiku"), model("fable", "Claude Fable")] },
  { id: "gpt", name: "GPT", models: [model("gpt-6.3-astra", "GPT-6.3 Astra"), model("gpt-6.1-terra", "GPT-6.1 Terra"), model("gpt-6-luna", "GPT-6 Luna")] },
  // 실제 ID는 뒤에 깊이가 붙는다. `ai-programs.ts`가 붙인다.
  { id: "gemini", name: "Gemini", models: [model("gemini-4-neon", "Gemini Neon"), model("gemini-helium", "Gemini Helium"), model("gemini-4-hydrogen", "Gemini Hydrogen")] },
  // 깊이를 조절할 수 없는 모델이다.
  { id: "grok", name: "Grok", models: [model("grok-4.7", "Grok 4.7", [])] },
];

export const modelOf = (ai: unknown, id: unknown) => AIS.find((one) => one.id === ai)?.models.find((one) => one.id === id);
export const modelName = ({ ai, model }: AiChoice) => modelOf(ai, model)?.name ?? model;

/** 화면에서 고른 모델. 전에 쓰던 깊이가 있으면 잇는다. */
export function choose(ai: AiId, id: string, before: Effort | null = null): AiChoice {
  const efforts = modelOf(ai, id)?.efforts ?? [];
  return { ai, model: id, effort: before && efforts.includes(before) ? before : (efforts[0] ?? null) };
}

/** 같은 회사의 같은 모델인지. 생각 깊이는 보지 않는다. */
export const sameModel = (a: AiChoice | null, b: AiChoice | null) => a?.ai === b?.ai && a?.model === b?.model;
