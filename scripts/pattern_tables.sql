-- 로컬 패턴 엔진(D:\stocks\kpattern) → trading-journal 연동 테이블
-- Supabase 대시보드 → SQL Editor에 붙여넣고 실행. 여러 번 실행해도 안전.
-- 쓰기는 로컬 `kpat export-journal --upload`(service_role 키, RLS 우회), 읽기는 앱(로그인 사용자).

create table if not exists pattern_library (
  id                 text primary key,     -- 패턴 파일 id (예: lu3_bear_lu)
  name               text,
  description        text,
  conditions         jsonb,                -- 한글 조건 요약 목록
  tags               jsonb,
  journal_categories jsonb,                -- 매매일지 기법 분류(예: ["음봉매매-종배"])
  stats              jsonb,                -- {n, n_base, rate, d1_close_med, d1_high_med, d1_lu_rate, mfe_5_med, ...}
  data_to            text,                 -- 데이터 마지막 날
  updated_at         timestamptz default now()
);

create table if not exists pattern_events (
  pattern_id text not null,
  kind       text not null,                -- 'setup'(기본 조건 완성) | 'complete'(패턴 완성)
  code       text not null,                -- 종목코드
  stock      text,                         -- 종목명(매매일지 trades.stock 과 같은 키)
  date       text not null,                -- 'YYYY-MM-DD' (그 이벤트가 완성된 거래일)
  data       jsonb,                        -- {d1_close, d1_high, d1_lu, completed_next, anchor_date}
  updated_at timestamptz default now(),
  primary key (pattern_id, kind, code, date)
);
create index if not exists pattern_events_stock_date on pattern_events (stock, date);

alter table pattern_library enable row level security;
alter table pattern_events  enable row level security;
drop policy if exists pattern_library_authenticated on pattern_library;
create policy pattern_library_authenticated on pattern_library for all to authenticated using (true) with check (true);
drop policy if exists pattern_events_authenticated on pattern_events;
create policy pattern_events_authenticated on pattern_events for all to authenticated using (true) with check (true);
-- scripts/secure_rls.sql 의 테이블 목록에도 'pattern_library', 'pattern_events' 를 추가해 두면 같은 잠금 규칙이 유지된다.
