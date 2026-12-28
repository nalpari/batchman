export type BatchEnv = { code: string; cluster: string; family: string; container: string; logGroup: string };

const reader = (vars: NodeJS.ProcessEnv) => (name: string) => {
  const value = vars[name]?.trim();
  if (!value) throw new Error(`환경변수 ${name}이(가) 비어 있습니다. collector/.env를 확인하세요.`);
  return value;
};

export function readEnv(vars: NodeJS.ProcessEnv, code: string): BatchEnv {
  const need = reader(vars);
  const prefix = `BATCH_${code.toUpperCase()}`;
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

  // AWS SDK가 AWS_PROFILE을 직접 읽는다. 서버에서는 역할을 쓰므로 비어 있어도 된다.
  return {
    supabaseUrl: need("SUPABASE_URL"),
    supabaseSecretKey: need("SUPABASE_SECRET_KEY"),
    region: need("AWS_REGION"),
    envs: need("BATCH_ENVS")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((code) => readEnv(vars, code)),
  };
}
