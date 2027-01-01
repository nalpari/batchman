import { readEnv } from "../../collector/src/config.ts";
import type { Vars } from "./env-vars";

/** 화면에서 고르는 환경. `key`는 주소와 변수 이름에, `code`는 데이터베이스에 쓴다. */
export const ENVS = [
  { key: "qd", code: "qd", name: "QD" },
  { key: "qa", code: "qa", name: "QA" },
  { key: "live", code: "prd", name: "라이브" },
] as const;
export type Env = (typeof ENVS)[number];
const [QD, QA, LIVE] = ENVS;

/** 환경을 고르지 않았을 때 보는 것. */
export const DEFAULT_ENV: Env = QA;

export const findEnv = (key: unknown): Env | undefined => ENVS.find((env) => env.key === key);
/** 주소의 `env`. 없거나 모르는 값이면 기본 환경이다. */
export const envOf = (key: unknown): Env => findEnv(key) ?? DEFAULT_ENV;
/** 환경을 유지하는 주소. 기본 환경은 적지 않는다. */
export const hrefFor = (path: string, env: Env) => (env === DEFAULT_ENV ? path : `${path}?env=${env.key}`);

const prefixOf = (env: Env) => `BATCH_${env.key.toUpperCase()}`;
const namesOf = (env: Env) => ["CLUSTER", "FAMILY", "CONTAINER", "LOG_GROUP"].map((name) => `${prefixOf(env)}_${name}`);

/** 쓰기로 한 환경인지. 네 값이 모두 없으면 설정하지 않은 것이다. */
export const isConfigured = (env: Env, vars: Vars) => namesOf(env).some(vars);
/** 이 환경을 읽으려면 채우거나 고쳐야 하는 이름. 값은 넣지 않는다. */
export const missingVars = (env: Env, vars: Vars) => ["AWS_REGION", ...namesOf(env), `${prefixOf(env)}_ACCOUNT`].filter((name) => !vars(name));
/** 이 환경의 AWS 계정 번호. 밖으로 내보내지 않는다. */
export const accountOf = (env: Env, vars: Vars) => vars(`${prefixOf(env)}_ACCOUNT`);
/** 수집기에 넘기는 설정. */
export const batchEnv = (env: Env, vars: Vars) => readEnv(Object.fromEntries(namesOf(env).map((name) => [name, vars(name)])) as NodeJS.ProcessEnv, env.code, prefixOf(env));

/**
 * 코드 저장소를 읽을 계정. `written`은 저장소에 적힌 계정이고, 없으면 QA나 QD의 것이다.
 * 라이브에만 쓰는 계정이거나 그런지 알 수 없으면 없다. 라이브의 로그인으로 저장소를 읽지 않는다.
 */
export function repoAccount(vars: Vars, written?: string) {
  const [qa, qd, live] = [QA, QD, LIVE].map((env) => accountOf(env, vars));
  const account = written ?? qa ?? qd;
  if (account === qa || account === qd) return account;
  return account === live || (!live && isConfigured(LIVE, vars)) ? undefined : account;
}
