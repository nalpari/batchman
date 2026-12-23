-- 배치 실행 기록과 수집 상태. allowed_users 스크립트를 실행한 뒤 Supabase SQL Editor에서 한 번 실행한다.
-- 쓰기는 수집기(secret 키, service_role)만 한다. 웹은 읽기만 한다.

begin;

-- 로그인했고 allowed_users에 있는 활성 계정인지. 다른 테이블의 접근 규칙도 이 함수를 쓴다.
create function public.is_allowed_user()
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.allowed_users
    where email = lower(auth.jwt() ->> 'email') and active
  );
$$;

create table public.environments (
  code text primary key,
  last_collected_at timestamptz, -- 마지막으로 성공한 수집이 시작된 시각
  last_error text                -- 마지막 수집이 실패한 이유. 성공하면 비운다
);

insert into public.environments (code) values ('qa'), ('qd'), ('prd');

create table public.runs (
  env text not null references public.environments (code),
  task_id text not null,         -- ECS 태스크 ID
  job_name text,                 -- 못 찾으면 비운다
  schedule_name text,            -- 사람이 직접 돌린 실행은 비운다
  scheduled_at timestamptz,
  started_at timestamptz,        -- 시작하지 못한 실행은 비운다
  stopped_at timestamptz not null,
  -- STOPPED는 도중에 중지된 실행, UNKNOWN은 끝났지만 결과를 아직 읽지 못한 실행이다.
  status text not null check (status in ('SUCCEEDED', 'FAILED', 'STOPPED', 'UNKNOWN')),
  exit_code integer,
  stop_code text,
  stop_reason text,
  commit text,                   -- 이미지 태그
  job_execution_id bigint,
  source text not null check (source in ('ecs', 'log')), -- log는 로그로 되살린 실행
  collected_at timestamptz not null default now(),
  primary key (env, task_id)
);

create index runs_env_stopped_at_idx on public.runs (env, stopped_at);

-- 기간 안에 끝난 실행을 잡과 상태별로 센다. API는 한 번에 1,000행까지만 돌려주므로 화면에서 행을 세지 않는다.
create function public.run_counts(p_env text, p_since timestamptz)
returns table (job text, status text, runs bigint)
language sql
stable
set search_path = ''
as $$
  select coalesce(r.job_name, r.schedule_name), r.status, count(*)
  from public.runs r
  where r.env = p_env and r.stopped_at >= p_since
  group by 1, 2;
$$;

alter table public.environments enable row level security;
alter table public.runs enable row level security;

revoke all on public.environments, public.runs from anon, authenticated;
grant select on public.environments, public.runs to authenticated;
grant select, update on public.environments to service_role;
grant select, insert, update on public.runs to service_role;

revoke all on function public.is_allowed_user(), public.run_counts(text, timestamptz) from public, anon;
grant execute on function public.is_allowed_user(), public.run_counts(text, timestamptz) to authenticated;

create policy "허용된 사람만 읽는다" on public.environments
  for select to authenticated using ((select public.is_allowed_user()));

create policy "허용된 사람만 읽는다" on public.runs
  for select to authenticated using ((select public.is_allowed_user()));

commit;
