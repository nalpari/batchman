-- 첫 화면의 숫자와 실행 도표가 함께 쓰는 조회. runs 스크립트를 실행한 뒤 Supabase SQL Editor에서 실행한다. 다시 실행해도 된다.

begin;

-- 기간 안에 끝난 실행을 배치마다 한 행으로 묶는다. API는 한 번에 1,000행까지만 돌려주는데, 행 수가 배치 수라 넘지 않는다.
create or replace function public.run_lanes(p_env text, p_since timestamptz)
returns table (
  job text,           -- 이름을 모르면 비운다
  runs jsonb,         -- [상태, 시작, 종료]의 목록. 끝난 순서이고 시각은 1970년부터 센 초(소수는 버림)
  last_failure jsonb  -- 가장 최근 실패의 종료 정보. 실패가 없으면 비운다
)
language sql
stable
set search_path = ''
as $$
  select
    coalesce(r.job_name, r.schedule_name),
    jsonb_agg(
      jsonb_build_array(
        r.status,
        -- 그냥 정수로 바꾸면 반올림돼 자정 직전의 실행이 다음 날로 넘어간다.
        floor(extract(epoch from coalesce(r.started_at, r.stopped_at)))::bigint,
        floor(extract(epoch from r.stopped_at))::bigint
      )
      order by r.stopped_at, r.task_id
    ),
    (
      array_agg(
        jsonb_build_object(
          'exit_code', r.exit_code, 'stop_code', r.stop_code, 'stop_reason', r.stop_reason
        )
        order by r.stopped_at desc, r.task_id desc
      ) filter (where r.status = 'FAILED')
    )[1]
  from public.runs r
  where r.env = p_env and r.stopped_at >= p_since
  group by 1
  order by 1;
$$;

revoke all on function public.run_lanes(text, timestamptz) from public, anon;
grant execute on function public.run_lanes(text, timestamptz) to authenticated;

commit;
