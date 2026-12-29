import { readEnv } from "../../collector/src/config.ts";

/** 화면에서 고르는 환경. `key`는 주소와 변수 이름에, `code`는 데이터베이스에 쓴다. */
export const ENVS = [
  { key: "qd", code: "qd", name: "QD" },
  { key: "qa", code: "qa", name: "QA" },
  { key: "live", code: "prd", name: "라이브" },
] as const;
export type Env = (typeof ENVS)[number];

/** 환경을 고르지 않았을 때 보는 것. */
export const DEFAULT_ENV: Env = ENVS[1];

export const findEnv = (key: unknown): Env | undefined => ENVS.find((env) => env.key === key);
/** 주소의 `env`. 없거나 모르는 값이면 기본 환경이다. */
export const envOf = (key: unknown): Env => findEnv(key) ?? DEFAULT_ENV;
/** 환경을 유지하는 주소. 기본 환경은 적지 않는다. */
export const hrefFor = (path: string, env: Env) => (env === DEFAULT_ENV ? path : `${path}?env=${env.key}`);

const prefixOf = (env: Env) => `BATCH_${env.key.toUpperCase()}`;
const varsOf = (env: Env) => ["CLUSTER", "FAMILY", "CONTAINER", "LOG_GROUP"].map((name) => `${prefixOf(env)}_${name}`);
const isBlank = (name: string) => !process.env[name]?.trim();

/** 이 PC에서 쓰기로 한 환경인지. 네 값이 모두 없으면 설정하지 않은 것이다. */
export const isConfigured = (env: Env) => !varsOf(env).every(isBlank);
/** 이 환경을 읽으려면 채우거나 고쳐야 하는 변수의 이름. 값은 넣지 않는다. */
export const missingVars = (env: Env) => [
  ...["AWS_REGION", ...varsOf(env)].filter(isBlank),
  ...(accountOf(env) === null ? [`${prefixOf(env)}_ACCOUNT (12자리 숫자가 아님)`] : []),
];
/** 이 환경에 정한 AWS 프로필. 있으면 이 환경은 그것으로만 읽는다. `AWS_PROFILE`과 같아도 화면에서 고른 다른 로그인을 따라가지 않는다. */
export const profileOf = (env: Env) => process.env[`${prefixOf(env)}_PROFILE`]?.trim() || undefined;
/** 환경에 정한 프로필이라 다른 환경에 쓰지 않는 것인지. `AWS_PROFILE`이기도 하면 다른 환경도 쓴다. */
export const isOwnProfile = (name?: string) => Boolean(name) && name !== process.env.AWS_PROFILE?.trim() && ENVS.some((env) => profileOf(env) === name);
/** 이 환경이 있어야 하는 AWS 계정 번호. 정하지 않았으면 없고, 12자리 숫자가 아니면 null이다. 밖으로 내보내지 않는다. */
export function accountOf(env: Env) {
  const written = process.env[`${prefixOf(env)}_ACCOUNT`]?.trim();
  if (!written) return undefined;
  const account = written.replace(/[\s-]/g, "");
  return /^\d{12}$/.test(account) ? account : null;
}
/** 수집기에 넘기는 설정. */
export const batchEnv = (env: Env) => readEnv(process.env, env.code, prefixOf(env));
