-- 실패한 실행의 AI 원인 분석과, 정각부터 10분마다 한 번만 하는 자동 수집.
-- app_collect 스크립트까지 실행한 뒤 Supabase SQL Editor에서 실행한다. 다시 실행해도 된다.
-- 이전 버전을 실행한 데이터베이스에서도 최종 상태가 같다. 저장한 분석은 그대로 남는다.
-- app_collect 스크립트를 나중에 다시 실행하면 start_collection()이 예전 규칙으로 돌아가므로 이 파일도 다시 실행한다.
-- 앱 수집이 열린 환경(environments.app_collect)만 분석한다. 지우는 권한은 아무에게도 주지 않는다.

begin;

-- 10분 칸마다 시작한 분석 수. 여러 PC를 합쳐 한도를 지키려고 데이터베이스에서 센다. start_analysis()와 redo_analysis()만 바꾼다.
alter table public.environments
  add column if not exists analysis_slot timestamptz,
  add column if not exists analysis_count integer not null default 0;

-- 실행 하나에 한 행. 아래 세 함수로만 쓴다. 로그는 앱이 가린 것만 받는다.
create table if not exists public.analyses (
  env text not null,
  task_id text not null,
  -- 앱이 도중에 꺼지면 ANALYZING으로 남는다. 시작한 지 10분이 지나면 다른 앱이 다시 시작할 수 있다.
  status text not null check (status in ('ANALYZING', 'DONE', 'FAILED')),
  attempts integer not null default 1,  -- 3번 실패하면 더 하지 않는다
  lease uuid not null,                  -- 시작한 쪽만 끝낼 수 있게 하는 값
  started_at timestamptz not null,
  finished_at timestamptz,
  error text,                           -- 분류한 이유의 이름. 오류 원문은 넣지 않는다
  model text,
  title text,                           -- 원인 한 문장
  points jsonb,                         -- 원인 설명. [{text, lines: [줄 번호]}]
  unknowns jsonb,                       -- 로그로 확인하지 못한 점. [글]
  evidence jsonb,                       -- 근거 줄. [{n: 줄 번호, text: 가린 글, cause: 최초 원인인지}]
  analyzed_by uuid not null,
  primary key (env, task_id),
  foreign key (env, task_id) references public.runs (env, task_id)
);

-- 이 파일의 이전 버전에는 없던 열. 그때 저장한 분석은 비어 있다.
alter table public.analyses
  add column if not exists prompt text,          -- 코딩 AI에 붙여 넣을 수정 요청
  add column if not exists confirmed jsonb,      -- 소스로 확인한 점. [{text, refs: [{file, line}]}]. 소스를 보지 않았으면 비운다
  add column if not exists source_kind text,     -- 참조한 저장소의 종류, 이름, 커밋. 이름만 있고 커밋이 없으면 코드를 찾지 못한 것이다
  add column if not exists source_repo text,
  add column if not exists source_ref text,
  add column if not exists source_built boolean, -- 그 커밋이 실행한 이미지의 것인지
  -- 사람이 버튼으로 다시 받는 중인 것. 새 결과가 나올 때까지 위의 결과를 그대로 두려고 따로 둔다. 끝나면 비운다.
  add column if not exists redo_lease uuid,
  add column if not exists redo_by uuid,
  add column if not exists redo_started_at timestamptz,
  add column if not exists redo_error text;      -- 다시 받지 못한 이유. 이전 결과가 있을 때만 남긴다

-- 이 파일의 이전 버전은 다시 받다가 꺼진 실행을 자동 분석이 이어받아도 표시를 남겨, 새 결과를 이전 결과라고 보였다.
-- 기한이 지났고 그 뒤에 자동 분석이 시작했거나 끝난 것만 비운다. 이전 결과를 둔 채 꺼진 것은 그대로 둔다.
update public.analyses
set redo_lease = null, redo_by = null, redo_started_at = null, redo_error = null
where redo_started_at <= now() - interval '10 minutes' and coalesce(finished_at, started_at) > redo_started_at;

alter table public.analyses enable row level security;

revoke all on public.analyses from anon, authenticated;
grant select on public.analyses to authenticated;

drop policy if exists "허용된 사람만 읽는다" on public.analyses;
create policy "허용된 사람만 읽는다" on public.analyses
  for select to authenticated using ((select public.is_allowed_user()));

