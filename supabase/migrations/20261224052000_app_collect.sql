-- 앱에서 로그인한 사람이 직접 수집할 수 있게 한다. run_lanes 스크립트까지 실행한 뒤 Supabase SQL Editor에서 실행한다.
-- 다시 실행해도 된다. 이 파일의 이전 버전을 실행한 데이터베이스에서도 최종 상태가 같다.
-- 지우는 권한은 아무에게도 주지 않는다.

-- 앱 수집을 다른 환경에 열기 / 닫기 (SQL Editor에서 관리자만 할 수 있다)
-- update public.environments set app_collect = true where code = 'qd';
-- update public.environments set app_collect = false where code = 'qd';

begin;

-- 앱에서 수집해도 되는 환경인지. 처음 만들 때 qa만 켜고, 다시 실행할 때는 그동안 바꾼 값을 그대로 둔다.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_attribute
    where attrelid = 'public.environments'::regclass and attname = 'app_collect' and not attisdropped
  ) then
    alter table public.environments add column app_collect boolean not null default false;
    update public.environments set app_collect = true where code = 'qa';
  end if;
end;
$$;

-- 앱이 수집한 기록. 누가 수집하는 중인지도 여기서 본다. 아래 두 함수로만 쓴다.
create table if not exists public.collections (
  id uuid primary key default gen_random_uuid(),
  env text not null references public.environments (code),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  -- 앱이 도중에 꺼지면 RUNNING으로 남는다. 시작한 지 10분이 지나면 다음 수집이 FAILED로 바꾼다.
  status text not null default 'RUNNING' check (status in ('RUNNING', 'SUCCEEDED', 'FAILED')),
  saved integer,     -- ECS에서 읽은 실행 수
  restored integer,  -- 로그에서 읽은 실행 수
  unread integer,    -- 결과를 아직 모르는 실행 수
  error text,        -- 분류한 이유의 이름. 오류 원문은 넣지 않는다
  collected_by uuid not null default auth.uid()
);

create index if not exists collections_env_started_at_idx on public.collections (env, started_at);

-- 이전 버전에서는 RUNNING이 여러 개 남을 수 있었다. 만료됐거나 더 새로운 것이 있으면 닫는다.
update public.collections c
set status = 'FAILED', finished_at = now(), error = 'expired'
where c.status = 'RUNNING' and (
  c.started_at <= now() - interval '10 minutes'
  or exists (
    select 1 from public.collections n
    where n.env = c.env and n.status = 'RUNNING' and (n.started_at, n.id) > (c.started_at, c.id)
  )
);

create unique index if not exists collections_one_running_idx on public.collections (env) where status = 'RUNNING';

alter table public.collections enable row level security;

-- 이전 버전이 넓게 준 권한과 규칙을 거둔다.
drop policy if exists "허용된 사람만 시작한다" on public.collections;
drop policy if exists "자기가 시작한 수집만 끝낸다" on public.collections;
drop policy if exists "허용된 사람만 고친다" on public.environments;
drop policy if exists "허용된 사람만 넣는다" on public.runs;
drop policy if exists "허용된 사람만 고친다" on public.runs;

-- 앱 사용자가 직접 쓰는 테이블은 runs뿐이다. app_collect도 바꿀 수 없다.
revoke all on public.collections, public.environments, public.runs from anon, authenticated;
grant select on public.collections, public.environments, public.runs to authenticated;
grant insert, update on public.runs to authenticated;

drop policy if exists "허용된 사람만 읽는다" on public.collections;
create policy "허용된 사람만 읽는다" on public.collections
  for select to authenticated using ((select public.is_allowed_user()));

drop policy if exists "허용된 사람만 열린 환경에 넣는다" on public.runs;
create policy "허용된 사람만 열린 환경에 넣는다" on public.runs
  for insert to authenticated
  with check (
    (select public.is_allowed_user()) and env in (select code from public.environments where app_collect)
  );

drop policy if exists "허용된 사람만 열린 환경을 고친다" on public.runs;
create policy "허용된 사람만 열린 환경을 고친다" on public.runs
  for update to authenticated
  using (
    (select public.is_allowed_user()) and env in (select code from public.environments where app_collect)
  )
  with check (
    (select public.is_allowed_user()) and env in (select code from public.environments where app_collect)
  );

-- 다시 저장(upsert)하려면 키 열의 권한도 있어야 해서, 키가 바뀌는 것은 트리거로 막는다.
create or replace function public.keep_run_key()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'runs의 env와 task_id는 바꿀 수 없습니다.' using errcode = '42501';
end;
$$;

revoke all on function public.keep_run_key() from public, anon, authenticated;

