export type BatchEnv = { code: string; cluster: string; family: string; container: string; logGroup: string };

const reader = (vars: NodeJS.ProcessEnv) => (name: string) => {
  const value = vars[name]?.trim();
  if (!value) throw new Error(`환경변수 ${name}이(가) 비어 있습니다. collector/.env를 확인하세요.`);
  return value;
};

/** `prefix`는 변수 이름의 앞부분. 앱은 데이터베이스의 `prd`를 `BATCH_LIVE_*`에서 읽는다. */
export function readEnv(vars: NodeJS.ProcessEnv, code: string, prefix = `BATCH_${code.toUpperCase()}`): BatchEnv {
  const need = reader(vars);
  return {
    code,
    cluster: need(`${prefix}_CLUSTER`),
    family: need(`${prefix}_FAMILY`),
    container: need(`${prefix}_CONTAINER`),
    logGroup: need(`${prefix}_LOG_GROUP`),
  };
}

export function readConfig(vars: NodeJS.ProcessEnv) {
  const need = reader(vars);
  const codes = need("BATCH_ENVS")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!codes.length) throw new Error("환경변수 BATCH_ENVS에 환경 이름이 없습니다. collector/.env를 확인하세요.");

  // AWS SDK가 AWS_PROFILE을 직접 읽는다. 서버에서는 역할을 쓰므로 비어 있어도 된다.
  return {
    supabaseUrl: need("SUPABASE_URL"),
    supabaseSecretKey: need("SUPABASE_SECRET_KEY"),
    region: need("AWS_REGION"),
    envs: codes.map((code) => readEnv(vars, code)),
  };
}
