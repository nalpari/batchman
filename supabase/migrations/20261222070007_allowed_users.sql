-- 로그인을 허용할 사람의 목록. Supabase SQL Editor에서 한 번 실행한다.
-- 저장소가 공개이므로 실제 이메일은 이 파일에 적지 않는다.

begin;

create table public.allowed_users (
  email text primary key check (email = lower(email)),
  name text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.allowed_users enable row level security;

-- 웹은 읽기만 한다. 추가와 수정은 대시보드에서 직접 한다.
revoke all on public.allowed_users from anon, authenticated;
grant select on public.allowed_users to authenticated;

create policy "자기 이메일의 행만 읽는다"
  on public.allowed_users
  for select
  to authenticated
  using (email = lower((select auth.jwt()) ->> 'email'));

commit;

-- 사람 추가 (이메일은 소문자로)
-- insert into public.allowed_users (email, name) values ('user@example.com', '홍길동');

-- 접근 막기 / 다시 허용
-- update public.allowed_users set active = false where email = 'user@example.com';
-- update public.allowed_users set active = true where email = 'user@example.com';
