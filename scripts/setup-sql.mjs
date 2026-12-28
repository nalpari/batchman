// 새 Supabase 프로젝트의 SQL Editor에 한 번에 붙여 넣을 글을 만든다. supabase/migrations의 파일을 이름순으로 잇기만 한다.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const at = (path) => new URL(`../supabase/${path}`, import.meta.url);
const names = readdirSync(at("migrations/")).filter((name) => name.endsWith(".sql")).sort();
const rule = `-- ${"=".repeat(76)}`;

const parts = [
  `-- pnpm db:sql이 만든 파일이다. 고치지 말고, supabase/migrations를 고친 뒤 다시 만든다.
-- 비어 있는 새 데이터베이스의 SQL Editor에서 한 번만 실행한다. 앞의 두 파일은 다시 실행할 수 없다.
-- 이미 쓰는 데이터베이스에는 새로 생긴 supabase/migrations의 파일만 실행한다.`,
  ...names.map((name) => `${rule}\n-- ${name}\n${rule}\n\n${readFileSync(at(`migrations/${name}`), "utf8").replaceAll("\r\n", "\n").trim()}`),
  `${rule}
-- 직접 할 일. 저장소가 공개라 사람과 환경은 여기에 적어 두지 않는다. 앞의 "-- "를 지우고 값을 바꿔 실행한다.
${rule}

-- 1. 들어올 수 있는 사람. 이메일은 소문자로 적는다. 없으면 아무도 들어오지 못한다.
-- insert into public.allowed_users (email, name) values
--   ('someone@example.com', '이름');

-- 2. (선택) 앱에서 수집하고 분석할 환경. qa는 위에서 이미 열었다.
-- update public.environments set app_collect = true where code = '...';`,
];

writeFileSync(at("setup.sql"), `${parts.join("\n\n")}\n`);
console.log(`supabase/setup.sql을 만들었습니다. (${names.length}개 파일)`);