drop trigger if exists keep_run_key on public.runs;
create trigger keep_run_key
  before update on public.runs
  for each row
  when ((old.env, old.task_id) is distinct from (new.env, new.task_id))
  execute function public.keep_run_key();

-- 수집을 시작해도 되면 기록을 만들고 {id, started_at}을, 아니면 {skipped: 'running' | 'recent', retry_in: 초}를 돌려준다.
-- 테이블에 직접 쓸 권한을 주지 않으려고 만든 사람의 권한으로 돈다. 그래서 누가 불렀는지 직접 확인한다.
create or replace function public.start_collection(p_env text, p_auto boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_until timestamptz;
  v_result jsonb;
begin
  if not public.is_allowed_user() or auth.uid() is null
    or not exists (select 1 from public.environments where code = p_env and app_collect)
  then
    raise exception '수집할 수 없는 사람이거나 환경입니다.' using errcode = '42501';
  end if;

  -- 여러 사람이 동시에 불러도 한 명씩 확인하고 넣는다. 트랜잭션이 끝나면 풀린다.
  perform pg_advisory_xact_lock(hashtextextended('batchman.collections.' || p_env, 0));
  v_now := clock_timestamp();

  update public.collections
  set status = 'FAILED', finished_at = v_now, error = 'expired'
  where env = p_env and status = 'RUNNING' and started_at <= v_now - interval '10 minutes';

  if exists (select 1 from public.collections where env = p_env and status = 'RUNNING') then
    return jsonb_build_object('skipped', 'running', 'retry_in', 60);
  end if;

  -- 자동 수집은 마지막 수집이 시작된 때부터 10분마다 한다. PC의 시계가 조금 달라도 거르지 않게 30초 일찍 받는다.
  -- 버튼은 끝난 지 2분이 지나면 받는다. 터미널 수집기가 수집한 것도 본다.
  -- 시계가 빠른 PC가 남긴 미래의 시각은 무시한다.
  select max(t.until) into v_until
  from (
    select last_collected_at + case when p_auto then interval '570 seconds' else interval '2 minutes' end as until
    from public.environments
    where code = p_env and last_collected_at <= v_now
    union all
    select finished_at + interval '2 minutes'
    from public.collections
    where env = p_env and status = 'SUCCEEDED' and finished_at <= v_now and not coalesce(p_auto, false)
  ) t;
  if v_until > v_now then
    return jsonb_build_object('skipped', 'recent', 'retry_in', ceil(extract(epoch from v_until - v_now))::integer);
  end if;

  insert into public.collections (env, started_at, collected_by) values (p_env, v_now, auth.uid())
  returning jsonb_build_object('id', id, 'started_at', started_at) into v_result;
  return v_result;
end;
$$;

-- 자기가 시작한 수집을 끝낸다. p_error가 비어 있으면 성공이고, 환경의 마지막 수집 시각도 함께 바꾼다.
-- 끝냈으면 true, 이미 끝났거나 10분이 지났거나 자기 것이 아니면 아무것도 바꾸지 않고 false.
create or replace function public.finish_collection(
  p_id uuid, p_error text, p_saved integer, p_restored integer, p_unread integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_env text;
  v_started timestamptz;
begin
  if not public.is_allowed_user() then
    raise exception '수집할 수 없는 사람입니다.' using errcode = '42501';
  end if;

  update public.collections
  set finished_at = v_now,
      status = case when p_error is null then 'SUCCEEDED' else 'FAILED' end,
      -- 분류한 이름만 받는다.
      error = case when p_error is null or p_error ~ '^[a-z]{1,20}$' then p_error else 'failed' end,
      saved = p_saved, restored = p_restored, unread = p_unread
  where id = p_id and collected_by = auth.uid() and status = 'RUNNING'
    and started_at > v_now - interval '10 minutes'
    and env in (select code from public.environments where app_collect)
  returning env, started_at into v_env, v_started;
  if not found then
    return false;
  end if;

  if p_error is null then
    update public.environments
    set last_error = null,
        -- 그사이 터미널 수집기가 더 늦게 시작해 끝냈으면 그 시각을 둔다. 미래의 시각은 바로잡는다.
        last_collected_at = case
          when last_collected_at between v_started and v_now then last_collected_at
          else v_started
        end
    where code = v_env;
  end if;
  return true;
end;
$$;

revoke all on function
  public.start_collection(text, boolean),
  public.finish_collection(uuid, text, integer, integer, integer)
from public, anon;
grant execute on function
  public.start_collection(text, boolean),
  public.finish_collection(uuid, text, integer, integer, integer)
to authenticated;

commit;

-- 새 테이블과 함수를 API가 바로 알게 한다.
notify pgrst, 'reload schema';
