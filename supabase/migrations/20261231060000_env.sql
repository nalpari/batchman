-- 배치 설정. 관리자가 한 번 적으면 팀원은 .env.local 없이 쓴다. analyses 스크립트까지 실행한 뒤 Supabase SQL Editor에서 실행한다.
-- 다시 실행해도 된다. 적어 둔 값은 그대로 남는다. 값을 넣는 방법은 맨 아래에 있다.
-- 저장소가 공개이므로 실제 값은 이 파일에 적지 않는다.
-- 고치는 것은 Supabase 관리자뿐이다. 앱에서는 아무도 쓰지 못한다.

begin;

create table if not exists public.env (
  name text primary key,
  value text not null
);

-- 아래 이름만 받는다. 키나 토큰을 실수로 넣으면 팀원 모두가 읽게 된다. 앱의 목록은 src/lib/env-vars.ts에 있다.
alter table public.env drop constraint if exists env_name_check;
alter table public.env add constraint env_name_check check (
  name in ('AWS_REGION', 'CODE_REPO')
  or name ~ '^BATCH_(QD|QA|LIVE)_(CLUSTER|FAMILY|CONTAINER|LOG_GROUP|ACCOUNT)$'
);

alter table public.env enable row level security;

revoke all on public.env from public, anon, authenticated;
grant select on public.env to authenticated;

drop policy if exists "허용된 사람만 읽는다" on public.env;
create policy "허용된 사람만 읽는다" on public.env
  for select to authenticated using ((select public.is_allowed_user()));

commit;

-- 새 테이블을 API가 바로 알게 한다.
notify pgrst, 'reload schema';

-- 값 넣기. SQL Editor의 새 쿼리에 아래를 붙여 넣고 앞의 "-- "를 지운 뒤, 따옴표 안에 값을 적어 실행한다.
-- 빈칸으로 둔 이름은 건너뛰고 표에 있던 값을 그대로 둔다. 고칠 때도 고칠 값만 적어 다시 실행한다.
-- 값에 작은따옴표가 있으면 두 번('') 적는다.
-- CODE_REPO에는 이름이나 HTTPS 주소만 적어도 되지만, 그러면 QA(없으면 QD)의 계정에서 찾는다.
-- insert into public.env (name, value)
-- select name, btrim(value) from (values
--   ('AWS_REGION',            ''),   -- 예: ap-northeast-2
--
--   ('BATCH_QD_CLUSTER',      ''),
--   ('BATCH_QD_FAMILY',       ''),
--   ('BATCH_QD_CONTAINER',    ''),
--   ('BATCH_QD_LOG_GROUP',    ''),
--   ('BATCH_QD_ACCOUNT',      ''),
--
--   ('BATCH_QA_CLUSTER',      ''),
--   ('BATCH_QA_FAMILY',       ''),
--   ('BATCH_QA_CONTAINER',    ''),
--   ('BATCH_QA_LOG_GROUP',    ''),
--   ('BATCH_QA_ACCOUNT',      ''),
--
--   ('BATCH_LIVE_CLUSTER',    ''),
--   ('BATCH_LIVE_FAMILY',     ''),
--   ('BATCH_LIVE_CONTAINER',  ''),
--   ('BATCH_LIVE_LOG_GROUP',  ''),
--   ('BATCH_LIVE_ACCOUNT',    ''),
--
--   ('CODE_REPO',             '')    -- 코드 저장소의 ARN
-- ) as v(name, value)
-- where btrim(value) <> ''
-- on conflict (name) do update set value = excluded.value;

-- 값 지우기
-- delete from public.env where name = 'CODE_REPO';