-- 수집을 시작해도 되면 기록을 만들고 {id, started_at}을, 아니면 {skipped: 'running' | 'recent', retry_in: 초}를 돌려준다.
-- app_collect 스크립트의 것에서 자동 수집의 규칙만 바꿨다. 버튼으로 하는 수집의 규칙은 그대로다.
create or replace function public.start_collection(p_env text, p_auto boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_slot timestamptz;
  v_until timestamptz;
  v_result jsonb;
begin
  if not public.is_allowed_user() or auth.uid() is null then
    raise exception '수집할 수 없는 사람이거나 환경입니다.' using errcode = '42501';
  end if;

  -- 여러 사람이 동시에 불러도 한 명씩 확인하고 넣는다. 트랜잭션이 끝나면 풀린다.
  perform pg_advisory_xact_lock(hashtextextended('batchman.collections.' || p_env, 0));
  v_now := clock_timestamp();

  update public.collections
  set status = 'FAILED', finished_at = v_now, error = 'expired'
  where env = p_env and status = 'RUNNING' and started_at <= v_now - interval '10 minutes';

  -- 누가 닫는 중이면 끝날 때까지 기다렸다가 닫힌 것으로 본다. finish_collection()과 같은 순서로 잠가 서로 기다리지 않게 한다.
  perform 1 from public.environments where code = p_env and app_collect for no key update;
  if not found then
    raise exception '수집할 수 없는 사람이거나 환경입니다.' using errcode = '42501';
  end if;
  -- 기다리는 사이에 끝난 수집을 미래의 것으로 보지 않게 다시 읽는다.
  v_now := clock_timestamp();

  if exists (select 1 from public.collections where env = p_env and status = 'RUNNING') then
    return jsonb_build_object('skipped', 'running', 'retry_in', 60);
  end if;

  if p_auto then
    -- 자동 수집은 매시 0분, 10분, 20분…에 시작하는 칸마다 한 번만 성공한다. PC가 몇 대든 같다.
    -- 이 칸에서 버튼이나 터미널 수집기가 이미 수집했으면 그것으로 친다. 실패했으면 다른 PC가 다시 할 수 있다.
    v_slot := date_bin('10 minutes', v_now, timestamptz '2000-01-01 00:00:00+00');
    if exists (
      select 1 from public.collections
      where env = p_env and status = 'SUCCEEDED' and started_at between v_slot and v_now
    ) or exists (
      select 1 from public.environments where code = p_env and last_collected_at between v_slot and v_now
    ) then
      v_until := v_slot + interval '10 minutes';
    end if;
  else
    -- 버튼은 끝난 지 2분이 지나면 받는다. 터미널 수집기가 수집한 것도 본다.
    -- 시계가 빠른 PC가 남긴 미래의 시각은 무시한다.
    select max(t.until) into v_until
    from (
      select last_collected_at + interval '2 minutes' as until
      from public.environments
      where code = p_env and last_collected_at <= v_now
      union all
      select finished_at + interval '2 minutes'
      from public.collections
      where env = p_env and status = 'SUCCEEDED' and finished_at <= v_now
    ) t;
  end if;
  if v_until > v_now then
    return jsonb_build_object('skipped', 'recent', 'retry_in', ceil(extract(epoch from v_until - v_now))::integer);
  end if;

  insert into public.collections (env, started_at, collected_by) values (p_env, v_now, auth.uid())
  returning jsonb_build_object('id', id, 'started_at', started_at) into v_result;
  return v_result;
end;
$$;

-- 지난 24시간에 실패한 실행 중 아직 분석하지 않은 가장 최근 것을 맡고 {task_id, lease, started_at, stopped_at, commit}을 돌려준다.
-- 맡은 것이 없거나 이 10분 칸에서 모든 PC를 합쳐 5건을 시작했으면 null.
-- 시작하지 못한 실행은 로그가 없어 뺀다. 결과가 있는 실행은 다시 고르지 않는다.
-- 테이블에 직접 쓸 권한을 주지 않으려고 만든 사람의 권한으로 돈다. 그래서 누가 불렀는지 직접 확인한다.
create or replace function public.start_analysis(p_env text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_slot timestamptz;
  v_run record;
  v_lease uuid := gen_random_uuid();
begin
  if not public.is_allowed_user() or auth.uid() is null then
    raise exception '분석할 수 없는 사람이거나 환경입니다.' using errcode = '42501';
  end if;

  -- 여러 PC가 동시에 불러도 같은 실행을 두 번 맡지 않는다. 트랜잭션이 끝나면 풀린다.
  perform pg_advisory_xact_lock(hashtextextended('batchman.analyses.' || p_env, 0));
  -- 환경의 행을 잡고 확인한다. 누가 닫는 중이면 끝날 때까지 기다렸다가 닫힌 것으로 보고,
  -- 여기서 잡은 뒤에는 맡기고 끝날 때까지 닫히지 않는다. 실행을 저장하는 쪽은 막지 않는 잠금이다.
  perform 1 from public.environments where code = p_env and app_collect for no key update;
  if not found then
    raise exception '분석할 수 없는 사람이거나 환경입니다.' using errcode = '42501';
  end if;
  v_now := clock_timestamp();
  v_slot := date_bin('10 minutes', v_now, timestamptz '2000-01-01 00:00:00+00');
  if exists (
    select 1 from public.environments where code = p_env and analysis_slot = v_slot and analysis_count >= 5
  ) then
    return null;
  end if;

  loop
    select r.task_id, r.started_at, r.stopped_at, r.commit into v_run
    from public.runs r
    left join public.analyses a on a.env = r.env and a.task_id = r.task_id
    where r.env = p_env and r.status = 'FAILED' and r.started_at is not null
      -- 시계가 틀려 미래에 끝난 실행은 화면에 보이지 않으므로 그 시각이 될 때까지 뺀다.
      and r.stopped_at > v_now - interval '24 hours' and r.stopped_at <= v_now
      and (
        a.task_id is null
        or (
          a.attempts < 3
          and (
            -- 방금 실패한 것을 같은 차례에 또 고르지 않는다.
            (a.status = 'FAILED' and a.finished_at <= v_now - interval '5 minutes')
            or (a.status = 'ANALYZING' and a.started_at <= v_now - interval '10 minutes')
          )
          -- 누가 버튼으로 다시 받는 중이면 뺀다.
          and (a.redo_started_at is null or a.redo_started_at <= v_now - interval '10 minutes')
        )
      )
    order by r.stopped_at desc, r.task_id
    limit 1
    for share of r; -- 고르는 사이에 결과가 바로잡혔으면 뺀다.
    if not found then
      return null;
    end if;

    -- 끝내는 함수는 위의 잠금을 쓰지 않는다. 고른 뒤에 끝났을 수 있어 바꾸기 직전의 행으로 다시 확인한다.
    insert into public.analyses as a (env, task_id, status, lease, started_at, analyzed_by)
    values (p_env, v_run.task_id, 'ANALYZING', v_lease, v_now, auth.uid())
    on conflict (env, task_id) do update
    set status = 'ANALYZING', attempts = a.attempts + 1, lease = excluded.lease,
        started_at = excluded.started_at, finished_at = null, error = null, analyzed_by = excluded.analyzed_by,
        -- 다시 받다가 꺼진 것을 이어받는다. 남겨 두면 새 결과를 이전 결과로 안다.
        redo_lease = null, redo_by = null, redo_started_at = null, redo_error = null
    where a.attempts < 3
      and (a.redo_started_at is null or a.redo_started_at <= v_now - interval '10 minutes')
      and (
        (a.status = 'FAILED' and a.finished_at <= v_now - interval '5 minutes')
        or (a.status = 'ANALYZING' and a.started_at <= v_now - interval '10 minutes')
      );
    exit when found;
    -- 그사이 끝났으면 다음 것을 고른다.
  end loop;

  -- 다시 맡은 것도 센다. 비용은 시작할 때마다 든다.
  update public.environments
  set analysis_slot = v_slot, analysis_count = case when analysis_slot = v_slot then analysis_count + 1 else 1 end
  where code = p_env;

  return jsonb_build_object(
    'task_id', v_run.task_id, 'lease', v_lease, 'started_at', v_run.started_at, 'stopped_at', v_run.stopped_at,
    'commit', v_run.commit
  );
end;
$$;

-- 사람이 고른 실행 하나를 다시 분석하려고 맡는다. 맡았으면 start_analysis()와 같은 모양을 돌려주고 finish_analysis()로 끝낸다.
-- 못 맡았으면 {skipped: 'missing' | 'running' | 'limit', retry_in: 초}. 24시간이 지났거나 3번 실패한 실행도 받는다.
-- 10분에 5건인 한도는 자동 분석과 함께 쓴다. attempts는 바꾸지 않아 자동 분석의 기회가 늘지도 줄지도 않는다.
create or replace function public.redo_analysis(p_env text, p_task_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_slot timestamptz;
  v_run record;
  v_lease uuid := gen_random_uuid();
begin
  if not public.is_allowed_user() or auth.uid() is null then
    raise exception '분석할 수 없는 사람이거나 환경입니다.' using errcode = '42501';
  end if;

  -- start_analysis()와 같은 잠금이라 자동 분석과도 겹치지 않는다.
  perform pg_advisory_xact_lock(hashtextextended('batchman.analyses.' || p_env, 0));
  perform 1 from public.environments where code = p_env and app_collect for no key update;
  if not found then
    raise exception '분석할 수 없는 사람이거나 환경입니다.' using errcode = '42501';
  end if;

  select r.task_id, r.started_at, r.stopped_at, r.commit into v_run
  from public.runs r
  where r.env = p_env and r.task_id = p_task_id and r.status = 'FAILED' and r.started_at is not null
  for share;
  if not found then
    return jsonb_build_object('skipped', 'missing');
  end if;

  v_now := clock_timestamp();
  if exists (
    select 1 from public.analyses
    where env = p_env and task_id = p_task_id
      and ((status = 'ANALYZING' and started_at > v_now - interval '10 minutes') or redo_started_at > v_now - interval '10 minutes')
  ) then
    return jsonb_build_object('skipped', 'running');
  end if;

  v_slot := date_bin('10 minutes', v_now, timestamptz '2000-01-01 00:00:00+00');
  if exists (
    select 1 from public.environments where code = p_env and analysis_slot = v_slot and analysis_count >= 5
  ) then
    return jsonb_build_object('skipped', 'limit', 'retry_in', ceil(extract(epoch from v_slot + interval '10 minutes' - v_now))::integer);
  end if;

  -- 분석한 적이 없으면 횟수가 0인 실패로 만들어 둔다. 도중에 꺼져도 자동 분석이 이어받을 수 있다.
  insert into public.analyses
    (env, task_id, status, attempts, lease, started_at, finished_at, error, analyzed_by, redo_lease, redo_by, redo_started_at)
  values (p_env, p_task_id, 'FAILED', 0, gen_random_uuid(), v_now, v_now, 'cancelled', auth.uid(), v_lease, auth.uid(), v_now)
  on conflict (env, task_id) do update
  set redo_lease = excluded.redo_lease, redo_by = excluded.redo_by, redo_started_at = excluded.redo_started_at, redo_error = null;

  update public.environments
  set analysis_slot = v_slot, analysis_count = case when analysis_slot = v_slot then analysis_count + 1 else 1 end
  where code = p_env;

  return jsonb_build_object(
    'task_id', v_run.task_id, 'lease', v_lease, 'started_at', v_run.started_at, 'stopped_at', v_run.stopped_at,
    'commit', v_run.commit
  );
end;
$$;

-- 자기가 맡은 분석을 끝낸다. p_error가 비어 있으면 성공이다.
-- 끝냈으면 true, 이미 끝났거나 10분이 지났거나 자기 것이 아니거나 실행이 이제 실패가 아니면 아무것도 바꾸지 않고 false.
-- 이전 버전은 인자가 달라 남겨 두면 API가 어느 것을 부를지 정하지 못한다.
drop function if exists public.finish_analysis(text, text, uuid, text, text, text, jsonb, jsonb, jsonb);
create or replace function public.finish_analysis(
  p_env text, p_task_id text, p_lease uuid, p_error text,
  p_model text, p_title text, p_points jsonb, p_unknowns jsonb, p_evidence jsonb,
  p_prompt text, p_confirmed jsonb, p_source_kind text, p_source_repo text, p_source_ref text, p_source_built boolean
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if not public.is_allowed_user() then
    raise exception '분석할 수 없는 사람입니다.' using errcode = '42501';
  end if;
  if p_error is null and (
    coalesce(length(p_title), 0) not between 1 and 200
    or coalesce(length(p_model), 0) not between 1 and 200
    or jsonb_typeof(p_points) is distinct from 'array'
    or jsonb_typeof(p_unknowns) is distinct from 'array'
    or jsonb_typeof(p_evidence) is distinct from 'array'
    or coalesce(length(p_prompt), 0) not between 1 and 20000
    or jsonb_typeof(coalesce(p_confirmed, '[]')) is distinct from 'array'
    or length(p_points::text) + length(p_unknowns::text) + length(p_evidence::text) + length(coalesce(p_confirmed::text, '')) > 50000
    -- 저장소의 이름만 받는다. 주소나 토큰이 들어올 수 없는 모양이다.
    or (p_source_kind is null) <> (p_source_repo is null)
    or p_source_kind not in ('codecommit', 'github')
    or p_source_repo !~ '^[A-Za-z0-9_.-]{1,100}(/[A-Za-z0-9_.-]{1,100})?$'
    or p_source_ref !~ '^[0-9a-f]{40}$'
  ) then
    raise exception '분석 결과의 모양이 틀립니다.' using errcode = '22023';
  end if;

  -- 분석하는 사이에 실행의 결과가 바로잡혔으면 남기지 않는다.
  perform 1 from public.runs where env = p_env and task_id = p_task_id and status = 'FAILED' for share;
  if not found then
    return false;
  end if;

  update public.analyses
  set finished_at = v_now,
      status = case when p_error is null then 'DONE' else 'FAILED' end,
      -- 분류한 이름만 받는다.
      error = case when p_error is null or p_error ~ '^[a-z]{1,20}$' then p_error else 'failed' end,
      -- AI가 로그를 읽기 전에 멈춘 것만 횟수에 넣지 않는다. 그 PC의 연결이나 키 문제로 다른 PC의 기회를 쓰지 않는다.
      attempts = case when p_error in ('aws', 'cancelled', 'key', 'credit') then attempts - 1 else attempts end,
      model = case when p_error is null then p_model end,
      title = case when p_error is null then p_title end,
      points = case when p_error is null then p_points end,
      unknowns = case when p_error is null then p_unknowns end,
      evidence = case when p_error is null then p_evidence end,
      prompt = case when p_error is null then p_prompt end,
      confirmed = case when p_error is null then p_confirmed end,
      source_kind = case when p_error is null then p_source_kind end,
      source_repo = case when p_error is null then p_source_repo end,
      source_ref = case when p_error is null then p_source_ref end,
      source_built = case when p_error is null then p_source_built end,
      redo_lease = null, redo_by = null, redo_started_at = null, redo_error = null
  where env = p_env and task_id = p_task_id and lease = p_lease and analyzed_by = auth.uid()
    and status = 'ANALYZING' and started_at > v_now - interval '10 minutes'
    -- 10분이 되는 순간에 누가 버튼으로 다시 받기 시작했으면 그쪽에 맡긴다. 여기서 끝내면 그 잠금을 지운다.
    and redo_lease is null
    and env in (select code from public.environments where app_collect);
  if found then
    return true;
  end if;

  -- 버튼으로 다시 받은 것. 성공했을 때만 결과를 바꾸고, 실패하면 이전 결과를 그대로 둔 채 이유만 남긴다. 횟수는 세지 않는다.
  update public.analyses
  set redo_lease = null, redo_by = null, redo_started_at = null,
      redo_error = case when p_error is not null and status = 'DONE' then case when p_error ~ '^[a-z]{1,20}$' then p_error else 'failed' end end,
      status = case when p_error is null or status = 'DONE' then 'DONE' else 'FAILED' end,
      error = case when p_error is null or status = 'DONE' then null when p_error ~ '^[a-z]{1,20}$' then p_error else 'failed' end,
      finished_at = case when p_error is null or status <> 'DONE' then v_now else finished_at end,
      analyzed_by = case when p_error is null then redo_by else analyzed_by end,
      model = case when p_error is null then p_model else model end,
      title = case when p_error is null then p_title else title end,
      points = case when p_error is null then p_points else points end,
      unknowns = case when p_error is null then p_unknowns else unknowns end,
      evidence = case when p_error is null then p_evidence else evidence end,
      prompt = case when p_error is null then p_prompt else prompt end,
      confirmed = case when p_error is null then p_confirmed else confirmed end,
      source_kind = case when p_error is null then p_source_kind else source_kind end,
      source_repo = case when p_error is null then p_source_repo else source_repo end,
      source_ref = case when p_error is null then p_source_ref else source_ref end,
      source_built = case when p_error is null then p_source_built else source_built end
  where env = p_env and task_id = p_task_id and redo_lease = p_lease and redo_by = auth.uid()
    and redo_started_at > v_now - interval '10 minutes'
    and env in (select code from public.environments where app_collect);
  return found;
end;
$$;

revoke all on function
  public.start_collection(text, boolean),
  public.start_analysis(text),
  public.redo_analysis(text, text),
  public.finish_analysis(text, text, uuid, text, text, text, jsonb, jsonb, jsonb, text, jsonb, text, text, text, boolean)
from public, anon;
grant execute on function
  public.start_collection(text, boolean),
  public.start_analysis(text),
  public.redo_analysis(text, text),
  public.finish_analysis(text, text, uuid, text, text, text, jsonb, jsonb, jsonb, text, jsonb, text, text, text, boolean)
to authenticated;

commit;

-- 새 테이블과 함수를 API가 바로 알게 한다.
notify pgrst, 'reload schema';
