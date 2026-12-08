import { useState, useEffect, useCallback, useRef, useLayoutEffect } from "react";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { createClient } from "@supabase/supabase-js";
import { TRADE_CATEGORIES, CHART_ANGLE_NOTE, CHART_TF_NOTE, CHART_RULES_TEXT, SET_SYSTEM, buildStaticText, buildSetVariableText, parseSetResult, withMissed, parseMissed, stripMissed, AI_MISSED_PREFIX, buildMarketSection, buildMissedCard, isMissedCard, isAiMissedReason, lectureSubsetText, MISSED_DEEP_SYSTEM, buildMissedDeepText, parseMissedDeep, prevTradingDay, groupPatternEvents, describePatternGroup, buildPatternSection } from "./setAnalysis.js";

// ==================== 상수 / 설정 ====================
const TABS = ["🏠 대시보드", "📝 매매일지", "📊 통계", "📚 강의록", "🔴 실전매매", "📅 월간복기"];
const SB_URL = "https://vbdtrynddjryxcpgpisf.supabase.co";
const SB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZiZHRyeW5kZGpyeXhjcGdwaXNmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA0MDI0MDEsImV4cCI6MjA5NTk3ODQwMX0.p3Bs8i-sNz6GodYIXLg1BzdrTxAc9-jB2dZRaOKCW3M";
// SB_KEY(anon)는 원래 공개용 키 — 데이터는 RLS로 '로그인한 사용자만' 접근 가능(scripts/secure_rls.sql).
// 모든 DB 요청의 공통 헤더. 로그인하면 Authorization을 사용자 세션 토큰으로 교체(setAuthToken)
const HDR = { "Content-Type": "application/json", "apikey": SB_KEY, "Authorization": `Bearer ${SB_KEY}`, "Prefer": "resolution=merge-duplicates" };
const supa = createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
const setAuthToken = (token) => { HDR.Authorization = `Bearer ${token || SB_KEY}`; };

// ==================== Supabase 유틸 ====================
const sbGet = async (table) => {
  const r = await fetch(`${SB_URL}/rest/v1/${table}?select=*&order=id.asc`, { headers: HDR });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const TRADE_LIST_FIELDS = "id,stock,date,buy_price,sell_price,amount,pnl,pnl_rate,reason,technique,memo,ai_analysis,chart_desc,created_at,deleted_at";
const sbGetTrades = async () => {
  const r = await fetch(`${SB_URL}/rest/v1/trades?select=${TRADE_LIST_FIELDS}&deleted_at=is.null&order=id.asc`, { headers: HDR });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const sbGetTrash = async () => {
  const r = await fetch(`${SB_URL}/rest/v1/trades?select=${TRADE_LIST_FIELDS}&deleted_at=not.is.null&order=deleted_at.desc`, { headers: HDR });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const sbPatch = async (id, data) => {
  const HDR2 = { ...HDR, Prefer: "return=minimal" };
  const r = await fetch(`${SB_URL}/rest/v1/trades?id=eq.${id}`, { method: "PATCH", headers: HDR2, body: JSON.stringify(data) });
  if (!r.ok) throw new Error(await r.text());
};
// 목록 조회 시 이미지(base64)는 제외 - 대용량 payload 타임아웃 방지 (상세에서 지연 로딩)
const LIVE_LIST_FIELDS = "id,title,stock,date,text_content,summary,ai_analysis,category,created_at,deleted_at";
const LIVE_LIST_FIELDS_NOCAT = "id,title,stock,date,text_content,summary,ai_analysis,created_at,deleted_at";
const sbGetLiveTrades = async () => {
  let r = await fetch(`${SB_URL}/rest/v1/live_trades?select=${LIVE_LIST_FIELDS}&deleted_at=is.null&order=id.desc`, { headers: HDR });
  if (!r.ok) r = await fetch(`${SB_URL}/rest/v1/live_trades?select=${LIVE_LIST_FIELDS_NOCAT}&deleted_at=is.null&order=id.desc`, { headers: HDR }); // category 컬럼 미생성 시 폴백
  if (!r.ok) throw new Error(await r.text());
  return r.json();
};
const sbGetLiveImages = async (id) => {
  const r = await fetch(`${SB_URL}/rest/v1/live_trades?id=eq.${id}&select=images`, { headers: HDR });
  if (!r.ok) return [];
  const d = await r.json();
  try { return normLiveImgs(JSON.parse(d[0]?.images || "[]")); } catch { return []; }
};
// category 컬럼 미생성 환경용: category만 뺀 얕은 복사본
const withoutCategory = (o) => { const rest = { ...o }; delete rest.category; return rest; };
const sbPatchLive = async (id, data) => {
  const HDR2 = { ...HDR, Prefer: "return=minimal" };
  let r = await fetch(`${SB_URL}/rest/v1/live_trades?id=eq.${id}`, { method: "PATCH", headers: HDR2, body: JSON.stringify(data) });
  if (!r.ok && "category" in data) { // category 컬럼 미생성 시 제외하고 재시도
    const rest = withoutCategory(data);
    r = await fetch(`${SB_URL}/rest/v1/live_trades?id=eq.${id}`, { method: "PATCH", headers: HDR2, body: JSON.stringify(rest) });
  }
  if (!r.ok) throw new Error(await r.text());
};
// live_trades 저장: category 컬럼 미생성 환경에서도 깨지지 않도록 실패 시 category 제외 후 재시도
const sbUpsertLive = async (rows) => {
  let r = await fetch(`${SB_URL}/rest/v1/live_trades`, { method: "POST", headers: HDR, body: JSON.stringify(rows) });
  if (!r.ok) {
    const stripped = rows.map(withoutCategory);
    r = await fetch(`${SB_URL}/rest/v1/live_trades`, { method: "POST", headers: HDR, body: JSON.stringify(stripped) });
  }
  if (!r.ok) throw new Error(await r.text());
};
const sbDeleteOld = async (before) => {
  const r = await fetch(`${SB_URL}/rest/v1/trades?deleted_at=lt.${before}`, { method: "DELETE", headers: HDR });
  if (!r.ok) throw new Error(await r.text());
};
const sbGetChartImg = async (id) => {
  const r = await fetch(`${SB_URL}/rest/v1/trades?id=eq.${id}&select=chart_img`, { headers: HDR });
  if (!r.ok) return null;
  const d = await r.json();
  return d[0]?.chart_img || null;
};
const sbUpsert = async (table, rows) => {
  const r = await fetch(`${SB_URL}/rest/v1/${table}`, { method: "POST", headers: HDR, body: JSON.stringify(rows) });
  if (!r.ok) throw new Error(await r.text());
};
// KRX 실제 시세(OHLCV·상한가·갭·등락률·지수) - 파이썬 스크립트가 사전수집. 없으면 null
const sbGetMarketData = async (stock, date) => {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/market_data?stock=eq.${encodeURIComponent(stock)}&date=eq.${date}&select=data&limit=1`, { headers: HDR });
    if (!r.ok) return null;
    const d = await r.json();
    return d[0]?.data || null;
  } catch { return null; }
};
// 매매일지를 저장하면 서버(춘천)가 1분 안에 그 종목·날짜 시세를 수집(+NXT 보정)한다.
// 분석을 바로 눌러 아직 없으면 최대 3분 기다림. 당일 매매는 장 마감(18:30) 후에만 수집되므로 그 전엔 기다리지 않음
const waitMarketData = async (stock, date, onWait) => {
  let md = await sbGetMarketData(stock, date);
  if (md) return md;
  const now = new Date(), today = now.toLocaleDateString("sv-SE");   // 로컬(한국) 날짜 YYYY-MM-DD
  if (!date || date > today || (date === today && now.getHours() * 60 + now.getMinutes() < 18 * 60 + 31)) return null;
  for (let i = 0; i < 12 && !md; i++) {
    onWait?.();
    await new Promise(r => setTimeout(r, 15000));
    md = await sbGetMarketData(stock, date);
  }
  return md;
};
// 과거 패턴 통계 — 로컬 패턴 엔진(D:\stocks kpattern)이 `kpat export-journal --upload`로 올린 pattern_library / pattern_events (scripts/pattern_tables.sql)
// 그 종목의 패턴 이벤트: 매매일과 직전 7일(연휴 뒤에도 전 거래일 setup 포함). 테이블 미생성·실패면 []
const sbGetPatternEvents = async (stock, date) => {
  const name = String(stock || "").split(",")[0].trim();
  if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return [];
  try {
    const from = new Date(Date.parse(`${date}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10);
    const r = await fetch(`${SB_URL}/rest/v1/pattern_events?stock=eq.${encodeURIComponent(name)}&date=gte.${from}&date=lte.${date}&select=pattern_id,kind,date,data`, { headers: HDR });
    return r.ok ? await r.json() : [];
  } catch { return []; }
};
// 패턴 라이브러리(통계)는 하루 한 번 바뀜 → 성공한 응답만 1시간 캐시(테이블 미생성·로그인 전 실패는 캐시하지 않고 다음에 다시 시도)
let patternLibCache = null, patternLibAt = 0;
const sbGetPatternLibrary = async () => {
  if (patternLibCache && Date.now() - patternLibAt < 36e5) return patternLibCache;
  try {
    const r = await fetch(`${SB_URL}/rest/v1/pattern_library?select=id,name,stats,journal_categories,data_to`, { headers: HDR });
    if (!r.ok) return patternLibCache || {};
    patternLibCache = Object.fromEntries((await r.json()).map(p => [p.id, p]));
    patternLibAt = Date.now();
    return patternLibCache;
  } catch { return patternLibCache || {}; }
};
// 분석 프롬프트용 과거 패턴 통계 블록(setAnalysis.buildPatternSection). md = 그날 시세(직전 거래일 판정용, 없으면 직전 평일 기준)
// 테이블 미생성·조회 실패·해당 패턴 없음이면 "" — 분석은 그대로 진행
const patternSectionFor = async (stock, date, md) => {
  try {
    const [ev, lib] = await Promise.all([sbGetPatternEvents(stock, date), sbGetPatternLibrary()]);
    return buildPatternSection(ev, lib, date, prevTradingDay(date, md));
  } catch { return ""; }
};
const sbDelete = async (table, id) => {
  const r = await fetch(`${SB_URL}/rest/v1/${table}?id=eq.${id}`, { method: "DELETE", headers: HDR });
  if (!r.ok) throw new Error(await r.text());
};
const sbGetCorrections = async () => {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/analysis_corrections?select=*&order=created_at.desc&limit=10`, { headers: HDR });
    if (!r.ok) return [];
    return r.json();
  } catch { return []; }
};
const sbAddCorrection = async (original, corrected) => {
  const r = await fetch(`${SB_URL}/rest/v1/analysis_corrections`, {
    method: "POST",
    headers: { ...HDR, Prefer: "return=minimal" },
    body: JSON.stringify({ original_text: original, corrected_text: corrected }),
  });
  if (!r.ok) throw new Error(await r.text());
};
// 월간복기 리포트 클라우드 저장(monthly_reviews: month PK) - 테이블 미생성 시 조회 null/저장 예외
const sbGetReview = async (month) => {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/monthly_reviews?month=eq.${month}&select=content,created_at&limit=1`, { headers: HDR });
    if (!r.ok) return null;
    const d = await r.json();
    return d[0] ? { content: d[0].content, at: d[0].created_at } : null;
  } catch { return null; }
};
const sbSaveReview = async (month, content) => {
  const r = await fetch(`${SB_URL}/rest/v1/monthly_reviews`, {
    method: "POST",
    headers: { ...HDR, Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ month, content, created_at: new Date().toISOString() }),
  });
  if (!r.ok) throw new Error(await r.text());
};
// 흐름분석 저장 (flow_reviews 테이블) - 테이블 미생성 시 조회 null / 저장 예외
// 휴지통 포함 전체를 한 번에 받아 화면에서 deleted_at으로 분리 (deleted_at 컬럼 미생성 시 폴백: 전부 활성)
const sbGetFlowReviews = async () => {
  try {
    let r = await fetch(`${SB_URL}/rest/v1/flow_reviews?select=id,title,trade_ids,content,created_at,deleted_at&order=created_at.desc&limit=500`, { headers: HDR });
    if (!r.ok) r = await fetch(`${SB_URL}/rest/v1/flow_reviews?select=id,title,trade_ids,content,created_at&order=created_at.desc&limit=500`, { headers: HDR });
    if (!r.ok) return null;   // 테이블 미생성 등 → null(로컬 캐시 유지)
    return r.json();
  } catch { return null; }
};
const sbPatchFlowReview = async (id, patch) => {
  const r = await fetch(`${SB_URL}/rest/v1/flow_reviews?id=eq.${id}`, { method: "PATCH", headers: HDR, body: JSON.stringify(patch) });
  if (!r.ok) throw new Error(await r.text());
};
// 세트(같은 날·같은 종목) 정보: 체결 순서·B/S 배정·세트 흐름 분석 (trade_sets 테이블, 미생성 시 조회 null/저장 예외)
const sbGetTradeSets = async () => {
  try {
    const r = await fetch(`${SB_URL}/rest/v1/trade_sets?select=key,date,stock,trade_ids,markers,analysis,updated_at`, { headers: HDR });
    if (!r.ok) return null;
    return r.json();
  } catch { return null; }
};
const sbUpsertTradeSet = async (row) => {
  const r = await fetch(`${SB_URL}/rest/v1/trade_sets`, {
    method: "POST",
    headers: { ...HDR, Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(row),
  });
  if (!r.ok) throw new Error(await r.text());
};
const sbDeleteTradeSet = async (key) => {
  const r = await fetch(`${SB_URL}/rest/v1/trade_sets?key=eq.${encodeURIComponent(key)}`, { method: "DELETE", headers: HDR });
  if (!r.ok) throw new Error(await r.text());
};
const sbDeleteOldFlowReviews = async (before) => {
  const r = await fetch(`${SB_URL}/rest/v1/flow_reviews?deleted_at=lt.${before}`, { method: "DELETE", headers: HDR });
  if (!r.ok) throw new Error(await r.text());
};
const FLOW_CACHE = "flow_reviews_cache";
const loadFlowCache = () => { try { return JSON.parse(localStorage.getItem(FLOW_CACHE) || "[]"); } catch { return []; } };
const saveFlowCache = (list) => { try { localStorage.setItem(FLOW_CACHE, JSON.stringify(list.slice(0, 200))); } catch { /* 저장 공간 부족 등 — 로컬 캐시는 없어도 됨 */ } };

// 매매일지 분석 작업 저장소 — 모듈 수준이라 탭 이동(컴포넌트 언마운트)해도 유지
// - 대기열: 배치/흐름 분석을 순서대로 1건씩 실행 (흐름분석이 앞서 넣은 배치 분석 결과를 쓰도록 순서 보장)
// - singles: 분석 중인 매매 id (단건 분석은 매매별로 동시 실행, 같은 매매 중복 실행만 방지)
const jobStore = (() => {
  let waiting = [], running = null, seq = 0, reporter = null;
  const singles = new Set(), subs = new Set();
  const report = () => reporter?.("jqueue", running
    ? `${running.label}${running.progress ? ` ${running.progress}` : ""}${waiting.length ? ` · 대기 ${waiting.length}건` : ""}`
    : null);
  const emit = (evt) => { report(); subs.forEach(f => f(evt)); };
  const pump = async () => {
    if (running || !waiting.length) return;
    const job = waiting.shift();
    running = { id: job.id, kind: job.kind, label: job.label, progress: "" };
    emit({ type: "start" });
    let result, error;
    try {
      result = await job.run(p => { if (running?.id === job.id) { running = { ...running, progress: p }; emit({ type: "progress" }); } });
    } catch (e) { error = e?.message || String(e); }
    const done = running;
    running = null;
    emit({ type: "done", job: done, result, error });
    pump();
  };
  return {
    // 반환값: 내 앞에 있는 작업 수(0이면 즉시 시작)
    enqueue(kind, label, run) {
      const ahead = (running ? 1 : 0) + waiting.length;
      waiting.push({ id: ++seq, kind, label, run });
      emit({ type: "add" }); pump();
      return ahead;
    },
    cancel(id) { waiting = waiting.filter(j => j.id !== id); emit({ type: "cancel" }); },
    snapshot: () => ({ running, waiting: waiting.map(({ id, kind, label }) => ({ id, kind, label })), singles: [...singles] }),
    setReporter(fn) { reporter = fn; report(); },
    isSingle: (id) => singles.has(id),
    startSingle(id) { singles.add(id); emit({ type: "single" }); },
    endSingle(id) { singles.delete(id); emit({ type: "single" }); },
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
  };
})();
const sbSaveFlowReview = async (row) => {
  const r = await fetch(`${SB_URL}/rest/v1/flow_reviews`, {
    method: "POST",
    headers: { ...HDR, Prefer: "return=representation" },
    body: JSON.stringify(row),
  });
  if (!r.ok) throw new Error(await r.text());
  const d = await r.json();
  return d[0];
};
const sbDeleteFlowReview = async (id) => {
  const r = await fetch(`${SB_URL}/rest/v1/flow_reviews?id=eq.${id}`, { method: "DELETE", headers: HDR });
  if (!r.ok) throw new Error(await r.text());
};

// 실전매매 이미지: 하위호환 - 문자열(b64) 또는 {d:b64, s:종목태그} 모두 허용 → 항상 {d,s}로 정규화
const normLiveImgs = (arr) => (arr || []).map(x => (typeof x === "string" ? { d: x, s: "" } : { d: x.d, s: x.s || "" }));
// 종목 필드(콤마로 여러 개 가능) → 배열
const stockList = (s) => (s || "").split(",").map(x => x.trim()).filter(Boolean);
// 실전매매 분류: "" = 강사 실제 매매(교본) / "강의" = 교육 자료 / "시황" = 시황·테마맵·요약정리(매매 아님, 교본 차트로 쓰지 않음)
const isLiveTradeEntry = (t) => !t?.category;
// 이미지별 태그 "시황": 한 기록에 매매 차트와 테마맵·표가 섞여 있을 때, 차트가 아닌 이미지를 표시.
// 종목 태그가 아니므로 매매일지·흐름분석의 교본 차트 선택(종목 일치)에서 자동으로 빠지고, 실전매매 분석에선 참고 자료로만 읽힘
const MARKET_IMG_TAG = "시황";
// 이미지의 유효 종목: 태그가 있으면 태그, 없고 종목이 1개뿐이면 그 종목(자동), 여러 개면 미지정
const imgStock = (im, stocks) => im.s || (stocks.length === 1 ? stocks[0] : "");
// 관망(미진입): 매수가·매도가가 모두 비어있는 기록 = 실제 진입 없이 셋업/정답매매만 남긴 복기용 기록
const ocrDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || "").trim()) ? String(d).trim() : "");   // OCR 날짜: 형식이 맞을 때만, 아니면 빈 값
const isObserveTrade = (t) => !String(t?.buyPrice ?? "").trim() && !String(t?.sellPrice ?? "").trim();
// 종목명 매칭(공백/별표 무시, 우선주는 정확일치). 월간복기 등 모듈 전역에서 사용
const matchStockName = (a, b) => {
  if (!a || !b) return false;
  const n = s => s.replace(/\s+/g, "").replace(/^\*/, "").toLowerCase();
  const isPref = s => /우[A-Z]?$/.test(s.replace(/\s+/g, ""));
  if (isPref(a) || isPref(b)) return n(a) === n(b);
  return n(a) === n(b) || n(a).includes(n(b)) || n(b).includes(n(a));
};
// 월간복기 리포트 localStorage 저장(월별, 새로고침 유지)
const reviewKey = (m) => `monthly_review_${m}`;
const loadReview = (m) => { try { return JSON.parse(localStorage.getItem(reviewKey(m)) || "null"); } catch { return null; } };
const saveReview = (m, content, at) => { try { localStorage.setItem(reviewKey(m), JSON.stringify({ content, at: at || new Date().toISOString() })); } catch { /* 로컬 캐시 실패는 무시(클라우드 저장본이 기준) */ } };

const liveTradeToRow = (t) => ({
  id: t.id, title: t.title || null, stock: t.stock, date: t.date,
  text_content: t.textContent,
  images: JSON.stringify(normLiveImgs(t.images)),
  ai_analysis: t.aiAnalysis || null,
  summary: t.summary || null,
  category: t.category || null,
  created_at: t.createdAt,
  deleted_at: t.deletedAt || null,
});
const rowToLiveTrade = (r) => ({
  id: r.id, title: r.title || null, stock: r.stock, date: r.date,
  textContent: r.text_content,
  images: normLiveImgs((() => { try { return JSON.parse(r.images || "[]"); } catch { return []; } })()),
  aiAnalysis: r.ai_analysis,
  summary: r.summary || null,
  category: r.category || null,
  createdAt: r.created_at,
  deletedAt: r.deleted_at || null,
});
const techToRow = (t) => ({ id: t.id, name: t.name, category: t.category, timeframe: t.timeframe, entry: t.entry, exit: t.exit, pattern: t.pattern, tags: t.tags, notes: t.notes, raw_input: t.rawInput, created_at: t.createdAt });
const rowToTech = (r) => ({ id: r.id, name: r.name, category: r.category, timeframe: r.timeframe, entry: r.entry, exit: r.exit, pattern: r.pattern, tags: r.tags, notes: r.notes, rawInput: r.raw_input, createdAt: r.created_at });
const tradeToRow = (t) => ({ id: t.id, stock: t.stock, date: t.date, buy_price: t.buyPrice, sell_price: t.sellPrice, amount: t.amount, pnl: t.pnl, pnl_rate: t.pnlRate, reason: t.reason, technique: t.technique, memo: t.memo, chart_img: t.chartImg, ai_analysis: t.aiAnalysis, chart_desc: t.chartDesc, created_at: t.createdAt });
const rowToTrade = (r) => ({ id: r.id, stock: r.stock, date: r.date, buyPrice: r.buy_price, sellPrice: r.sell_price, amount: r.amount, pnl: r.pnl, pnlRate: r.pnl_rate, reason: r.reason, technique: r.technique, memo: r.memo, chartImg: r.chart_img, aiAnalysis: r.ai_analysis, chartDesc: r.chart_desc, createdAt: r.created_at, deletedAt: r.deleted_at || null });

// ==================== 매매 카테고리 ====================
// TRADE_CATEGORIES(기본 기법 목록)는 setAnalysis.js에서 import (세트 분석 프롬프트와 공용)
const BASE_TECHS = TRADE_CATEGORIES.filter(c => c !== "기타");
// '기타'에서 직접 입력해 저장한 기법들(매매 기록에서 수집) — 다음부터 선택지로 재사용
const customTechsOf = (techs) => [...new Set(techs.filter(t => t && t !== "기타" && !TRADE_CATEGORIES.includes(t)))].sort((a, b) => a.localeCompare(b, "ko"));

// 매매 기법 선택: 기본 기법 + 기타에서 추가한 기법 + 기타(직접 입력). value가 목록에 없으면 직접 입력 상태로 표시
const TechPicker = ({ value, onChange, custom = [], style, inputStyle, emptyLabel = "선택 안함", autoFocus = false }) => {
  const listed = (v) => BASE_TECHS.includes(v) || custom.includes(v);
  const [typing, setTyping] = useState(() => !!value && !listed(value));
  const selVal = typing ? "기타" : (value || "");
  return (
    <>
      <select value={selVal} onChange={e => { const v = e.target.value; setTyping(v === "기타"); onChange(v); }} style={style}>
        <option value="">{emptyLabel}</option>
        {BASE_TECHS.map(c => <option key={c} value={c}>{c}</option>)}
        {custom.length > 0 && (
          <optgroup label="기타에서 추가한 기법">
            {custom.map(c => <option key={c} value={c}>{c}</option>)}
          </optgroup>
        )}
        <option value="기타">기타 (직접 입력)</option>
      </select>
      {typing && (
        <input value={value === "기타" ? "" : (value || "")} onChange={e => onChange(e.target.value || "기타")}
          placeholder="기법 직접 입력 (다음부터 목록에서 선택 가능)" autoFocus={autoFocus}
          style={inputStyle || { ...style, marginTop: 6, border: "1px solid #4f8ef7", boxSizing: "border-box", width: "100%" }} />
      )}
    </>
  );
};

// 매매 카테고리를 기법군(예: "투매")과 진입시점(예: "시초")으로 분리
const TIMING_SUFFIXES = ["시초", "종배", "종가"];
const techGroupOf = (technique) => {
  if (!technique) return "미분류";
  const i = technique.lastIndexOf("-");
  if (i === -1) return technique;
  return TIMING_SUFFIXES.includes(technique.slice(i + 1)) ? technique.slice(0, i) : technique;
};
const techTimingOf = (technique) => {
  if (!technique) return "기타";
  const i = technique.lastIndexOf("-");
  if (i === -1) return "기타";
  const suffix = technique.slice(i + 1);
  return TIMING_SUFFIXES.includes(suffix) ? suffix : "기타";
};
const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
const dayOfWeek = (dateStr) => {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d).getDay();
};

// 원칙에 맞는 손절 기준(기법별, %): 손실이라도 이 값 이내(예: 상따 -2%까지)면 '원칙 손절'로 규율을 지킨 것 →
// 월간복기 '보정 승률'에서 성공적 실행으로 반영. 그보다 나쁜 손실은 '원칙 위반(늦은 손절)'. 미지정 기법은 기본값.
const STOP_LIMIT = { "상따": -2 };   // 필요 시 기법명: 허용손절폭(%) 추가/수정
const DEFAULT_STOP_LIMIT = -2;
const stopLimitOf = (technique) => (technique && STOP_LIMIT[technique] != null ? STOP_LIMIT[technique] : DEFAULT_STOP_LIMIT);
const isPrincipledStop = (t) => { const r = parseFloat(t?.pnlRate); return !isNaN(r) && r < 0 && r >= stopLimitOf(t.technique); };
const isViolationStop = (t) => { const r = parseFloat(t?.pnlRate); return !isNaN(r) && r < 0 && r < stopLimitOf(t.technique); };

// ==================== 공통 유틸 ====================
const categoryColor = (cat) => {
  if (!cat) return "#7f8c8d";
  if (cat.startsWith("장중매매")) return "#2980b9";
  if (cat.startsWith("음봉매매")) return "#8e44ad";
  if (cat.startsWith("투매")) return "#2980b9";
  if (cat.startsWith("상한가하락시작")) return "#c0392b";
  return ({
    "상따": "#e74c3c",
    "양봉종배": "#e67e22",
    "투경해제": "#27ae60",
    "단기과열": "#f39c12",
    "무증매매": "#16a085",
    "악재매매": "#7f8c8d",
    "기타": "#555",
  }[cat] || "#7f8c8d");
};
const pnlColor = (v) => v > 0 ? "#4caf50" : v < 0 ? "#e74c3c" : "#aaa";
const autoCalc = (form, field, value) => {
  const next = { ...form, [field]: value };
  const buy = parseFloat(next.buyPrice) || 0;
  const sell = parseFloat(next.sellPrice) || 0;
  const amt = parseFloat(next.amount) || 0;
  if (field === "buyPrice" || field === "sellPrice") {
    if (buy > 0 && sell > 0) {
      next.pnlRate = parseFloat(((sell - buy) / buy * 100).toFixed(2));
      if (amt > 0) next.pnl = Math.round(amt * (sell - buy) / buy);
    }
  } else if (field === "amount") {
    if (amt > 0) {
      if (buy > 0 && sell > 0) next.pnl = Math.round(amt * (sell - buy) / buy);
      else if (parseFloat(next.pnlRate)) next.pnl = Math.round(amt * parseFloat(next.pnlRate) / 100);
    }
  } else if (field === "pnlRate") {
    const rate = parseFloat(value) || 0;
    if (amt > 0 && rate !== 0) next.pnl = Math.round(amt * rate / 100);
  } else if (field === "pnl") {
    const pnlVal = parseFloat(value) || 0;
    if (amt > 0 && pnlVal !== 0) next.pnlRate = parseFloat((pnlVal / amt * 100).toFixed(2));
  }
  return next;
};
const fmtNum = (v) => {
  if (v === "" || v == null) return "";
  const s = String(v).replace(/,/g, "");
  if (s === "-") return "-";
  const n = parseFloat(s);
  return isNaN(n) ? "" : Math.round(n).toLocaleString("ko-KR");
};

const filterKakaoText = (raw) => {
  const lines = raw.split('\n');
  const kept = [];
  let keeping = false; // [용] 메시지 블록을 추출 중인지
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^\[용\]/.test(trimmed)) {
      // [용] 메시지 시작 → 추출 켜기. [용]과 타임스탬프 제거 후 '사진'만 있으면 스킵
      keeping = true;
      const content = trimmed.replace(/^\[용\]/, '').replace(/^\s*\[[^\]]+\]/, '').trim();
      if (content !== '사진') kept.push(trimmed);
    } else if (/^\[[^\]]+\]/.test(trimmed)) {
      // [용]이 아닌 다른 대괄호(다른 발신자/시스템) → 추출 끄기
      keeping = false;
    } else if (keeping && trimmed && trimmed !== '사진') {
      // 대괄호로 시작하지 않는 줄 = [용] 메시지의 연속 행 → 다음 대괄호 전까지 함께 추출
      kept.push(trimmed);
    }
  }
  return kept.join('\n');
};

// 검색 매처: 기본은 띄어쓰기 포함 문자열 그대로. " and "/" or "를 쓰면 AND/OR 연산(각 항은 부분일치)
const makeMatcher = (query) => {
  const q = (query || "").trim();
  if (!q) return null;
  const low = q.toLowerCase();
  let mode = "literal", terms = [q];
  if (/\s+or\s+/i.test(q)) { mode = "or"; terms = q.split(/\s+or\s+/i); }
  else if (/\s+and\s+/i.test(q)) { mode = "and"; terms = q.split(/\s+and\s+/i); }
  const lt = terms.map(t => t.trim().toLowerCase()).filter(Boolean);
  if (!lt.length) return null;
  return (text) => {
    const t = (text || "").toLowerCase();
    if (mode === "or") return lt.some(x => t.includes(x));
    if (mode === "and") return lt.every(x => t.includes(x));
    return t.includes(low);
  };
};
// 검색 하이라이트용: 매칭 항(term) 목록 반환
const searchTerms = (query) => {
  const q = (query || "").trim();
  if (!q) return [];
  if (/\s+or\s+/i.test(q)) return q.split(/\s+or\s+/i).map(t => t.trim()).filter(Boolean);
  if (/\s+and\s+/i.test(q)) return q.split(/\s+and\s+/i).map(t => t.trim()).filter(Boolean);
  return [q];
};
// 텍스트에서 term들을 하이라이트한 React 조각 반환
const highlightText = (text, terms) => {
  const clean = (terms || []).map(t => (t || "").trim()).filter(Boolean);
  if (!text || !clean.length) return text;
  const esc = clean.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${esc.join("|")})`, "gi");
  const lowTerms = clean.map(t => t.toLowerCase());
  return String(text).split(re).map((p, i) =>
    lowTerms.includes(p.toLowerCase())
      ? <mark key={i} style={{ background: "#f0b232", color: "#000", borderRadius: 2, padding: "0 1px" }}>{p}</mark>
      : <span key={i}>{p}</span>
  );
};

// Claude 호출·시세 수집은 서버 함수(/api/*)로만 — API 키는 Vercel 서버 환경변수에만 있고 브라우저 JS에는 없음.
// 서버는 로그인 세션 토큰을 Supabase에 확인한 뒤에만 처리(api/_auth.js)
const callApi = async (path, init = {}) => {
  const { data } = await supa.auth.getSession();   // 만료 임박 시 자동 갱신된 토큰
  const token = data.session?.access_token;
  if (!token) { const e = new Error("로그인이 필요합니다"); e.status = 401; throw e; }
  const res = await fetch(path, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  if (res.status === 401) { const e = new Error("로그인 세션이 만료됐습니다 — 새로고침 후 다시 로그인해 주세요"); e.status = 401; throw e; }
  return res;
};
// AI 분석 공통 모델. 2026-09 벤치(8건, 교차 심사)에서 opus-5-5@high가 fable-5 대비 품질↑·비용↓, medium 대비 맞대결 23:9 우세
const AI_MODEL = "claude-opus-5-5";
const AI_EFFORT = "high";
// 과부하(529)·거부(refusal)·빈 응답 시 대체 모델 (벤치 2위)
const FALLBACK_MODEL = { "claude-opus-5-5": "claude-fable-5-1", "claude-fable-5-1": "claude-opus-5-5", "claude-fable-5": "claude-opus-5-5" };
// 차트 판독 공통 규칙(CHART_ANGLE_NOTE·CHART_TF_NOTE)은 setAnalysis.js에서 import (세트 분석 프롬프트와 공용)
const claude = async (system, userContent, maxTokens = 1000, temperature, model = "claude-sonnet-4-6", effort, meta) => {
  const headers = { "Content-Type": "application/json" };
  const RETRYABLE = new Set([500, 529]);
  // 1회 요청(500/529는 백오프 재시도). 성공 시 {text, stop} 반환, 그 외 HTTP 오류는 status 붙여 throw
  const post = async (mdl, sys, content, eff) => {
    const body = JSON.stringify({ model: mdl, max_tokens: maxTokens, system: sys, messages: [{ role: "user", content }],
      ...(temperature !== undefined ? { temperature } : {}), ...(eff ? { output_config: { effort: eff } } : {}) });
    for (let attempt = 0; attempt < 3; attempt++) {
      let res;
      try {
        res = await callApi("/api/claude", { method: "POST", headers, body });
      } catch (e) { if (e.status === 401) throw e; throw new Error(`네트워크 오류 (연결): ${e.message}`, { cause: e }); }
      if (res.status === 504) { const err = new Error("서버 처리 시간(5분) 초과 — 다시 시도해 주세요"); err.status = 504; throw err; }
      if (res.ok) {
        const data = await res.json();
        // 캐시 적중 확인용(cache_read_input_tokens가 0이면 고정 블록이 매번 바뀌는 것)
        if (data.usage?.cache_read_input_tokens || data.usage?.cache_creation_input_tokens) console.info("[claude usage]", mdl, data.usage);
        return { text: data.content?.map(b => b.text || "").join("") || "", stop: data.stop_reason };
      }
      if (RETRYABLE.has(res.status) && attempt < 2) {
        const wait = res.status === 529 ? 8000 : 4000;
        await new Promise(r => setTimeout(r, wait * (attempt + 1)));
        continue;
      }
      let msg = res.status;
      try { const d = await res.json(); msg = d.error?.message || msg; } catch { /* 오류 본문이 JSON이 아니면 상태 코드만 표시 */ }
      const err = new Error(`API 오류 ${res.status}: ${msg}`);
      err.status = res.status;
      throw err;
    }
  };
  const fb = FALLBACK_MODEL[model];
  let r;
  try {
    r = await post(model, system, userContent, effort);
  } catch (e) {
    // 과부하(529)가 계속되면 대체 모델로 (분석이 실패로 끝나지 않도록)
    if (e.status === 529 && fb) r = await post(fb, system, userContent);
    else throw e;
  }
  if (meta) meta.stop = r.stop;   // 호출부가 출력 한도 잘림(max_tokens)을 확인할 수 있게
  if (r.text.trim()) return r.text;
  // 빈 응답/거부: ① 대체 모델(이미지 포함 그대로) → ② 첨부 이미지가 안전분류기 오탐을 일으킨 경우 대비, 이미지 빼고 텍스트만
  if (fb) {
    try { const r2 = await post(fb, system, userContent); if (r2.text.trim()) return r2.text; } catch { /* 대체 모델도 실패 → 다음 단계(이미지 제외 재시도) */ }
  }
  if (Array.isArray(userContent) && userContent.some(b => b.type === "image")) {
    const textOnly = userContent.filter(b => b.type !== "image");
    const sys2 = (system ? system + "\n" : "") + "(참고: 첨부 이미지는 처리 불가로 제외됨. 텍스트만으로 분석하고, 차트/이미지 기반 항목은 '이미지 없음'으로 명시.)";
    try { const r3 = await post(model, sys2, textOnly, effort); if (r3.text.trim()) return r3.text; } catch { /* 이것도 실패 → 아래에서 원래 응답 기준으로 오류 */ }
  }
  throw new Error(r.stop === "refusal"
    ? "모델이 응답을 거부했습니다(refusal). 대체 모델·이미지 제외로 재시도했으나 실패 — 이미지를 교체하거나 텍스트만으로 시도해 주세요."
    : r.stop === "max_tokens"
      ? "출력 한도(max_tokens)에 도달해 본문이 비었습니다. 다시 시도해 주세요."
      : "빈 응답을 받았습니다. 잠시 후 다시 시도해 주세요.");
};
// 긴 출력(종합·리포트)용: 출력 한도에 걸려 잘리면 한도를 늘려 1회 재시도, 그래도 잘리면 표시를 붙여 반환
const claudeFull = async (system, content, maxTokens, model, effort) => {
  const m1 = {};
  const t1 = await claude(system, content, maxTokens, undefined, model, effort, m1);
  if (m1.stop !== "max_tokens") return t1;
  const m2 = {};
  const t2 = await claude(system, content, Math.min(maxTokens * 2, 64000), undefined, model, effort, m2);
  return m2.stop === "max_tokens" ? `${t2}\n\n> ⚠️ 출력 한도에 걸려 여기서 잘렸습니다 — 다시 분석해 주세요.` : t2;
};
const parseJSON = async (text) => {
  const m = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!m) throw new Error("JSON 없음");
  try { return JSON.parse(m[0]); } catch { /* 아래 보정 파싱으로 */ }
  try {
    const fixed = m[0].replace(/:\s*"([\s\S]*?)(?<!\\)"(?=\s*[,}\]])/g, (_, v) =>
      `: "${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "").replace(/\t/g, "\\t")}"`);
    return JSON.parse(fixed);
  } catch { /* 다음 보정으로 */ }
  try {
    const cleaned = m[0].replace(/,\s*([}\]])/g, "$1").replace(/([{,]\s*)(\w+):/g, '$1"$2":');
    return JSON.parse(cleaned);
  } catch { /* 아래에서 파싱 실패 처리 */ }
  throw new Error("AI 응답 파싱 실패. 이미지를 다시 붙여넣어 주세요.");
};
const toBase64 = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1]); r.onerror = () => rej(new Error("파일 읽기 실패")); r.readAsDataURL(file); });

// 텍스트 OCR용: JPEG 고품질(0.98) 변환 (한글 글자 오독 방지 - PNG보다 파일 크기 안전)
const compressImageForOCR = (file, maxPx = 3000) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(new Error("파일 읽기 실패"));
  reader.onload = (ev) => {
    const img = new Image();
    img.onerror = () => reject(new Error("이미지 로드 실패"));
    img.onload = () => {
      const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", 0.98).split(",")[1]);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
});

// 카카오톡 스크린샷 → 텍스트 추출 ([발신자] 내용 (시간) 형식, 시간순, 이모지 제외)
const extractKakaoText = async (file) => {
  const b64 = await compressImageForOCR(file);
  const raw = await claude(
    "카카오톡 채팅 스크린샷에서 메시지를 정확히 텍스트로 옮기는 전문가. 지시한 형식의 줄만 출력한다.",
    [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
      { type: "text", text: "이 카카오톡 채팅 스크린샷의 모든 말풍선 메시지를 추출하라.\n- 위에서 아래로(시간 오름차순) 보이는 순서 그대로 유지.\n- 각 메시지를 '[발신자] 내용 (시간)' 형식으로 한 줄씩 출력. 발신자 이름은 프로필/말풍선에 표시된 이름을 사용(대개 '용'). 시간은 '오전 8:44'처럼 보이는 그대로 괄호 안에 넣고, 시간이 표시되지 않은 메시지는 ' (시간)' 부분을 아예 생략.\n- 이모지, 이모티콘, 스티커, 그리고 메시지에 달린 반응 개수(하트/엄지 등 아이콘 뒤에 붙는 숫자)는 모두 제외.\n- 날짜 구분선, 시스템 안내, '사진', '읽음' 표시 등은 제외.\n- 원문 그대로 옮길 것(요약 및 의역 금지, 오타나 말줄임표도 그대로). 한 말풍선이 여러 줄이면 공백으로 이어 한 줄로.\n다른 설명 없이 추출된 줄만 출력." },
    ],
    3000, undefined, "claude-opus-4-8"
  );
  return (raw || "").trim();
};

// 이미지를 JPEG로 압축/리사이즈 (대용량 이미지 → API 요청 크기 초과 방지)
// ── AI 전송용 이미지: 장수 제한 대신 '요청 용량' 기준 ──
// Claude는 긴 변 약 1568px 초과 이미지를 어차피 줄여서 보므로 그 크기로 재인코딩해 보냄(저장된 원본은 그대로)
const AI_IMG_PX = 1568;
const _shrinkCache = new Map();
const shrinkForAI = (b64) => new Promise((resolve) => {
  if (!b64) return resolve(b64);
  const key = `${b64.length}:${b64.slice(-64)}`;
  if (_shrinkCache.has(key)) return resolve(_shrinkCache.get(key));
  const img = new Image();
  img.onload = () => {
    try {
      const sc = Math.min(1, AI_IMG_PX / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      let out = c.toDataURL("image/jpeg", 0.88).split(",")[1];
      if (!out || out.length >= b64.length) out = b64;
      if (_shrinkCache.size > 300) _shrinkCache.clear();
      _shrinkCache.set(key, out); resolve(out);
    } catch { resolve(b64); }
  };
  img.onerror = () => resolve(b64);
  img.src = `data:image/jpeg;base64,${b64}`;
});
// 앱의 AI 요청은 Vercel 서버 함수를 거치는데 요청 1건 한도가 4.5MB → 여유를 두고 4.2MB 안에서 이미지를 채움(API 한도 100장)
const AI_REQ_LIMIT = 4_200_000;
const AI_MAX_IMGS = 95;
const jsonBytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
const imgBlock = (d) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } });
// imgs: 우선순위 순 base64 → 축소 후 예산(otherBytes 제외 나머지) 안에 들어가는 것만. {fit, dropped}
const fitImagesForAI = async (imgs, otherBytes, maxCount = AI_MAX_IMGS) => {
  const fit = []; let used = otherBytes + 30000, dropped = 0;
  for (const b of imgs) {
    const d = await shrinkForAI(b);
    if (fit.length >= maxCount || used + d.length + 200 > AI_REQ_LIMIT) { dropped++; continue; }
    used += d.length + 200; fit.push(d);
  }
  return { fit, dropped };
};

const compressImage = (file, maxPx = 2048) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(new Error("파일 읽기 실패"));
  reader.onload = (ev) => {
    const img = new Image();
    img.onerror = () => reject(new Error("이미지 로드 실패"));
    img.onload = () => {
      const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", 0.92).split(",")[1]);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
});

const b64ToFile = (b64, mime) => {
  const bytes = atob(b64); const arr = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
  return new File([new Blob([arr], { type: mime })], "img", { type: mime });
};

const parsePptxToSlides = async (file) => {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const ALLOWED_EXT = ["png","jpg","jpeg","gif","bmp","webp"];

  const slideKeys = Object.keys(zip.files)
    .filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => +a.match(/\d+/)[0] - +b.match(/\d+/)[0]);

  return Promise.all(slideKeys.map(async key => {
    const xml = await zip.files[key].async("text");
    const texts = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)]
      .map(m => m[1]).filter(t => t.trim()).join("\n");

    const relsKey = key.replace("slides/slide", "slides/_rels/slide").replace(".xml", ".xml.rels");
    const images = [];
    if (zip.files[relsKey]) {
      const relsXml = await zip.files[relsKey].async("text");
      for (const rel of [...relsXml.matchAll(/<Relationship[^>]+>/g)]) {
        if (!/\/image"/.test(rel[0])) continue;
        const t = rel[0].match(/Target="\.\.\/media\/([^"]+)"/);
        if (!t) continue;
        const ext = t[1].split(".").pop().toLowerCase();
        if (!ALLOWED_EXT.includes(ext)) continue;
        const mKey = `ppt/media/${t[1]}`;
        if (!zip.files[mKey]) continue;
        const b64 = await zip.files[mKey].async("base64");
        const mime = ["jpg","jpeg"].includes(ext) ? "image/jpeg" : `image/${ext}`;
        images.push({ b64, mime });
      }
    }
    return { texts, images };
  }));
};

const parseXlsCsvToTrades = async (file) => {
  const ext = file.name.split('.').pop().toLowerCase();
  const num = s => parseFloat(String(s || 0).replace(/,/g, '').replace(/^'/, '')) || 0;
  // 따옴표 안의 쉼표를 올바르게 처리하는 CSV 파서
  const csvLine = (line) => {
    const fields = []; let field = ''; let inQ = false;
    for (const c of line) {
      if (c === '"') { inQ = !inQ; }
      else if (c === ',' && !inQ) { fields.push(field.trim()); field = ''; }
      else { field += c; }
    }
    fields.push(field.trim());
    return fields;
  };
  let rows = [];
  if (ext === 'csv') {
    let text = await file.text();
    if (!text.includes('종목')) {
      text = await new Promise((res, rej) => {
        const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej;
        r.readAsText(file, 'EUC-KR');
      });
    }
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const hi = lines.findIndex(l => l.includes('종목명'));
    if (hi === -1) throw new Error('종목명 컬럼 없음');
    const headers = csvLine(lines[hi]);
    for (let i = hi + 1; i < lines.length; i++) {
      const vals = csvLine(lines[i]);
      if (!vals.some(Boolean)) continue;
      const row = {}; headers.forEach((h, j) => { row[h] = vals[j] || ''; });
      rows.push(row);
    }
  } else {
    const ab = await file.arrayBuffer();
    const wb = XLSX.read(ab, { type: 'array' });
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { raw: false, defval: '' });
  }

  // 컬럼명 정규화 (키움 형식 포함)
  const mapped = rows
    .filter(r => r['종목명'] || r['종목'])
    .map(r => ({
      stock: (r['종목명'] || r['종목'] || '').replace(/^[*']/, '').trim(),
      date: (r['일자'] || r['날짜'] || '').replace(/\//g, '-').trim(),
      qty: num(r['수량']),
      buyAmt: num(r['매입금액'] || r['매수금액']),
      sellAmt: num(r['매도금액'] || r['매도체결금액']),
      buyPrice: num(r['매입가'] || r['매입단가'] || r['매수가'] || r['매입가격'] || r['평균매입가']),
      sellPrice: num(r['매도체결가'] || r['매도단가'] || r['매도가'] || r['매도가격']),
      pnl: num(r['실현손익'] || r['매매손익'] || r['손익금액']),
    }))
    .filter(r => r.stock);

  // 날짜 + 종목명으로 그룹핑 후 머지
  const groups = {};
  for (const r of mapped) {
    const key = `${r.date}|${r.stock}`;
    (groups[key] = groups[key] || []).push(r);
  }

  return Object.values(groups).map(grp => {
    const totalQty  = grp.reduce((s, r) => s + r.qty, 0);
    const totalBuy  = grp.reduce((s, r) => s + r.buyAmt, 0);
    const totalSell = grp.reduce((s, r) => s + r.sellAmt, 0);
    const totalPnl  = grp.reduce((s, r) => s + r.pnl, 0);
    // 가중평균: Σ금액 / Σ수량
    const avgBuyPrice  = totalQty > 0 ? totalBuy  / totalQty : grp[0].buyPrice;
    const avgSellPrice = totalQty > 0 ? totalSell / totalQty : grp[0].sellPrice;
    // 수익률 = 실현손익 / 매입금액 × 100
    const pnlRate = totalBuy > 0 ? (totalPnl / totalBuy) * 100 : 0;
    return {
      stock: grp[0].stock,
      date: grp[0].date,
      buyPrice:  Math.round(avgBuyPrice),
      sellPrice: Math.round(avgSellPrice),
      pnl:       Math.round(totalPnl),
      pnlRate:   parseFloat(pnlRate.toFixed(2)),
      buyAmount: Math.round(totalBuy),
    };
  });
};

const box = { background: "#1a1d27", borderRadius: 10, border: "1px solid #2a2d3a", padding: "14px 16px" };
const label11 = { fontSize: 11, color: "#555", marginBottom: 3, textAlign: "left" };
const val14 = { fontSize: 14, color: "#ddd", background: "#13151f", padding: "8px 10px", borderRadius: 6, whiteSpace: "pre-wrap", lineHeight: 1.6, textAlign: "left" };

// AI 분석 텍스트(마크다운)를 간단히 렌더링 - **볼드**, ## 헤더, - 불릿, 줄바꿈 처리
const MD = ({ text, onTradeLink }) => {
  if (!text) return null;
  // **볼드** 와 [라벨](t:ID) 매매 링크 처리
  const inline = (s) => String(s).split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(t:\d+\))/g).map((p, i) => {
    const b = p.match(/^\*\*([\s\S]+)\*\*$/);
    if (b) return <strong key={i} style={{ color: "#fff" }}>{b[1]}</strong>;
    const lk = p.match(/^\[([^\]]+)\]\(t:(\d+)\)$/);
    if (lk) return onTradeLink
      ? <a key={i} onClick={e => { e.preventDefault(); onTradeLink(parseInt(lk[2])); }} style={{ color: "#4f8ef7", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: 2 }}>{lk[1]}</a>
      : <span key={i}>{lk[1]}</span>;
    return <span key={i}>{p}</span>;
  });
  const lines = String(text).split("\n");
  const out = [];
  const isRow = (s) => /^\s*\|.*\|\s*$/.test(s);
  const cells = (s) => s.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    // 마크다운 표 → 행마다 카드(첫 칸 = 제목, 나머지 = '헤더: 값'). 좁은 화면에서도 읽히도록 세로로 풀어 표시
    if (isRow(ln) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const head = cells(ln);
      let j = i + 2;
      while (j < lines.length && isRow(lines[j])) {
        const row = cells(lines[j]);
        out.push(
          <div key={`t${j}`} style={{ border: "1px solid #2a3a4a", borderRadius: 8, padding: "8px 10px", margin: "6px 0", background: "#141a24" }}>
            <div style={{ fontWeight: 700, color: "#fff", fontSize: 13, marginBottom: 4 }}>{inline(row[0])}</div>
            {row.slice(1).map((c, k) => c && (
              <div key={k} style={{ marginBottom: 3 }}><span style={{ color: "#8ab4f8", fontWeight: 600 }}>{head[k + 1] || ""}</span>{head[k + 1] ? ": " : ""}{inline(c)}</div>
            ))}
          </div>
        );
        j++;
      }
      i = j - 1;
      continue;
    }
    const h = ln.match(/^(#{1,4})\s+(.*)$/);
    if (h) { out.push(<div key={i} style={{ fontWeight: 700, color: "#fff", fontSize: h[1].length <= 2 ? 15 : 13, marginTop: i ? (h[1].length >= 3 ? 14 : 10) : 0, marginBottom: 4 }}>{inline(h[2])}</div>); continue; }
    const b = ln.match(/^\s*[-*]\s+(.*)$/);
    if (b) { out.push(<div key={i} style={{ display: "flex", gap: 6, marginBottom: 3 }}><span style={{ color: "#8e44ad", flexShrink: 0 }}>•</span><span>{inline(b[1])}</span></div>); continue; }
    if (ln.trim() === "") { out.push(<div key={i} style={{ height: 6 }} />); continue; }
    out.push(<div key={i} style={{ marginBottom: 3 }}>{inline(ln)}</div>);
  }
  return <>{out}</>;
};

const useIsMobile = () => {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const h = () => setW(window.innerWidth);
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);
  return w < 640;
};

// 렌더 중 Date.now() 대신 쓰는 현재 시각(상태). ms마다 갱신하고 켜지는 즉시 한 번 갱신, ms가 0이면 멈춤
const useNow = (ms) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ms) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, ms);
    return () => { clearTimeout(first); clearInterval(id); };
  }, [ms]);
  return now;
};

// 상세보기에서 목록으로 돌아갈 때, 직전에 보던 항목이 화면 맨 위에 보이도록 스크롤 위치 복원
const useScrollRestore = (view) => {
  const targetIdRef = useRef(null);
  useLayoutEffect(() => {
    if (view !== "list" || !targetIdRef.current) return;
    const id = targetIdRef.current;
    targetIdRef.current = null;
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: "auto", block: "start" });
  }, [view]);
  return targetIdRef;
};

// ==================== 대시보드 탭 ====================
function DashboardTab({ onNavigate }) {
  const [trades, setTrades] = useState([]);
  const [techniques, setTechniques] = useState([]);
  const [loading, setLoading] = useState(true);
  const isMobile = useIsMobile();

  useEffect(() => {
    Promise.all([sbGetTrades(), sbGet("techniques")])
      .then(([tr, te]) => { setTrades(tr.map(rowToTrade).filter(t => !t.deletedAt)); setTechniques(te.map(rowToTech)); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div style={{ color: "#555", padding: 40, textAlign: "center" }}>로딩 중...</div>;

  const scored = trades.filter(t => t.pnlRate !== "" && t.pnlRate != null && t.pnlRate !== undefined);
  const total = scored.length;
  const wins = scored.filter(t => parseFloat(t.pnlRate) > 0).length;
  const losses = scored.filter(t => parseFloat(t.pnlRate) < 0).length;
  const winRate = total ? ((wins / total) * 100).toFixed(1) : 0;
  const totalPnl = trades.reduce((s, t) => s + (parseFloat(t.pnl) || 0), 0);
  const avgWin = wins ? (scored.filter(t => parseFloat(t.pnlRate) > 0).reduce((s, t) => s + parseFloat(t.pnlRate), 0) / wins).toFixed(2) : 0;
  const avgLoss = losses ? (scored.filter(t => parseFloat(t.pnlRate) < 0).reduce((s, t) => s + parseFloat(t.pnlRate), 0) / losses).toFixed(2) : 0;
  const recent5 = [...trades].sort((a, b) => b.id - a.id).slice(0, 5);

  // 월별 손익
  const byMonth = {};
  trades.forEach(t => {
    const m = (t.date || "").slice(0, 7);
    if (!m) return;
    if (!byMonth[m]) byMonth[m] = 0;
    byMonth[m] += parseFloat(t.pnl) || 0;
  });
  const months = Object.entries(byMonth).sort((a, b) => a[0].localeCompare(b[0])).slice(-6);

  // 기법별 승률 (수익률 있는 종목만)
  const byTech = {};
  scored.forEach(t => {
    const k = t.technique || "미분류";
    if (!byTech[k]) byTech[k] = { total: 0, wins: 0 };
    byTech[k].total++; if (parseFloat(t.pnlRate) > 0) byTech[k].wins++;
  });

  const maxAbs = months.length ? Math.max(...months.map(([, v]) => Math.abs(v)), 1) : 1;

  return (
    <div style={{ color: "#e0e0e0" }}>
      {/* KPI 카드 */}
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(4,1fr)", gap: 10, marginBottom: 16 }}>
        {[
          ["총 매매", total, "#ddd"],
          ["승률", `${winRate}%`, parseFloat(winRate) >= 50 ? "#4caf50" : "#e74c3c"],
          ["총 손익", `${totalPnl >= 0 ? "+" : ""}${totalPnl.toLocaleString()}원`, pnlColor(totalPnl)],
          ["강의록 기법", `${techniques.length}개`, "#4f8ef7"],
        ].map(([l, v, c]) => (
          <div key={l} style={{ ...box, textAlign: "center" }}>
            <div style={{ fontSize: 11, color: "#555", marginBottom: 6 }}>{l}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: c }}>{v}</div>
          </div>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12, marginBottom: 12 }}>
        {/* 평균 수익/손실 */}
        <div style={box}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>평균 수익 / 손실</div>
          <div style={{ display: "flex", gap: 10 }}>
            <div style={{ flex: 1, background: "#13151f", borderRadius: 8, padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: 11, color: "#555", marginBottom: 4 }}>평균 수익률</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: "#4caf50" }}>+{avgWin}%</div>
            </div>
            <div style={{ flex: 1, background: "#13151f", borderRadius: 8, padding: "10px 14px", textAlign: "center" }}>
              <div style={{ fontSize: 11, color: "#555", marginBottom: 4 }}>평균 손실률</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: "#e74c3c" }}>{avgLoss}%</div>
            </div>
          </div>
        </div>

        {/* 기법별 승률 */}
        <div style={box}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>기법별 승률</div>
          {Object.keys(byTech).length === 0
            ? <div style={{ fontSize: 12, color: "#555" }}>데이터 없음</div>
            : Object.entries(byTech).map(([k, v]) => {
              const wr = ((v.wins / v.total) * 100).toFixed(0);
              return (
                <div key={k} style={{ marginBottom: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 3 }}>
                    <span style={{ color: "#ccc" }}>{k}</span>
                    <span style={{ color: parseFloat(wr) >= 50 ? "#4caf50" : "#e74c3c" }}>{wr}% ({v.total}건)</span>
                  </div>
                  <div style={{ background: "#13151f", borderRadius: 4, height: 5, overflow: "hidden" }}>
                    <div style={{ width: `${wr}%`, height: "100%", background: parseFloat(wr) >= 50 ? "#4caf50" : "#e74c3c", borderRadius: 4 }} />
                  </div>
                </div>
              );
            })
          }
        </div>
      </div>

      {/* 월별 손익 바 차트 */}
      {months.length > 0 && (
        <div style={{ ...box, marginBottom: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 14 }}>월별 손익</div>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 80 }}>
            {months.map(([m, v]) => {
              const h = Math.max((Math.abs(v) / maxAbs) * 70, 4);
              return (
                <div key={m} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                  {v >= 0
                    ? <><div style={{ width: "100%", height: h, background: "#4caf50", borderRadius: "3px 3px 0 0" }} /><div style={{ height: 4 }} /></>
                    : <><div style={{ height: 74 - h }} /><div style={{ width: "100%", height: h, background: "#e74c3c", borderRadius: "0 0 3px 3px" }} /></>
                  }
                  <div style={{ fontSize: 10, color: "#555", whiteSpace: "nowrap" }}>{m.slice(5)}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 최근 매매 */}
      <div style={box}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>최근 매매</div>
          <button onClick={() => onNavigate(1)} style={{ background: "none", border: "none", color: "#4f8ef7", cursor: "pointer", fontSize: 12 }}>전체 보기 →</button>
        </div>
        {recent5.length === 0
          ? <div style={{ fontSize: 12, color: "#555" }}>매매 기록 없음</div>
          : recent5.map(t => (
            <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0", borderBottom: "1px solid #1e2130" }}>
              <span style={{ fontWeight: 600, fontSize: 14, minWidth: 80 }}>{t.stock}</span>
              <span style={{ fontSize: 12, color: "#555" }}>{t.date}</span>
              {t.technique && <span style={{ background: "#2a2d3a", fontSize: 11, padding: "1px 6px", borderRadius: 4, color: "#aaa" }}>{t.technique}</span>}
              <span style={{ marginLeft: "auto", fontWeight: 700, fontSize: 14, color: pnlColor(parseFloat(t.pnlRate)) }}>
                {parseFloat(t.pnlRate) > 0 ? "+" : ""}{t.pnlRate}%
              </span>
            </div>
          ))
        }
      </div>
    </div>
  );
}

const LECTURE_SYSTEM = `당신은 단기 주식 매매 강의록을 구조화하는 전문가다. 주어진 강의록 원문에서 실전 매매에 필요한 정보를 빠짐없이 추출하여 JSON으로 정리한다.

[원칙]
- 입력 전처리: 인사말/감사/광고/잡담 제거.
- 원문의 구체적 수치를 절대 누락하지 말 것: 매수/매도 % 기준, 손절(-%), 익절(+%), 비중(만원/%), 거래대금 기준, 시간대(오전상/10시/3시20분 등), 분할 횟수 등.
- 원문에 없는 내용은 지어내지 말 것. 근거 없으면 빈 문자열("").
- 실전에서 바로 적용 가능하도록 조건과 수치를 명확히 서술.

[출력 JSON 스키마 - 이 구조만 출력]
{"name":"기법 이름","category":"기법 분류(예: 상따, 음봉매매, 종가배팅, 눌림매수, 저평가매수, 상한가하락시작 등. 복합이면 / 로 구분)","timeframe":"사용 봉/시간대","entry":{"condition":"매수 진입 조건(종목선정 기준 포함, 수치와 함께)","position":"매수 타점/비중(분할매수 방식, 금액/비율)","caution":"매수 주의사항/제외 조건"},"exit":{"profit":"익절 기준·분할매도 방식(구체적 %와 횟수)","loss":"손절 기준(구체적 % 및 상황)"},"pattern":{"before":"진입 직전 차트/시장 상황","trigger":"매수 실행 방아쇠 조건","after":"진입 후 예상 흐름 및 대응"},"tags":["검색용 키워드 5~12개"],"notes":"핵심 인사이트·매매 심리·꼭 지킬 원칙(3~6줄, 줄바꿈은 \\n)"}

[JSON 형식 필수 규칙]
- 문자열 값 안에서 큰따옴표(") 금지. 강조는 작은따옴표(') 또는 「」 사용.
- 값 안 줄바꿈은 반드시 \\n 으로 이스케이프.
- 반드시 유효한 JSON만 출력. 코드블록/설명 금지.`;

function LectureTab({ pendingLecture, onConsumed }) {
  const [techniques, setTechniques] = useState([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [selected, setSelected] = useState(null);
  const [editMode, setEditMode] = useState(false);
  const [editSubMode, setEditSubMode] = useState("raw");
  const [editJson, setEditJson] = useState("");
  const [editRaw, setEditRaw] = useState("");
  const [feedback, setFeedback] = useState("");
  const [view, setView] = useState("list");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [search, setSearch] = useState("");
  const scrollTargetRef = useScrollRestore(view);
  const isMobile = useIsMobile();
  const techsRef = useRef([]);
  const selectedRef = useRef(null);
  useEffect(() => { techsRef.current = techniques; }, [techniques]);
  useEffect(() => { selectedRef.current = selected; }, [selected]);

  // 목록 로드. setState는 응답 뒤(.then)에만 둬서 마운트 effect 안에서 동기 setState가 없게 함(loading 초기값 true)
  const load = useCallback(() => sbGet("techniques")
    .then(rows => setTechniques(rows.map(rowToTech)))
    .catch(e => setFeedback(`❌ 로드 실패: ${e.message}`))
    .finally(() => setLoading(false)), []);
  const reload = () => { setLoading(true); return load(); };   // 새로고침 버튼: 로딩 표시 후 다시 받기
  useEffect(() => { load(); }, [load]);

  // 다른 탭에서 특정 강의록으로 이동 요청(pendingLecture)이 오면 로딩 후 상세 열기
  useEffect(() => {
    if (pendingLecture == null || !techniques.length) return;
    const t = techniques.find(x => x.id === pendingLecture || String(x.id) === String(pendingLecture));
    if (t) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 다른 탭에서 온 이동 요청(prop)을 목록 로드 뒤 한 번 처리하고 onConsumed로 비움
      setSelected(t); setView("detail"); setFeedback("");
      // 다른 탭에서 열린 강의 상세를 현재 히스토리 항목에 기록 → 앞으로가기/탭 재진입 시 같은 강의로 복원
      window.history.replaceState({ ...(window.history.state || {}), techView: "detail", techId: t.id }, "");
    }
    onConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingLecture, techniques]);

  const openDetail = (t) => {
    if (window.history.state?.techId !== t.id)
      window.history.pushState({ ...(window.history.state || {}), techView: "detail", techId: t.id }, "");
    setSelected(t); setView("detail"); setFeedback("");
  };
  const backToList = () => {
    window.history.replaceState({ ...(window.history.state || {}), techView: "list", techId: undefined }, "");
    if (selected) scrollTargetRef.current = `tech-row-${selected.id}`;
    setView("list"); setSelected(null); setEditMode(false); setFeedback(""); setDeleteConfirm(false);
  };

  // 브라우저 뒤로가기: 상세 → 목록
  // 다른 탭에 갔다가 뒤로 돌아와 새로 마운트되면 현재 히스토리의 상세/수정 상태를 복원(목록으로 덮어쓰지 않음)
  const restoreHistRef = useRef(null);
  useEffect(() => {
    if (loading || !restoreHistRef.current || !techniques.length) return;
    const s = restoreHistRef.current; restoreHistRef.current = null;
    const t = techniques.find(x => x.id === s.techId);
    if (t) {
      setSelected(t); setView("detail"); setFeedback("");
      if (s.techView === "edit") { setEditJson(JSON.stringify(t, null, 2)); setEditRaw(t.rawInput || ""); setEditSubMode("raw"); setEditMode(true); }
    }
  }, [loading, techniques]);
  useEffect(() => {
    const s0 = window.history.state || {};
    if (["detail", "edit"].includes(s0.techView) && s0.techId) restoreHistRef.current = s0;
    else window.history.replaceState({ ...s0, techView: "list" }, "");
    const handlePop = (e) => {
      const s = e.state || {};
      if ((s.techView === "detail" || s.techView === "edit") && s.techId) {
        const t = techsRef.current.find(x => x.id === s.techId);
        if (t) {
          setSelected(t); setView("detail"); setFeedback("");
          if (s.techView === "edit") { setEditJson(JSON.stringify(t, null, 2)); setEditRaw(t.rawInput || ""); setEditSubMode("raw"); setEditMode(true); } else setEditMode(false);
        }
      } else if (s.techView === "add") {
        setView("add"); setSelected(null); setEditMode(false); setFeedback("");
      } else {
        if (selectedRef.current) scrollTargetRef.current = `tech-row-${selectedRef.current.id}`;
        setView("list"); setSelected(null); setEditMode(false); setFeedback(""); setDeleteConfirm(false);
      }
    };
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // add/edit 폼 이탈 시 히스토리 마커 정리
  const histRest = (v, id) => window.history.replaceState({ ...(window.history.state || {}), techView: v, techId: id }, "");

  const extractPdf = async (file) => {
    const b64 = await toBase64(file);
    return claude("PDF에서 매매 기법 관련 텍스트만 추출. 광고/인사말/URL 제거. plain text만 출력.", [
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } },
      { type: "text", text: "매매 기법 텍스트 추출해주세요." }
    ], 5000);
  };

  const handleAdd = async () => {
    if (!input.trim()) return;
    setSaving(true); setFeedback("");
    try {
      const raw = await claude(LECTURE_SYSTEM, input, 16000, undefined, AI_MODEL, AI_EFFORT);
      const parsed = await parseJSON(raw);
      parsed.id = Date.now(); parsed.createdAt = new Date().toLocaleDateString("ko-KR"); parsed.rawInput = input;
      await sbUpsert("techniques", [techToRow(parsed)]);
      setTechniques(p => [...p, parsed]);
      setInput(""); setFeedback("✅ 저장됨"); histRest("list"); setView("list");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setSaving(false);
  };

  const handleDelete = async (id) => {
    try { await sbDelete("techniques", id); setTechniques(p => p.filter(t => t.id !== id)); setSelected(null); setView("list"); }
    catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleEditSave = async () => {
    try {
      const updated = JSON.parse(editJson);
      await sbUpsert("techniques", [techToRow(updated)]);
      setTechniques(p => p.map(t => t.id === updated.id ? updated : t));
      setSelected(updated); histRest("detail", updated.id); setEditMode(false); setFeedback("✅ 저장됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleRawSave = async () => {
    const updated = { ...selected, rawInput: editRaw };
    try {
      await sbUpsert("techniques", [techToRow(updated)]);
      setTechniques(p => p.map(t => t.id === updated.id ? updated : t));
      setSelected(updated); histRest("detail", updated.id); setEditMode(false); setFeedback("✅ 저장됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handlePdf = async (e, target) => {
    const file = e.target.files[0]; if (!file) return;
    setPdfLoading(target); setFeedback("");
    try {
      const text = await extractPdf(file);
      if (target === "add") setInput(p => p ? p + "\n\n" + text : text);
      else setEditRaw(text);
      setFeedback("✅ PDF 추출 완료");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setPdfLoading(false); e.target.value = "";
  };

  const tabBtn = (active, onClick, label) => (
    <button onClick={onClick} style={{ padding: "5px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, background: active ? "#4f8ef7" : "#2a2d3a", color: active ? "#fff" : "#aaa" }}>{label}</button>
  );

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 16, alignItems: "center" }}>
        {tabBtn(view === "list" && !selected, () => { if (view !== "list" || selected) histRest("list"); setView("list"); setSelected(null); setFeedback(""); }, `기법 목록 (${techniques.length})`)}
        {tabBtn(view === "add", () => { if (view !== "add") window.history.pushState({ ...(window.history.state || {}), techView: "add", techId: undefined }, ""); setView("add"); setSelected(null); setFeedback(""); }, "기법 추가")}
        <button onClick={reload} style={{ marginLeft: "auto", padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>🔄</button>
      </div>

      {loading && <div style={{ color: "#555", padding: 40, textAlign: "center" }}>로딩 중...</div>}

      {!loading && view === "add" && (
        <div>
          <div style={{ display: "flex", gap: 10, marginBottom: 10, alignItems: "center" }}>
            <label style={{ padding: "6px 14px", background: "#2a2d3a", color: "#aaa", borderRadius: 6, cursor: "pointer", fontSize: 13, border: "1px solid #3a3d4a" }}>
              📎 PDF <input type="file" accept="application/pdf" style={{ display: "none" }} onChange={e => handlePdf(e, "add")} />
            </label>
            {pdfLoading === "add" && <span style={{ fontSize: 13, color: "#aaa" }}>⏳ 추출 중...</span>}
          </div>
          <textarea value={input} onChange={e => setInput(e.target.value)} placeholder="기법을 자연어로 설명하세요..."
            style={{ width: "100%", minHeight: 140, background: "#1a1d27", border: "1px solid #2a2d3a", borderRadius: 8, color: "#e0e0e0", padding: 14, fontSize: 14, resize: "vertical", boxSizing: "border-box", textAlign: "left" }} />
          <div style={{ display: "flex", gap: 10, marginTop: 10, alignItems: "center" }}>
            <button onClick={handleAdd} disabled={saving} style={{ padding: "8px 20px", background: saving ? "#333" : "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>
              {saving ? "분석 중..." : "저장"}
            </button>
            {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
          </div>
        </div>
      )}

      {!loading && view === "list" && !selected && (() => {
        const matcher = makeMatcher(search);
        const items = techniques.map((t, i) => ({ t, i })).filter(({ t }) => !matcher || matcher(`${t.name || ""} ${t.rawInput || ""} ${(t.tags || []).join(" ")}`));
        const searchBox = (
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 강의록 원문 검색 (띄어쓰기 그대로, and/or 연산)"
              style={{ flex: 1, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "7px 10px", fontSize: 13, boxSizing: "border-box" }} />
            {search && <button onClick={() => setSearch("")} style={{ padding: "6px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 6, cursor: "pointer", fontSize: 12 }}>✕</button>}
            {matcher && <span style={{ fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>{items.length}건</span>}
          </div>
        );
        if (techniques.length === 0) return <div style={{ color: "#555", marginTop: 40, textAlign: "center" }}>저장된 기법 없음</div>;
        return (
          <div>
            {searchBox}
            {items.length === 0 ? <div style={{ color: "#555", marginTop: 30, textAlign: "center" }}>검색 결과 없음</div> : (
              <div style={{ display: "grid", gap: 10 }}>
                {items.map(({ t, i }) => (
                  <div key={t.id} id={`tech-row-${t.id}`} onClick={() => openDetail(t)}
                    style={{ ...box, cursor: "pointer", scrollMarginTop: isMobile ? 90 : 50 }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = "#4f8ef7"}
                    onMouseLeave={e => e.currentTarget.style.borderColor = "#2a2d3a"}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      {i < 51 && <span style={{ background: "#4f8ef7", color: "#fff", fontSize: 11, fontWeight: 700, padding: "2px 7px", borderRadius: 4, flexShrink: 0 }}>{i + 1}강</span>}
                      <span style={{ background: categoryColor(t.category), color: "#fff", fontSize: 11, padding: "2px 7px", borderRadius: 4 }}>{t.category}</span>
                      <span style={{ fontWeight: 600 }}>{t.name}</span>
                      <span style={{ marginLeft: "auto", fontSize: 12, color: "#555" }}>{t.createdAt}</span>
                    </div>
                    <div style={{ marginTop: 6, fontSize: 12, color: "#777", textAlign: "left" }}>{t.entry?.condition?.slice(0, 80)}...</div>
                    <div style={{ marginTop: 6, display: "flex", gap: 5, flexWrap: "wrap" }}>
                      {t.tags?.map(tag => <span key={tag} style={{ background: "#2a2d3a", fontSize: 11, padding: "1px 6px", borderRadius: 4, color: "#aaa" }}>#{tag}</span>)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {!loading && view === "detail" && selected && (
        <div>
          <button onClick={backToList}
            style={{ background: "none", border: "none", color: "#4f8ef7", cursor: "pointer", fontSize: 13, marginBottom: 12 }}>← 목록</button>
          {!editMode ? (
            <div style={box}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
                {(() => { const li = techniques.findIndex(x => x.id === selected.id); return li >= 0 && li < 51 ? <span style={{ background: "#4f8ef7", color: "#fff", fontSize: 12, fontWeight: 700, padding: "2px 8px", borderRadius: 4 }}>{li + 1}강</span> : null; })()}
                <span style={{ background: categoryColor(selected.category), color: "#fff", fontSize: 11, padding: "2px 7px", borderRadius: 4 }}>{selected.category}</span>
                <span style={{ fontSize: 17, fontWeight: 700 }}>{selected.name}</span>
                <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
                  <button onClick={() => { window.history.pushState({ ...(window.history.state || {}), techView: "edit", techId: selected.id }, ""); setEditJson(JSON.stringify(selected, null, 2)); setEditRaw(selected.rawInput || ""); setEditSubMode("raw"); setEditMode(true); }}
                    style={{ padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>수정</button>
                  {deleteConfirm ? (
                    <>
                      <span style={{ fontSize: 12, color: "#e74c3c" }}>삭제하시겠습니까?</span>
                      <button onClick={() => handleDelete(selected.id)}
                        style={{ padding: "4px 10px", background: "#e74c3c", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>확인</button>
                      <button onClick={() => setDeleteConfirm(false)}
                        style={{ padding: "4px 10px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>취소</button>
                    </>
                  ) : (
                    <button onClick={() => setDeleteConfirm(true)}
                      style={{ padding: "4px 10px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>삭제</button>
                  )}
                </div>
              </div>
              {[["📌 매수 조건", selected.entry?.condition], ["📍 매수 위치", selected.entry?.position],
                ["⚠️ 주의", selected.entry?.caution], ["✅ 익절", selected.exit?.profit],
                ["🛑 손절", selected.exit?.loss], ["📈 매수 전", selected.pattern?.before],
                ["⚡ 트리거", selected.pattern?.trigger], ["🔮 예상 흐름", selected.pattern?.after],
                ["📝 메모", selected.notes], ["📄 원본", selected.rawInput],
              ].map(([lbl, content]) => content ? (
                <div key={lbl} style={{ marginBottom: 10 }}>
                  <div style={label11}>{lbl}</div>
                  <div style={val14}>{content}</div>
                </div>
              ) : null)}
              <div style={{ marginTop: 10, display: "flex", gap: 5, flexWrap: "wrap" }}>
                {selected.tags?.map(tag => <span key={tag} style={{ background: "#2a2d3a", fontSize: 12, padding: "2px 7px", borderRadius: 4, color: "#aaa" }}>#{tag}</span>)}
              </div>
              {feedback && <div style={{ marginTop: 8, fontSize: 13, color: "#4caf50" }}>{feedback}</div>}
            </div>
          ) : (
            <div>
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                {["raw", "json"].map(m => (
                  <button key={m} onClick={() => setEditSubMode(m)}
                    style={{ padding: "5px 12px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, background: editSubMode === m ? "#4f8ef7" : "#2a2d3a", color: editSubMode === m ? "#fff" : "#aaa" }}>
                    {m === "raw" ? "원본 텍스트" : "JSON 수정"}
                  </button>
                ))}
              </div>
              {editSubMode === "raw" ? (
                <div>
                  <div style={{ display: "flex", gap: 10, marginBottom: 8, alignItems: "center" }}>
                    <label style={{ padding: "5px 12px", background: "#2a2d3a", color: "#aaa", borderRadius: 6, cursor: "pointer", fontSize: 13, border: "1px solid #3a3d4a" }}>
                      📎 PDF <input type="file" accept="application/pdf" style={{ display: "none" }} onChange={e => handlePdf(e, "edit")} />
                    </label>
                    {pdfLoading === "edit" && <span style={{ fontSize: 13, color: "#aaa" }}>⏳ 추출 중...</span>}
                  </div>
                  <textarea value={editRaw} onChange={e => setEditRaw(e.target.value)} placeholder="원본 텍스트..."
                    style={{ width: "100%", minHeight: 180, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 8, color: "#e0e0e0", padding: 12, fontSize: 13, resize: "vertical", boxSizing: "border-box", textAlign: "left" }} />
                  <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
                    <button onClick={handleRawSave} style={{ padding: "6px 16px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>저장</button>
                    <button onClick={() => { if (selected) histRest("detail", selected.id); setEditMode(false); }} style={{ padding: "6px 16px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 6, cursor: "pointer" }}>취소</button>
                    {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
                  </div>
                </div>
              ) : (
                <div>
                  <textarea value={editJson} onChange={e => setEditJson(e.target.value)}
                    style={{ width: "100%", minHeight: 360, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 8, color: "#e0e0e0", padding: 12, fontSize: 12, fontFamily: "monospace", resize: "vertical", boxSizing: "border-box", textAlign: "left" }} />
                  <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "center" }}>
                    <button onClick={handleEditSave} style={{ padding: "6px 16px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>저장</button>
                    <button onClick={() => { if (selected) histRest("detail", selected.id); setEditMode(false); }} style={{ padding: "6px 16px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 6, cursor: "pointer" }}>취소</button>
                    {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// 추천 강의 ID를 분석 텍스트 끝에 숨김 마커로 저장 → 새로고침 후에도 복원(별도 컬럼 불필요)
const LEC_RE = /\n?<!--LEC:(\d+)-->\s*$/;
const stripLec = (s) => (s ? s.replace(LEC_RE, "").trim() : s);
const parseLec = (s) => { const m = s && s.match(LEC_RE); return m ? parseInt(m[1]) : null; };
const withLec = (text, id) => (id ? `${text}\n<!--LEC:${id}-->` : text);
// 월간복기/멀티분석: 추천 강의 여러 개를 숨김 마커로 저장(별도 컬럼 불필요)
const LECS_RE = /\n?<!--LECS:([\d,]+)-->\s*$/;
const parseLecs = (s) => { const m = s && s.match(LECS_RE); return m ? m[1].split(",").map(Number).filter(Boolean) : []; };
const stripLecs = (s) => (s ? s.replace(LECS_RE, "").trim() : s);
const withLecs = (text, ids) => (ids && ids.length ? `${text}\n<!--LECS:${ids.join(",")}-->` : text);

// 🧩 과거 패턴 배지(매매일지 상세): 이 매매일에 해당하는 패턴(직전 거래일·당일의 기본 조건/완성) — 로컬 패턴 엔진이 올린 pattern_events 기준
// 테이블 미생성·해당 없음이면 아무것도 그리지 않음. 배지를 누르면 통계 한 줄 + PC의 HTML 리포트 경로. 매매가 바뀌면 key로 새로 마운트
const PATTERN_REPORT_DIR = "D:\\stocks\\reports";
const PatternBadges = ({ stock, date }) => {
  const [res, setRes] = useState(null);     // { groups, prevDay }
  const [open, setOpen] = useState(null);   // 펼친 패턴 id
  useEffect(() => {
    if (!stock || !date) return;
    let alive = true;
    Promise.all([sbGetPatternEvents(stock, date), sbGetPatternLibrary(), sbGetMarketData(stock, date)])
      .then(([ev, lib, md]) => {
        const prevDay = prevTradingDay(date, md);
        if (alive) setRes({ groups: groupPatternEvents(ev, lib, date, prevDay), prevDay });
      })
      .catch(() => { /* 배지 없이 표시 */ });
    return () => { alive = false; };
  }, [stock, date]);
  if (!res?.groups.length) return null;
  const when = g => [g.completePrev && "전일 완성", g.setupPrev && "전일 기본 조건", g.complete && "당일 완성", g.setupToday && "당일 기본 조건"].filter(Boolean).join("·");
  const cur = open && res.groups.find(g => g.id === open);
  return (
    <div style={{ marginBottom: 12, fontSize: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ color: "#777", fontSize: 11 }}>🧩 과거 패턴</span>
        {res.groups.map(g => (
          <button key={g.id} onClick={() => setOpen(o => (o === g.id ? null : g.id))} title="과거 사례 기준 참고 통계 — 누르면 자세히"
            style={{ padding: "2px 8px", borderRadius: 4, cursor: "pointer", fontSize: 11.5, background: open === g.id ? "#2a3550" : "#1c2233", border: "1px solid #34405e", color: "#a9bce6" }}>
            {g.p.name || g.id} · {when(g)}
          </button>
        ))}
      </div>
      {cur && (
        <div style={{ marginTop: 6, padding: "7px 10px", borderRadius: 6, background: "#141a24", border: "1px solid #2a3a5a", color: "#aab", lineHeight: 1.6 }}>
          <div>{describePatternGroup(cur, res.prevDay)}</div>
          <div style={{ color: "#667", fontSize: 11, marginTop: 3 }}>
            참고용 기준선(확정 사실 아님) — NXT 시간외 혼입·상장폐지 종목 누락 가능 · PC 리포트: {`${PATTERN_REPORT_DIR}\\${cur.id}.html`}
          </div>
        </div>
      )}
    </div>
  );
};

// 과거 유사 매매(매매이유·메모 단어 겹침 순) — 매매일지 상세·세트 분석 공용(컴포넌트 상태를 쓰지 않아 모듈 수준)
const calcSimilarTrades = (trade, allTrades) => {
  const src = `${trade.reason || ""} ${trade.memo || ""}`.trim();
  if (!src) return [];
  const tokens = [...new Set(src.split(/[\s,./!?()[\]「」『』【】]+/).filter(w => w.length >= 2))];
  return allTrades
    .filter(t => t.id !== trade.id && !t.deletedAt && (t.reason || t.memo))
    .map(t => {
      const txt = `${t.reason || ""} ${t.memo || ""}`;
      const score = tokens.reduce((s, w) => s + (txt.includes(w) ? 1 : 0), 0);
      return { t, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || (b.t.date || "").localeCompare(a.t.date || ""))
    .slice(0, 8)
    .map(({ t }) => t);
};

// ==================== 매매일지 탭 ====================
function JournalTab({ techniques, onOpenLecture, pendingTradeId, onPendingTradeConsumed, onBg }) {
  const [trades, setTrades] = useState([]);
  const [recLectureId, setRecLectureId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState("list");
  const [inputMode, setInputMode] = useState("img0606");
  const [form, setForm] = useState({ stock: "", date: "", buyPrice: "", sellPrice: "", amount: "", pnl: "", pnlRate: "", reason: "", technique: "", memo: "", chartDesc: "" });
  const [imgLoading, setImgLoading] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [selected, setSelected] = useState(null);
  const [chartImg, setChartImg] = useState(null);
  const [aiAnalysis, setAiAnalysis] = useState("");
  const [pending0397, setPending0397] = useState([]);
  const [bulk0397Date, setBulk0397Date] = useState("");
  // 0606으로 시작해 0328 행별 지정 화면으로 넘어간 경우 → 저장/다음 '매매 추가' 때 0606 화면으로 되돌림
  const back0606Ref = useRef(false);
  const [showStockDrop, setShowStockDrop] = useState(false);
  const [editTrade, setEditTrade] = useState(false);
  const [editForm, setEditForm] = useState(null);
  const [editImgLoading, setEditImgLoading] = useState(false);
  const [expanded0397, setExpanded0397] = useState(null);
  const [pendingPpt, setPendingPpt] = useState([]);
  const [pptLoading, setPptLoading] = useState(false);
  const [pptProgress, setPptProgress] = useState("");
  const [detailImgLoading, setDetailImgLoading] = useState(false);
  const [fill0397Loading, setFill0397Loading] = useState(false);
  const [editPasteMode, setEditPasteMode] = useState("0606");
  const [groupByDate, setGroupByDate] = useState(true);
  const [scrollToDate, setScrollToDate] = useState(null);
  const [detailAiAnalysis, setDetailAiAnalysis] = useState("");
  const [jobs, setJobs] = useState(jobStore.snapshot);   // 분석 대기열/단건 분석 상태 (모듈 저장소 구독)
  const [flowDone, setFlowDone] = useState(null);        // 방금 끝난 흐름분석 알림 {id,title,...}
  const [aiEditMode, setAiEditMode] = useState(false);
  const [aiEditText, setAiEditText] = useState("");
  const [similarTrades, setSimilarTrades] = useState([]);
  const [listTab, setListTab] = useState("trades");
  const [trashTrades, setTrashTrades] = useState([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [flowReport, setFlowReport] = useState(null);   // 흐름 멀티분석 결과 {content, recLectureId, row}
  const [flowAdd, setFlowAdd] = useState(null);         // 흐름분석에 누락 매매 추가 패널 {picked:Set, q}
  const [flowReviews, setFlowReviews] = useState(loadFlowCache);   // 저장된 흐름분석 목록(휴지통 포함, deleted_at으로 구분) — 첫 화면은 로컬 캐시
  const [flowSearch, setFlowSearch] = useState("");
  const [tradeSets, setTradeSets] = useState(null);     // {key: row} — null이면 trade_sets 테이블 미생성
  const [showSetMarkers, setShowSetMarkers] = useState(false);
  const [moveWholeSet, setMoveWholeSet] = useState(true);   // 수정에서 날짜 변경 시 같은 날 세트 전체를 함께 옮길지
  const flowReviewsRef = useRef([]);
  const [trashSelectMode, setTrashSelectMode] = useState(false);
  const [trashSelectedIds, setTrashSelectedIds] = useState(new Set());
  const [sortBy, setSortBy] = useState("date_desc");
  const [techFilter, setTechFilter] = useState(new Set());
  const [showTechDrop, setShowTechDrop] = useState(false);
  const [search, setSearch] = useState("");
  const pasteZoneRef = useRef(null);
  const tradesRef = useRef([]);
  const selectedRef = useRef(null);
  const analysisCacheRef = useRef({});
  const scrollTargetRef = useScrollRestore(view);
  const isMobile = useIsMobile();
  const trashNow = useNow(listTab === "trash" ? 60 * 1000 : 0);   // 휴지통 '며칠 후 영구삭제' 표시 기준 시각(휴지통을 보는 동안 1분마다)

  useEffect(() => { selectedRef.current = selected; }, [selected]);

  useEffect(() => {
    if (view === "add" && (inputMode === "img0606" || inputMode === "img0397")) {
      pasteZoneRef.current?.focus();
    }
  }, [view, inputMode]);

  // 날짜 이동: 날짜별 보기로 전환 후 해당 날짜 섹션으로 스크롤
  useEffect(() => {
    if (!scrollToDate) return;
    const el = document.getElementById(`date-sec-${scrollToDate}`);
    if (el) {
      el.scrollIntoView({ behavior: "auto", block: "start" });
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 렌더된 DOM에서 날짜 섹션을 찾은 결과를 표시(렌더 후에만 알 수 있음)
      setFeedback("");
    } else {
      setFeedback(`❌ ${scrollToDate} 매매 기록 없음`);
    }
    setScrollToDate(null);
  }, [scrollToDate, trades, groupByDate]);

  // 매매 목록 로드. setState는 응답 뒤(.then)에만 둬서 마운트 effect 안에서 동기 setState가 없게 함(loading 초기값 true)
  const load = useCallback(() => sbGetTrades()
    .then(rows => {
      const loaded = rows.map(rowToTrade).sort((a,b) => (b.date||"").localeCompare(a.date||"") || b.id - a.id);
      setTrades(loaded);
      tradesRef.current = loaded;
    })
    .catch(e => setFeedback(`❌ 로드 실패: ${e.message}`))
    .finally(() => setLoading(false)), []);
  const reload = () => { setLoading(true); return load(); };   // 새로고침 버튼·휴지통 복원 후: 로딩 표시 후 다시 받기

  // AI 분석/유사매매 결과를 매매별로 캐싱해, 다른 매매를 보고 돌아와도 결과가 바뀌지 않도록 복원
  const restoreAnalysisFor = (trade, allTrades) => {
    const cached = analysisCacheRef.current[trade.id];
    if (cached) {
      setDetailAiAnalysis(cached.text);
      setSimilarTrades(cached.similarIds.map(id => allTrades.find(x => x.id === id)).filter(Boolean));
      setRecLectureId(cached.recLectureId ?? null);
    } else {
      setDetailAiAnalysis("");
      setSimilarTrades(trade.aiAnalysis ? calcSimilarTrades(trade, allTrades) : []);
      setRecLectureId(parseLec(trade.aiAnalysis));  // 저장된 분석의 숨김 마커에서 추천 강의 복원
    }
  };

  // replace: 같은 세트 안에서 기록 간 이동은 한 페이지로 취급 → 히스토리를 쌓지 않고 교체(뒤로가기 한 번에 세트 밖으로)
  const openDetail = async (trade, { replace = false } = {}) => {
    window.history[replace ? "replaceState" : "pushState"]({ ...(window.history.state || {}), journalView: "detail", journalId: trade.id }, "");
    setSelected(trade); setView("detail"); setFeedback(""); setEditTrade(false);
    restoreAnalysisFor(trade, trades);
    setDetailImgLoading(true);
    const img = await sbGetChartImg(trade.id);
    setSelected(prev => prev?.id === trade.id ? { ...prev, chartImg: img } : prev);
    setDetailImgLoading(false);
  };
  useEffect(() => { load(); }, [load]);

  // 저장된 흐름분석 로드: 로컬 캐시(초기값)를 먼저 보여주고 클라우드로 갱신(테이블 없으면 캐시 유지)
  useEffect(() => {
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    sbDeleteOldFlowReviews(tenDaysAgo).catch(() => {})   // 휴지통 10일 경과분 자동 영구삭제
      .then(() => sbGetFlowReviews())
      .then(rows => { if (rows) { setFlowReviews(rows); saveFlowCache(rows); } });
  }, []);
  useEffect(() => { flowReviewsRef.current = flowReviews; }, [flowReviews]);
  useEffect(() => {
    sbGetTradeSets().then(rows => { if (rows) setTradeSets(Object.fromEntries(rows.map(r => [r.key, r]))); });
  }, []);

  // 분석 작업 저장소 구독: 진행 표시 갱신 + 완료 결과 반영 (탭을 떠났다 돌아와도 이 인스턴스가 받음)
  useEffect(() => {
    jobStore.setReporter(onBg);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 외부 작업 저장소 구독 직전 최신 상태로 맞춤(첫 렌더~구독 사이 변경 반영)
    setJobs(jobStore.snapshot());
    return jobStore.subscribe(({ type, job, result, error }) => {
      setJobs(jobStore.snapshot());
      if (type !== "done") return;
      if (job.kind === "flow") {
        if (error) { setFeedback(`❌ 흐름분석 실패: ${error}`); return; }
        setFlowReviews(p => { const next = [result.row, ...p.filter(r => r.id !== result.row.id)]; saveFlowCache(next); return next; });
        setFlowDone(result.row);
        setFlowReport(fr => (fr && fr.row && String(fr.row.id) === String(result.row.id)) ? { content: stripLec(result.row.content), recLectureId: parseLec(result.row.content), row: result.row } : fr);
        if (result.localOnly) setFeedback("⚠️ 흐름분석 클라우드 저장 실패(로컬 보관). flow_reviews 테이블 SQL을 실행해 주세요.");
      } else if (job.kind === "batch") {
        if (error) { setFeedback(`❌ 배치 분석 실패: ${error}`); return; }
        const { ok, skip, fail } = result;
        setFeedback(`✅ ${job.label} 완료: 성공 ${ok}${skip ? ` / 스킵 ${skip}` : ""}${fail ? ` / 실패 ${fail}` : ""}`);
        // 다른 인스턴스(탭 이동 전)에서 시작된 배치일 수 있으므로 목록을 조용히 갱신
        sbGetTrades().then(rows => {
          const loaded = rows.map(rowToTrade).sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id);
          setTrades(loaded); tradesRef.current = loaded;
        }).catch(() => {});
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const detailAiLoading = !!selected && jobs.singles.includes(selected.id);
  // 대기열 작업 실행 시점의 최신 매매 데이터(대기 중 수정·앞선 배치 결과 반영)
  const freshAllTrades = async () => {
    try { return (await sbGetTrades()).map(rowToTrade); } catch { return tradesRef.current; }
  };
  const freshTrades = async (ids) => {
    const m = new Map((await freshAllTrades()).map(t => [t.id, t]));
    return ids.map(id => m.get(id)).filter(Boolean);
  };

  // 다른 탭(월간복기 리포트의 예시 링크 등)에서 특정 매매로 이동 요청 → 로드 후 상세 열기
  useEffect(() => {
    if (pendingTradeId == null || loading) return;
    const t = trades.find(x => String(x.id) === String(pendingTradeId));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 다른 탭에서 온 매매 이동 요청(prop)을 로드 뒤 한 번 처리하고 비움
    if (t) openDetail(t);
    else setFeedback("❌ 해당 매매를 찾을 수 없음(삭제되었을 수 있음)");
    onPendingTradeConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTradeId, loading, trades]);

  // 브라우저 뒤로가기/앞으로가기 처리
  // 다른 탭(추천 강의 등)에 갔다가 뒤로 돌아오면 이 탭이 새로 마운트됨 → 현재 히스토리의 상세/수정/리포트 상태를 복원(목록으로 덮어쓰지 않음)
  function applyJournalHist(s) {
    {
      // 흐름분석 리포트 오버레이: 뒤로가기로 닫고, 앞으로가기(또는 리포트 링크→매매 상세에서 뒤로)로 다시 열림
      const fr = s.journalView === "flow" ? flowReviewsRef.current.find(r => String(r.id) === String(s.flowId)) : null;
      setFlowReport(fr ? { content: stripLec(fr.content), recLectureId: parseLec(fr.content), row: fr } : null);
      setFlowAdd(null);
      if (fr) {
        setView("list"); setSelected(null); setEditTrade(false); setListTab("flow");
      } else if ((s.journalView === "detail" || s.journalView === "edit") && s.journalId) {
        const t = tradesRef.current.find(x => x.id === s.journalId);
        if (t) {
          setSelected(t); setView("detail"); setFeedback("");
          if (s.journalView === "edit") { setEditForm({ ...t }); setEditTrade(true); } else setEditTrade(false);
          restoreAnalysisFor(t, tradesRef.current);
          setDetailImgLoading(true);
          sbGetChartImg(t.id).then(img => setSelected(p => p?.id === t.id ? { ...p, chartImg: img } : p)).finally(() => setDetailImgLoading(false));
        }
      } else if (s.journalView === "add") {
        setView("add"); setSelected(null); setEditTrade(false); setFeedback("");
      } else {
        if (selectedRef.current) scrollTargetRef.current = `trade-row-${selectedRef.current.id}`;
        setView("list"); setSelected(null); setEditTrade(false); setFeedback(""); setDetailAiAnalysis(""); setSimilarTrades([]);
      }
    }
  }

  const restoreHistRef = useRef(null);
  useEffect(() => {
    const s0 = window.history.state || {};
    if ((["detail", "edit"].includes(s0.journalView) && s0.journalId) || (s0.journalView === "flow" && s0.flowId != null)) restoreHistRef.current = s0;
    else window.history.replaceState({ ...s0, journalView: "list" }, "");
    const handlePop = (e) => applyJournalHist(e.state || {});
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (loading || !restoreHistRef.current || !trades.length) return;
    tradesRef.current = trades;   // 아래 tradesRef 동기화 effect보다 먼저 실행되므로 직접 맞춤
    const s = restoreHistRef.current; restoreHistRef.current = null;
    applyJournalHist(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, trades]);
  useEffect(() => { tradesRef.current = trades; }, [trades]);

  // add/edit 폼에서 저장·이동으로 나갈 때 현재 히스토리 항목을 목록/상세로 교체(add/edit 마커가 남아 뒤로가기 꼬이는 것 방지)
  const histRest = (v, id) => window.history.replaceState({ ...(window.history.state || {}), journalView: v, journalId: id }, "");

  const recentStocks = [...new Set(trades.map(t => t.stock).filter(Boolean))].slice(0, 10);
  const customTechs = customTechsOf(trades.map(t => t.technique));   // 기타에서 직접 입력해 저장한 기법

  // 날짜순 정렬에선 같은 날·같은 종목(세트) 기록을 붙여 보여줌. 세트 위치 = 실제 기록(AI 제안 관망 제외)이 처음 나오는 자리
  // → 나중에 추가한 AI 제안 관망이 id가 최신이라 맨 위로 튀지 않고 파생된 세트 옆에 붙음. 세트 안은 체결 순서(trade_ids), 없으면 AI 제안을 뒤로
  const groupSets = (arr) => {
    const gs = new Map();
    arr.forEach((t, i) => {
      const k = `${t.date}|${(t.stock || "").trim()}`;
      let g = gs.get(k);
      if (!g) gs.set(k, (g = { pos: Infinity, first: i, items: [] }));
      g.items.push(t);
      if (!isAiMissedReason(t.reason)) g.pos = Math.min(g.pos, i);
    });
    const at = (g) => (g.pos === Infinity ? g.first : g.pos);
    return [...gs.values()].sort((a, b) => at(a) - at(b)).flatMap(g => {
      if (g.items.length < 2) return g.items;
      const order = tradeSets?.[setKeyOf(g.items)]?.trade_ids?.split(",").map(Number);
      if (order && g.items.every(t => order.includes(t.id))) return [...g.items].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      return [...g.items.filter(t => !isAiMissedReason(t.reason)), ...g.items.filter(t => isAiMissedReason(t.reason))];
    });
  };
  const sortTrades = (arr) => {
    const s = [...arr];
    switch (sortBy) {
      case "date_asc":     return groupSets(s.sort((a,b) => (a.date||"").localeCompare(b.date||"") || a.id - b.id));
      case "pnlRate_desc": return s.sort((a,b) => (parseFloat(b.pnlRate)||0) - (parseFloat(a.pnlRate)||0));
      case "pnlRate_asc":  return s.sort((a,b) => (parseFloat(a.pnlRate)||0) - (parseFloat(b.pnlRate)||0));
      case "pnl_desc":     return s.sort((a,b) => (parseFloat(b.pnl)||0) - (parseFloat(a.pnl)||0));
      case "pnl_asc":      return s.sort((a,b) => (parseFloat(a.pnl)||0) - (parseFloat(b.pnl)||0));
      default:             return groupSets(s.sort((a,b) => (b.date||"").localeCompare(a.date||"") || b.id - a.id));
    }
  };
  const applyTechFilter = (arr) => techFilter.size === 0 ? arr : arr.filter(t => techFilter.has(t.technique));

  const processImage = async (file, mode) => {
    setImgLoading(true); setFeedback("");
    try {
      const b64 = await compressImage(file);
      const mediaType = "image/jpeg";
      if (mode === "0606") {
        setChartImg(b64);
        const raw = await claude("JSON만 출력.", [
          { type: "image", source: { type: "base64", media_type: mediaType, data: b64 } },
          { type: "text", text: `키움 [0606] 자동일지차트에서 종목명만 추출. 컴팩트 JSON(줄바꿈 없이)으로 출력:\n{"stock":"종목명"}\n확인불가는 null.` }
        ], 500);
        const p = await parseJSON(raw);
        setForm(f => ({ ...f, stock: p.stock || "" }));
        setFeedback("✅ 차트 정보 추출 완료");
      } else {
        // 0328: 행을 합치지 않고 종목별 그룹으로 → 행마다 기법 지정, 같은 기법 행만 저장 시 합침
        const { trades: tradeList, rowCount, date: extractedDate } = await extract0397Trades(file);
        const rowCountWarn = (rowCount && rowCount !== tradeList.length) ? ` ⚠️ 행 개수 불일치(이미지 ${rowCount}행 vs 추출 ${tradeList.length}행) - 다시 시도해보세요` : "";
        if (tradeList.length > 0) {
          const groups = toPendingGroups(tradeList, ocrDate(extractedDate));
          setPending0397(groups);
          setExpanded0397(groups.length === 1 ? 0 : null);
          setBulk0397Date(ocrDate(extractedDate));   // OCR로 못 읽으면 비워 둠(오늘로 자동 설정하지 않음)
          const multi = groups.filter(g => g.rows.length > 1).length;
          setFeedback(`✅ ${groups.length}개 종목 · ${tradeList.length}행 추출${multi ? ` — 행이 여러 개인 종목 ${multi}개는 펼쳐서 행마다 기법을 지정하세요` : ""}${rowCountWarn}`);
        } else {
          setFeedback("❌ 추출된 종목 없음");
        }
      }
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setImgLoading(false);
  };
  const handlePaste = async (e) => {
    if (inputMode !== "img0606" && inputMode !== "img0397") return;
    // 클립보드 데이터는 await 이전에 동기적으로 모두 수집해야 함
    const imageFiles = [];
    if (e.clipboardData?.items) {
      for (const item of Array.from(e.clipboardData.items)) {
        if (item.type.startsWith("image/") || item.kind === "file") {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
    }
    if (imageFiles.length === 0 && e.clipboardData?.files) {
      for (const f of Array.from(e.clipboardData.files)) imageFiles.push(f);
    }
    if (imageFiles.length === 0) return;
    e.preventDefault();
    if (inputMode === "img0606" && chartImg) {
      // 0606 차트 이미 추출됨 → 다음 붙여넣기는 0328 재무 데이터로 처리
      await fillFormFrom0397(imageFiles[0]);
    } else if (inputMode === "img0397" && expanded0397 !== null) {
      // 0328 목록에서 항목 펼쳐진 상태 → 0606 차트 첨부
      await attach0606ToPending(imageFiles[0], expanded0397);
    } else {
      const mode = inputMode === "img0606" ? "0606" : "0397";
      await processImage(imageFiles[0], mode);
    }
  };

  const handleImageExtract = async (e, type) => {
    const file = e.target.files[0]; if (!file) return;
    await processImage(file, type);
    e.target.value = "";
  };

  const handleSave = async () => {
    if (!form.stock || !form.date || !form.technique) { setFeedback("❌ 종목명, 날짜, 매매 카테고리는 필수."); return; }
    const trade = { ...form, id: Date.now(), createdAt: new Date().toLocaleDateString("ko-KR"), chartImg, aiAnalysis };
    try {
      await sbUpsert("trades", [tradeToRow(trade)]);
      setTrades(p => [trade, ...p]);
      setForm({ stock: "", date: "", buyPrice: "", sellPrice: "", amount: "", pnl: "", pnlRate: "", reason: "", technique: "", memo: "", chartDesc: "" });
      setChartImg(null); setAiAnalysis(""); setFeedback("✅ 저장됨"); histRest("list"); setView("list");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleBulkSave0397 = async () => {
    if (pending0397.length === 0) return;
    if (!bulk0397Date && pending0397.some(g => !g.date)) { setFeedback("❌ 날짜를 선택해주세요 — 0328 이미지에서 날짜를 읽지 못했습니다."); return; }
    setFeedback("");
    // eslint-disable-next-line react-hooks/purity -- 클릭 핸들러 안 — 렌더 중 실행되지 않음(React Compiler 오탐)
    const base = Date.now();
    try {
      // 종목 그룹 × 기법 = 매매 1건(같은 기법 행만 합침). 같은 날 같은 종목 기록들은 자동으로 세트가 됨
      const newTrades = pending0397.flatMap(g => groupRecords(g).map(({ tech, rows, merged }) => {
        const meta = g.meta?.[tech] || {};
        const notes = rows.map((r, k) => r.note ? `행${g.rows.indexOf(r) + 1 || k + 1}: ${r.note}` : "").filter(Boolean);
        return {
          stock: g.stock, date: g.date || bulk0397Date,
          buyPrice: merged.buyPrice ?? "", sellPrice: merged.sellPrice ?? "", pnl: merged.pnl ?? "", pnlRate: merged.pnlRate ?? "", amount: merged.buyAmount ?? "",
          technique: tech, reason: meta.reason || "",
          memo: [meta.memo, notes.length ? `[0328 ${rows.length}행 중 메모] ${notes.join(" / ")}` : ""].filter(Boolean).join("\n"),
          chartImg: g.chartImg || null, chartDesc: "",
        };
      })).map((t, i) => ({ ...t, id: base + i, createdAt: new Date().toLocaleDateString("ko-KR"), aiAnalysis: "" }));
      await sbUpsert("trades", newTrades.map(tradeToRow));
      setTrades(p => [...[...newTrades].reverse(), ...p]);
      setPending0397([]); setExpanded0397(null);
      if (back0606Ref.current) { back0606Ref.current = false; setInputMode("img0606"); }
      setFeedback(`✅ ${newTrades.length}개 저장됨${newTrades.length > pending0397.length ? " (기법별로 나뉜 기록은 같은 날 세트로 묶임)" : ""}`);
      setView("list");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  // 키움 0328 표는 동일 종목 연속 행에서 종목명 셀이 병합되어 비어있을 수 있음 → 위 행의 종목명으로 보정
  const fillMergedStockCells = (rows) => {
    let last = "";
    return rows.map(t => {
      const stock = (t.stock && t.stock !== "null") ? t.stock : last;
      last = stock || last;
      return { ...t, stock };
    });
  };

  const extract0397Trades = async (file) => {
    const b64 = await compressImageForOCR(file);
    const raw = await claude("JSON만 출력.", [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
      { type: "text", text: `키움 [0328] 매매일지 테이블에서 JSON 추출.\n\n[중요] 종목명은 한국 주식 종목명이다. 픽셀을 정밀하게 읽어 한 글자씩 정확히 인식할 것. 비슷하게 생긴 한글 자모를 혼동하지 말 것(예: ㅎ↔ㄹ, ㅇ↔ㅁ, 흥↔홀, 아↔마 등). 의심스러우면 여러 번 확인 후 가장 그럴듯한 한국 주식 종목명으로 출력.\n\n먼저 테이블에 보이는 데이터 행의 총 개수를 정확히 세어라. trades 배열의 길이는 그 개수와 반드시 일치해야 한다. 동일 종목이 여러 행에 걸쳐 있고 값이 비슷하거나 같아도 절대 합치거나 생략하지 말고 행마다 개별 객체로 모두 포함(행 순서 유지). 종목명이 첫 행에만 표시되고 이후 행이 비어있는 경우(셀 병합) 위 행과 동일한 종목명으로 채워서 출력.\n열 대응: 매입가→buyPrice, 매도체결가→sellPrice, 실현손익→pnl, 수익률→pnlRate, 매입금액→buyAmount, 매도금액→sellAmount (숫자만, 콤마 없이, 음수는 -). 컴팩트 JSON(줄바꿈 없이)으로 출력:\n{"rowCount":보이는행개수,"date":"YYYY-MM-DD 또는 null","trades":[{"date":"YYYY-MM-DD 또는 null","stock":"종목명","buyPrice":0,"sellPrice":0,"pnl":0,"pnlRate":0,"buyAmount":0,"sellAmount":0}]}` }
    ], 4096, 0);
    const p = await parseJSON(raw);
    const trades = fillMergedStockCells(Array.isArray(p) ? p : (p.trades || []));
    const rowCount = !Array.isArray(p) ? p.rowCount : undefined;
    const date = (!Array.isArray(p) && p.date && p.date !== "null") ? p.date : "";
    return { trades, rowCount, date };
  };

  const matchStock = (a, b) => {
    if (!a || !b) return false;
    const n = s => s.replace(/\s+/g, "").replace(/^\*/, "").toLowerCase();
    const isPref = s => /우[A-Z]?$/.test(s.replace(/\s+/g, ""));
    // 우선주는 이름이 정확히 일치할 때만 매칭
    if (isPref(a) || isPref(b)) return n(a) === n(b);
    return n(a) === n(b) || n(a).includes(n(b)) || n(b).includes(n(a));
  };

  // 0328 행 합치기(같은 기법 구간): 수량 = 매입금액 ÷ 매입가, 평균매수가 = Σ매입금액 ÷ Σ수량, 평균매도가 = Σ매도금액 ÷ Σ수량
  // (매도금액이 없으면 수량 × 매도체결가). 수량을 못 구하면 단순평균으로 폴백
  const merge0397Rows = (rows) => {
    if (!rows || rows.length === 0) return null;
    if (rows.length === 1) return rows[0];
    const n = (v) => parseFloat(String(v ?? "").replace(/,/g, "")) || 0;
    const qty = (t) => (n(t.buyAmount) && n(t.buyPrice) ? n(t.buyAmount) / n(t.buyPrice) : 0);
    const totalBuyAmt = rows.reduce((s, t) => s + n(t.buyAmount), 0);
    const totalQty = rows.reduce((s, t) => s + qty(t), 0);
    const totalSellAmt = rows.reduce((s, t) => s + (n(t.sellAmount) || qty(t) * n(t.sellPrice)), 0);
    const totalPnl = rows.reduce((s, t) => s + n(t.pnl), 0);
    const avg = (key) => rows.reduce((s, t) => s + n(t[key]), 0) / rows.length;
    return {
      ...rows[0],
      buyPrice:  Math.round(totalQty > 0 ? totalBuyAmt / totalQty : avg("buyPrice")),
      sellPrice: Math.round(totalQty > 0 ? totalSellAmt / totalQty : avg("sellPrice")),
      buyAmount: Math.round(totalBuyAmt),
      sellAmount: Math.round(totalSellAmt),
      pnl:       Math.round(totalPnl),
      pnlRate:   totalBuyAmt > 0 ? parseFloat((totalPnl / totalBuyAmt * 100).toFixed(2)) : parseFloat(avg("pnlRate").toFixed(2)),
    };
  };
  // 대기 중인 종목 그룹 → 기법별 기록(같은 기법 행끼리만 합침). 행 순서대로 기법 첫 등장 순
  const groupRecords = (g) => {
    const techs = [...new Set(g.rows.map(r => r.tech || ""))];
    return techs.map(tech => {
      const rows = g.rows.filter(r => (r.tech || "") === tech);
      return { tech, rows, merged: merge0397Rows(rows) };
    });
  };
  // 0328 추출 행 → 종목·날짜별 그룹(합치지 않음). 행마다 기법(tech)·메모(note), 기법별 이유(meta)
  const toPendingGroups = (rows, fallbackDate, init = {}) => {
    const groups = [];
    rows.forEach(r => {
      const date = (r.date && r.date !== "null") ? r.date : (fallbackDate || "");
      let g = groups.find(g => matchStock(g.stock, r.stock) && g.date === date);
      if (!g) { g = { stock: r.stock || "", date, chartImg: init.chartImg || null, rows: [], meta: init.meta || {} }; groups.push(g); }
      g.rows.push({ buyPrice: r.buyPrice ?? "", sellPrice: r.sellPrice ?? "", pnl: r.pnl ?? "", pnlRate: r.pnlRate ?? "", buyAmount: r.buyAmount ?? "", sellAmount: r.sellAmount ?? "", tech: init.tech || "", note: "" });
    });
    return groups;
  };

  const attach0606ToPending = async (file, idx) => {
    setFill0397Loading(true); setFeedback("");
    try {
      const b64 = await compressImage(file);
      const raw = await claude("JSON만 출력.", [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
        { type: "text", text: `키움 [0606] 자동일지차트에서 종목명만 추출. 컴팩트 JSON(줄바꿈 없이)으로 출력:\n{"stock":"종목명"}\n확인불가는 null.` }
      ], 500);
      await parseJSON(raw);   // 응답이 JSON이 아니면 여기서 오류 표시(추출한 종목명은 현재 쓰지 않음)
      setPending0397(prev => prev.map((r, j) => j !== idx ? r : {
        ...r, chartImg: b64,
      }));
      setFeedback("✅ 차트 첨부됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setFill0397Loading(false);
  };

  const fillFormFrom0397 = async (file) => {
    setFill0397Loading(true); setFeedback("");
    try {
      const { trades, rowCount, date: extractedDate } = await extract0397Trades(file);
      const rowCountWarn = (rowCount && rowCount !== trades.length) ? ` ⚠️ 행 개수 불일치(이미지 ${rowCount}행 vs 추출 ${trades.length}행) - 다시 시도해보세요` : "";
      const matches = form.stock
        ? trades.filter(t => matchStock(t.stock, form.stock))
        : trades.slice(0, 1);
      // 0606 먼저 입력 + 같은 종목 0328 행이 여러 개 → 행별 기법 지정 화면으로 전환(차트·작성 중인 이유/기법 이어받음)
      if (matches.length > 1) {
        const tech = form.technique || "";
        const groups = toPendingGroups(matches.map(m => ({ ...m, stock: form.stock || m.stock })), form.date || ocrDate(extractedDate), {
          chartImg, tech, meta: (form.reason || form.memo) ? { [tech]: { reason: form.reason || "", memo: form.memo || "" } } : {},
        });
        setPending0397(groups);
        setExpanded0397(0);
        setBulk0397Date(form.date || ocrDate(extractedDate));   // OCR로 못 읽으면 비워 둠
        back0606Ref.current = true;
        setChartImg(null);
        setForm({ stock: "", date: "", buyPrice: "", sellPrice: "", amount: "", pnl: "", pnlRate: "", reason: "", technique: "", memo: "", chartDesc: "" });
        setInputMode("img0397");
        setFeedback(`✅ '${groups[0].stock}' 0328 ${matches.length}행 — 행마다 기법을 지정하면 같은 기법끼리만 합쳐 저장됩니다${rowCountWarn}`);
        setFill0397Loading(false);
        return;
      }
      const match = merge0397Rows(matches);
      if (match) {
        setForm(f => ({
          ...f,
          buyPrice: match.buyPrice ?? f.buyPrice,
          sellPrice: match.sellPrice ?? f.sellPrice,
          pnl: match.pnl ?? f.pnl,
          pnlRate: match.pnlRate ?? f.pnlRate,
          amount: match.buyAmount ?? f.amount,
          date: f.date || ocrDate(match.date) || ocrDate(extractedDate),   // 0328에서 읽은 날짜만(없으면 비워 둠)
        }));
        setFeedback((matches.length > 1 ? `✅ ${matches.length}건 머지됨` : "✅ 재무 데이터 채워짐") + rowCountWarn);
      } else {
        setFeedback(`❌ '${form.stock}' 매칭 종목 없음 (추출: ${trades.map(t => t.stock).join(", ")})${rowCountWarn}`);
      }
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setFill0397Loading(false);
  };

  const fillPptFrom0397 = async (file) => {
    setFill0397Loading(true); setFeedback("");
    try {
      const { trades, rowCount } = await extract0397Trades(file);
      const rowCountWarn = (rowCount && rowCount !== trades.length) ? ` ⚠️ 행 개수 불일치(이미지 ${rowCount}행 vs 추출 ${trades.length}행) - 다시 시도해보세요` : "";
      let matched = 0;
      setPendingPpt(prev => prev.map(entry => {
        const m = merge0397Rows(trades.filter(t => matchStock(t.stock, entry.stock)));
        if (!m) return entry;
        matched++;
        return { ...entry, buyPrice: m.buyPrice ?? "", sellPrice: m.sellPrice ?? "", pnl: m.pnl ?? "", pnlRate: m.pnlRate ?? "", amount: m.buyAmount ?? "" };
      }));
      setFeedback(`✅ ${matched}개 매칭 완료 (전체 ${pendingPpt.length}건)${rowCountWarn}`);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setFill0397Loading(false);
  };

  const fillPptFromXls = async (file) => {
    setFill0397Loading(true); setFeedback("");
    try {
      const trades = await parseXlsCsvToTrades(file);
      let matched = 0;
      setPendingPpt(prev => prev.map(entry => {
        // 날짜+종목명 우선 매칭, 없으면 종목명만 (같은 종목 여러 행은 머지)
        let rows = trades.filter(t => matchStock(t.stock, entry.stock) && t.date === entry.date);
        if (rows.length === 0) rows = trades.filter(t => matchStock(t.stock, entry.stock));
        const m = merge0397Rows(rows);
        if (!m) return entry;
        matched++;
        return { ...entry, buyPrice: m.buyPrice || "", sellPrice: m.sellPrice || "", pnl: m.pnl || "", pnlRate: m.pnlRate || "", amount: m.buyAmount || "" };
      }));
      setFeedback(`✅ ${matched}개 매칭 완료`);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setFill0397Loading(false);
  };

  // 세트(같은 날·같은 종목) 구성: 체결 순서가 저장돼 있으면 그 순서, 없으면 id순
  // 세트 키 = 가장 먼저 만든 기록(id 최소)의 날짜|종목 — 체결 순서 정렬과 무관하게 고정(일괄분석 스크립트와 동일 규칙)
  const setKeyOf = (ts) => { const f = ts.reduce((a, b) => (a.id < b.id ? a : b)); return `${f.date}|${f.stock}`; };
  const setMembersOf = (trade, pool = trades) => {
    const ms = pool.filter(t => !t.deletedAt && t.date === trade.date && matchStock(t.stock, trade.stock)).sort((a, b) => a.id - b.id);
    const row = ms.length && tradeSets?.[setKeyOf(ms)];
    if (row?.trade_ids) {
      const order = row.trade_ids.split(",").map(Number);
      ms.sort((a, b) => (order.indexOf(a.id) + 1 || 999) - (order.indexOf(b.id) + 1 || 999));
    }
    return ms;
  };

  // 기법명 → 우선 참고 강의록 ID(기법 키워드 매칭) — 세트 분석·놓친 자리 심화 분석 공용
  const relatedLecIdsOf = (tech) => {
    const group = techGroupOf(tech);
    const keywords = [...new Set([tech, group, ...group.split("-")].filter(s => s && s.length >= 2))];
    return techniques.filter(t => keywords.some(k => `${t.name || ""} ${t.category || ""} ${(t.tags || []).join(" ")} ${t.rawInput || ""}`.includes(k))).map(t => t.id);
  };

  // 세트 분석이 찾은 '놓친 기법 자리'(1개 이상)를 관망(미진입) 기록으로 추가 → 같은 세트에 합류, 월간복기에서 놓친 매매로 집계
  // 재분석 없이 즉시: 제안 내용·세트 분석 원문으로 '빠른 카드'를 채우고(AI 호출 없음), 체결 순서 안 제안 시점 위치에 끼움
  // 더 깊게 보려면 '🔍 심화 분석'(추가한 관망 기록만 한 번에 분석, 기존 매매 분석은 그대로)
  const addMissedAsObserve = async (list, members, row) => {
    const sugs = (Array.isArray(list) ? list : [list]).filter(m => !(m.addedId && trades.some(t => t.id === m.addedId)));
    if (!sugs.length) return;
    try {
      const head = members[0];
      const img = head.chartImg ?? await sbGetChartImg(head.id);
      const setText = stripMissed(stripLec(row.analysis));
      // eslint-disable-next-line react-hooks/purity -- 클릭 핸들러 안 — 렌더 중 실행되지 않음(React Compiler 오탐)
      const base = Date.now();
      const made = sugs.map((m, k) => {
        const lecId = Number(m.lecture) || null;
        const lec = lecId && techniques.find(t => t.id === lecId);
        return {
          sug: m,
          t: {
            id: base + k, stock: head.stock, date: head.date, buyPrice: "", sellPrice: "", amount: "", pnl: "", pnlRate: "",
            technique: m.technique,
            reason: `${AI_MISSED_PREFIX} ${m.time || ""}${m.price ? ` ${Number(m.price).toLocaleString()}원` : ""} — ${m.reason || ""}`.trim(),
            memo: "세트 분석에서 추가한 관망(미진입) 기록", chartImg: img || null, chartDesc: "",
            aiAnalysis: withLec(buildMissedCard(m, { setText, lectureName: lec?.name }), lecId),
            createdAt: new Date().toLocaleDateString("ko-KR"),
          },
        };
      });
      await sbUpsert("trades", made.map(x => tradeToRow(x.t)));
      setTrades(p => [...made.map(x => x.t), ...p]);
      // 체결 순서(trade_ids)에 제안 시점 위치로 끼움: 어떤 기록의 첫 마커 시각보다 이르면 그 앞, 아니면 맨 뒤
      let order = row.trade_ids ? row.trade_ids.split(",").map(Number) : members.map(t => t.id);
      const firstTime = (id) => (row.markers || []).filter(mk => mk.trade_id === id && mk.time).map(mk => mk.time).sort()[0];
      for (const { sug, t } of made) {
        const at = sug.time ? order.findIndex(id => { const ft = firstTime(id); return ft && ft > sug.time; }) : -1;
        order = at < 0 ? [...order, t.id] : [...order.slice(0, at), t.id, ...order.slice(at)];
      }
      const same = (x, m) => x.technique === m.technique && x.time === m.time && x.price === m.price;
      const missed = parseMissed(row.analysis).map(x => {
        const hit = made.find(({ sug }) => same(x, sug));
        return hit ? { ...x, addedId: hit.t.id } : x;
      });
      const next = { ...row, trade_ids: order.join(","), analysis: withLec(withMissed(stripMissed(stripLec(row.analysis)), missed), parseLec(row.analysis)), updated_at: new Date().toISOString() };
      try { await sbUpsertTradeSet(next); setTradeSets(p => ({ ...(p || {}), [row.key]: next })); } catch { /* trade_sets 미생성 등 — 관망 기록은 이미 저장됨 */ }
      setFeedback(`✅ 관망 기록 ${made.length}건 추가 — 제안 내용으로 바로 채움(재분석 불필요). 더 깊게 보려면 세트 패널의 '🔍 심화 분석'`);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  // 🔍 심화 분석: 세트 안 'AI 제안 관망 기록' 중 빠른 카드 상태인 것만 한 번의 호출로 분석(기존 매매 분석은 건드리지 않음)
  // 강의록은 관련 것만(전체 52개 X), 기존 세트 분석을 맥락으로 → 세트 전체 재분석보다 훨씬 가벼움
  const missedDeepTargets = (members) => members.filter(t => isObserveTrade(t) && isAiMissedReason(t.reason) && (!t.aiAnalysis || isMissedCard(stripLec(t.aiAnalysis))));
  const deepAnalyzeMissed = async (members, row) => {
    const targets = missedDeepTargets(members);
    if (!targets.length) return;
    if (members.some(t => jobStore.isSingle(t.id))) { setFeedback("⏳ 이 세트는 이미 분석 중입니다."); return; }
    const ids = targets.map(t => t.id);
    ids.forEach(id => jobStore.startSingle(id));
    const bgId = `j-deep-${setKeyOf(members)}`;
    const head = members[0];
    onBg?.(bgId, `🔍 놓친 자리 심화 분석(${targets.length}건) 중… ${head.stock}`);
    try {
      const sugsAll = parseMissed(row?.analysis);
      const items = targets.map((t, i) => {
        const sug = sugsAll.find(m => m.addedId === t.id) || { technique: t.technique, reason: (t.reason || "").replace(AI_MISSED_PREFIX, "").trim() };
        return { label: `O${i + 1}`, trade: t, sug };
      });
      // 차트: 세트 기록들의 차트(같은 이미지는 1장)
      const charts = [];
      for (const t of members) {
        const img = t.chartImg ?? await sbGetChartImg(t.id);
        if (img && !charts.includes(img)) charts.push(img);
      }
      // 강의록: 제안의 근거 강의 + 기법 키워드 매칭(기법당 최대 3개)
      const lecIds = [...new Set(items.flatMap(({ sug }) => [Number(sug.lecture) || null, ...relatedLecIdsOf(sug.technique).slice(0, 3)]).filter(Boolean))];
      let marketSection = "", md = null;
      try { md = await waitMarketData(head.stock, head.date, () => onBg?.(bgId, `⏳ 시세 수집 대기 중… ${head.stock} (저장 후 1분 안에 서버가 수집)`)); marketSection = buildMarketSection(md); } catch { /* 시세 없이 진행 */ }
      // 과거 패턴 통계(로컬 패턴 엔진) — 참고용 기준선. 테이블이 없거나 조회가 실패하면 ""라 분석은 그대로
      marketSection += await patternSectionFor(head.stock, head.date, md);
      // 동일 종목·동일 날짜 교본(강사 B/S)은 놓친 자리의 핵심 근거라 포함
      let sameStockLiveNote = "";
      const liveImgs = [];
      try {
        const same = (await sbGetLiveTrades()).map(rowToLiveTrade).filter(t => t.date === head.date && isLiveTradeEntry(t) && matchStock(t.stock, head.stock));
        sameStockLiveNote = same.map(t => `[교본: ${t.stock}${t.title ? " " + t.title : ""}]\n당일 카톡 원문: ${(t.textContent || "").slice(0, 1400)}`).join("\n---\n");
        for (const t of same) {
          const imgs = await sbGetLiveImages(t.id);
          const stocks = stockList(t.stock);
          let picked = imgs.filter(im => imgStock(im, stocks) && matchStock(imgStock(im, stocks), head.stock));
          if (!picked.length) picked = imgs.filter(im => !imgStock(im, stocks));   // 내 종목 태그가 없으면 태그 없는 이미지만(다른 종목으로 태그된 이미지는 제외)
          picked.forEach(im => liveImgs.push(im.d));
        }
      } catch { /* 교본 없이 분석 */ }
      const dayIdx = dayOfWeek(head.date);
      const deepArgs = {
        stock: head.stock, date: head.date, dayLabel: dayIdx !== null ? `(${DAY_NAMES[dayIdx]})` : "",
        items, others: members.filter(t => !ids.includes(t.id)), setText: stripMissed(stripLec(row?.analysis)) || "",
        lectures: lectureSubsetText(techniques, lecIds), marketSection, chartCount: charts.length, sameStockLiveNote,
      };
      const chartSm = [];
      for (const d of charts) chartSm.push(await shrinkForAI(d));
      const { fit: liveFit } = await fitImagesForAI(liveImgs,
        jsonBytes([MISSED_DEEP_SYSTEM, buildMissedDeepText({ ...deepArgs, liveImgCount: liveImgs.length })]) + chartSm.reduce((n, d) => n + d.length + 200, 0),
        AI_MAX_IMGS - chartSm.length);
      const content = [
        ...[...chartSm, ...liveFit].map(imgBlock),
        { type: "text", text: buildMissedDeepText({ ...deepArgs, liveImgCount: liveFit.length }) },
      ];
      const result = await claude(MISSED_DEEP_SYSTEM, content, 32000, undefined, AI_MODEL, AI_EFFORT);
      const parts = parseMissedDeep(result, items.map(i => i.label));
      for (const { label, trade: t, sug } of items) {
        const recId = Number(sug.lecture) || parseLec(t.aiAnalysis) || null;
        const toSave = withLec(parts[label], recId);
        await sbPatch(t.id, { ai_analysis: toSave });
        analysisCacheRef.current[t.id] = { text: parts[label], similarIds: [], recLectureId: recId };
        setTrades(p => p.map(x => x.id === t.id ? { ...x, aiAnalysis: toSave } : x));
        setSelected(s => (s && s.id === t.id ? { ...s, aiAnalysis: toSave } : s));
        if (selectedRef.current?.id === t.id) { setDetailAiAnalysis(parts[label]); setRecLectureId(recId); }
      }
      setFeedback(`✅ ${head.stock} 놓친 자리 심화 분석 완료(${items.length}건) — 기존 매매 분석은 그대로`);
    } catch (e) { setFeedback(`❌ ${head.stock} 심화 분석 실패: ${e.message}`); }
    finally { ids.forEach(id => jobStore.endSingle(id)); onBg?.(bgId, null); }
  };

  // 매매 분석 = 그 매매가 속한 세트(같은 날·같은 종목, 기법별 기록) 전체를 한 번에 분석
  // tradeArg 없으면 상세의 selected, 있으면 배치 대상. 결과: 기록별 분석은 각 매매의 ai_analysis, 세트 흐름·순서·B/S 배정은 trade_sets
  const analyzeDetailTrade = async (tradeArg, pool) => {
    const base = tradeArg || selected;
    const isDetail = !tradeArg;
    const members = setMembersOf(base, pool || trades);
    if (!members.some(t => t.reason)) { if (isDetail) setFeedback("❌ 매매 이유를 먼저 입력하세요."); return { ok: false, skipped: true }; }
    if (members.some(t => jobStore.isSingle(t.id))) { if (isDetail) setFeedback("⏳ 이 세트는 이미 분석 중입니다."); return { ok: false, skipped: true }; }
    const ids = members.map(t => t.id);
    const isCurIn = () => ids.includes(selectedRef.current?.id);
    ids.forEach(id => jobStore.startSingle(id));
    const bgId = `j-set-${setKeyOf(members)}`;
    if (isDetail) { setDetailAiAnalysis(""); setAiEditMode(false); onBg?.(bgId, `${members.length > 1 ? `세트 분석(${members.length}건)` : "매매 분석"} 중… ${base.stock}`); }
    try {
      const labels = members.map((_, i) => `T${i + 1}`);
      const labelOf = Object.fromEntries(members.map((t, i) => [t.id, labels[i]]));
      // 1. 내 차트: 기록마다 로딩 후 같은 이미지는 1장으로(세트 31/40이 차트 공유)
      const charts = [];
      for (const t of members) {
        const img = t.chartImg ?? await sbGetChartImg(t.id);
        if (!img) continue;
        const c = charts.find(c => c.data === img);
        if (c) c.labels.push(labelOf[t.id]); else charts.push({ n: charts.length + 1, data: img, labels: [labelOf[t.id]] });
      }
      // 2. 기록별 우선 참고 강의록 ID(기법 키워드 매칭) — 강의록 본문은 캐시되는 고정 블록에 전체가 들어감
      const items = members.map((t, i) => ({ label: labels[i], trade: t, observe: isObserveTrade(t), relatedIds: relatedLecIdsOf(t.technique) }));

      // 3. KRX 실제 시세 - 차트 판독보다 우선하는 확정 사실
      let marketSection = "", md = null;
      // KRX + NXT 보정(setAnalysis.js). 방금 쓴 매매라 아직 수집 전이면 서버 수집을 잠깐 기다림
      try { md = await waitMarketData(base.stock, base.date, () => isDetail && onBg?.(bgId, `⏳ 시세 수집 대기 중… ${base.stock} (저장 후 1분 안에 서버가 수집)`)); marketSection = buildMarketSection(md); } catch { /* 시세 없이 진행 */ }
      // 3-1. 과거 패턴 통계(로컬 패턴 엔진 kpattern) — 참고용 기준선. 테이블이 없거나 조회가 실패하면 ""라 분석은 그대로
      marketSection += await patternSectionFor(base.stock, base.date, md);

      // 4. 과거 유사 매매(세트 밖) 15건
      const pastTradesArr = trades.filter(t => !ids.includes(t.id) && !t.deletedAt && t.reason).slice(0, 15);
      const pastTrades = pastTradesArr.map(t => `[ID:${t.id}] ${t.stock}(${t.date}, ${t.pnlRate}%, 기법:${t.technique || "-"}): ${t.reason?.slice(0, 100)}`).join('\n');

      // 5. 실전매매: '강의' 분류는 고정 블록(캐시), 동일 날짜/동일 종목 교본은 가변 블록
      let lectureLives = [], liveSection = "", sameStockLiveNote = "", liveImgIsSameStock = false;
      const liveImgSrc = [];   // 우선순위 순(내 종목 태그 우선) — 실제 첨부 장수는 요청 용량 예산으로 결정
      try {
        const allLive = (await sbGetLiveTrades()).map(rowToLiveTrade);
        lectureLives = allLive.filter(t => t.category === "강의");
        const liveMatches = allLive.filter(t => t.date === base.date && isLiveTradeEntry(t));   // 강의·시황 제외(시황 이미지가 교본 차트로 붙던 문제)
        const dayMarket = allLive.filter(t => t.date === base.date && t.category === "시황");
        if (liveMatches.length) {
          liveSection = liveMatches.map(t => `[${t.stock}]${t.title ? ` ${t.title}` : ""}\n${(t.textContent || "").slice(0, 400)}`).join('\n---\n');
          const sameStock = liveMatches.filter(t => matchStock(t.stock, base.stock));
          if (sameStock.length) {
            liveImgIsSameStock = true;
            sameStockLiveNote = sameStock.map(t => `[교본: ${t.stock}${t.title ? " " + t.title : ""}]\n당일 카톡 원문: ${(t.textContent || "").slice(0, 1400)}`).join('\n---\n');
          }
          for (const t of (sameStock.length ? sameStock : liveMatches)) {
            const imgs = await sbGetLiveImages(t.id);
            const stocks = stockList(t.stock);
            let picked = imgs.filter(im => imgStock(im, stocks) && matchStock(imgStock(im, stocks), base.stock));
            if (!picked.length) picked = imgs.filter(im => !imgStock(im, stocks));   // 내 종목 태그가 없으면 태그 없는 이미지만(다른 종목으로 태그된 이미지는 제외)
            (sameStock.length ? picked : picked.slice(0, 3)).forEach(im => liveImgSrc.push(im.d));   // 같은 종목 교본은 전부, 다른 종목 참고는 교본당 3장
          }
        }
        if (dayMarket.length) liveSection = (liveSection ? liveSection + "\n---\n" : "") +
          dayMarket.map(t => `[당일 시황·요약(매매 아님)${t.title ? ` ${t.title}` : ""}]\n${(t.summary || t.textContent || "").slice(0, 600)}`).join('\n---\n');
      } catch { /* 실전매매 기록 없이 분석 */ }

      // 6. 과거 분석 수정 피드백(가변 — 바뀌어도 고정 블록 캐시를 깨지 않게)
      let correctionsCtx = "";
      const corrs = await sbGetCorrections();
      if (corrs.length > 0) {
        correctionsCtx = `[과거 분석 피드백 - 사용자가 직접 수정한 사례 (최근 ${Math.min(5, corrs.length)}건)]\n비슷한 상황에서 동일한 실수를 반복하지 말 것:\n\n` +
          corrs.slice(0, 5).map((c, i) => `[수정 사례 ${i + 1}]\n❌ 틀린 분석:\n${(c.original_text || "").slice(0, 400)}\n✅ 올바른 분석:\n${(c.corrected_text || "").slice(0, 400)}`).join('\n\n') + '\n\n';
      }

      const dayIdx = dayOfWeek(base.date);
      // 이미지: 내 차트 → 교본 순으로 요청 용량(4.2MB) 안에서 최대한(장수 제한 없음, 전송용 축소)
      for (const c of charts) c.data = await shrinkForAI(c.data);
      const staticText = buildStaticText({ techniques, lectureLives });
      const varArgs = {
        stock: base.stock, date: base.date, dayLabel: dayIdx !== null ? `(${DAY_NAMES[dayIdx]})` : "",
        items, charts: charts.map(({ n, labels }) => ({ n, labels })), liveImgIsSameStock,
        marketSection, liveSection, sameStockLiveNote, pastTrades, correctionsCtx,
      };
      const otherBytes = jsonBytes([SET_SYSTEM, staticText, buildSetVariableText({ ...varArgs, liveImgCount: liveImgSrc.length })]) + charts.reduce((n, c) => n + c.data.length + 200, 0);
      const { fit: liveFit, dropped: liveDropped } = await fitImagesForAI(liveImgSrc, otherBytes, AI_MAX_IMGS - charts.length);
      const content = [
        { type: "text", text: staticText, cache_control: { type: "ephemeral" } },
        ...charts.map(c => imgBlock(c.data)),
        ...liveFit.map(imgBlock),
        { type: "text", text: buildSetVariableText({ ...varArgs, liveImgCount: liveFit.length, liveImgDropped: liveDropped }) },
      ];
      // 세트 분석은 추론+기록별 6항목이 길어 24000에서 끝(DATA)이 잘린 사례가 있어 여유 있게
      const result = await claude(SET_SYSTEM, content, 48000, undefined, AI_MODEL, AI_EFFORT);
      const parsed = parseSetResult(result, labels);

      // 7. 저장: 체결 순서·B/S 배정·세트 흐름 → trade_sets / 기록별 분석 → 각 매매 ai_analysis
      const idOfLabel = Object.fromEntries(members.map((t, i) => [labels[i], t.id]));
      const seqIds = [...parsed.sequence.map(l => idOfLabel[l]), ...ids.filter(id => !parsed.sequence.some(l => idOfLabel[l] === id))];
      const setRow = {
        key: setKeyOf(members), date: base.date, stock: members[0].stock, trade_ids: seqIds.join(","),
        markers: parsed.markers.map(m => ({ ...m, trade_id: idOfLabel[m.trade] ?? null })),
        analysis: withLec(withMissed(parsed.setText, parsed.missed), parsed.lecture.SET), updated_at: new Date().toISOString(),
      };
      let setSaved = false;
      if (members.length > 1 || parsed.markers.length || parsed.missed.length) {
        try { await sbUpsertTradeSet(setRow); setSaved = true; setTradeSets(p => ({ ...(p || {}), [setRow.key]: setRow })); }
        catch { if (isDetail) setFeedback("⚠️ 세트 정보 저장 실패 — scripts/trade_sets.sql을 실행해 주세요(분석은 각 매매에 저장됨)."); }
      }
      for (const t of members) {
        const label = labelOf[t.id];
        // trade_sets 미생성이면 세트 흐름을 각 기록 분석 앞에 붙여 유실 방지
        const text = (!setSaved && parsed.setText ? `${parsed.setText}\n\n` : "") + parsed.perTrade[label];
        const recId = parseInt(parsed.lecture[label]) || null;
        const simIds = (parsed.similar[label] || []).map(Number);
        const sims = simIds.length ? pastTradesArr.filter(p => simIds.includes(p.id)) : calcSimilarTrades(t, trades);
        analysisCacheRef.current[t.id] = { text, similarIds: sims.map(s => s.id), recLectureId: recId };
        if (selectedRef.current?.id === t.id) { setDetailAiAnalysis(text); setRecLectureId(recId); setSimilarTrades(sims); }
        const toSave = withLec(text, recId);
        try {
          await sbPatch(t.id, { ai_analysis: toSave });
          setTrades(p => p.map(x => x.id === t.id ? { ...x, aiAnalysis: toSave } : x));
          setSelected(s => (s && s.id === t.id ? { ...s, aiAnalysis: toSave } : s));
        } catch (e) { if (!isDetail) throw e; }
      }
      return { ok: true, n: members.length };
    } catch (e) {
      if (isDetail || isCurIn()) setFeedback(`❌ ${base.stock} 분석 실패: ${e.message}`);
      return { ok: false, error: e.message };
    }
    finally { ids.forEach(id => jobStore.endSingle(id)); if (isDetail) onBg?.(bgId, null); }
  };

  const handleCorrection = async () => {
    const original = stripLec(detailAiAnalysis || selected?.aiAnalysis) || "";
    const corrected = aiEditText.trim();
    setAiEditMode(false);
    if (corrected && corrected !== original) {
      try { await sbAddCorrection(original, corrected); } catch { /* 피드백 저장 실패해도 수정 내용은 반영 */ }
      setDetailAiAnalysis(corrected);
      if (analysisCacheRef.current[selected?.id]) {
        analysisCacheRef.current[selected.id] = { ...analysisCacheRef.current[selected.id], text: corrected };
      }
    }
    await analyzeDetailTrade();
  };

  const processPptFile = async (file) => {
    setPptLoading(true); setPptProgress(""); setFeedback("");
    try {
      const slides = await parsePptxToSlides(file);
      const results = [];
      for (let i = 0; i < slides.length; i++) {
        setPptProgress(`⏳ ${i + 1} / ${slides.length} 슬라이드 처리 중...`);
        const { texts, images } = slides[i];
        if (!texts && images.length === 0) continue;
        // Compress images
        const compressed = [];
        for (const img of images) {
          try { compressed.push(await compressImage(b64ToFile(img.b64, img.mime))); }
          catch { /* 렌더링 불가 이미지 무시 */ }
        }
        const content = [
          ...compressed.map(b64 => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } })),
          { type: "text", text: `슬라이드 텍스트:\n${texts || "(없음)"}\n\n이미지 중 키움증권 주식 차트(분봉/일봉)를 찾아 컴팩트 JSON(줄바꿈 없이)으로 추출:\n{"chart_index":이미지번호(0부터,없으면null),"stock":"종목명","date":"YYYY-MM-DD","reason":"매매이유(불릿 포함 그대로)"}` }
        ];
        try {
          const raw = await claude("JSON만 출력.", content, 2000);
          const p = await parseJSON(raw);
          const chartImg = (p.chart_index != null && compressed[p.chart_index]) ? compressed[p.chart_index] : null;
          if (!p.stock && !p.reason && !chartImg) continue; // 차트·텍스트 둘 다 인식 못하면 삭제
          results.push({
            stock: p.stock || "", date: ocrDate(p.date),   // 슬라이드에서 읽은 날짜만(없으면 비워 둠)
            reason: p.reason || "", chartImg,
            buyPrice: "", sellPrice: "", amount: "", pnl: "", pnlRate: "", technique: "", memo: "",
          });
        } catch { /* 슬라이드 파싱 실패 시 스킵 */ }
      }
      if (results.length > 0) { setPendingPpt(results); setFeedback(`✅ ${results.length}개 슬라이드 추출 완료`); }
      else setFeedback("❌ 추출된 슬라이드 없음");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setPptLoading(false); setPptProgress("");
  };

  const handleBulkSavePpt = async () => {
    if (pendingPpt.length === 0) return;
    const noDate = pendingPpt.map((t, i) => (t.date ? null : i + 1)).filter(Boolean);
    if (noDate.length) { setFeedback(`❌ 날짜를 읽지 못한 슬라이드가 있습니다(${noDate.join(", ")}번) — 날짜를 선택해주세요.`); return; }
    setFeedback("");
    const base = Date.now();
    try {
      const newTrades = pendingPpt.map((t, i) => ({
        ...t, id: base + i, createdAt: new Date().toLocaleDateString("ko-KR"),
        aiAnalysis: "", chartDesc: "",
      }));
      await sbUpsert("trades", newTrades.map(tradeToRow));
      setTrades(p => [...[...newTrades].reverse(), ...p]);
      setPendingPpt([]);
      setFeedback(`✅ ${newTrades.length}건 저장됨`);
      histRest("list"); setListTab("trades"); setView("list");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleEditImageExtract = async (file) => {
    setEditImgLoading(true); setFeedback("");
    try {
      const b64 = await compressImage(file);
      const raw = await claude("JSON만 출력.", [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
        { type: "text", text: `키움 [0606] 자동일지차트에서 종목명만 추출. 컴팩트 JSON(줄바꿈 없이)으로 출력:\n{"stock":"종목명"}\n확인불가는 null.` }
      ], 500);
      const p = await parseJSON(raw);
      setEditForm(f => ({
        ...f, chartImg: b64,
        ...(p.stock && { stock: p.stock }),
      }));
      setFeedback("✅ 차트 정보 추출 완료");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setEditImgLoading(false);
  };

  const handleEditSave = async () => {
    if (!editForm.stock) { setFeedback("❌ 종목명은 필수."); return; }
    try {
      const orig = trades.find(t => t.id === editForm.id);
      const oldMembers = orig ? setMembersOf(orig) : [];
      const dateChanged = !!orig && editForm.date !== orig.date;
      const stockChanged = !!orig && !matchStock(editForm.stock, orig.stock);
      // 날짜를 잘못 넣었으면 보통 그날 기록이 한꺼번에 틀림 → 세트 전체를 함께 옮기기(기본)
      const moveAll = dateChanged && !stockChanged && moveWholeSet && oldMembers.length > 1;
      const others = moveAll ? oldMembers.filter(t => t.id !== editForm.id) : [];
      await sbUpsert("trades", [tradeToRow(editForm)]);
      for (const t of others) await sbPatch(t.id, { date: editForm.date });
      const movedIds = new Set([editForm.id, ...others.map(t => t.id)]);
      setTrades(p => p.map(t => t.id === editForm.id ? editForm : movedIds.has(t.id) ? { ...t, date: editForm.date } : t));

      // 저장된 세트 정보(체결 순서·B/S 배정·세트 흐름)도 따라가게: 날짜|종목 키라 그대로 두면 옛 날짜에 남음
      const oldKey = oldMembers.length ? setKeyOf(oldMembers) : null;
      const row = oldKey && tradeSets?.[oldKey];
      if (row && (dateChanged || stockChanged)) {
        const stripStale = (s) => (s || "").replace(/^> ⚠️ [^\n]*\n\n/, "");
        const stale = (why) => `> ⚠️ ${why} 전에 분석된 내용입니다 — 📦 세트 재분석을 권장합니다.\n\n`;
        try {
          if (moveAll) {
            const newMembers = oldMembers.map(t => t.id === editForm.id ? editForm : { ...t, date: editForm.date });
            const newKey = setKeyOf(newMembers);
            const why = `날짜 변경(${orig.date} → ${editForm.date}, KRX 시세 기준일이 바뀜)`;
            const existing = tradeSets?.[newKey];   // 옮겨간 날짜에 이미 같은 종목 세트가 있으면 덮지 않고 재분석 필요 표시만
            const moved = existing
              ? { ...existing, analysis: stale(`${orig.date} 기록 합류`) + stripStale(existing.analysis), updated_at: new Date().toISOString() }
              : { ...row, key: newKey, date: editForm.date, analysis: row.analysis ? stale(why) + stripStale(row.analysis) : row.analysis, updated_at: new Date().toISOString() };
            await sbUpsert("trade_sets", [moved]);
            if (newKey !== oldKey) await sbDeleteTradeSet(oldKey);
            setTradeSets(p => { const n = { ...(p || {}) }; delete n[oldKey]; n[newKey] = moved; return n; });
          } else {
            // 이 기록만 빠짐 → 남은 세트에서 제거하고 재분석 필요 표시
            const left = { ...row, trade_ids: (row.trade_ids || "").split(",").filter(id => Number(id) !== editForm.id).join(","),
              markers: (row.markers || []).filter(m => m.trade_id !== editForm.id),
              analysis: row.analysis ? stale(`${orig.stock} ${orig.technique || ""} 기록이 세트에서 빠지기`) + stripStale(row.analysis) : row.analysis, updated_at: new Date().toISOString() };
            await sbUpsert("trade_sets", [left]);
            setTradeSets(p => ({ ...(p || {}), [oldKey]: left }));
          }
        } catch { /* trade_sets 미생성 등 — 매매 수정 자체는 완료 */ }
      }
      setSelected(editForm); histRest("detail", editForm.id); setEditTrade(false);
      setFeedback(moveAll ? `✅ 수정됨 — 같은 날 세트 ${oldMembers.length}건 모두 ${editForm.date}로 이동` : "✅ 수정됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleSoftDelete = async (id) => {
    try {
      await sbPatch(id, { deleted_at: new Date().toISOString() });
      setTrades(p => p.filter(t => t.id !== id));
      setSelected(null); setDeleteConfirmId(null); setView("list"); setFeedback("🗑️ 휴지통으로 이동됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const loadTrash = async () => {
    setTrashLoading(true);
    try {
      // 10일 지난 항목 자동 영구삭제
      // eslint-disable-next-line react-hooks/purity -- 휴지통 탭 클릭 핸들러 안 — 렌더 중 실행되지 않음(React Compiler 오탐)
      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
      await sbDeleteOld(tenDaysAgo).catch(() => {});
      const rows = await sbGetTrash();
      setTrashTrades(rows.map(rowToTrade));
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setTrashLoading(false);
  };

  const handleRestore = async (id) => {
    try {
      await sbPatch(id, { deleted_at: null });
      setTrashTrades(p => p.filter(t => t.id !== id));
      await reload();
      setFeedback("✅ 복원됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleBulkSoftDelete = async () => {
    if (selectedIds.size === 0) return;
    const now = new Date().toISOString();
    try {
      await Promise.all([...selectedIds].map(id => sbPatch(id, { deleted_at: now })));
      setTrades(p => p.filter(t => !selectedIds.has(t.id)));
      setFeedback(`🗑️ ${selectedIds.size}개 휴지통으로 이동됨`);
      setSelectedIds(new Set()); setSelectMode(false);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  // 선택 매매 각각을 단건 분석과 동일하게 순차 분석·저장 (배치)
  // 시세 지금 수집: 서버(/api/collect)가 GitHub Actions 수집 워크플로를 즉시 실행 (로컬 fetch_now.bat 대체)
  const triggerCollect = async () => {
    try {
      const r = await callApi("/api/collect", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      setFeedback(r.ok ? "✅ 시세 수집 시작 — 1~3분 뒤 반영됩니다(이후 분석하면 그날 KRX 시세 포함)" : `❌ 시세 수집 실행 실패: ${d.error?.message || r.status}`);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  // 대기열 추가 후 선택 해제(다음 묶음을 바로 고를 수 있게) + 대기 순서 안내
  const enqueueNotice = (ahead) => {
    setSelectedIds(new Set());
    setFeedback(ahead ? `⏳ 대기열에 추가됨 — 앞에 ${ahead}건, 끝나면 자동 시작` : "▶ 분석 시작 — 진행 상황은 위 대기열·우측 하단 배너에서");
  };
  const flowLabelOf = (ts) => {
    const st = [...new Set(ts.map(t => t.stock).filter(Boolean))];
    return `${st.slice(0, 2).join(", ")}${st.length > 2 ? " 외" : ""}`;
  };

  const analyzeSelectedBatch = () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    const n = ids.length;
    const ahead = jobStore.enqueue("batch", `🧠 선택 각각 분석 ${flowLabelOf(ids.map(id => trades.find(t => t.id === id)).filter(Boolean))} (${n}건)`, async (progress) => {
      const all = await freshAllTrades();   // 실행 시점 최신 데이터
      // 선택 매매를 세트(같은 날·같은 종목) 단위로 묶어 세트당 1회 호출 — 선택 안 한 같은 세트 기록도 함께 분석됨
      const covered = new Set(), heads = [];
      for (const t of ids.map(id => all.find(x => x.id === id)).filter(Boolean)) {
        if (covered.has(t.id)) continue;
        setMembersOf(t, all).forEach(m => covered.add(m.id));
        heads.push(t);
      }
      let ok = 0, skip = 0, fail = 0;
      progress(`세트 0/${heads.length}`);
      for (let i = 0; i < heads.length; i++) {
        const r = await analyzeDetailTrade(heads[i], all);   // 인자 전달 → 배치 모드(DB 저장, 열려 있는 매매면 화면도 갱신)
        if (r?.ok) ok += r.n; else if (r?.skipped) skip++; else fail++;
        progress(`세트 ${i + 1}/${heads.length}`);
      }
      return { ok, skip, fail };
    });
    enqueueNotice(ahead);
  };

  // 선택 매매를 '같은 종목/테마의 날짜순 흐름'으로 묶어 한 번에 복기 (흐름 멀티분석) — 대기열로 실행
  const analyzeFlowSelected = () => {
    const ids = [...selectedIds];
    if (ids.length < 2) { setFeedback("❌ 흐름분석은 2건 이상 선택하세요."); return; }
    runFlow(ids);
  };
  // replace: 기존 흐름분석 행(누락 매매 추가 후 재분석) → 새로 만들지 않고 그 행을 갱신
  const runFlow = (ids, replace = null) => {
    const ahead = jobStore.enqueue("flow", `🔗 흐름분석${replace ? " 갱신" : ""} ${flowLabelOf(ids.map(id => trades.find(t => t.id === id)).filter(Boolean))} (${ids.length}건)`, async (progress) => {
      progress("분석 중…");
      // 실행 시점 최신 데이터(앞서 대기열에 넣은 배치 분석 결과가 개별분석으로 반영됨)
      const targets = (await freshTrades(ids)).sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.id - b.id);
      if (targets.length < 2) throw new Error("대상 매매가 2건 미만(삭제됨)");
      const techSummary = techniques.map((t, i) =>
        `[ID:${t.id}] ${i < 51 ? `${i + 1}강 ` : ""}${t.name} / 카테고리:${t.category || "-"} / 매수조건:${t.entry?.condition || "-"} / 트리거:${t.pattern?.trigger || "-"} / 태그:${(t.tags || []).join(",") || "-"}`
      ).join("\n");
      const stocks = [...new Set(targets.map(t => t.stock).filter(Boolean))];
      const d0 = targets[0].date, d1 = targets[targets.length - 1].date;
      const inFlow = (stockField) => stockList(stockField).some(s => stocks.some(x => matchStock(s, x)));

      // 강사(실전매매) 매매: ① 같은 날·같은 종목 ② 흐름 기간 중 내가 기록 없는 날 ③ 같은 기간 다른 종목(테마 순환 참고)
      let liveFlowSection = "(기간 내 해당 종목 강사 매매 없음)", liveOtherSection = "(없음)";
      let flowLivesArr = [];
      try {
        const lives = (await sbGetLiveTrades()).map(rowToLiveTrade)
          .filter(l => l.category !== "강의" && l.date && l.date >= d0 && l.date <= d1)   // 시황은 아래에서 참고 줄로만
          .sort((a, b) => a.date.localeCompare(b.date));
        const flowLives = lives.filter(l => isLiveTradeEntry(l) && inFlow(l.stock));
        flowLivesArr = flowLives;
        if (flowLives.length) liveFlowSection = flowLives.map(l => {
          const mine = targets.filter(t => t.date === l.date && stockList(l.stock).some(s => matchStock(s, t.stock)));
          const tag = mine.length ? `내 매매 있음: ${mine.map(t => `id:${t.id}`).join(", ")}` : "내 기록 없음 — 놓친 구간";
          return `[${l.date} 강사 ${l.stock}${l.title ? ` · ${l.title}` : ""} | ${tag}]\n${l.textContent || "(카톡 원문 없음)"}${l.summary ? `\n  ▶요약: ${l.summary}` : ""}`;
        }).join("\n---\n");
        const others = lives.filter(l => !flowLives.includes(l));
        if (others.length) liveOtherSection = others.map(l => `${l.date}${l.category === "시황" ? " [시황·요약]" : ""} ${l.stock || ""}${l.title ? ` · ${l.title}` : ""}${l.summary ? ` — ${l.summary}` : ""}`).join("\n");
      } catch { liveFlowSection = "(실전매매 조회 실패)"; }

      const items = targets.map(t => {
        const a = stripLec(t.aiAnalysis || "");
        const obs = isObserveTrade(t);
        return `[id:${t.id} | ${t.date} ${t.stock} ${t.technique || "-"} ${obs ? "관망(미진입)" : `수익률${t.pnlRate}% 매수${t.buyPrice || "-"} 매도${t.sellPrice || "-"}`}]` +
          `${t.reason ? `\n  이유: ${t.reason}` : ""}${t.memo ? `\n  메모: ${t.memo}` : ""}` +
          `${a ? `\n  ▶기존 개별분석:\n${a}` : "\n  (개별분석 없음 — 매매이유만)"}`;
      }).join("\n\n");
      // ── 프롬프트 조각(전체 분석·파트 분석·종합에서 공용) ──
      const ctxHead =
        `아래는 사용자가 고른 ${targets.length}건의 매매다(날짜순). 개별 매매를 따로 채점하지 말고, 종목/테마를 관통하는 '시간순 흐름(스토리)'으로 복기하라.\n` +
        `대상 종목: ${stocks.join(", ")} / 기간: ${d0}~${d1}\n\n` +
        `[선택 매매 — 날짜순]\n${items}\n\n` +
        `[강사 매매(실전매매 교본) — 같은 기간·같은 종목. 강사 B/S = 정답매매]\n${liveFlowSection}\n\n` +
        `[같은 기간 강사의 다른 종목 매매 — 테마 순환·시장 흐름 참고]\n${liveOtherSection}\n\n`;
      const lecSec = `[강의록 목록]\n${techSummary || "(없음)"}\n\n`;
      const sec1 = `## 1. 흐름 요약 (이 종목/테마에서 기간 동안 무슨 일이 있었고, 내 대응이 어떻게 전개됐는지)\n`;
      const sec2Title = `## 2. 강사 흐름 대비 내 흐름 — 진입·재진입·이탈 타이밍 비교`;
      const cardSpec =
        `   ### MM/DD 판정이모지 핵심 차이 한 줄(15자 안팎)\n` +
        `   - 🎓 강사: 실제 대응 1~2줄(가격·시간 위주, 근거 카톡은 핵심 한 구절만 인용)\n` +
        `   - 🙋 나: 실제 대응 1~2줄(해당 매매는 [YYYY-MM-DD 종목명](t:ID) 링크)\n` +
        `   - 💡 교훈: 다음에 할 행동 한 줄\n` +
        `   판정이모지: ✅ 교본과 일치 / ⚠️ 일부 차이 / ❌ 크게 어긋남 / 🔍 강사만 매매(놓친 구간) / ➖ 나만 매매(교본 근거 확인). 강사 매매가 없으면 이 섹션은 한 줄로 생략\n` +
        `   차트가 있는 날은 🎓/🙋 줄을 차트의 실제 B/S 위치(시간·가격)로 쓰고 근거 차트를 (차트N)으로 표기. 내 차트의 네모/동그라미(정답 표식)도 있으면 비교에 반영. 차트로 확인되지 않는 내용은 카톡·매매이유 근거임을 밝힐 것\n`;
      const sec345 =
        `## 3. 포지션·판단 전개 (같은 종목이면 첫 진입→추가/청산→재진입의 일관성; 같은 테마 여러 종목이면 종목 선택·순환매 타이밍이 강의록 기법에 맞았는지)\n` +
        `## 4. 흐름 속 반복 실수 / 잘한 점 (개별 매매를 [YYYY-MM-DD 종목명](t:ID) 링크로 인용)\n` +
        `## 5. 다음에 같은 흐름을 만나면 — 체크리스트\n\n`;
      const lecLine = `※ 응답 맨 끝에 다른 텍스트 없이 딱 한 줄: LECTURE:강의록ID  (이 흐름에 가장 필요한 강의 1개의 ID, 위 [강의록 목록]의 [ID:...] 중에서)`;
      const buildPrompt = (chartSec) => ctxHead + chartSec + lecSec +
        `분석 방향(마크다운):\n${sec1}${sec2Title}. 표 금지, 날짜마다 아래 '카드' 형식으로 쓸 것:\n${cardSpec}${sec345}${lecLine}`;

      // ── 날짜별 차트: 그날 내 매매일지 차트 → 같은 종목 강사(교본) 차트(같은 이미지는 1장) ──
      progress("차트 준비 중…");
      const chartList = [];   // {d, label, date}
      const seenImg = new Set();
      const pushImg = (d, label, date) => {
        if (!d) return;
        const key = `${d.length}:${d.slice(-64)}`;
        if (seenImg.has(key)) return;
        seenImg.add(key); chartList.push({ d, label, date });
      };
      const chartDates = [...new Set([...targets.map(t => t.date), ...flowLivesArr.map(l => l.date)])].filter(Boolean).sort();
      for (const d of chartDates) {
        for (const t of targets.filter(x => x.date === d)) {
          let img = t.chartImg;
          if (img === undefined) { try { img = await sbGetChartImg(t.id); } catch { img = null; } }
          pushImg(img, `${d} 내 매매일지 차트 — ${t.stock}${t.technique ? ` ${t.technique}` : ""} (B/S=내 실제 체결, 네모/동그라미=정답매매 표식)`, d);
        }
        for (const l of flowLivesArr.filter(x => x.date === d)) {
          let imgs = [];
          try { imgs = await sbGetLiveImages(l.id); } catch { /* 이미지 없음 */ }
          const ls = stockList(l.stock);
          let picked = imgs.filter(im => { const st = imgStock(im, ls); return st && stocks.some(x => matchStock(st, x)); });
          if (!picked.length) picked = imgs.filter(im => !imgStock(im, ls));   // 흐름 종목 태그가 없으면 태그 없는 이미지만(다른 종목 태그 제외)
          picked.forEach(im => pushImg(im.d, `${d} 강사 기록 이미지 — ${im.s || l.stock} (매매 차트면 B/S=강사 실제 체결=정답, 테마맵·지수·표 등 차트가 아니면 시황 참고로만)`, d));
        }
      }
      for (const c of chartList) c.d = await shrinkForAI(c.d);
      const flowSys = "주식 단기매매 흐름 복기 코치. 여러 매매를 시간순 스토리로 엮어 포지션 전개·판단 일관성·반복 실수를 도출하고, 강사(교본) 매매를 정답 흐름으로 삼아 내 흐름과 비교한다. 반드시 제공된 실제 매매 데이터와 첨부 차트에 근거하고 날짜·종목을 인용한다. 차트에서 실제로 보이는 것만 쓴다.";
      const chartSec = (list, dropped = 0) => list.length
        ? `[첨부 차트 — 날짜별 ${list.length}장]\n${list.map((c, i) => `- 차트${i + 1} = ${c.label}`).join("\n")}\n` +
          (dropped ? `(이 구간 차트 ${dropped}장은 요청 용량 한도로 제외됨)\n` : "") +
          `[차트 판독 규칙]\n${CHART_RULES_TEXT}\n\n`
        : "[첨부 차트] 없음 — 차트 기반 비교는 하지 말 것.\n\n";
      const imgBytes = (list) => list.reduce((n, c) => n + c.d.length + 200, 0);
      const baseBytes = jsonBytes([flowSys, buildPrompt(chartSec(chartList))]) + 30000;

      let result;
      if (baseBytes + imgBytes(chartList) <= AI_REQ_LIMIT && chartList.length <= AI_MAX_IMGS) {
        // 한 번에 모든 차트를 직접
        progress("분석 중…");
        result = await claudeFull(flowSys, [...chartList.map(c => imgBlock(c.d)), { type: "text", text: buildPrompt(chartSec(chartList)) }],
          32000, AI_MODEL, AI_EFFORT);
      } else {
        // 차트가 한 요청에 다 안 들어감 → 날짜 구간을 파트로 나눠 파트마다 그 구간 차트를 '직접' 보고 날짜 카드 작성.
        // 각 파트는 전체 매매·카톡(텍스트)과 앞 파트 카드로 전체 흐름을 참고. 마지막에 텍스트로 전체 종합(1·3·4·5절)
        const cap = AI_REQ_LIMIT - baseBytes - 80000;   // 파트당 이미지 예산(앞 파트 카드 자리 예약)
        const total = imgBytes(chartList);
        const P0 = Math.max(2, Math.ceil(total / cap));
        const target = total / P0;
        const parts = [];
        let cur = { dates: [], list: [] };
        for (const d of chartDates) {
          const add = chartList.filter(c => c.date === d);
          const curB = imgBytes(cur.list), addB = imgBytes(add);
          if (cur.dates.length && (curB + addB > cap || (parts.length < P0 - 1 && curB + addB / 2 > target))) { parts.push(cur); cur = { dates: [], list: [] }; }
          cur.dates.push(d); cur.list.push(...add);
        }
        if (cur.dates.length) parts.push(cur);
        let cards = "";
        for (let pi = 0; pi < parts.length; pi++) {
          const pt = parts[pi], pd0 = pt.dates[0], pd1 = pt.dates[pt.dates.length - 1];
          // 한 날짜의 차트만으로 예산을 넘는 드문 경우: 앞에서부터 들어가는 만큼만
          const fit = []; let u = 0;
          for (const c of pt.list) { if (fit.length < AI_MAX_IMGS && u + c.d.length + 200 <= cap) { fit.push(c); u += c.d.length + 200; } }
          progress(`파트 ${pi + 1}/${parts.length} 분석 중(${pd0.slice(5)}~${pd1.slice(5)}, 차트 ${fit.length}장)`);
          const partText = ctxHead + chartSec(fit, pt.list.length - fit.length) + lecSec +
            `[파트 ${pi + 1}/${parts.length}] 이번에는 ${pd0}~${pd1} 날짜만 담당한다. 첨부 차트는 이 구간의 것뿐이고, 위 매매·카톡은 전체 흐름(${d0}~${d1}) 맥락으로 참고하라.\n` +
            (cards ? `[앞 파트에서 작성한 날짜 카드 — 흐름 연결용, 다시 쓰지 말 것]\n${cards}\n\n` : "") +
            `${pd0}~${pd1}에 해당하는 날짜마다 아래 '카드'만 날짜순으로 작성하라(머리말·다른 섹션 없이 카드만). 이 구간 밖 날짜의 카드는 쓰지 말 것. 강사·나 모두 매매가 없는 날은 생략:\n${cardSpec}`;
          const r = await claudeFull(flowSys, [...fit.map(c => imgBlock(c.d)), { type: "text", text: partText }], 24000, AI_MODEL, AI_EFFORT);
          cards += `${cards ? "\n\n" : ""}${r.trim()}`;
        }
        progress("전체 흐름 종합 중…");
        const synth = await claudeFull(flowSys, [{ type: "text", text: ctxHead + lecSec +
          `[날짜별 카드 — 차트가 많아 날짜를 ${parts.length}파트로 나눠 파트마다 그 구간 차트를 직접 보고 작성한 '## 2' 본문. 사실 근거로 활용]\n${cards}\n\n` +
          `위 전체 흐름(${d0}~${d1})과 날짜 카드를 바탕으로 아래를 작성하라(마크다운). '## 2'는 이미 있으니 쓰지 말고 그 자리에 정확히 %%CARDS%% 한 줄만 둘 것:\n` +
          `${sec1}%%CARDS%%\n${sec345}${lecLine}` }], 32000, AI_MODEL, AI_EFFORT);
        const sec2 = `${sec2Title}\n\n> 차트가 많아 날짜를 ${parts.length}파트(${parts.map(p => `${p.dates[0].slice(5)}~${p.dates[p.dates.length - 1].slice(5)}`).join(" / ")})로 나눠 파트마다 그 구간 차트를 직접 보고 작성했습니다.\n\n${cards}\n`;
        result = synth.includes("%%CARDS%%") ? synth.replace("%%CARDS%%", () => sec2)
          : /^## 3\./m.test(synth) ? synth.replace(/^## 3\./m, () => `${sec2}\n## 3.`)
          : `${synth}\n\n${sec2}`;
      }
      const lecMatch = result.match(/LECTURE:\s*(\d+)/);
      const recId = lecMatch ? parseInt(lecMatch[1]) : null;
      const content = result.replace(/\n?LECTURE:\s*\d+\s*$/, "").trim();
      // 저장(클라우드; 미생성 시 로컬 보관). 추천 강의는 숨김 마커로 content에 함께 저장. 화면 반영은 저장소 구독(완료 이벤트)에서
      const title = `${stocks.slice(0, 3).join(", ")}${stocks.length > 3 ? " 외" : ""} · ${d0}~${d1} (${targets.length}건)`;
      const row = { title, trade_ids: targets.map(t => t.id).join(","), content: withLec(content, recId), created_at: new Date().toISOString() };
      if (replace) {
        const patch = { title: row.title, trade_ids: row.trade_ids, content: row.content };
        if (typeof replace.id !== "number") return { row: { ...replace, ...patch }, localOnly: true };
        try { await sbPatchFlowReview(replace.id, patch); return { row: { ...replace, ...patch } }; }
        catch { return { row: { ...replace, ...patch }, localOnly: true }; }
      }
      try { return { row: await sbSaveFlowReview(row) }; }
      catch { return { row: { id: `local-${Date.now()}`, ...row }, localOnly: true }; }
    });
    enqueueNotice(ahead);
  };

  // 흐름분석 리포트 열기/닫기 (히스토리 항목으로 남겨 뒤로가기로 닫힘)
  const openFlowReview = (r) => {
    window.history.pushState({ ...(window.history.state || {}), journalView: "flow", flowId: r.id }, "");
    setFlowReport({ content: stripLec(r.content), recLectureId: parseLec(r.content), row: r });
    setFlowAdd(null);
  };
  const closeFlowReport = () => {
    if (window.history.state?.journalView === "flow") window.history.back();
    else setFlowReport(null);
  };
  const updateFlowReviews = (fn) => setFlowReviews(p => { const next = fn(p); saveFlowCache(next); return next; });
  // 휴지통으로 이동(10일 후 자동 영구삭제). deleted_at 컬럼 미생성이면 안내
  const trashFlowReview = async (id) => {
    const now = new Date().toISOString();
    if (typeof id === "number") {
      try { await sbPatchFlowReview(id, { deleted_at: now }); }
      catch { setFeedback("❌ 휴지통 이동 실패 — scripts/flow_reviews.sql의 deleted_at 컬럼 추가 SQL을 실행해 주세요."); return; }
    }
    updateFlowReviews(p => p.map(r => r.id === id ? { ...r, deleted_at: now } : r));
    setFeedback("🗑️ 흐름분석을 휴지통으로 이동함");
  };
  const restoreFlowReview = async (id) => {
    try { if (typeof id === "number") await sbPatchFlowReview(id, { deleted_at: null }); }
    catch (e) { setFeedback(`❌ ${e.message}`); return; }
    updateFlowReviews(p => p.map(r => r.id === id ? { ...r, deleted_at: null } : r));
    setFeedback("✅ 흐름분석 복원됨");
  };
  const permDeleteFlowReview = async (id) => {
    try { if (typeof id === "number") await sbDeleteFlowReview(id); }
    catch (e) { setFeedback(`❌ ${e.message}`); return; }
    updateFlowReviews(p => p.filter(r => r.id !== id));
  };

  const handlePermDelete = async (id) => {
    try {
      await sbDelete("trades", id);
      setTrashTrades(p => p.filter(t => t.id !== id));
      setFeedback("✅ 영구 삭제됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleBulkTrashRestore = async () => {
    if (trashSelectedIds.size === 0) return;
    try {
      await Promise.all([...trashSelectedIds].map(id => sbPatch(id, { deleted_at: null })));
      setTrashTrades(p => p.filter(t => !trashSelectedIds.has(t.id)));
      await reload();
      setFeedback(`✅ ${trashSelectedIds.size}개 복원됨`);
      setTrashSelectedIds(new Set()); setTrashSelectMode(false);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleBulkPermDelete = async () => {
    if (trashSelectedIds.size === 0) return;
    try {
      await Promise.all([...trashSelectedIds].map(id => sbDelete("trades", id)));
      setTrashTrades(p => p.filter(t => !trashSelectedIds.has(t.id)));
      setFeedback(`✅ ${trashSelectedIds.size}개 영구삭제됨`);
      setTrashSelectedIds(new Set()); setTrashSelectMode(false);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleDuplicate = async () => {
    const dup = { ...selected, id: Date.now(), createdAt: new Date().toLocaleDateString("ko-KR"), deletedAt: null };
    try {
      await sbUpsert("trades", [tradeToRow(dup)]);
      setTrades(p => [dup, ...p]);
      setSelected(dup); setEditForm({ ...dup }); setEditTrade(true); setView("detail");
      setFeedback("✅ 복제됨"); setDeleteConfirmId(null);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const inp = (field, placeholder, type = "text") => {
    const comma = type === "numcomma";
    return (
      <input
        type={comma ? "text" : type}
        inputMode={comma ? "numeric" : undefined}
        value={comma ? fmtNum(form[field]) : (form[field] ?? "")}
        onChange={e => {
          const val = comma ? e.target.value.replace(/,/g, "") : e.target.value;
          setForm(p => autoCalc(p, field, val));
        }}
        placeholder={placeholder}
        style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box", textAlign: "left" }}
      />
    );
  };

  const activeFlows = flowReviews.filter(r => !r.deleted_at);
  const trashFlows = flowReviews.filter(r => r.deleted_at);

  return (
    <div>
      {/* 진행 배너는 App 최상위에서 렌더(탭 이동해도 유지) — onBg로 보고 */}
      {/* 흐름 멀티분석 결과 오버레이 */}
      {flowReport && (
        <div onClick={closeFlowReport}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 200, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: isMobile ? 10 : 30, overflowY: "auto" }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: "#1a1d27", border: "1px solid #4f8ef7", borderRadius: 12, maxWidth: 760, width: "100%", padding: isMobile ? 16 : 24, marginTop: 20 }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: "#8ee0a0" }}>🔗 선택 매매 흐름 복기</span>
              <button onClick={closeFlowReport} style={{ marginLeft: "auto", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 6, cursor: "pointer", fontSize: 13, padding: "4px 12px" }}>닫기 ✕</button>
            </div>
            {flowReport.row && (() => {
              const inc = new Set(String(flowReport.row.trade_ids || "").split(",").filter(Boolean).map(Number));
              const incTrades = trades.filter(t => inc.has(t.id)).sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.id - b.id);
              if (!incTrades.length) return null;
              const stocksIn = [...new Set(incTrades.map(t => t.stock).filter(Boolean))];
              const d0 = incTrades[0].date, d1 = incTrades[incTrades.length - 1].date;
              const shift = (d, n) => { const x = new Date(`${d}T00:00:00`); x.setDate(x.getDate() + n); return x.toLocaleDateString("sv-SE"); };
              const lo = shift(d0, -14), hi = shift(d1, 14);
              // 후보: 같은 종목, 흐름 기간 ±14일, 아직 포함 안 된 매매(관망 기록 포함)
              const cands = trades.filter(t => !t.deletedAt && !inc.has(t.id) && t.date >= lo && t.date <= hi && stocksIn.some(x => matchStock(x, t.stock)))
                .sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.id - b.id);
              const matcher = flowAdd?.q ? makeMatcher(flowAdd.q) : null;
              const found = matcher ? trades.filter(t => !t.deletedAt && !inc.has(t.id) && !cands.includes(t) && matcher(`${t.stock || ""} ${t.reason || ""} ${t.memo || ""}`))
                .sort((a, b) => (b.date || "").localeCompare(a.date || "")).slice(0, 30) : [];
              const picked = flowAdd?.picked || new Set();
              const toggle = (id) => setFlowAdd(f => { const n = new Set(f?.picked || []); n.has(id) ? n.delete(id) : n.add(id); return { ...(f || {}), picked: n }; });
              const pill = { fontSize: 11, padding: "1px 6px", borderRadius: 4, color: "#fff" };
              const Row = (t) => {
                const on = picked.has(t.id), out = t.date < d0 || t.date > d1;
                return (
                  <label key={t.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 8px", borderRadius: 6, cursor: "pointer", background: on ? "#1f2a3d" : "transparent", border: `1px solid ${on ? "#4f8ef7" : "#2a2d3a"}`, fontSize: 12.5, flexWrap: "wrap" }}>
                    <input type="checkbox" checked={on} onChange={() => toggle(t.id)} style={{ accentColor: "#4f8ef7" }} />
                    <span style={{ color: "#aaa", fontVariantNumeric: "tabular-nums" }}>{t.date}</span>
                    <span style={{ fontWeight: 600 }}>{t.stock}</span>
                    {t.technique && <span style={{ ...pill, background: categoryColor(t.technique) }}>{t.technique}</span>}
                    {isObserveTrade(t) ? <span style={{ color: "#888" }}>관망</span>
                      : t.pnlRate !== "" && t.pnlRate != null && <span style={{ color: pnlColor(parseFloat(t.pnlRate)) }}>{parseFloat(t.pnlRate) > 0 ? "+" : ""}{t.pnlRate}%</span>}
                    {out && <span style={{ color: "#f0b232", fontSize: 11 }}>기간 밖</span>}
                  </label>
                );
              };
              return (
                <div style={{ marginBottom: 12, padding: "8px 10px", background: "#141a24", border: "1px solid #2a3a5a", borderRadius: 8, fontSize: 12.5 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span style={{ color: "#8ab4f8", fontWeight: 600 }}>포함된 매매 {incTrades.length}건</span>
                    <span style={{ color: "#666", fontSize: 11 }}>{d0} ~ {d1}</span>
                    <button onClick={() => setFlowAdd(f => f ? null : { picked: new Set(), q: "" })}
                      style={{ marginLeft: "auto", padding: "3px 10px", background: flowAdd ? "#2a2d3a" : "#1f2a3d", border: "1px solid #4f8ef7", color: "#8ab4f8", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>
                      {flowAdd ? "닫기" : `＋ 누락된 매매 추가${cands.length ? ` (같은 종목 후보 ${cands.length})` : ""}`}
                    </button>
                  </div>
                  {flowAdd && (
                    <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
                      <div style={{ color: "#888", fontSize: 11.5 }}>같은 종목 · 흐름 기간 ±14일 중 빠진 매매{cands.length ? "" : " — 없음"}</div>
                      {cands.map(Row)}
                      <input id="flow-add-search" value={flowAdd.q || ""} onChange={e => setFlowAdd(f => ({ ...(f || {}), q: e.target.value }))}
                        placeholder="다른 종목·매매 검색(종목명·매매이유)"
                        style={{ background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "6px 10px", fontSize: 12.5 }} />
                      {found.map(Row)}
                      {flowAdd.q && !found.length && <div style={{ color: "#666", fontSize: 11.5 }}>검색 결과 없음</div>}
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <button disabled={!picked.size}
                          onClick={() => { runFlow([...inc, ...picked], flowReport.row); setFlowAdd(null); closeFlowReport(); }}
                          style={{ padding: "5px 12px", background: picked.size ? "#2e7d32" : "#333", border: "none", color: "#fff", borderRadius: 6, cursor: picked.size ? "pointer" : "default", fontSize: 12.5 }}>
                          {picked.size ? `${picked.size}건 추가하고 다시 분석` : "추가할 매매를 고르세요"}
                        </button>
                        <span style={{ color: "#666", fontSize: 11 }}>같은 흐름분석이 {incTrades.length + picked.size}건으로 갱신됩니다(새로 만들지 않음) · 흐름분석 1회 비용</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
            <div style={{ ...val14, background: "#12301a", border: "1px solid #2e7d32", whiteSpace: "normal", lineHeight: 1.7 }}>
              <MD text={flowReport.content} onTradeLink={(id) => { const t = trades.find(x => x.id === id); if (t) { setFlowReport(null); openDetail(t); } }} />
            </div>
            {flowReport.recLectureId && (() => {
              const rec = techniques.find(t => t.id === flowReport.recLectureId);
              if (!rec) return null;
              const li = techniques.findIndex(t => t.id === flowReport.recLectureId);
              return (
                <button onClick={() => { setFlowReport(null); onOpenLecture?.(flowReport.recLectureId); }}
                  style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "9px 12px", background: "#12181a", border: "1px solid #2e7d32", borderRadius: 8, color: "#8ee0a0", cursor: "pointer", fontSize: 13, textAlign: "left" }}>
                  <span style={{ fontSize: 15 }}>📚</span>
                  <span style={{ fontWeight: 600 }}>추천 강의{li >= 0 && li < 51 ? ` ${li + 1}강` : ""}: {rec.name}</span>
                  <span style={{ marginLeft: "auto", color: "#4caf50" }}>보러가기 →</span>
                </button>
              );
            })()}
          </div>
        </div>
      )}
      <div style={{ position: "sticky", top: isMobile ? 76 : 45, zIndex: 90, background: "#0f1117", paddingTop: 8, paddingBottom: 8, marginBottom: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {[
          ["trades", `📋 매매 (${trades.length})`],
          ["flow", `🔗 흐름분석 (${activeFlows.length})`],
          ["trash", `🗑️ 휴지통${trashTrades.length + trashFlows.length > 0 ? ` (${trashTrades.length + trashFlows.length})` : ""}`],
        ].map(([tab, label]) => (
          <button key={tab} onClick={() => {
            if (view !== "list") histRest("list");
            setView("list"); setListTab(tab); setSelected(null); setFeedback(""); setAiAnalysis("");
            setSelectMode(false); setSelectedIds(new Set());
            setTrashSelectMode(false); setTrashSelectedIds(new Set());
            if (tab === "trash") loadTrash();
          }}
            style={{ padding: "5px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, background: view === "list" && !selected && listTab === tab ? (tab === "trash" ? "#7f8c8d" : tab === "flow" ? "#2e7d32" : "#4f8ef7") : "#2a2d3a", color: view === "list" && !selected && listTab === tab ? "#fff" : "#aaa" }}>{label}</button>
        ))}
        <button onClick={() => { if (view !== "add") window.history.pushState({ ...(window.history.state || {}), journalView: "add", journalId: undefined }, ""); setView("add"); setSelected(null); setFeedback(""); setAiAnalysis(""); setSelectMode(false); setSelectedIds(new Set()); if (back0606Ref.current && !pending0397.length) { back0606Ref.current = false; setInputMode("img0606"); } }}
          style={{ padding: "5px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, background: view === "add" ? "#4f8ef7" : "#2a2d3a", color: view === "add" ? "#fff" : "#aaa" }}>매매 추가</button>
        {view === "list" && !selected && listTab !== "flow" && (
          <button onClick={() => {
            if (listTab === "trash") { setTrashSelectMode(p => !p); setTrashSelectedIds(new Set()); }
            else { setSelectMode(p => !p); setSelectedIds(new Set()); }
          }}
            style={{ padding: "4px 10px", background: (listTab === "trash" ? trashSelectMode : selectMode) ? "#e74c3c" : "#2a2d3a", border: "none", color: (listTab === "trash" ? trashSelectMode : selectMode) ? "#fff" : "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>
            {(listTab === "trash" ? trashSelectMode : selectMode) ? "선택 취소" : "☑️ 선택"}
          </button>
        )}
        {!(view === "list" && listTab === "flow") && <button onClick={() => setGroupByDate(p => !p)}
          style={{ padding: "4px 10px", background: groupByDate ? "#4f8ef7" : "#2a2d3a", border: "none", color: groupByDate ? "#fff" : "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>📅 날짜별</button>}
        {view === "list" && !selected && listTab === "trades" && (
          <input type="date" onChange={e => {
            const v = e.target.value;
            if (!v) return;
            setGroupByDate(true);
            setScrollToDate(v);
            e.target.value = "";
          }}
            style={{ background: "#2a2d3a", border: "none", borderRadius: 5, color: "#aaa", padding: "4px 8px", fontSize: 12, colorScheme: "dark", cursor: "pointer" }}
            title="날짜로 이동" />
        )}
        {view === "list" && !selected && listTab === "trades" && (() => {
          const allTechs = [...new Set(trades.filter(t => t.technique).map(t => t.technique))].sort();
          return (
            <>
              <div style={{ position: "relative" }}>
                <button onClick={() => setShowTechDrop(p => !p)}
                  style={{ padding: "4px 10px", background: techFilter.size > 0 ? "#4f8ef7" : "#2a2d3a", border: "none", color: techFilter.size > 0 ? "#fff" : "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12, whiteSpace: "nowrap" }}>
                  🏷 기법{techFilter.size > 0 ? ` (${techFilter.size})` : ""}
                </button>
                {showTechDrop && (
                  <>
                    <div onClick={() => setShowTechDrop(false)} style={{ position: "fixed", inset: 0, zIndex: 199 }} />
                    <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, zIndex: 200, background: "#1a1d27", border: "1px solid #2a2d3a", borderRadius: 8, padding: "8px 4px", minWidth: 160, boxShadow: "0 4px 20px #0009" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "0 8px 6px", borderBottom: "1px solid #2a2d3a", marginBottom: 4 }}>
                        <span style={{ fontSize: 11, color: "#888" }}>기법 필터</span>
                        <button onClick={() => setTechFilter(new Set())} style={{ fontSize: 10, background: "none", border: "none", color: "#4f8ef7", cursor: "pointer", padding: 0 }}>전체 해제</button>
                      </div>
                      {allTechs.length === 0
                        ? <div style={{ fontSize: 11, color: "#555", padding: "4px 8px" }}>기법 없음</div>
                        : allTechs.map(tech => (
                          <label key={tech} style={{ display: "flex", alignItems: "center", gap: 7, padding: "4px 10px", cursor: "pointer", fontSize: 12, color: "#ddd", borderRadius: 4 }}
                            onMouseEnter={e => e.currentTarget.style.background = "#2a2d3a"}
                            onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                            <input type="checkbox" checked={techFilter.has(tech)}
                              onChange={() => setTechFilter(prev => { const n = new Set(prev); n.has(tech) ? n.delete(tech) : n.add(tech); return n; })}
                              style={{ accentColor: "#4f8ef7", cursor: "pointer" }} />
                            {tech}
                          </label>
                        ))
                      }
                    </div>
                  </>
                )}
              </div>
              <select value={sortBy} onChange={e => setSortBy(e.target.value)}
                style={{ background: "#2a2d3a", border: "1px solid #3a3d4a", color: "#aaa", borderRadius: 5, padding: "4px 8px", fontSize: 12, cursor: "pointer" }}>
                <option value="date_desc">최근 날짜순 ↓</option>
                <option value="date_asc">오래된 날짜순 ↑</option>
                <option value="pnlRate_desc">수익률 높은순 ↓</option>
                <option value="pnlRate_asc">수익률 낮은순 ↑</option>
                <option value="pnl_desc">수익금 높은순 ↓</option>
                <option value="pnl_asc">수익금 낮은순 ↑</option>
              </select>
            </>
          );
        })()}
        <button onClick={triggerCollect} title="보통은 필요 없음: 매매일지를 저장하면 1분 안에 서버가 시세(+NXT 보정)를 자동 수집합니다. 서버가 멈췄을 때 GitHub Actions로 수동 수집(NXT 보정 제외)"
          style={{ marginLeft: "auto", padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>📈 시세 수집</button>
        <button onClick={reload} style={{ padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>🔄</button>
      </div>

      {/* 분석 대기열 + 완료 알림 + 목록 피드백 (목록 화면 공통) */}
      {view === "list" && !selected && (jobs.running || jobs.waiting.length > 0 || flowDone || feedback) && (
        <div style={{ display: "grid", gap: 6, marginBottom: 10 }}>
          {(jobs.running || jobs.waiting.length > 0) && (
            <div style={{ border: "1px solid #3a3d4a", borderRadius: 8, background: "#161a24", padding: "8px 12px", display: "grid", gap: 5, fontSize: 12.5 }}>
              {jobs.running && (
                <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#f39c12", fontWeight: 600 }}>
                  <span style={{ whiteSpace: "nowrap" }}>▶ 실행 중</span>
                  <span style={{ color: "#ddd", flex: 1, minWidth: 0 }}>{jobs.running.label}</span>
                  {jobs.running.progress && <span style={{ whiteSpace: "nowrap" }}>{jobs.running.progress}</span>}
                </div>
              )}
              {jobs.waiting.map((j, i) => (
                <div key={j.id} style={{ display: "flex", alignItems: "center", gap: 8, color: "#888" }}>
                  <span style={{ whiteSpace: "nowrap" }}>⏳ 대기 {i + 1}</span>
                  <span style={{ color: "#bbb", flex: 1, minWidth: 0 }}>{j.label}</span>
                  <button onClick={() => jobStore.cancel(j.id)} title="대기열에서 빼기"
                    style={{ padding: "1px 8px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 4, cursor: "pointer", fontSize: 11 }}>취소</button>
                </div>
              ))}
            </div>
          )}
          {flowDone && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 12px", background: "#12301a", border: "1px solid #2e7d32", borderRadius: 8, fontSize: 12.5, color: "#8ee0a0" }}>
              <span style={{ flex: 1, minWidth: 0 }}>✅ 흐름분석 완료 — {flowDone.title}</span>
              <button onClick={() => { const r = flowDone; setFlowDone(null); openFlowReview(r); }}
                style={{ padding: "3px 10px", background: "#2e7d32", border: "none", color: "#fff", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>열기</button>
              <button onClick={() => setFlowDone(null)} style={{ background: "none", border: "none", color: "#4caf50", cursor: "pointer", fontSize: 13 }}>✕</button>
            </div>
          )}
          {feedback && <div style={{ fontSize: 13, color: /^(✅|▶|⏳|🗑️)/.test(feedback) ? "#4caf50" : feedback.startsWith("⚠️") ? "#f39c12" : "#e74c3c", padding: "0 2px" }}>{feedback}</div>}
        </div>
      )}

      {loading && <div style={{ color: "#555", padding: 40, textAlign: "center" }}>로딩 중...</div>}

      {!loading && view === "add" && (
        <div onPaste={handlePaste}>
          <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
            {[["img0606","📈 [0606]"], ["img0397","📋 [0328]"], ["ppt","📊 PPT"], ["manual","✏️ 직접입력"]].map(([m, label]) => (
              <button key={m} onClick={() => { back0606Ref.current = false; setInputMode(m); setPending0397([]); setPendingPpt([]); setFeedback(""); }}
                style={{ padding: "6px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 12, background: inputMode === m ? "#4f8ef7" : "#2a2d3a", color: inputMode === m ? "#fff" : "#aaa" }}>{label}</button>
            ))}
          </div>

          {(inputMode === "img0606" || inputMode === "img0397") && (
            <div
              ref={pasteZoneRef}
              tabIndex={0}
              onClick={() => pasteZoneRef.current?.focus()}
              style={{ marginBottom: 14, outline: "none" }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "8px 16px", background: "#2a2d3a", border: "1px dashed #4f8ef7", borderRadius: 8, cursor: "pointer", fontSize: 13, color: "#aaa" }}>
                  📎 {inputMode === "img0606" ? "[0606] 차트 이미지" : "[0328] 매매내역 이미지"}
                  <input type="file" accept="image/*" style={{ display: "none" }} onChange={e => handleImageExtract(e, inputMode === "img0606" ? "0606" : "0397")} />
                </label>
                <span style={{ fontSize: 12, color: "#555" }}>또는 Ctrl+V 붙여넣기</span>
                {imgLoading && <span style={{ fontSize: 13, color: "#aaa" }}>⏳ 추출 중...</span>}
              </div>
            </div>
          )}

          {inputMode === "ppt" ? (
            <div>
              {pendingPpt.length === 0 ? (
                <div style={{ marginBottom: 14 }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 20px", background: "#2a2d3a", border: "1px dashed #4f8ef7", borderRadius: 8, cursor: "pointer", fontSize: 13, color: "#aaa" }}>
                    📊 .pptx 파일 업로드
                    <input type="file" accept=".pptx" style={{ display: "none" }} onChange={e => { const f = e.target.files[0]; if (f) { processPptFile(f); e.target.value = ""; } }} />
                  </label>
                  {pptLoading && <div style={{ marginTop: 10, fontSize: 13, color: "#aaa" }}>{pptProgress}</div>}
                  {!pptLoading && feedback && <div style={{ marginTop: 8, fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</div>}
                </div>
              ) : (() => {
                const upd = (i, patch) => setPendingPpt(p => p.map((r, j) => j === i ? { ...r, ...patch } : r));
                return (
                  <div>
                    <div style={{ display: "flex", gap: 8, marginBottom: 12, alignItems: "center" }}>
                      <span style={{ fontSize: 12, color: "#555", marginLeft: 4 }}>{feedback}</span>
                    </div>
                    <div style={{ display: "grid", gap: 10, marginBottom: 14 }}>
                      {pendingPpt.map((t, i) => {
                        return (
                          <div key={i} style={{ ...box, border: "1px solid #2a2d3a", position: "relative" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                              <button onClick={() => setPendingPpt(p => p.filter((_, j) => j !== i))}
                                style={{ marginLeft: "auto", background: "none", border: "none", color: "#e74c3c", cursor: "pointer", fontSize: 13 }}>✕</button>
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: t.chartImg ? "110px 1fr" : "1fr", gap: 10, marginBottom: 10 }}>
                              {t.chartImg && <img src={`data:image/jpeg;base64,${t.chartImg}`} alt="chart" style={{ width: "100%", borderRadius: 6, border: "1px solid #2a2d3a" }} />}
                              <div>
                                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginBottom: 6 }}>
                                  <div><div style={label11}>종목명 *</div>
                                    <input value={t.stock} onChange={e => upd(i, { stock: e.target.value })}
                                      style={{ width:"100%", background:"#13151f", border:"1px solid #2a2d3a", borderRadius:6, color:"#e0e0e0", padding:"5px 7px", fontSize:12, boxSizing:"border-box" }} />
                                  </div>
                                  <div><div style={label11}>날짜</div>
                                    <input type="date" value={t.date} onChange={e => upd(i, { date: e.target.value })}
                                      style={{ width:"100%", background:"#13151f", border:"1px solid #2a2d3a", borderRadius:6, color:"#e0e0e0", padding:"5px 7px", fontSize:12, boxSizing:"border-box", colorScheme:"dark" }} />
                                  </div>
                                  <div><div style={label11}>카테고리</div>
                                    <TechPicker value={t.technique || ""} onChange={v => upd(i, { technique: v })} custom={customTechs} emptyLabel="없음"
                                      style={{ width:"100%", background:"#13151f", border:"1px solid #2a2d3a", borderRadius:6, color:"#e0e0e0", padding:"5px 7px", fontSize:12, boxSizing:"border-box" }} />
                                  </div>
                                </div>
                                <div style={label11}>매매 이유</div>
                                <textarea value={t.reason} onChange={e => upd(i, { reason: e.target.value })}
                                  style={{ width:"100%", minHeight:52, background:"#13151f", border:"1px solid #2a2d3a", borderRadius:6, color:"#e0e0e0", padding:7, fontSize:12, resize:"vertical", boxSizing:"border-box" }} />
                              </div>
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(5,1fr)", gap: 5 }}>
                              {[["buyPrice","매수가"],["sellPrice","매도가"],["pnlRate","수익률(%)"],["pnl","실현손익"],["amount","매입금액"]].map(([f, lbl]) => (
                                <div key={f}><div style={label11}>{lbl}</div>
                                  <input type="number" value={t[f]} onChange={e => upd(i, { [f]: e.target.value })} placeholder="-"
                                    style={{ width:"100%", background:"#13151f", border:"1px solid #2a2d3a", borderRadius:6, color:"#e0e0e0", padding:"5px 7px", fontSize:12, boxSizing:"border-box" }} />
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 12px", background: "#2a2d3a", border: "1px solid #3a3d4a", borderRadius: 5, cursor: "pointer", fontSize: 12, color: "#aaa" }}>
                        📋 0328 이미지 매칭
                        <input type="file" accept="image/*" style={{ display: "none" }} onChange={async e => { const f = e.target.files[0]; if (f) { await fillPptFrom0397(f); e.target.value = ""; } }} />
                      </label>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 12px", background: "#2a2d3a", border: "1px solid #3a3d4a", borderRadius: 5, cursor: "pointer", fontSize: 12, color: "#aaa" }}>
                        📊 XLS/CSV 매칭
                        <input type="file" accept=".xls,.xlsx,.csv" style={{ display: "none" }} onChange={async e => { const f = e.target.files[0]; if (f) { await fillPptFromXls(f); e.target.value = ""; } }} />
                      </label>
                      {fill0397Loading && <span style={{ fontSize: 12, color: "#aaa" }}>⏳</span>}
                    </div>
                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                      <button onClick={handleBulkSavePpt} style={{ padding: "8px 20px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>실제매매 저장</button>
                      <button onClick={() => { setPendingPpt([]); setFeedback(""); }} style={{ padding: "8px 14px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 6, cursor: "pointer" }}>취소</button>
                    </div>
                  </div>
                );
              })()}
            </div>
          ) : inputMode === "img0397" ? (
            pending0397.length > 0 ? (
              <div style={{ ...box, marginBottom: 14 }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>추출된 종목 ({pending0397.length}개 · 저장 시 {pending0397.reduce((s, g) => s + groupRecords(g).length, 0)}건)</div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                  <span style={{ fontSize: 12, color: "#888" }}>날짜</span>
                  <input type="date" value={bulk0397Date} onChange={e => {
                      const prev = bulk0397Date, v = e.target.value;
                      setBulk0397Date(v);
                      setPending0397(gs => gs.map(g => (!g.date || g.date === prev) ? { ...g, date: v } : g));
                    }}
                    style={{ background: "#13151f", border: `1px solid ${bulk0397Date ? "#2a2d3a" : "#f39c12"}`, borderRadius: 6, color: "#e0e0e0", padding: "6px 10px", fontSize: 13, colorScheme: "dark" }} />
                  {!bulk0397Date && pending0397.some(g => !g.date) && <span style={{ fontSize: 12, color: "#f39c12" }}>0328에서 날짜를 읽지 못했습니다 — 직접 선택하세요</span>}
                </div>
                <div style={{ display: "grid", gap: 6, marginBottom: 12 }}>
                  {pending0397.map((g, i) => {
                    const isOpen = expanded0397 === i;
                    const recs = groupRecords(g);
                    const n = v => parseFloat(String(v ?? "").replace(/,/g, "")) || 0;
                    const won = v => `${n(v) > 0 ? "+" : ""}${Math.round(n(v)).toLocaleString()}`;
                    const totPnl = g.rows.reduce((s, r) => s + n(r.pnl), 0), totAmt = g.rows.reduce((s, r) => s + n(r.buyAmount), 0);
                    const updG = (fn) => setPending0397(p => p.map((x, j) => j === i ? fn(x) : x));
                    const setRow = (k, patch) => updG(x => ({ ...x, rows: x.rows.map((r, kk) => kk === k ? { ...r, ...patch } : r) }));
                    const setMeta = (tech, patch) => updG(x => ({ ...x, meta: { ...(x.meta || {}), [tech]: { ...(x.meta?.[tech] || {}), ...patch } } }));
                    const selStyle = { width: "100%", background: "#0f1117", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "5px 6px", fontSize: 12, boxSizing: "border-box" };
                    // 저장된 사용자 기법 + 이 그룹에서 방금 직접 입력한 기법(일괄 지정·다른 행에서 바로 재사용)
                    const groupCustom = customTechsOf([...customTechs, ...g.rows.map(r => r.tech)]);
                    return (
                      <div key={i} style={{ background: "#13151f", borderRadius: 6, overflow: "hidden", border: `1px solid ${isOpen ? "#4f8ef7" : "transparent"}` }}>
                        <div onClick={() => setExpanded0397(p => p === i ? null : i)}
                          style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", fontSize: 12, cursor: "pointer", flexWrap: "wrap" }}>
                          {g.chartImg && <span style={{ fontSize: 10, color: "#4f8ef7" }}>🖼️</span>}
                          <span style={{ fontWeight: 600, minWidth: 80, color: "#ddd" }}>{g.stock}</span>
                          {g.date && <span style={{ fontSize: 11, color: "#555" }}>{g.date}</span>}
                          <span style={{ color: "#777" }}>{g.rows.length}행</span>
                          {recs.filter(r => r.tech).map(r => (
                            <span key={r.tech} style={{ background: categoryColor(r.tech), fontSize: 10, padding: "1px 6px", borderRadius: 3, color: "#fff" }}>{r.tech}</span>
                          ))}
                          {g.rows.some(r => !r.tech) && <span style={{ fontSize: 11, color: "#f39c12" }}>기법 미지정 {g.rows.filter(r => !r.tech).length}행</span>}
                          {recs.some(r => g.meta?.[r.tech]?.reason) && <span style={{ fontSize: 10, color: "#4f8ef7" }}>📝</span>}
                          <span style={{ marginLeft: "auto", fontWeight: 700, color: pnlColor(totPnl) }}>
                            {won(totPnl)}원{totAmt ? ` (${totPnl > 0 ? "+" : ""}${(totPnl / totAmt * 100).toFixed(2)}%)` : ""}
                          </span>
                          <button onClick={e => { e.stopPropagation(); setPending0397(p => p.filter((_, j) => j !== i)); if (expanded0397 === i) setExpanded0397(null); }}
                            style={{ background: "none", border: "none", color: "#e74c3c", cursor: "pointer", fontSize: 14, lineHeight: 1, padding: "0 2px" }}>✕</button>
                        </div>
                        {isOpen && (
                          <div style={{ borderTop: "1px solid #2a2d3a", padding: "10px 10px 10px" }}>
                            {g.chartImg && <img src={`data:image/jpeg;base64,${g.chartImg}`} alt="chart" style={{ width: "100%", maxHeight: 160, objectFit: "contain", borderRadius: 6, marginBottom: 8, background: "#0f1117" }} />}
                            <div
                              tabIndex={0}
                              onClick={e => e.currentTarget.focus()}
                              onPaste={async e => {
                                const files = [];
                                if (e.clipboardData?.items) for (const item of Array.from(e.clipboardData.items)) { if (item.type.startsWith("image/")) { const f = item.getAsFile(); if (f) files.push(f); } }
                                if (!files.length) return;
                                e.preventDefault();
                                await attach0606ToPending(files[0], i);
                              }}
                              style={{ padding: "6px 12px", background: "#2a2d3a", border: "1px dashed #4f8ef7", borderRadius: 6, cursor: "text", fontSize: 12, color: "#aaa", outline: "none", display: "flex", alignItems: "center", gap: 8 }}
                            >
                              🖼️ 0606 차트 Ctrl+V {recs.length > 1 && <span style={{ color: "#666", fontSize: 11 }}>(기법별 기록 {recs.length}건이 함께 사용)</span>}
                              <label style={{ marginLeft: 4, color: "#4f8ef7", cursor: "pointer", fontSize: 11 }} onClick={e => e.stopPropagation()}>
                                파일선택
                                <input type="file" accept="image/*" style={{ display: "none" }} onChange={async e => { const f = e.target.files[0]; if (f) { await attach0606ToPending(f, i); e.target.value = ""; } }} />
                              </label>
                            </div>

                            {/* 0328 행별 기법 지정 — 같은 기법 행끼리만 합쳐 1건으로 저장 */}
                            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, marginBottom: 4, flexWrap: "wrap" }}>
                              <span style={{ ...label11, marginBottom: 0 }}>0328 행별 기법 — 같은 기법 행끼리만 합쳐 저장 (롤링·재매수는 행마다 지정)</span>
                              {g.rows.length > 1 && (
                                <select value="" onChange={e => { const v = e.target.value; if (v) updG(x => ({ ...x, rows: x.rows.map(r => ({ ...r, tech: v })) })); }}
                                  style={{ ...selStyle, width: "auto", marginLeft: "auto" }}>
                                  <option value="">전체 행 일괄 지정…</option>
                                  {BASE_TECHS.map(c => <option key={c} value={c}>{c}</option>)}
                                  {groupCustom.length > 0 && (
                                    <optgroup label="기타에서 추가한 기법">{groupCustom.map(c => <option key={c} value={c}>{c}</option>)}</optgroup>
                                  )}
                                </select>
                              )}
                            </div>
                            {g.rows.map((r, k) => (
                              <div key={k} style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr 1fr" : "minmax(0,1.7fr) minmax(0,1fr) minmax(0,1fr)", gap: 6, alignItems: "center", padding: "5px 0", borderBottom: "1px solid #1f2230" }}>
                                <div style={{ fontSize: 12, color: "#bbb", gridColumn: isMobile ? "1 / -1" : "auto" }}>
                                  <span style={{ color: "#666", marginRight: 6 }}>{k + 1}</span>
                                  {fmtNum(r.buyPrice) || "-"} → {fmtNum(r.sellPrice) || "-"}
                                  {n(r.buyAmount) > 0 && <span style={{ color: "#666", marginLeft: 6 }}>{Math.round(n(r.buyAmount) / 10000).toLocaleString()}만</span>}
                                  <span style={{ marginLeft: 6, fontWeight: 600, color: pnlColor(n(r.pnl)) }}>{won(r.pnl)} ({r.pnlRate}%)</span>
                                </div>
                                <div>
                                  <TechPicker value={r.tech || ""} onChange={v => setRow(k, { tech: v })} custom={groupCustom} emptyLabel="기법 선택"
                                    style={{ ...selStyle, borderColor: r.tech ? "#2a2d3a" : "#f39c1288" }} />
                                </div>
                                <input value={r.note || ""} onChange={e => setRow(k, { note: e.target.value })} placeholder="메모(섞임·롤링 등)" style={selStyle} />
                              </div>
                            ))}

                            {/* 기법별 기록(저장 단위) + 매매 이유 */}
                            {recs.map(rec => (
                              <div key={rec.tech || "_"} style={{ marginTop: 10, padding: "8px 10px", background: "#0f1117", border: "1px solid #2a2d3a", borderRadius: 6 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12, marginBottom: 6 }}>
                                  {rec.tech
                                    ? <span style={{ background: categoryColor(rec.tech), fontSize: 11, padding: "1px 7px", borderRadius: 4, color: "#fff" }}>{rec.tech}</span>
                                    : <span style={{ color: "#f39c12" }}>기법 미지정</span>}
                                  <span style={{ color: "#888" }}>
                                    {rec.rows.length > 1 ? `${rec.rows.length}행 합산 · ` : ""}{fmtNum(rec.merged.buyPrice) || "-"} → {fmtNum(rec.merged.sellPrice) || "-"}
                                    {n(rec.merged.buyAmount) > 0 ? ` · ${Math.round(n(rec.merged.buyAmount) / 10000).toLocaleString()}만` : ""}
                                  </span>
                                  <span style={{ marginLeft: "auto", fontWeight: 700, color: pnlColor(n(rec.merged.pnl)) }}>{won(rec.merged.pnl)}원 ({rec.merged.pnlRate}%)</span>
                                </div>
                                <textarea value={g.meta?.[rec.tech]?.reason || ""} onChange={e => setMeta(rec.tech, { reason: e.target.value })}
                                  placeholder={`${rec.tech || "이 구간"} — 왜 이 자리에서 매수/매도했는지...`}
                                  style={{ width: "100%", minHeight: 56, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: 8, fontSize: 12, resize: "vertical", boxSizing: "border-box" }} />
                              </div>
                            ))}
                            {fill0397Loading && <span style={{ fontSize: 11, color: "#aaa", marginTop: 4, display: "block" }}>⏳ 추출 중...</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <button onClick={handleBulkSave0397} style={{ padding: "8px 20px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>전체 저장</button>
                  <button onClick={() => setPending0397([])} style={{ padding: "8px 14px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 6, cursor: "pointer" }}>취소</button>
                  {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
                </div>
              </div>
            ) : (
              feedback && <div style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c", marginBottom: 10 }}>{feedback}</div>
            )
          ) : (
            <div>
              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10, marginBottom: 12 }}>
                <div style={{ position: "relative" }}>
                  <div style={label11}>종목명 *</div>
                  <input
                    type="text"
                    value={form.stock || ""}
                    onChange={e => setForm(p => ({ ...p, stock: e.target.value }))}
                    onFocus={() => setShowStockDrop(true)}
                    onBlur={() => setTimeout(() => setShowStockDrop(false), 150)}
                    placeholder="종목명 *"
                    style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box" }}
                  />
                  {showStockDrop && recentStocks.length > 0 && (
                    <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#1a1d27", border: "1px solid #2a2d3a", borderRadius: "0 0 6px 6px", zIndex: 100, overflow: "hidden" }}>
                      {recentStocks.map(s => (
                        <div key={s}
                          onMouseDown={() => { setForm(p => ({ ...p, stock: s })); setShowStockDrop(false); }}
                          style={{ padding: "8px 10px", cursor: "pointer", fontSize: 13, color: "#ddd" }}
                          onMouseEnter={e => e.currentTarget.style.background = "#2a2d3a"}
                          onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                        >{s}</div>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <div style={label11}>날짜 *</div>
                  <input type="date" value={form.date || ""} onChange={e => setForm(p => ({ ...p, date: e.target.value }))}
                    style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box", colorScheme: "dark" }} />
                </div>
                <div style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 8, padding: "6px 0 2px" }}>
                  <span style={{ fontSize: 11, color: "#555" }}>재무 데이터 (직접 입력 또는 0328로 채우기)</span>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 10px", background: "#2a2d3a", border: "1px solid #3a3d4a", borderRadius: 5, cursor: "pointer", fontSize: 11, color: "#aaa" }}>
                    📋 0328 이미지
                    <input type="file" accept="image/*" style={{ display: "none" }}
                      onChange={async e => { const f = e.target.files[0]; if (f) { await fillFormFrom0397(f); e.target.value = ""; } }} />
                  </label>
                  {fill0397Loading && <span style={{ fontSize: 11, color: "#aaa" }}>⏳</span>}
                </div>
                {[["buyPrice","매수가","numcomma"],["sellPrice","매도가","numcomma"],["amount","매입금액","numcomma"],["pnl","실현손익","numcomma"],["pnlRate","수익률 (%)","number"]].map(([f,p,t]) => (
                  <div key={f}><div style={label11}>{p}</div>{inp(f, p, t)}</div>
                ))}
                <div>
                  <div style={label11}>매매 카테고리 *</div>
                  <TechPicker value={form.technique} onChange={v => setForm(p => ({ ...p, technique: v }))} custom={customTechs} autoFocus
                    style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, textAlign: "left", boxSizing: "border-box" }} />
                </div>
              </div>
              {[["reason","매매 이유","왜 이 자리에서 매수/매도했는지..."],["memo","메모","추가 메모..."]].map(([f,lbl,ph]) => (
                <div key={f} style={{ marginBottom: 10 }}>
                  <div style={label11}>{lbl}</div>
                  <textarea value={form[f]} onChange={e => setForm(p => ({ ...p, [f]: e.target.value }))} onPaste={e => e.stopPropagation()} placeholder={ph}
                    style={{ width: "100%", minHeight: f === "reason" ? 80 : 60, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: 10, fontSize: 13, resize: "vertical", boxSizing: "border-box", textAlign: "left" }} />
                </div>
              ))}
              {chartImg && (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                    <div style={label11}>첨부 차트</div>
                    <button onClick={() => setChartImg(null)}
                      style={{ background: "none", border: "none", color: "#e74c3c", cursor: "pointer", fontSize: 12 }}>제거</button>
                  </div>
                  <img src={`data:image/png;base64,${chartImg}`} alt="chart" style={{ maxWidth: "100%", borderRadius: 6, border: "1px solid #2a2d3a" }} />
                </div>
              )}
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <button onClick={handleSave} style={{ padding: "8px 20px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>저장</button>
                {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
              </div>
            </div>
          )}
        </div>
      )}

      {!loading && view === "list" && !selected && listTab === "trash" && (
        trashLoading
          ? <div style={{ color: "#555", padding: 40, textAlign: "center" }}>로딩 중...</div>
          : trashTrades.length === 0 && trashFlows.length === 0
            ? <div style={{ color: "#555", marginTop: 40, textAlign: "center" }}>휴지통이 비어 있습니다</div>
            : <div style={{ display: "grid", gap: 8 }}>
                <div style={{ fontSize: 12, color: "#555", padding: "4px 2px" }}>10일 후 자동 영구삭제됩니다</div>
                {trashFlows.length > 0 && <>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#8ee0a0", padding: "4px 2px 0" }}>🔗 흐름분석 ({trashFlows.length})</div>
                  {trashFlows.map(r => {
                    const days = Math.max(0, 10 - Math.floor((trashNow - new Date(r.deleted_at)) / 86400000));
                    return (
                      <div key={`flow-${r.id}`} style={{ ...box, borderColor: "#2a3a2a" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 700, color: "#aaa", flex: 1, minWidth: 0 }}>{r.title || "흐름분석"}</span>
                          <span style={{ fontSize: 11, color: days <= 2 ? "#e74c3c" : "#555" }}>{days === 0 ? "오늘 삭제됨" : `${days}일 후 영구삭제`}</span>
                          <button onClick={() => restoreFlowReview(r.id)}
                            style={{ padding: "3px 10px", background: "#27ae60", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>복원</button>
                          <button onClick={() => permDeleteFlowReview(r.id)}
                            style={{ padding: "3px 10px", background: "#3a1a1a", color: "#e74c3c", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>영구삭제</button>
                        </div>
                      </div>
                    );
                  })}
                  {trashTrades.length > 0 && <div style={{ fontSize: 12, fontWeight: 600, color: "#4f8ef7", padding: "8px 2px 0" }}>📋 매매 ({trashTrades.length})</div>}
                </>}
                {trashSelectMode && trashTrades.length > 0 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", background: "#2a1a1a", borderRadius: 8, border: "1px solid #e74c3c" }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 13, color: "#aaa" }}>
                      <input type="checkbox"
                        checked={trashTrades.length > 0 && trashTrades.every(t => trashSelectedIds.has(t.id))}
                        onChange={e => setTrashSelectedIds(e.target.checked ? new Set(trashTrades.map(t => t.id)) : new Set())}
                        style={{ accentColor: "#e74c3c", width: 15, height: 15 }} />
                      전체선택
                    </label>
                    <span style={{ fontSize: 13, color: "#e74c3c", fontWeight: 600 }}>{trashSelectedIds.size}개 선택됨</span>
                    <button onClick={handleBulkTrashRestore} disabled={trashSelectedIds.size === 0}
                      style={{ padding: "5px 14px", background: trashSelectedIds.size > 0 ? "#27ae60" : "#1a2a1a", color: "#fff", border: "none", borderRadius: 6, cursor: trashSelectedIds.size > 0 ? "pointer" : "default", fontSize: 13 }}>복원</button>
                    <button onClick={handleBulkPermDelete} disabled={trashSelectedIds.size === 0}
                      style={{ padding: "5px 14px", background: trashSelectedIds.size > 0 ? "#e74c3c" : "#3a1a1a", color: "#fff", border: "none", borderRadius: 6, cursor: trashSelectedIds.size > 0 ? "pointer" : "default", fontSize: 13 }}>영구삭제</button>
                  </div>
                )}
                {trashTrades.map(t => {
                  const days = Math.max(0, 10 - Math.floor((trashNow - new Date(t.deletedAt)) / 86400000));
                  const checked = trashSelectedIds.has(t.id);
                  return (
                    <div key={t.id}
                      onClick={() => trashSelectMode && setTrashSelectedIds(p => { const n = new Set(p); n.has(t.id) ? n.delete(t.id) : n.add(t.id); return n; })}
                      style={{ ...box, borderColor: checked ? "#e74c3c" : "#3a2a2a", background: checked ? "#2a1a1a" : "#1a1d27", cursor: trashSelectMode ? "pointer" : "default" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        {trashSelectMode && (
                          <input type="checkbox" checked={checked} readOnly
                            style={{ accentColor: "#e74c3c", width: 15, height: 15, cursor: "pointer", flexShrink: 0 }} />
                        )}
                        <span style={{ fontWeight: 700, color: "#aaa" }}>{t.stock}</span>
                        <span style={{ fontSize: 12, color: "#555" }}>{t.date}</span>
                        <span style={{ fontSize: 11, color: days <= 2 ? "#e74c3c" : "#555", marginLeft: "auto" }}>
                          {days === 0 ? "오늘 삭제됨" : `${days}일 후 영구삭제`}
                        </span>
                        {!trashSelectMode && <>
                          <button onClick={() => handleRestore(t.id)}
                            style={{ padding: "3px 10px", background: "#27ae60", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>복원</button>
                          <button onClick={() => handlePermDelete(t.id)}
                            style={{ padding: "3px 10px", background: "#3a1a1a", color: "#e74c3c", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>영구삭제</button>
                        </>}
                      </div>
                      {t.reason && <div style={{ marginTop: 5, fontSize: 12, color: "#555" }}>{t.reason.slice(0, 60)}...</div>}
                    </div>
                  );
                })}
              </div>
      )}

      {/* 흐름분석 목록: 검색(제목·종목·본문) + 휴지통 이동 */}
      {view === "list" && !selected && listTab === "flow" && (() => {
        const matcher = makeMatcher(flowSearch);
        const list = matcher ? activeFlows.filter(r => matcher(`${r.title || ""} ${stripLec(r.content || "")}`)) : activeFlows;
        const preview = (c) => stripLec(c || "").replace(/[#*|>`-]+/g, " ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
        return (
          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input value={flowSearch} onChange={e => setFlowSearch(e.target.value)} placeholder="🔍 종목·본문 검색 (띄어쓰기 그대로, and/or 연산)"
                style={{ flex: 1, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "7px 10px", fontSize: 13, boxSizing: "border-box" }} />
              {flowSearch && <button onClick={() => setFlowSearch("")} style={{ padding: "6px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 6, cursor: "pointer", fontSize: 12 }}>✕</button>}
              {matcher && <span style={{ fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>{list.length}건</span>}
            </div>
            {list.length === 0
              ? <div style={{ color: "#555", marginTop: 30, textAlign: "center", fontSize: 13, lineHeight: 1.8 }}>
                  {matcher ? "검색 결과 없음" : <>저장된 흐름분석이 없습니다<br />📋 매매 탭 → ☑️ 선택 → 2건 이상 고른 뒤 🔗 흐름분석</>}
                </div>
              : list.map(r => {
                  const n = (r.trade_ids || "").split(",").filter(Boolean).length;
                  const pv = preview(r.content);
                  return (
                    <div key={r.id} onClick={() => openFlowReview(r)}
                      style={{ ...box, cursor: "pointer", borderColor: "#2a2d3a" }}
                      onMouseEnter={e => { e.currentTarget.style.borderColor = "#2e7d32"; }}
                      onMouseLeave={e => { e.currentTarget.style.borderColor = "#2a2d3a"; }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ fontWeight: 700, color: "#8ee0a0", flex: 1, minWidth: 0 }}>{r.title || "흐름분석"}</span>
                        <span style={{ fontSize: 11, color: "#666", whiteSpace: "nowrap" }}>{(r.created_at || "").slice(0, 10)}{n ? ` · ${n}건` : ""}</span>
                        <button onClick={e => { e.stopPropagation(); trashFlowReview(r.id); }} title="휴지통으로"
                          style={{ padding: "2px 8px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>🗑️</button>
                      </div>
                      {pv && <div style={{ marginTop: 5, fontSize: 12, color: "#666", textAlign: "left" }}>{pv.slice(0, 120)}{pv.length > 120 ? "..." : ""}</div>}
                    </div>
                  );
                })}
          </div>
        );
      })()}

      {!loading && view === "list" && !selected && listTab === "trades" && (() => {
        const matcher = makeMatcher(search);
        const searched = matcher ? trades.filter(t => matcher(`${t.stock || ""} ${t.reason || ""} ${t.memo || ""}`)) : trades;
        const filtered = applyTechFilter(searched);
        const sorted = sortTrades(filtered);

        const toggleSelect = (id) => setSelectedIds(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
        const allFiltered = sorted;
        const allSelected = allFiltered.length > 0 && allFiltered.every(t => selectedIds.has(t.id));

        const TradeRow = (t) => {
          const checked = selectedIds.has(t.id);
          return (
            <div key={t.id} id={`trade-row-${t.id}`}
              // eslint-disable-next-line react-hooks/refs -- onClick 핸들러 — 렌더 중 실행되지 않음(React Compiler 오탐: 렌더 중 IIFE 안 .map 행)
              onClick={() => selectMode ? toggleSelect(t.id) : openDetail(t)}
              style={{ ...box, cursor: "pointer", borderColor: checked ? "#e74c3c" : "#2a2d3a", background: checked ? "#2a1a1a" : "#1a1d27", scrollMarginTop: isMobile ? 90 : 50 }}
              onMouseEnter={e => { if (!checked) e.currentTarget.style.borderColor = "#4f8ef7"; }}
              onMouseLeave={e => { if (!checked) e.currentTarget.style.borderColor = "#2a2d3a"; }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {selectMode && (
                  <input type="checkbox" checked={checked} readOnly
                    style={{ accentColor: "#e74c3c", width: 15, height: 15, cursor: "pointer", flexShrink: 0 }} />
                )}
                <span style={{ fontWeight: 700 }}>{t.stock}</span>
                {!groupByDate && <span style={{ fontSize: 12, color: "#666" }}>{t.date}</span>}
                {t.technique && <span style={{ background: categoryColor(t.technique), fontSize: 11, padding: "2px 7px", borderRadius: 4, color: "#fff" }}>{t.technique}</span>}
                <span style={{ marginLeft: "auto", display: "flex", alignItems: "baseline", gap: 6 }}>
                  {t.pnl !== "" && t.pnl != null && (
                    <span style={{ fontSize: 13, fontWeight: 700, color: pnlColor(parseFloat(String(t.pnl).replace(/,/g, ""))) }}>
                      {parseFloat(String(t.pnl).replace(/,/g, "")) > 0 ? "+" : ""}{Math.round(parseFloat(String(t.pnl).replace(/,/g, ""))).toLocaleString()}원
                    </span>
                  )}
                  {t.pnlRate !== "" && t.pnlRate != null && (
                    <span style={{ fontWeight: 700, color: pnlColor(parseFloat(t.pnlRate)) }}>{parseFloat(t.pnlRate) > 0 ? "+" : ""}{t.pnlRate}%</span>
                  )}
                </span>
              </div>
              {t.reason && <div style={{ marginTop: 5, fontSize: 12, color: "#666", textAlign: "left" }}>{t.reason.slice(0, 80)}{t.reason.length > 80 ? "..." : ""}</div>}
            </div>
          );
        };

        const queued = !!(jobs.running || jobs.waiting.length);   // 진행 중이면 새 작업은 대기열로
        const sbtn = (on, bg) => ({ padding: "5px 12px", background: on ? bg : "#2a2d3a", color: on ? "#fff" : "#555", border: "none", borderRadius: 6, cursor: on ? "pointer" : "default", fontSize: 13, whiteSpace: "nowrap" });
        const SelectBar = selectMode ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", background: "#161a24", borderRadius: 8, marginBottom: 10, border: "1px solid #4f8ef7", flexWrap: "wrap" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 13, color: "#aaa" }}>
              <input type="checkbox" checked={allSelected} onChange={e => setSelectedIds(e.target.checked ? new Set(allFiltered.map(t => t.id)) : new Set())}
                style={{ accentColor: "#4f8ef7", width: 15, height: 15 }} />
              전체선택
            </label>
            <span style={{ fontSize: 13, color: "#4f8ef7", fontWeight: 600 }}>{selectedIds.size}개 선택</span>
            <button onClick={analyzeSelectedBatch} disabled={selectedIds.size === 0} style={sbtn(selectedIds.size > 0, "#8e44ad")}>🧠 선택 각각 분석{queued ? " (대기열)" : ""}</button>
            <button onClick={analyzeFlowSelected} disabled={selectedIds.size < 2} style={sbtn(selectedIds.size >= 2, "#2e7d32")}>🔗 흐름분석{queued ? " (대기열)" : ""}</button>
            <span style={{ flex: 1 }} />
            <button onClick={handleBulkSoftDelete} disabled={selectedIds.size === 0} style={sbtn(selectedIds.size > 0, "#e74c3c")}>🗑️ 삭제</button>
          </div>
        ) : null;

        const searchBox = (
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 종목·매매이유 검색 (띄어쓰기 그대로, and/or 연산)"
              style={{ flex: 1, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "7px 10px", fontSize: 13, boxSizing: "border-box" }} />
            {search && <button onClick={() => setSearch("")} style={{ padding: "6px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 6, cursor: "pointer", fontSize: 12 }}>✕</button>}
            {matcher && <span style={{ fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>{sorted.length}건</span>}
          </div>
        );
        if (sorted.length === 0) return <div>{searchBox}<div style={{ color: "#555", marginTop: 40, textAlign: "center" }}>{matcher ? "검색 결과 없음" : "매매 기록 없음"}</div></div>;

        if (!groupByDate) return <div>{searchBox}<div style={{ display: "grid", gap: 8 }}>{SelectBar}{sorted.map(TradeRow)}</div></div>;
        const grouped = sorted.reduce((acc, t) => { const d = t.date || "날짜없음"; (acc[d] = acc[d] || []).push(t); return acc; }, {});
        const sortedDates = [...new Set(sorted.map(t => t.date || "날짜없음"))];
        const dayPnl = (ts) => ts.reduce((s, t) => s + (parseFloat(t.pnl) || 0), 0);
        return (
          <div style={{ display: "grid", gap: 4 }}>
            {searchBox}
            {SelectBar}
            {sortedDates.map(date => (
              <div key={date} id={`date-sec-${date}`} style={{ scrollMarginTop: isMobile ? 90 : 50 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 2px", borderBottom: "1px solid #2a2d3a", marginBottom: 6 }}>
                  {selectMode && (() => {
                    const ids = grouped[date].map(t => t.id);
                    const allSel = ids.length > 0 && ids.every(id => selectedIds.has(id));
                    return <input type="checkbox" checked={allSel} title="이 날짜 전체 선택"
                      onChange={e => setSelectedIds(prev => { const n = new Set(prev); ids.forEach(id => e.target.checked ? n.add(id) : n.delete(id)); return n; })}
                      style={{ accentColor: "#4f8ef7", width: 14, height: 14, cursor: "pointer" }} />;
                  })()}
                  <span style={{ fontSize: 12, fontWeight: 600, color: "#4f8ef7" }}>📅 {date}</span>
                  <span style={{ fontSize: 11, color: "#555" }}>{grouped[date].length}건</span>
                  <span style={{ marginLeft: "auto", fontSize: 12, fontWeight: 600, color: pnlColor(dayPnl(grouped[date])) }}>
                    {dayPnl(grouped[date]) >= 0 ? "+" : ""}{dayPnl(grouped[date]).toLocaleString()}원
                  </span>
                </div>
                <div style={{ display: "grid", gap: 6, marginBottom: 10 }}>{grouped[date].map(TradeRow)}</div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* eslint-disable-next-line react-hooks/refs -- 상세 화면 IIFE 안 onClick 핸들러들이 ref를 쓰지만 렌더 중 실행되지 않음(React Compiler 오탐: 렌더 중 IIFE 안 .map) */}
      {!loading && view === "detail" && selected && (() => {
        const detailFiltered = sortTrades(applyTechFilter(trades));
        const detailIdx = detailFiltered.findIndex(t => t.id === selected.id);
        const setMs = setMembersOf(selected);
        const setRow = setMs.length ? tradeSets?.[setKeyOf(setMs)] : null;
        return (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
            <button onClick={() => {
              window.history.replaceState({ ...(window.history.state || {}), journalView: "list" }, "");
              if (selected) scrollTargetRef.current = `trade-row-${selected.id}`;
              setView("list"); setSelected(null); setEditTrade(false); setFeedback(""); setDetailAiAnalysis(""); setSimilarTrades([]);
            }} style={{ background: "none", border: "none", color: "#4f8ef7", cursor: "pointer", fontSize: 13 }}>← 목록</button>
            <span style={{ flex: 1 }} />
            <button onClick={() => openDetail(detailFiltered[detailIdx - 1])} disabled={detailIdx <= 0}
              style={{ padding: "3px 10px", background: detailIdx > 0 ? "#2a2d3a" : "#1a1d27", border: "none", color: detailIdx > 0 ? "#aaa" : "#444", borderRadius: 5, cursor: detailIdx > 0 ? "pointer" : "default", fontSize: 12 }}>◀ 이전</button>
            <span style={{ fontSize: 12, color: "#555" }}>{detailIdx + 1} / {detailFiltered.length}</span>
            <button onClick={() => openDetail(detailFiltered[detailIdx + 1])} disabled={detailIdx >= detailFiltered.length - 1}
              style={{ padding: "3px 10px", background: detailIdx < detailFiltered.length - 1 ? "#2a2d3a" : "#1a1d27", border: "none", color: detailIdx < detailFiltered.length - 1 ? "#aaa" : "#444", borderRadius: 5, cursor: detailIdx < detailFiltered.length - 1 ? "pointer" : "default", fontSize: 12 }}>다음 ▶</button>
          </div>

          {!editTrade ? (
            <div style={box}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
                <span style={{ fontSize: 18, fontWeight: 700 }}>{selected.stock}</span>
                <span style={{ fontSize: 13, color: "#666" }}>{selected.date}</span>
                {selected.technique && <span style={{ background: categoryColor(selected.technique), fontSize: 12, padding: "2px 8px", borderRadius: 4, color: "#fff" }}>{selected.technique}</span>}
                <span style={{ marginLeft: "auto", fontSize: 18, fontWeight: 700, color: pnlColor(parseFloat(selected.pnlRate)) }}>{parseFloat(selected.pnlRate) > 0 ? "+" : ""}{selected.pnlRate}%</span>
                <button onClick={() => { window.history.pushState({ ...(window.history.state || {}), journalView: "edit", journalId: selected.id }, ""); setEditForm({ ...selected }); setEditTrade(true); setFeedback(""); setDeleteConfirmId(null); }}
                  style={{ padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>수정</button>
                <button onClick={handleDuplicate}
                  style={{ padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>📋 복제</button>
                {deleteConfirmId === selected.id ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 12, color: "#e74c3c" }}>삭제하시겠습니까?</span>
                    <button onClick={() => handleSoftDelete(selected.id)}
                      style={{ padding: "4px 10px", background: "#e74c3c", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>확인</button>
                    <button onClick={() => setDeleteConfirmId(null)}
                      style={{ padding: "4px 10px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>취소</button>
                  </div>
                ) : (
                  <button onClick={() => setDeleteConfirmId(selected.id)}
                    style={{ padding: "4px 10px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>🗑️ 삭제</button>
                )}
              </div>
              <PatternBadges key={`${selected.stock}|${selected.date}`} stock={selected.stock} date={selected.date} />
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 8, marginBottom: 14 }}>
                {[["매수가", selected.buyPrice], ["매도가", selected.sellPrice], ["수익률", `${selected.pnlRate}%`], ["실현손익", selected.pnl], ["매입금액", selected.amount]].map(([l, v]) => {
                  const needsComma = ["매수가","매도가","실현손익","매입금액"].includes(l);
                  const display = needsComma ? (fmtNum(v) || "-") : (v || "-");
                  return (
                  <div key={l} style={{ background: "#13151f", borderRadius: 6, padding: "8px 10px" }}>
                    <div style={label11}>{l}</div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: ["수익률","실현손익"].includes(l) ? pnlColor(parseFloat(v)) : "#ddd" }}>{display}</div>
                  </div>
                  );
                })}
              </div>
              {/* 📦 세트: 같은 날·같은 종목 기법별 기록을 체결 순서대로 이어서 표시 */}
              {(setMs.length > 1 || setRow) && (() => {
                const num = v => parseFloat(String(v ?? "").replace(/,/g, "")) || 0;
                const totAmt = setMs.reduce((s, t) => s + num(t.amount), 0), totPnl = setMs.reduce((s, t) => s + num(t.pnl), 0);
                const setLec = parseLec(setRow?.analysis);
                const setLecRec = setLec && techniques.find(t => t.id === setLec);
                return (
                  <div style={{ marginBottom: 14, border: "1px solid #2a3a5a", borderRadius: 8, background: "#141a24", padding: "10px 12px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, fontSize: 12.5, flexWrap: "wrap" }}>
                      {setMs.length > 1 ? (
                        <>
                          <span style={{ fontWeight: 700, color: "#8ab4f8" }}>📦 같은 날 세트 {setMs.length}건</span>
                          <span style={{ color: "#666", fontSize: 11 }}>{setRow?.trade_ids ? "체결 순서(차트 B/S 기준)" : "기록 순서 · 세트 분석 후 체결 순서로 정렬"}</span>
                          <span style={{ marginLeft: "auto", fontWeight: 700, color: pnlColor(totPnl) }}>
                            합계 {totPnl > 0 ? "+" : ""}{Math.round(totPnl).toLocaleString()}원{totAmt ? ` (${totPnl > 0 ? "+" : ""}${(totPnl / totAmt * 100).toFixed(2)}%)` : ""}
                          </span>
                        </>
                      ) : (
                        <span style={{ fontWeight: 700, color: "#8ab4f8" }}>📌 이 날 {selected.stock} 매매 1건 — 차트 B/S·놓친 기법 자리</span>
                      )}
                    </div>
                    {setMs.map((t, i) => {
                      const cur = t.id === selected.id;
                      const miss = !isObserveTrade(t) && (!t.buyPrice || !t.sellPrice || !t.amount);
                      const mk = (setRow?.markers || []).filter(m => m.trade_id === t.id);
                      return (
                        <div key={t.id} onClick={() => { if (!cur) openDetail(t, { replace: true }); }}
                          style={{ padding: "6px 8px", borderRadius: 6, marginBottom: 4, cursor: cur ? "default" : "pointer", background: cur ? "#1f2a3d" : "transparent", border: `1px solid ${cur ? "#4f8ef7" : "#2a2d3a"}` }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12.5 }}>
                            <span style={{ color: "#888", fontWeight: 700 }}>{i + 1}</span>
                            {t.technique && <span style={{ background: categoryColor(t.technique), fontSize: 11, padding: "1px 6px", borderRadius: 4, color: "#fff" }}>{t.technique}</span>}
                            {isObserveTrade(t)
                              ? <span style={{ color: "#888" }}>관망{(t.reason || "").trim().startsWith(AI_MISSED_PREFIX) && <span title="이유를 직접 고쳐 쓰면 일반 관망 기록으로 분석됩니다" style={{ color: "#f0b232", marginLeft: 4, fontSize: 11 }}>· AI 제안</span>}</span>
                              : <span style={{ color: "#bbb" }}>{fmtNum(t.buyPrice) || "-"} → {fmtNum(t.sellPrice) || "-"}</span>}
                            {num(t.amount) > 0 && <span style={{ color: "#666", fontSize: 11 }}>{Math.round(num(t.amount) / 10000).toLocaleString()}만</span>}
                            {miss && <span style={{ color: "#f39c12", fontSize: 11 }}>⚠️ 가격·금액 입력 필요</span>}
                            <span style={{ marginLeft: "auto", fontWeight: 700, color: pnlColor(parseFloat(t.pnlRate)) }}>
                              {num(t.pnl) ? `${num(t.pnl) > 0 ? "+" : ""}${Math.round(num(t.pnl)).toLocaleString()}원 ` : ""}{t.pnlRate !== "" && t.pnlRate != null ? `${parseFloat(t.pnlRate) > 0 ? "+" : ""}${t.pnlRate}%` : ""}
                            </span>
                          </div>
                          {showSetMarkers && mk.length > 0 && (
                            <div style={{ fontSize: 11, color: "#888", marginTop: 3 }}>
                              {mk.map(m => `${m.type === "B" ? "🔵B" : "🔴S"} ${m.time || ""} ${Number(m.price || 0).toLocaleString()}${m.conf === "low" ? "(?)" : ""}`).join("  ·  ")}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {setRow?.markers?.length > 0 && (
                      <button onClick={() => setShowSetMarkers(v => !v)}
                        style={{ marginTop: 2, background: "none", border: "none", color: "#8ab4f8", cursor: "pointer", fontSize: 11, padding: 0 }}>
                        {showSetMarkers ? "▲ B/S 배정 숨기기" : `▼ 차트 B/S 배정 보기 (${setRow.markers.length}개 · '(?)'는 확신 낮음)`}
                      </button>
                    )}
                    {stripMissed(stripLec(setRow?.analysis)) && (
                      <div style={{ ...val14, marginTop: 8, background: "#12182a", border: "1px solid #2a3a5a", whiteSpace: "normal", lineHeight: 1.7 }}>
                        <MD text={stripMissed(stripLec(setRow.analysis))} />
                      </div>
                    )}
                    {/* 🔍 놓친 기법 자리(AI 제안) — 버튼으로 관망 기록 추가 */}
                    {parseMissed(setRow?.analysis).length > 0 && (
                      <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 12, fontWeight: 600, color: "#f0b232" }}>🔍 놓친 기법 자리 (AI 제안)</span>
                          {(() => {
                            const left = parseMissed(setRow.analysis).filter(m => !(m.addedId && trades.some(t => t.id === m.addedId)));
                            return left.length > 1 && (
                              <button onClick={() => addMissedAsObserve(left, setMs, setRow)}
                                style={{ marginLeft: "auto", padding: "3px 10px", background: "#4a4020", border: "1px solid #f0b23288", color: "#f0d080", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>＋ 모두 관망 기록으로 추가 ({left.length})</button>
                            );
                          })()}
                        </div>
                        {parseMissed(setRow.analysis).map((m, k) => {
                          const lec = m.lecture && techniques.find(t => t.id === Number(m.lecture));
                          const added = m.addedId && trades.find(t => t.id === m.addedId);
                          return (
                            <div key={k} style={{ padding: "7px 10px", borderRadius: 6, background: "#1c1a12", border: "1px solid #4a4020", fontSize: 12.5 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                <span style={{ background: categoryColor(m.technique), fontSize: 11, padding: "1px 6px", borderRadius: 4, color: "#fff" }}>{m.technique}</span>
                                <span style={{ color: "#bbb" }}>{m.time || ""}{m.price ? ` · ${Number(m.price).toLocaleString()}원` : ""}</span>
                                {m.conf && <span style={{ color: "#777", fontSize: 11 }}>확신 {m.conf}</span>}
                                <span style={{ marginLeft: "auto" }}>
                                  {added
                                    ? <button onClick={() => openDetail(added, { replace: true })} style={{ background: "none", border: "none", color: "#4caf50", cursor: "pointer", fontSize: 12, padding: 0 }}>✓ 관망 기록 추가됨 →</button>
                                    : <button onClick={() => addMissedAsObserve([m], setMs, setRow)}
                                        style={{ padding: "3px 10px", background: "#4a4020", border: "1px solid #f0b23288", color: "#f0d080", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>＋ 관망 기록으로 추가</button>}
                                </span>
                              </div>
                              {m.reason && <div style={{ color: "#aaa", marginTop: 4, lineHeight: 1.6 }}>{m.reason}</div>}
                              {lec && <button onClick={() => onOpenLecture?.(lec.id)} style={{ marginTop: 3, background: "none", border: "none", color: "#8ee0a0", cursor: "pointer", fontSize: 11.5, padding: 0 }}>📚 근거 강의: {lec.name} →</button>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {(() => {
                      const deep = missedDeepTargets(setMs);
                      if (!deep.length) return null;
                      const busy = setMs.some(t => jobStore.isSingle(t.id));
                      return (
                        <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
                          <button onClick={() => deepAnalyzeMissed(setMs, setRow)} disabled={busy}
                            style={{ padding: "4px 12px", background: busy ? "#333" : "#3a2f10", border: "1px solid #f0b23288", color: "#f0d080", borderRadius: 5, cursor: busy ? "default" : "pointer", fontSize: 12 }}>
                            {busy ? "⏳ 분석 중…" : `🔍 심화 분석 — 추가한 관망 ${deep.length}건`}
                          </button>
                          <span style={{ color: "#777", fontSize: 11 }}>추가한 관망 기록만 한 번에 분석 · 기존 매매 분석은 그대로</span>
                        </div>
                      );
                    })()}
                    {setLecRec && (
                      <button onClick={() => onOpenLecture?.(setLec)}
                        style={{ marginTop: 6, background: "none", border: "none", color: "#8ee0a0", cursor: "pointer", fontSize: 12, padding: 0 }}>
                        📚 세트 추천 강의: {setLecRec.name} →
                      </button>
                    )}
                  </div>
                );
              })()}
              {selected.reason && <div style={{ marginBottom: 10 }}><div style={label11}>매매 이유</div><div style={val14}>{selected.reason}</div></div>}
              {selected.memo && <div style={{ marginBottom: 10 }}><div style={label11}>메모</div><div style={val14}>{selected.memo}</div></div>}
              <div style={{ marginBottom: 10 }}>
                <div style={label11}>차트</div>
                {detailImgLoading
                  ? <div style={{ color: "#555", fontSize: 12, padding: "8px 0" }}>⏳ 이미지 로딩 중...</div>
                  : selected.chartImg
                    ? <img src={`data:image/jpeg;base64,${selected.chartImg}`} alt="chart" style={{ maxWidth: "100%", borderRadius: 6 }} />
                    : <div style={{ color: "#555", fontSize: 12, padding: "8px 0" }}>차트 없음</div>
                }
              </div>
              <div style={{ marginTop: 4 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12, color: "#8e44ad", fontWeight: 600 }}>🤖 AI 분석</span>
                  {aiEditMode ? (
                    <>
                      <button onClick={handleCorrection} disabled={detailAiLoading}
                        style={{ padding: "3px 12px", background: "#27ae60", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>
                        {detailAiLoading ? "분석 중..." : "✅ 수정 완료 (재분석)"}
                      </button>
                      <button onClick={() => setAiEditMode(false)}
                        style={{ padding: "3px 10px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 11 }}>취소</button>
                    </>
                  ) : (
                    <>
                      <button onClick={() => analyzeDetailTrade()} disabled={detailAiLoading}
                        style={{ padding: "3px 12px", background: detailAiLoading ? "#333" : "#8e44ad", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>
                        {detailAiLoading ? "분석 중..." : setMs.length > 1 ? `📦 세트 ${(detailAiAnalysis || selected.aiAnalysis) ? "재분석" : "분석"} (${setMs.length}건)` : (detailAiAnalysis || selected.aiAnalysis) ? "재분석" : "분석 시작"}
                      </button>
                      {(detailAiAnalysis || selected.aiAnalysis) && (
                        <button onClick={() => { setAiEditText(stripLec(detailAiAnalysis || selected.aiAnalysis) || ""); setAiEditMode(true); }}
                          style={{ padding: "3px 10px", background: "#2a3a2a", color: "#4caf50", border: "1px solid #4caf5055", borderRadius: 5, cursor: "pointer", fontSize: 11 }}>✏️ 수정</button>
                      )}
                      {detailAiAnalysis && (
                        <button onClick={() => {
                          delete analysisCacheRef.current[selected.id];
                          setDetailAiAnalysis("");
                          setSimilarTrades(selected.aiAnalysis ? calcSimilarTrades(selected, trades) : []);
                        }} style={{ padding: "3px 10px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 11 }}>초기화</button>
                      )}
                      {detailAiAnalysis && detailAiAnalysis !== stripLec(selected.aiAnalysis) && (
                        <button onClick={async () => {
                          try {
                            const toSave = withLec(detailAiAnalysis, recLectureId);
                            await sbPatch(selected.id, { ai_analysis: toSave });
                            setSelected(p => ({ ...p, aiAnalysis: toSave }));
                            setTrades(p => p.map(t => t.id === selected.id ? { ...t, aiAnalysis: toSave } : t));
                            setFeedback("✅ AI 분석 저장됨");
                          } catch (e) { setFeedback(`❌ ${e.message}`); }
                        }} style={{ padding: "3px 12px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 11 }}>💾 저장</button>
                      )}
                      {(detailAiAnalysis || selected.aiAnalysis) && (
                        <button onClick={async () => {
                          try {
                            if (selected.aiAnalysis) {
                              await sbPatch(selected.id, { ai_analysis: null });
                              setSelected(p => ({ ...p, aiAnalysis: null }));
                              setTrades(p => p.map(t => t.id === selected.id ? { ...t, aiAnalysis: null } : t));
                            }
                            delete analysisCacheRef.current[selected.id];
                            setDetailAiAnalysis(""); setSimilarTrades([]); setRecLectureId(null);
                            setFeedback("✅ AI 분석 삭제됨");
                          } catch (e) { setFeedback(`❌ ${e.message}`); }
                        }} style={{ padding: "2px 8px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 4, cursor: "pointer", fontSize: 11 }}>삭제</button>
                      )}
                    </>
                  )}
                </div>
                {aiEditMode ? (
                  <textarea
                    value={aiEditText}
                    onChange={e => setAiEditText(e.target.value)}
                    onPaste={e => e.stopPropagation()}
                    style={{ width: "100%", minHeight: 320, background: "#0f1a10", border: "1px solid #4caf50", borderRadius: 8, color: "#e0e0e0", padding: 12, fontSize: 13, resize: "vertical", boxSizing: "border-box", lineHeight: 1.7, whiteSpace: "pre-wrap" }}
                  />
                ) : (
                  (detailAiAnalysis || selected.aiAnalysis) && <div style={{ ...val14, background: "#1a1330", border: "1px solid #8e44ad", whiteSpace: "normal", lineHeight: 1.7 }}><MD text={stripLec(detailAiAnalysis || selected.aiAnalysis)} /></div>
                )}
                {!aiEditMode && recLectureId && (() => {
                  const rec = techniques.find(t => t.id === recLectureId);
                  if (!rec) return null;
                  const li = techniques.findIndex(t => t.id === recLectureId);
                  return (
                    <button onClick={() => onOpenLecture?.(recLectureId)}
                      style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "9px 12px", background: "#12301a", border: "1px solid #2e7d32", borderRadius: 8, color: "#8ee0a0", cursor: "pointer", fontSize: 13, textAlign: "left" }}>
                      <span style={{ fontSize: 15 }}>📚</span>
                      <span style={{ fontWeight: 600 }}>추천 강의{li >= 0 && li < 51 ? ` ${li + 1}강` : ""}: {rec.name}</span>
                      <span style={{ marginLeft: "auto", color: "#4caf50" }}>보러가기 →</span>
                    </button>
                  );
                })()}
                {similarTrades.length > 0 && (
                  <div style={{ marginTop: 10, padding: "10px 12px", background: "#12161e", border: "1px solid #2a2d3a", borderRadius: 8 }}>
                    <div style={{ fontSize: 11, color: "#888", marginBottom: 8 }}>📎 AI 선정 유사 매매 ({similarTrades.length}건)</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {similarTrades.map(t => (
                        <button key={t.id} onClick={() => openDetail(t)}
                          style={{ padding: "4px 12px", background: "#1a2030", border: `1px solid ${pnlColor(parseFloat(t.pnlRate))}55`, borderRadius: 20, cursor: "pointer", fontSize: 11, color: pnlColor(parseFloat(t.pnlRate)), whiteSpace: "nowrap" }}>
                          {t.date} / {t.stock}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {feedback && <div style={{ marginTop: 8, fontSize: 13, color: "#4caf50" }}>{feedback}</div>}
            </div>
          ) : (
            <div style={box} onPaste={async e => {
              const files = [];
              if (e.clipboardData?.items) for (const item of Array.from(e.clipboardData.items)) { if (item.type.startsWith("image/")) { const f = item.getAsFile(); if (f) files.push(f); } }
              if (files.length === 0) return;
              e.preventDefault();
              if (editPasteMode === "0606") {
                await handleEditImageExtract(files[0]);
              } else {
                setEditImgLoading(true); setFeedback("");
                try {
                  const { trades, rowCount } = await extract0397Trades(files[0]);
                  const rowCountWarn = (rowCount && rowCount !== trades.length) ? ` ⚠️ 행 개수 불일치(이미지 ${rowCount}행 vs 추출 ${trades.length}행) - 다시 시도해보세요` : "";
                  const matches = editForm?.stock ? trades.filter(t => matchStock(t.stock, editForm.stock)) : [];
                  const m = merge0397Rows(matches.length > 0 ? matches : (editForm?.stock ? [] : trades.slice(0, 1)));
                  if (m) { setEditForm(f => ({ ...f, buyPrice: m.buyPrice ?? f.buyPrice, sellPrice: m.sellPrice ?? f.sellPrice, pnl: m.pnl ?? f.pnl, pnlRate: m.pnlRate ?? f.pnlRate, amount: m.buyAmount ?? f.amount })); setFeedback((matches.length > 1 ? `✅ ${matches.length}건 머지됨` : "✅ 재무 데이터 채워짐") + rowCountWarn); }
                  else setFeedback(`❌ '${editForm?.stock || ""}' 매칭 없음 (추출: ${trades.map(t => t.stock).join(", ")})${rowCountWarn}`);
                } catch (err) { setFeedback(`❌ ${err.message}`); }
                setEditImgLoading(false);
              }
            }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: "#aaa", marginBottom: 10 }}>수정 중: {selected.stock}</div>
              <div style={{ marginBottom: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <span style={{ fontSize: 11, color: "#555" }}>Ctrl+V 붙여넣기 모드:</span>
                  {[["0606","📈 0606 차트"], ["0397","📋 0328 재무"]].map(([m, lbl]) => (
                    <button key={m} onClick={() => setEditPasteMode(m)}
                      style={{ padding: "3px 10px", borderRadius: 5, border: "none", cursor: "pointer", fontSize: 11, background: editPasteMode === m ? "#4f8ef7" : "#2a2d3a", color: editPasteMode === m ? "#fff" : "#aaa" }}>{lbl}</button>
                  ))}
                  {editImgLoading && <span style={{ fontSize: 11, color: "#aaa" }}>⏳</span>}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 12px", background: "#2a2d3a", border: "1px dashed #4f8ef7", borderRadius: 6, cursor: "pointer", fontSize: 12, color: "#aaa" }}>
                    📎 [0606] 이미지 <input type="file" accept="image/*" style={{ display: "none" }} onChange={async e => { const f = e.target.files[0]; if (f) { await handleEditImageExtract(f); e.target.value = ""; } }} />
                  </label>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 12px", background: "#2a2d3a", border: "1px dashed #3a3d4a", borderRadius: 6, cursor: "pointer", fontSize: 12, color: "#aaa" }}>
                    📋 [0328] 이미지 <input type="file" accept="image/*" style={{ display: "none" }} onChange={async e => {
                      const f = e.target.files[0]; if (!f) return;
                      setEditImgLoading(true); setFeedback("");
                      try {
                        const { trades, rowCount } = await extract0397Trades(f);
                        const rowCountWarn = (rowCount && rowCount !== trades.length) ? ` ⚠️ 행 개수 불일치(이미지 ${rowCount}행 vs 추출 ${trades.length}행) - 다시 시도해보세요` : "";
                        const matches = editForm?.stock ? trades.filter(t => matchStock(t.stock, editForm.stock)) : [];
                        const m = merge0397Rows(matches.length > 0 ? matches : (editForm?.stock ? [] : trades.slice(0, 1)));
                        if (m) { setEditForm(prev => ({ ...prev, buyPrice: m.buyPrice ?? prev.buyPrice, sellPrice: m.sellPrice ?? prev.sellPrice, pnl: m.pnl ?? prev.pnl, pnlRate: m.pnlRate ?? prev.pnlRate, amount: m.buyAmount ?? prev.amount })); setFeedback((matches.length > 1 ? `✅ ${matches.length}건 머지됨` : "✅ 재무 데이터 채워짐") + rowCountWarn); }
                        else setFeedback(`❌ '${editForm?.stock || ""}' 매칭 없음 (추출: ${trades.map(t => t.stock).join(", ")})${rowCountWarn}`);
                      } catch (err) { setFeedback(`❌ ${err.message}`); }
                      setEditImgLoading(false); e.target.value = "";
                    }} />
                  </label>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10, marginBottom: 12 }}>
                <div style={{ position: "relative" }}>
                  <div style={label11}>종목명 *</div>
                  <input type="text" value={editForm.stock || ""} onChange={e => setEditForm(p => ({ ...p, stock: e.target.value }))} placeholder="종목명 *"
                    style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box" }} />
                </div>
                <div>
                  <div style={label11}>날짜</div>
                  <input type="date" value={editForm.date || ""} onChange={e => setEditForm(p => ({ ...p, date: e.target.value }))}
                    style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box", colorScheme: "dark" }} />
                  {(() => {
                    const orig = trades.find(t => t.id === editForm.id);
                    const n = orig ? setMembersOf(orig).length : 0;
                    if (!orig || n < 2 || !editForm.date || editForm.date === orig.date) return null;
                    return (
                      <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 12, color: "#8ab4f8", cursor: "pointer" }}>
                        <input type="checkbox" checked={moveWholeSet} onChange={e => setMoveWholeSet(e.target.checked)} style={{ accentColor: "#4f8ef7" }} />
                        같은 날 세트 {n}건 모두 이 날짜로 변경 (체크 해제 시 이 기록만)
                      </label>
                    );
                  })()}
                </div>
                {[["buyPrice","매수가","numcomma"],["sellPrice","매도가","numcomma"],["amount","매입금액","numcomma"],["pnl","실현손익","numcomma"],["pnlRate","수익률 (%)","number"]].map(([f,p,t]) => {
                  const comma = t === "numcomma";
                  return (
                  <div key={f}>
                    <div style={label11}>{p}</div>
                    <input
                      type={comma ? "text" : t}
                      inputMode={comma ? "numeric" : undefined}
                      value={comma ? fmtNum(editForm[f]) : (editForm[f] ?? "")}
                      onChange={e => {
                        const val = comma ? e.target.value.replace(/,/g, "") : e.target.value;
                        setEditForm(prev => autoCalc(prev, f, val));
                      }}
                      placeholder={p}
                      style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box" }} />
                  </div>
                  );
                })}
                <div>
                  <div style={label11}>매매 카테고리</div>
                  <TechPicker key={editForm.id} value={editForm.technique} onChange={v => setEditForm(p => ({ ...p, technique: v }))} custom={customTechs}
                    style={{ width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box" }} />
                </div>
              </div>
              {[["reason","매매 이유","왜 이 자리에서 매수/매도했는지..."],["memo","메모","추가 메모..."]].map(([f,lbl,ph]) => (
                <div key={f} style={{ marginBottom: 10 }}>
                  <div style={label11}>{lbl}</div>
                  <textarea value={editForm[f] || ""} onChange={e => setEditForm(p => ({ ...p, [f]: e.target.value }))} onPaste={e => e.stopPropagation()} placeholder={ph}
                    style={{ width: "100%", minHeight: f === "reason" ? 80 : 60, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: 10, fontSize: 13, resize: "vertical", boxSizing: "border-box" }} />
                </div>
              ))}
              {editForm.chartImg && (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                    <div style={label11}>차트 이미지</div>
                    <button onClick={() => setEditForm(p => ({ ...p, chartImg: null }))}
                      style={{ background: "none", border: "none", color: "#e74c3c", cursor: "pointer", fontSize: 12 }}>제거</button>
                  </div>
                  <img src={`data:image/jpeg;base64,${editForm.chartImg}`} alt="chart" style={{ maxWidth: "100%", borderRadius: 6, border: "1px solid #2a2d3a" }} />
                </div>
              )}
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <button onClick={handleEditSave} style={{ padding: "8px 20px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>저장</button>
                <button onClick={() => { if (selected) histRest("detail", selected.id); setEditTrade(false); setFeedback(""); }}
                  style={{ padding: "8px 14px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 6, cursor: "pointer" }}>취소</button>
                {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
              </div>
            </div>
          )}
        </div>
        );
      })()}
    </div>
  );
}

// ==================== 이미지 그리드 (드래그 순서변경) ====================
function ImgGrid({ images, onRemove, onReorder, stockOpts, onTag }) {
  const [dragIdx, setDragIdx] = useState(null);
  const [dragOverIdx, setDragOverIdx] = useState(null);
  if (!images?.length) return null;
  const showTag = Array.isArray(stockOpts) && !!onTag;   // 이미지별 종목·시황 표시(종목 1개면 기본은 그 종목 자동)

  const handleDrop = (i) => {
    if (dragIdx === null || dragIdx === i) { setDragIdx(null); setDragOverIdx(null); return; }
    const arr = [...images];
    const [item] = arr.splice(dragIdx, 1);
    arr.splice(i, 0, item);
    onReorder?.(arr);
    try { navigator.vibrate?.(20); } catch { /* 진동 미지원 기기 */ }
    setDragIdx(null); setDragOverIdx(null);
  };

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
      {images.map((img, i) => (
        <div key={i}
          draggable={!!onReorder}
          onDragStart={() => { setDragIdx(i); try { navigator.vibrate?.(10); } catch { /* 진동 미지원 기기 */ }; }}
          onDragOver={e => { e.preventDefault(); setDragOverIdx(i); }}
          onDragLeave={() => setDragOverIdx(null)}
          onDrop={() => handleDrop(i)}
          onDragEnd={() => { setDragIdx(null); setDragOverIdx(null); }}
          style={{ position: "relative", opacity: dragIdx === i ? 0.4 : 1, outline: dragOverIdx === i && dragIdx !== i ? "2px solid #4f8ef7" : "none", borderRadius: 8, cursor: onReorder ? "grab" : "default", transition: "opacity 0.15s" }}>
          <img src={`data:image/jpeg;base64,${img.d}`} alt={`img${i}`}
            style={{ width: 100, height: showTag ? 80 : 80, objectFit: "cover", borderRadius: 6, border: "1px solid #2a2d3a", display: "block", pointerEvents: "none" }} />
          {onRemove && (
            <button onClick={() => onRemove(i)}
              style={{ position: "absolute", top: 2, right: 2, background: "#e74c3c", border: "none", color: "#fff", borderRadius: "50%", width: 18, height: 18, cursor: "pointer", fontSize: 10, padding: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>✕</button>
          )}
          {onReorder && <div style={{ position: "absolute", bottom: 2, left: 0, right: 0, textAlign: "center", fontSize: 11, color: "#555", pointerEvents: "none" }}>⠿</div>}
          {showTag && (
            <select value={img.s || ""} onChange={e => onTag(i, e.target.value)} onClick={e => e.stopPropagation()}
              title="보통은 '자동 판별'로 두면 AI가 이미지를 보고 차트/시황 자료를 구분합니다. 확실히 정하고 싶을 때만 지정"
              style={{ width: 100, marginTop: 3, background: img.s === MARKET_IMG_TAG ? "#3a2f10" : img.s ? "#12301a" : "#1a1d27",
                color: img.s === MARKET_IMG_TAG ? "#f0d080" : img.s ? "#8ee0a0" : "#999", border: "1px solid #2a2d3a", borderRadius: 4, fontSize: 10, padding: "2px 3px", boxSizing: "border-box" }}>
              <option value="">자동 판별</option>
              {stockOpts.map(s => <option key={s} value={s}>{s} 차트</option>)}
              <option value={MARKET_IMG_TAG}>📰 시황 자료</option>
            </select>
          )}
        </div>
      ))}
    </div>
  );
}

// ==================== 실전매매 탭 ====================
function RealTradeTab({ techniques = [], onOpenLecture, onBg }) {
  const [lTrades, setLTrades] = useState([]);
  const [recLectureId, setRecLectureId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState("list");
  const [search, setSearch] = useState("");
  // 분류 보기: 전체 / 강의만 / 매매만 — 기기별 기억(편의 설정)
  const [catView, setCatView] = useState(() => { try { return localStorage.getItem("liveCatView") || "all"; } catch { return "all"; } });
  const pickCat = (v) => { setCatView(v); try { localStorage.setItem("liveCatView", v); } catch { /* 저장 불가(사생활 보호 모드 등) — 이번 화면에만 적용 */ } };
  const [form, setForm] = useState({ title: "", stock: "", date: "", textContent: "", images: [], category: "" });
  const [feedback, setFeedback] = useState("");
  const [selected, setSelected] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [editTrade, setEditTrade] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [similarTrades, setSimilarTrades] = useState([]);
  const [deleteConfirmId, setDeleteConfirmId] = useState(null);
  const [imgIdx, setImgIdx] = useState(0);
  const [imgScale, setImgScale] = useState(1);
  const [contentTab, setContentTab] = useState("summary");
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [kakaoLoading, setKakaoLoading] = useState(false);
  const [aiSummary, setAiSummary] = useState("");
  const [groupByDate, setGroupByDate] = useState(false);
  const [scrollToDate, setScrollToDate] = useState(null);
  const imgPasteRef = useRef(null);
  const editImgPasteRef = useRef(null);
  const scrollTargetRef = useScrollRestore(view);
  const isMobile = useIsMobile();
  const lTradesRef = useRef([]);
  const selectedRef = useRef(null);
  useEffect(() => { lTradesRef.current = lTrades; }, [lTrades]);
  useEffect(() => { selectedRef.current = selected; }, [selected]);

  // 마운트 시 1회 로드(loading 초기값 true). setState는 응답 뒤(.then)에만 둬서 effect 안에서 동기 setState가 없게 함
  const load = useCallback(() => sbGetLiveTrades()
    .then(rows => setLTrades(rows.map(rowToLiveTrade).sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id)))
    .catch(e => setFeedback(`❌ 로드 실패: ${e.message}`))
    .finally(() => setLoading(false)), []);
  const reload = () => { setLoading(true); return load(); };   // 새로고침 버튼: 로딩 표시 후 다시 받기
  useEffect(() => { load(); }, [load]);

  // 유사 실전매매: 예전엔 '겹치는 단어 개수'라 흔한 말(오늘·매수·음봉…)이 많은 긴 카톡일수록 위로 와
  // 최근 길게 남긴 종목(예: 한진칼우)이 아무 분석에나 끼었음 → 드문 단어일수록 무겁게(IDF) 본 코사인 유사도 + 같은 종목 가점,
  // 강의↔매매는 섞지 않고, 유사도가 낮으면 아예 넣지 않음
  const liveTokens = (t) => new Set(`${t.stock || ""} ${t.title || ""} ${t.textContent || ""}`
    .split(/[\s,./!?()[\]「」『』【】:;~"'`·…\-+=<>|]+/).filter(w => w.length >= 2 && !/\d/.test(w)));
  const rankSimilarLives = (target, all, k = 5) => {
    const pool = all.filter(t => t.id !== target.id && !t.deletedAt && t.textContent && (t.category || "") === (target.category || ""));
    if (!pool.length || !target.textContent) return [];
    const docs = pool.map(t => ({ t, set: liveTokens(t) }));
    const df = new Map();
    for (const d of docs) for (const w of d.set) df.set(w, (df.get(w) || 0) + 1);
    const N = docs.length + 1;
    const idf = (w) => Math.max(0, Math.log(N / (1 + (df.get(w) || 0))));
    const A = liveTokens(target);
    const wA = [...A].reduce((n, w) => n + idf(w), 0) || 1;
    const tStocks = stockList(target.stock);
    return docs.map(d => {
      let shared = 0;
      for (const w of d.set) if (A.has(w)) shared += idf(w);
      const wB = [...d.set].reduce((n, w) => n + idf(w), 0) || 1;
      const sameStock = tStocks.length > 0 && stockList(d.t.stock).some(x => tStocks.some(y => matchStockName(x, y)));
      return { t: d.t, score: shared / Math.sqrt(wA * wB) + (sameStock ? 0.25 : 0) };
    }).filter(x => x.score >= 0.1)
      .sort((a, b) => b.score - a.score || b.t.id - a.t.id)
      .slice(0, k).map(x => x.t);
  };
  const calcSimilar = (trade, all) => rankSimilarLives(trade, all, 5);

  const openDetail = async (trade) => {
    if (window.history.state?.liveId !== trade.id)
      window.history.pushState({ ...(window.history.state || {}), liveView: "detail", liveId: trade.id }, "");
    setSelected(trade); setView("detail"); setFeedback(""); setEditTrade(false);
    setSimilarTrades(trade.aiAnalysis ? calcSimilar(trade, lTrades) : []);
    setRecLectureId(parseLec(trade.aiAnalysis));  // 저장된 분석의 숨김 마커에서 추천 강의 복원
    setImgIdx(0); setImgScale(1); setContentTab(search.trim() ? "full" : "summary"); setAiSummary("");
    // 이미지는 목록에서 제외되므로 상세 진입 시 지연 로딩 (이미 있으면 스킵)
    if (!trade.images || trade.images.length === 0) {
      const imgs = await sbGetLiveImages(trade.id);
      if (imgs.length) {
        const withImgs = { ...trade, images: imgs };
        setSelected(s => (s && s.id === trade.id ? { ...s, images: imgs } : s));
        setLTrades(p => p.map(t => t.id === trade.id ? withImgs : t));
      }
    }
  };

  // 브라우저 뒤로가기: 상세 → 목록
  // 다른 탭(추천 강의 등)에서 뒤로 돌아와 새로 마운트되면 현재 히스토리의 상세/수정 상태를 복원(목록으로 덮어쓰지 않음)
  const restoreHistRef = useRef(null);
  useEffect(() => {
    if (loading || !restoreHistRef.current || !lTrades.length) return;
    const s = restoreHistRef.current; restoreHistRef.current = null;
    const t = lTrades.find(x => x.id === s.liveId);
    if (t) { openDetail(t); if (s.liveView === "edit") { setEditForm({ ...t }); setEditTrade(true); } }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, lTrades]);
  useEffect(() => {
    const s0 = window.history.state || {};
    if (["detail", "edit"].includes(s0.liveView) && s0.liveId) restoreHistRef.current = s0;
    else window.history.replaceState({ ...s0, liveView: "list" }, "");
    const handlePop = (e) => {
      const s = e.state || {};
      if ((s.liveView === "detail" || s.liveView === "edit") && s.liveId) {
        const t = lTradesRef.current.find(x => x.id === s.liveId);
        if (t) { openDetail(t); if (s.liveView === "edit") { setEditForm({ ...t }); setEditTrade(true); } else setEditTrade(false); }
      } else if (s.liveView === "add") {
        setView("add"); setSelected(null); setEditTrade(false); setFeedback("");
      } else {
        if (selectedRef.current) scrollTargetRef.current = `live-row-${selectedRef.current.id}`;
        setView("list"); setSelected(null); setFeedback(""); setEditTrade(false);
      }
    };
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 날짜 이동: 날짜별 보기로 전환 후 해당 날짜 섹션으로 스크롤
  useEffect(() => {
    if (!scrollToDate) return;
    const el = document.getElementById(`date-sec-${scrollToDate}`);
    if (el) {
      el.scrollIntoView({ behavior: "auto", block: "start" });
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 렌더된 DOM에서 날짜 섹션을 찾은 결과를 표시(렌더 후에만 알 수 있음)
      setFeedback("");
    } else {
      setFeedback(`❌ ${scrollToDate} 매매 기록 없음`);
    }
    setScrollToDate(null);
  }, [scrollToDate, lTrades, groupByDate]);

  const generateSummary = async () => {
    const target = selected;   // 요약 중 다른 항목으로 이동해도 원래 대상에 저장
    if (!target?.textContent) { setFeedback("❌ 내용이 없습니다."); return; }
    setSummaryLoading(true); onBg?.("l-summary", "실전매매 요약 중…");
    try {
      const result = await claude(
        "주식 실전매매 메시지 요약 전문가. 핵심 내용을 2-3문장으로 간결하게 요약.",
        `다음 실전매매 카카오톡 메시지를 요약해주세요:\n\n${target.textContent}`,
        8000, undefined, AI_MODEL, AI_EFFORT
      );
      const summary = result.trim();
      // 자동 저장(분석과 동일) — 화면 이동해도 유실 안 됨
      try {
        await sbPatchLive(target.id, { summary });
        setLTrades(p => p.map(t => t.id === target.id ? { ...t, summary } : t));
        setSelected(s => (s && s.id === target.id ? { ...s, summary } : s));
      } catch (e) { setAiSummary(summary); setFeedback(`⚠️ 요약 저장 실패(임시 표시): ${e.message}`); }
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setSummaryLoading(false); onBg?.("l-summary", null);
  };

  const saveSummary = async () => {
    try {
      await sbPatchLive(selected.id, { summary: aiSummary });
      const updated = { ...selected, summary: aiSummary };
      setSelected(updated); setLTrades(p => p.map(t => t.id === selected.id ? updated : t));
      setAiSummary(""); setFeedback("✅ 요약 저장됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleAddImage = async (file, target) => {
    try {
      const b64 = await compressImage(file);
      const img = { d: b64, s: "" };
      if (target === "form") setForm(f => ({ ...f, images: [...f.images, img] }));
      else setEditForm(f => ({ ...f, images: [...(f.images || []), img] }));
    } catch (e) { setFeedback(`❌ 이미지 오류: ${e.message}`); }
  };

  const handlePasteImg = (e, target) => {
    const files = [];
    if (e.clipboardData?.items) {
      for (const item of Array.from(e.clipboardData.items)) {
        if (item.type.startsWith("image/")) { const f = item.getAsFile(); if (f) files.push(f); }
      }
    }
    if (files.length === 0) return;
    e.preventDefault();
    files.forEach(f => handleAddImage(f, target));
  };

  // 카톡 스크린샷 → OCR로 텍스트 추출 후 textContent에 추가 (이미지는 저장하지 않음)
  const handleKakaoShots = async (files, target) => {
    if (!files.length) return;
    setKakaoLoading(true); setFeedback("📷 스크린샷에서 텍스트 추출 중...");
    try {
      const texts = [];
      for (const f of files) { const t = await extractKakaoText(f); if (t) texts.push(t); }
      const joined = texts.join("\n");
      if (joined) {
        if (target === "form") setForm(f => ({ ...f, textContent: [f.textContent, joined].filter(Boolean).join("\n") }));
        else setEditForm(f => ({ ...f, textContent: [f.textContent || "", joined].filter(Boolean).join("\n") }));
        setFeedback(`✅ ${files.length}개 스크린샷에서 텍스트 추출됨 (이미지는 저장 안 됨)`);
      } else setFeedback("❌ 추출된 텍스트 없음");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setKakaoLoading(false);
  };
  const handleKakaoPaste = (e, target) => {
    const files = [];
    if (e.clipboardData?.items) for (const item of Array.from(e.clipboardData.items)) { if (item.type.startsWith("image/")) { const f = item.getAsFile(); if (f) files.push(f); } }
    if (files.length === 0) return;
    e.preventDefault();
    handleKakaoShots(files, target);
  };

  // add/edit 폼 이탈 시 히스토리 마커 정리
  const histRest = (v, id) => window.history.replaceState({ ...(window.history.state || {}), liveView: v, liveId: id }, "");

  const handleSave = async () => {
    if (!form.textContent && !form.stock && !form.title && (!form.images || form.images.length === 0)) { setFeedback("❌ 내용을 입력하세요."); return; }
    const trade = { ...form, id: Date.now(), createdAt: new Date().toLocaleDateString("ko-KR"), aiAnalysis: "" };
    try {
      await sbUpsertLive([liveTradeToRow(trade)]);
      setLTrades(p => [trade, ...p]);
      setForm({ title: "", stock: "", date: "", textContent: "", images: [], category: "" });
      setFeedback("✅ 저장됨"); histRest("list"); setView("list");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleEditSave = async () => {
    try {
      await sbUpsertLive([liveTradeToRow(editForm)]);
      setLTrades(p => p.map(t => t.id === editForm.id ? editForm : t));
      setSelected(editForm); histRest("detail", editForm.id); setEditTrade(false); setFeedback("✅ 수정됨");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const handleDelete = async (id) => {
    try {
      await sbDelete("live_trades", id);
      setLTrades(p => p.filter(t => t.id !== id));
      setSelected(null); setDeleteConfirmId(null); setView("list");
    } catch (e) { setFeedback(`❌ ${e.message}`); }
  };

  const analyzeDetail = async () => {
    const target = selected; // 분석 중 다른 종목으로 이동/이탈해도 원래 대상에 저장
    if (!target?.textContent) { setFeedback("❌ 내용이 없습니다."); return; }
    const isLecture = target.category === "강의";   // 강의(교육) 항목은 매매 B/S가 아닌 '강의 요점 정리'로 분석
    const isMarket = target.category === "시황";    // 시황·테마맵·요약정리: 매매가 아니므로 B/S 분석 없이 시장 정리
    const isDoc = isLecture || isMarket;
    const kindLabel = isLecture ? "강의 정리" : isMarket ? "시황 정리" : "실전매매 분석";
    setAiLoading(true); onBg?.("l-single", `${kindLabel} 중…`);
    try {
      const pastArr = isDoc ? [] : rankSimilarLives(target, lTrades, 10);   // 최근 10건이 아니라 이 매매와 비슷한 순(같은 종목 우선)
      const pastText = pastArr.map(t => `[ID:${t.id}] ${t.stock}(${t.date}): ${(t.textContent || "").replace(/\s+/g, " ").slice(0, 160)}`).join('\n');
      // 강의록 DB 요약 - 강의 추천 + 차트 B/S 분석의 '기본 지식'
      const techSummary = techniques.map(t =>
        `[ID:${t.id}] [${t.name}] 카테고리:${t.category || "-"} / 매수조건:${t.entry?.condition || "-"} / 트리거:${t.pattern?.trigger || "-"} / 청산(수익/손실):${t.exit?.profit || "-"}/${t.exit?.loss || "-"} / 태그:${(t.tags || []).join(",") || "-"}`
      ).join('\n');
      // 차트 이미지 로딩(목록엔 이미지 제외 → 개별 로딩). 차트의 B/S를 강의록+당일 카톡 기반으로 분석
      let imgs = target.images?.length ? target.images : [];
      if (!imgs.length) { try { imgs = await sbGetLiveImages(target.id); } catch { /* 이미지 없이 분석 */ } }
      const stocks = stockList(target.stock);
      const tagOf = (i) => {
        const st = imgs[i]?.s || "";   // 사용자가 직접 지정한 것만 확정, 나머지는 AI가 이미지를 보고 판단
        if (st === MARKET_IMG_TAG) return "시황 자료(매매 차트 아님 — B/S를 찾지 말고 테마·종목·수치만 참고)";
        return st || `자동 판별(매매 차트면 상단 인쇄 종목명 확인${stocks.length ? `, 기록 종목: ${stocks.join("·")}` : ""} / 테마맵·지수·표 등이면 시황 참고)`;
      };
      // 장수 제한 없음: 전송용 축소 후, 본 분석에 앞쪽부터 용량(4.2MB) 안에서 최대한 첨부하고
      // 남는 이미지는 묶음별로 먼저 '이미지 노트'(보이는 내용 정리)를 만들어 본 분석에 텍스트로 넘김 → 모든 이미지가 한 번씩 반영
      const small = [];
      for (const im of imgs) small.push(await shrinkForAI(im.d));
      const N = small.length;
      const sysMain = isLecture
        ? "주식 매매 강의(교육) 정리 전문가. 강사가 남긴 강의/원칙 메시지를 핵심 원칙·기준·적용법·주의사항으로 구조화하고 관련 강의록 기법과 연결한다. 강의에 없는 내용을 일반론으로 지어내지 않는다."
        : isMarket
        ? "주식 시황 정리 전문가. 강사가 남긴 시황·테마맵·요약 자료에서 시장 흐름·주도 테마·강세 종목·강사 관점을 정리한다. 자료에 없는 내용을 지어내지 않고, 매매 B/S 분석은 하지 않는다."
        : "주식 실전매매 분석 전문가. 강사(교본)의 카카오톡 매매 메시지와 차트의 B/S를 강의록 기법에 근거해 분석한다. 강의록에 없는 내용을 일반론으로 단정하지 않고, 차트에서 실제로 보이는 것만 사용한다.";
      const imgHead = (k, noted) => {
        if (!N) return "";
        const att = k ? `${k === N ? `${N}장 모두` : `1~${k}번`} 첨부` : "직접 첨부 없음";
        return `전체 ${N}장 중 ${att}${noted ? ` · ${k + 1}~${N}번은 아래 [이미지 노트]로 정리됨(먼저 이미지를 보고 정리한 내용)` : ""}`;
      };
      const chartNoteOf = (k, noted) => N
        ? `[첨부 이미지 — ${imgHead(k, noted)}] 이 실전매매(강사 교본)의 첨부 이미지다. 매매 차트와 시황 자료(테마맵·지수·순위표·뉴스 캡처 등)가 섞여 있을 수 있다 — 먼저 이미지마다 어느 쪽인지 판별하고, 매매 차트만 아래 규칙으로 B/S를 분석할 것. 시황 자료는 그날 시장·테마 맥락으로만 정리하고 B/S를 찾지 말 것:\n` +
          `- 파란/빨간 오각형(B/S 글자)은 강사가 실제 체결한 매수(B)/매도(S) 지점이며, 이 강사의 B/S가 곧 정답매매(모범 답안)다. 차트는 좌→우 시간순(왼쪽=과거).\n` +
          `- 실전매매 차트엔 네모/동그라미(정답매매 표식)가 없다. 정답 타점을 따로 찾지 말고 강사의 B/S를 정답으로 간주할 것.\n` +
          `- 차트의 %주석·수평선·'최고/최저' 옆 가격은 손익이나 매매가가 아니다(HTS 자동표시). 진입/청산가는 B/S 마커 위치로 판단.\n` +
          `- ${CHART_ANGLE_NOTE}\n` +
          `- 가로축 라벨: '/' 포함(예 05/21)=날짜, '/' 없는 숫자(예 10,11,12)=시간(시). 09:00 이전/15:30 이후 캔들은 NXT 연장거래.\n` +
          `- ${CHART_TF_NOTE}\n` +
          `- 상단 가격대에 수평으로 일자로 붙어 마감하면 상한가 마감.\n` +
          (k ? `- 각 차트의 종목: ${Array.from({ length: k }, (_, i) => `차트${i + 1}=${tagOf(i)}`).join(" / ")}. 종목이 여러 개면 종목별로 구분해 B/S를 분석하고, 미지정 차트는 상단(HTS/MTS)에 인쇄된 종목명으로 식별할 것.\n` : "") +
          `이미지에서 실제로 보이는 것만 사용하고, 불확실하면 지어내지 말 것.`
        : `[첨부 차트 이미지] 없음. 차트/B/S 기반 분석은 하지 말고 당일 카톡 텍스트만으로 분석할 것.`;
      const mainText = (k, notes) => {
        const noteSec = notes ? `[이미지 노트 — ${k + 1}~${N}번 이미지를 먼저 보고 정리한 내용]\n${notes}\n\n` : "";
        return isLecture
          ? (`[강의(교육) 자료]\n제목:${target.title || "-"}${target.date ? ` (${target.date})` : ""}\n원문:\n${target.textContent}\n\n` +
             (N ? `[첨부 이미지 — ${imgHead(k, !!notes)}] 강의 자료(차트 예시·슬라이드·캡처). 참고하되 실제로 보이는 것만 쓰고 없는 내용을 지어내지 말 것.\n\n` : "") +
             noteSec +
             `[강의록DB]\n${techSummary || "(없음)"}\n\n` +
             `위 강의 내용을 아래로 구조화(마크다운). 강의에 실제로 담긴 내용(원문·첨부 이미지·이미지 노트)만 근거로 하고, 없는 내용을 일반론으로 지어내지 말 것:\n` +
             `## 1. 핵심 요점 — 이 강의가 말하는 원칙·기준(수치·조건 포함)\n` +
             `## 2. 실전 적용법 — 어떤 상황에서 어떻게 쓰는지\n` +
             `## 3. 주의사항 / 흔한 실수\n` +
             `## 4. 관련 강의록 기법과의 연결\n\n` +
             `※ 응답 맨 끝에 다른 텍스트 없이 딱 한 줄: LECTURE:강의록ID  (이 강의와 가장 관련된 강의록 1개의 ID, 위 [강의록DB]의 [ID:...] 중에서. 없으면 생략)`)
          : isMarket
          ? (`[시황·요약 자료 — 매매 기록 아님]\n제목:${target.title || "-"}${target.date ? ` (${target.date})` : ""}` +
             (target.stock ? `\n관심 종목(사용자 입력): ${target.stock}` : "") + `\n원문:\n${target.textContent || "(없음)"}\n\n` +
             (N ? `[첨부 이미지 — ${imgHead(k, !!notes)}] 테마맵·지수·순위표 등 시황 자료다. 매매 차트가 아니므로 B/S 분석은 하지 말고, 이미지에 실제로 보이는 테마·종목·등락률·수치만 옮길 것.\n\n` : "") +
             noteSec +
             `[강의록DB]\n${techSummary || "(없음)"}\n\n` +
             `위 자료를 아래로 정리(마크다운). 자료(원문·이미지·이미지 노트)에 실제로 있는 내용만 쓸 것:\n` +
             `## 1. 시장 요약 — 지수 흐름·거래대금·시장 분위기\n` +
             `## 2. 주도 테마·섹터 — 테마별 재료와 강세 종목(등락률 포함)\n` +
             `## 3. 강사 관점·코멘트 — 원문에서 강사가 강조한 것(없으면 '원문 없음')\n` +
             (target.stock ? `## 4. 관심 종목(${target.stock}) — 자료에 언급이 있으면 정리, 없으면 '자료에 언급 없음'\n## 5. 다음 날 체크포인트 — 자료 근거로 볼 만한 테마·종목·조건\n\n`
                           : `## 4. 다음 날 체크포인트 — 자료 근거로 볼 만한 테마·종목·조건\n\n`) +
             `※ 응답 맨 끝에 다른 텍스트 없이 딱 한 줄: LECTURE:강의록ID  (이 시황에서 다시 보면 도움될 강의록 1개의 ID, 위 [강의록DB]의 [ID:...] 중에서. 없으면 생략)`)
          : (`[현재 실전매매(강사 교본)]\n종목:${target.stock} 날짜:${target.date}\n당일 카톡 원문:\n${target.textContent}\n\n` +
             `${chartNoteOf(k, !!notes)}\n\n` +
             noteSec +
             `[강의록DB - 기본 지식. 이 매매에 가장 부합하는 기법을 근거로 활용]\n${techSummary || "(없음)"}\n\n` +
             `[과거 실전매매 참고 — 이 매매와 내용이 비슷한 순(같은 종목 우선)]\n${pastText || "(비슷한 과거 실전매매 없음)"}\n\n` +
             `아래 항목을 분석 (반드시 [강의록DB]와 당일 카톡을 기본 지식으로 삼을 것):\n` +
             `1. 매매 의도 및 전략 (당일 카톡 근거)\n` +
             `2. 차트 B/S 분석: 첨부 차트(와 이미지 노트)의 B(매수)/S(매도)는 강사의 정답매매다. 이를 강의록 기법 기준으로 분석 — 진입/청산 타이밍이 기법의 트리거·패턴·주의사항과 부합하는지 강의록 근거를 인용. 당일 카톡에서 강사가 밝힌 진입/청산 이유와 차트 B/S를 연결해 설명 (차트가 없으면 이 항목 생략)\n` +
             `3. 강의록 기법과의 연관성 (가장 부합하는 기법 1개와 그 근거)\n` +
             `4. 핵심 판단 근거 / 과거 유사 매매와 비교 (위 목록에서 실제로 비슷한 것만. 비슷한 게 없으면 '유사 매매 없음'으로 쓰고 억지로 다른 종목과 비교하지 말 것)\n\n` +
             `※ 응답 맨 끝에 아래 두 줄을 순서대로, 다른 텍스트 없이 정확히 이 형식으로만 출력:\n` +
             `LECTURE:강의록ID  (이번 매매 상황에 가장 적합한 강의록 1개의 ID. 위 [강의록DB]의 [ID:...] 중에서 딱 하나만 고를 것. 적합한 것이 없으면 이 줄 생략)\n` +
             `SIMILAR:[id1,id2,...]  (위 [과거 실전매매 참고] 중 실제로 유사한 것 최대 5개의 ID. 없으면 SIMILAR:[])`);
      };
      // 본 분석에 직접 첨부할 앞쪽 k장(노트 자리 12KB/묶음 예약)
      const restCount = (k) => N - k;
      let k = 0, used = jsonBytes([sysMain, mainText(N, "")]) + 30000;
      const noteReserve = (k2) => Math.ceil(restCount(k2) / 15) * 12000;
      while (k < N && k < AI_MAX_IMGS && used + small[k].length + 200 + noteReserve(k + 1) <= AI_REQ_LIMIT) { used += small[k].length + 200; k++; }
      // 남은 이미지 → 노트 묶음
      let notes = "";
      if (k < N) {
        const noteHead = (a, z) => (isDoc
          ? `[${isLecture ? "강의(교육) 자료" : "시황·요약 자료(매매 아님)"}] 제목:${target.title || "-"}${target.date ? ` (${target.date})` : ""}\n원문:\n${target.textContent}\n\n`
          : `[실전매매(강사 교본)] 종목:${target.stock} 날짜:${target.date}\n당일 카톡 원문:\n${target.textContent}\n\n` +
            `차트 규칙: B/S 오각형=강사 실제 매수/매도(정답매매). %주석·수평선·최고/최저 옆 가격은 매매가 아님. ${CHART_TF_NOTE}\n\n`) +
          `첨부 이미지는 전체 ${N}장 중 ${a + 1}~${z + 1}번이다(순서대로${isDoc ? "" : `, 종목: ${Array.from({ length: z - a + 1 }, (_, j) => `${a + j + 1}번=${tagOf(a + j)}`).join(" / ")}`}).\n` +
          `각 이미지에 실제로 보이는 내용을 이미지마다 '### 이미지 번호'로 빠짐없이 정리하라: 슬라이드·캡처의 글자(원문 그대로), 수치·조건, 차트면 종목명·봉 주기·패턴·B/S 위치·가격·시간. 보이지 않는 내용은 쓰지 말 것. 분석·평가는 하지 말고 내용만.`;
        const groups = [];
        let i = k;
        while (i < N) {
          const g = []; let u = jsonBytes(noteHead(i, Math.min(N - 1, i + AI_MAX_IMGS))) + 40000;
          while (i < N && g.length < AI_MAX_IMGS && (g.length === 0 || u + small[i].length + 200 <= AI_REQ_LIMIT)) { u += small[i].length + 200; g.push(i); i++; }
          groups.push(g);
        }
        for (let gi = 0; gi < groups.length; gi++) {
          const g = groups[gi], a0 = g[0], z0 = g[g.length - 1];
          onBg?.("l-single", `${kindLabel} 중… 이미지 노트 ${gi + 1}/${groups.length}묶음(${a0 + 1}~${z0 + 1}번)`);
          const r = await claude("이미지 내용 정리 담당. 이미지에 실제로 보이는 내용만 빠짐없이 옮기고 추측하지 않는다.",
            [...g.map(j => imgBlock(small[j])), { type: "text", text: noteHead(a0, z0) }], 12000, undefined, AI_MODEL, AI_EFFORT);
          notes += `${notes ? "\n\n" : ""}${r.trim()}`;
        }
        onBg?.("l-single", `${kindLabel} 중… ${isDoc ? "본 정리" : "본 분석"}`);
      }
      const content = [...small.slice(0, k).map(imgBlock), { type: "text", text: mainText(k, notes) }];
      const result = await claudeFull(sysMain, content, 32000, AI_MODEL, AI_EFFORT);   // 잘림 방지(한도 상향 + 잘리면 재시도)
      const simMatch = result.match(/SIMILAR:\[([\d,\s]*)\]/);
      const lecMatch = result.match(/LECTURE:\s*(\d+)/);
      const analysisText = result.replace(/\n?LECTURE:\s*\d+\s*/g, '').replace(/\n?SIMILAR:\[[\d,\s]*\]\s*$/, '').trim();
      const recId = lecMatch ? parseInt(lecMatch[1]) : null;
      setRecLectureId(recId);
      // 백그라운드 자동 저장: 페이지를 나가거나 다른 종목을 열어도 원래 대상에 저장되어 유실되지 않음.
      // 추천 강의 ID는 숨김 마커로 함께 저장해 새로고침 후에도 추천 버튼이 복원되게 함.
      try {
        const toSave = withLec(analysisText, recId);
        await sbPatchLive(target.id, { ai_analysis: toSave });
        setLTrades(p => p.map(t => t.id === target.id ? { ...t, aiAnalysis: toSave } : t));
        setSelected(s => (s && s.id === target.id ? { ...s, aiAnalysis: toSave } : s));
      } catch (e) { setFeedback(`⚠️ 저장 실패(분석은 완료): ${e.message}`); }
      const sims = isDoc ? []
        : simMatch
          ? pastArr.filter(t => { const ids = simMatch[1].split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n)); return ids.includes(t.id); })
          : calcSimilar(target, lTrades);
      setSimilarTrades(sims);
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setAiLoading(false); onBg?.("l-single", null);
  };

  const iStyle = { width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "8px 10px", fontSize: 13, boxSizing: "border-box" };

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 16, alignItems: "center", flexWrap: "wrap" }}>
        <button onClick={() => { window.history.replaceState({ ...(window.history.state || {}), liveView: "list", liveId: undefined }, ""); if (selected) scrollTargetRef.current = `live-row-${selected.id}`; setView("list"); setSelected(null); setFeedback(""); }}
          style={{ padding: "5px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, background: view === "list" && !selected ? "#e74c3c" : "#2a2d3a", color: view === "list" && !selected ? "#fff" : "#aaa" }}>
          📋 목록 ({lTrades.length})
        </button>
        <button onClick={() => setGroupByDate(p => !p)}
          style={{ padding: "4px 10px", background: groupByDate ? "#e74c3c" : "#2a2d3a", border: "none", color: groupByDate ? "#fff" : "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>📅 날짜별</button>
        {view === "list" && !selected && (
          <input type="date" onChange={e => {
            const v = e.target.value;
            if (!v) return;
            setGroupByDate(true);
            setScrollToDate(v);
            e.target.value = "";
          }}
            style={{ background: "#2a2d3a", border: "none", borderRadius: 5, color: "#aaa", padding: "4px 8px", fontSize: 12, colorScheme: "dark", cursor: "pointer" }}
            title="날짜로 이동" />
        )}
        <button onClick={() => { if (view === "add") return; window.history.pushState({ ...(window.history.state || {}), liveView: "add", liveId: undefined }, ""); setView("add"); setSelected(null); setFeedback(""); setForm({ title: "", stock: "", date: "", textContent: "", images: [], category: "" }); }}
          style={{ padding: "5px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, background: view === "add" ? "#e74c3c" : "#2a2d3a", color: view === "add" ? "#fff" : "#aaa" }}>
          추가
        </button>
        <button onClick={reload} style={{ marginLeft: "auto", padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>🔄</button>
      </div>

      {loading && <div style={{ color: "#555", padding: 40, textAlign: "center" }}>로딩 중...</div>}

      {!loading && view === "add" && (
        <div style={box}>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10, marginBottom: 10 }}>
            <div>
              <div style={label11}>제목</div>
              <input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="제목 (예: 눌림목 매매)" style={iStyle} />
            </div>
            <div>
              <div style={label11}>날짜</div>
              <input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} style={{ ...iStyle, colorScheme: "dark" }} />
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={label11}>종목명 (선택, 콤마로 여러 종목 입력 가능)</div>
            <input value={form.stock} onChange={e => setForm(f => ({ ...f, stock: e.target.value }))} placeholder="예: 삼성전자, SK하이닉스" style={iStyle} />
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={label11}>분류</div>
            <select value={form.category || ""} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} style={{ ...iStyle, colorScheme: "dark" }}>
              <option value="">일반 실전매매</option>
              <option value="강의">📚 강의 (모든 매매일지 AI 분석 레퍼런스로 활용)</option>
              <option value="시황">📰 시황·요약 (테마맵·시장 정리 — 매매 차트로 쓰지 않음)</option>
            </select>
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={label11}>카카오톡 내용 (Ctrl+V — [용]으로 시작하는 메시지만 자동 추출)</div>
            <textarea
              value={form.textContent}
              onChange={e => setForm(f => ({ ...f, textContent: e.target.value }))}
              onPaste={e => {
                const text = e.clipboardData?.getData("text");
                if (text) {
                  e.preventDefault();
                  const filtered = filterKakaoText(text);
                  if (!filtered) return;
                  const ta = e.target;
                  const start = ta.selectionStart ?? ta.value.length;
                  const end = ta.selectionEnd ?? ta.value.length;
                  const next = ta.value.slice(0, start) + filtered + ta.value.slice(end);
                  setForm(f => ({ ...f, textContent: next }));
                  requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = start + filtered.length; });
                }
              }}
              placeholder="카카오톡 채팅 내용을 붙여넣으세요 (Ctrl+V)..."
              style={{ ...iStyle, minHeight: 120, resize: "vertical", lineHeight: 1.6, textAlign: "left" }}
            />
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={label11}>📷 카톡 스크린샷 → 텍스트 자동 변환 (Ctrl+V 또는 파일선택 — 이미지는 저장 안 됨)</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div tabIndex={0} onPaste={e => handleKakaoPaste(e, "form")} onClick={e => e.currentTarget.focus()}
                style={{ padding: "7px 14px", background: "#2a2d3a", border: "1px dashed #f0b232", borderRadius: 8, cursor: "text", fontSize: 12, color: "#aaa", outline: "none" }}>
                🖼️ Ctrl+V로 카톡 캡처 붙여넣기
              </div>
              <label style={{ padding: "7px 14px", background: "#2a2d3a", border: "1px solid #3a3d4a", borderRadius: 8, cursor: "pointer", fontSize: 12, color: "#aaa" }}>
                📎 파일선택
                <input type="file" accept="image/*" multiple style={{ display: "none" }} onChange={e => { handleKakaoShots(Array.from(e.target.files), "form"); e.target.value = ""; }} />
              </label>
              {kakaoLoading && <span style={{ fontSize: 12, color: "#f0b232" }}>⏳ 텍스트 변환 중...</span>}
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={label11}>차트 이미지 (Ctrl+V 또는 파일선택 — 복수 가능)</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div ref={imgPasteRef} tabIndex={0} onPaste={e => handlePasteImg(e, "form")} onClick={() => imgPasteRef.current?.focus()}
                style={{ padding: "7px 14px", background: "#2a2d3a", border: "1px dashed #4f8ef7", borderRadius: 8, cursor: "pointer", fontSize: 12, color: "#aaa", outline: "none" }}>
                🖼️ Ctrl+V로 이미지 붙여넣기
              </div>
              <label style={{ padding: "7px 14px", background: "#2a2d3a", border: "1px solid #3a3d4a", borderRadius: 8, cursor: "pointer", fontSize: 12, color: "#aaa" }}>
                📎 파일 선택
                <input type="file" accept="image/*" multiple style={{ display: "none" }}
                  onChange={e => { Array.from(e.target.files).forEach(f => handleAddImage(f, "form")); e.target.value = ""; }} />
              </label>
              {form.images.length > 0 && <span style={{ fontSize: 12, color: "#555" }}>{form.images.length}장</span>}
            </div>
            <ImgGrid images={form.images}
              onRemove={i => setForm(f => ({ ...f, images: f.images.filter((_, j) => j !== i) }))}
              onReorder={arr => setForm(f => ({ ...f, images: arr }))}
              stockOpts={stockList(form.stock)}
              onTag={(i, s) => setForm(f => ({ ...f, images: f.images.map((im, j) => j === i ? { ...im, s } : im) }))} />
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <button onClick={handleSave} style={{ padding: "8px 20px", background: "#e74c3c", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>저장</button>
            {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
          </div>
        </div>
      )}

      {!loading && view === "list" && !selected && (() => {
        const matcher = makeMatcher(search);
        const isLec = (t) => t.category === "강의";
        const isMkt = (t) => t.category === "시황";
        const byCat = catView === "lecture" ? lTrades.filter(isLec) : catView === "market" ? lTrades.filter(isMkt) : catView === "trade" ? lTrades.filter(isLiveTradeEntry) : lTrades;
        const list = matcher ? byCat.filter(t => matcher(`${t.textContent || ""} ${t.title || ""} ${t.stock || ""}`)) : byCat;
        const terms = searchTerms(search);
        const nLec = lTrades.filter(isLec).length, nMkt = lTrades.filter(isMkt).length;
        const searchBox = (
          <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
            {[["all", `전체 ${lTrades.length}`], ["lecture", `📚 강의 ${nLec}`], ["market", `📰 시황 ${nMkt}`], ["trade", `매매 ${lTrades.length - nLec - nMkt}`]].map(([v, label]) => (
              <button key={v} onClick={() => pickCat(v)}
                style={{ padding: "4px 12px", borderRadius: 14, cursor: "pointer", fontSize: 12, fontWeight: catView === v ? 700 : 400,
                  background: catView === v ? (v === "lecture" ? "#2e7d32" : v === "market" ? "#b7791f" : "#4f8ef7") : "#1a1d27", color: catView === v ? "#fff" : "#aaa",
                  border: `1px solid ${catView === v ? "transparent" : "#2a2d3a"}` }}>{label}</button>
            ))}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="🔍 카톡 원문 검색 (띄어쓰기 그대로, and/or 연산)"
              style={{ flex: 1, background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "7px 10px", fontSize: 13, boxSizing: "border-box" }} />
            {search && <button onClick={() => setSearch("")} style={{ padding: "6px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 6, cursor: "pointer", fontSize: 12 }}>✕</button>}
            {matcher && <span style={{ fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>{list.length}건</span>}
          </div>
          </>
        );
        if (lTrades.length === 0) return <div style={{ color: "#555", marginTop: 40, textAlign: "center" }}>실전매매 기록 없음</div>;
        const matchedSnippet = (t) => {
          // 검색 시: 매칭된 첫 위치 주변 원문 발췌 + 하이라이트
          const txt = t.textContent || "";
          if (matcher && terms.length && txt) {
            const low = txt.toLowerCase();
            let pos = -1;
            for (const term of terms) { const p = low.indexOf(term.toLowerCase()); if (p >= 0 && (pos < 0 || p < pos)) pos = p; }
            if (pos >= 0) {
              const start = Math.max(0, pos - 20);
              const snip = (start > 0 ? "…" : "") + txt.slice(start, pos + 90) + (pos + 90 < txt.length ? "…" : "");
              return highlightText(snip, terms);
            }
          }
          return (t.summary || txt).slice(0, 70) + ((t.summary || txt).length > 70 ? "..." : "");
        };
        const TradeRow = (t) => (
          <div key={t.id} id={`live-row-${t.id}`} onClick={() => openDetail(t)}
            style={{ ...box, cursor: "pointer", scrollMarginTop: isMobile ? 90 : 50 }}
            onMouseEnter={e => e.currentTarget.style.borderColor = "#e74c3c"}
            onMouseLeave={e => e.currentTarget.style.borderColor = "#2a2d3a"}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {t.category === "강의" && <span style={{ background: "#2e7d32", color: "#fff", fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 3 }}>📚 강의</span>}
              {t.category === "시황" && <span style={{ background: "#b7791f", color: "#fff", fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 3 }}>📰 시황</span>}
              <span style={{ fontWeight: 700 }}>{t.title || t.stock || "제목 없음"}</span>
              {!groupByDate && <span style={{ fontSize: 12, color: "#666" }}>{t.date}</span>}
              {t.images?.length > 0 && <span style={{ fontSize: 11, color: "#555" }}>🖼️ {t.images.length}장</span>}
              {t.aiAnalysis && <span style={{ fontSize: 11, color: "#8e44ad" }}>🤖</span>}
            </div>
            {t.stock && (
              <div style={{ marginTop: 4, display: "flex", flexWrap: "wrap", gap: 4 }}>
                {t.stock.split(",").map(s => s.trim()).filter(Boolean).map((s, i) => (
                  <span key={i} style={{ fontSize: 11, background: "#1e2130", border: "1px solid #2a2d3a", borderRadius: 10, padding: "1px 8px", color: "#8abeee" }}>{s}</span>
                ))}
              </div>
            )}
            {(t.summary || t.textContent) && (
              <div style={{ marginTop: 5, fontSize: 12, color: "#666", textAlign: "left" }}>
                {matchedSnippet(t)}
              </div>
            )}
          </div>
        );

        if (list.length === 0) return <div>{searchBox}<div style={{ color: "#555", marginTop: 30, textAlign: "center" }}>{matcher ? "검색 결과 없음" : "이 분류에 기록 없음"}</div></div>;
        if (!groupByDate) return <div>{searchBox}<div style={{ display: "grid", gap: 8 }}>{list.map(TradeRow)}</div></div>;
        const grouped = list.reduce((acc, t) => { const d = t.date || "날짜없음"; (acc[d] = acc[d] || []).push(t); return acc; }, {});
        const sortedDates = [...new Set(list.map(t => t.date || "날짜없음"))];
        return (
          <div style={{ display: "grid", gap: 4 }}>
            {searchBox}
            {sortedDates.map(date => (
              <div key={date} id={`date-sec-${date}`} style={{ scrollMarginTop: isMobile ? 90 : 50 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 2px", borderBottom: "1px solid #2a2d3a", marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: "#e74c3c" }}>📅 {date}</span>
                  <span style={{ fontSize: 11, color: "#555" }}>{grouped[date].length}건</span>
                </div>
                <div style={{ display: "grid", gap: 6, marginBottom: 10 }}>{grouped[date].map(TradeRow)}</div>
              </div>
            ))}
          </div>
        );
      })()}

      {!loading && view === "detail" && selected && (() => {
        const idx = lTrades.findIndex(t => t.id === selected.id);
        return (
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
              <button onClick={() => { scrollTargetRef.current = `live-row-${selected.id}`; setView("list"); setSelected(null); setFeedback(""); setSimilarTrades([]); }}
                style={{ background: "none", border: "none", color: "#e74c3c", cursor: "pointer", fontSize: 13 }}>← 목록</button>
              <span style={{ flex: 1 }} />
              <button onClick={() => idx > 0 && openDetail(lTrades[idx - 1])} disabled={idx <= 0}
                style={{ padding: "3px 10px", background: idx > 0 ? "#2a2d3a" : "#1a1d27", border: "none", color: idx > 0 ? "#aaa" : "#444", borderRadius: 5, cursor: idx > 0 ? "pointer" : "default", fontSize: 12 }}>◀ 이전</button>
              <span style={{ fontSize: 12, color: "#555" }}>{idx + 1} / {lTrades.length}</span>
              <button onClick={() => idx < lTrades.length - 1 && openDetail(lTrades[idx + 1])} disabled={idx >= lTrades.length - 1}
                style={{ padding: "3px 10px", background: idx < lTrades.length - 1 ? "#2a2d3a" : "#1a1d27", border: "none", color: idx < lTrades.length - 1 ? "#aaa" : "#444", borderRadius: 5, cursor: idx < lTrades.length - 1 ? "pointer" : "default", fontSize: 12 }}>다음 ▶</button>
            </div>

            {!editTrade ? (
              <div style={box}>
                {/* 헤더: 종목/날짜/수정/삭제 */}
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 18, fontWeight: 700 }}>{selected.title || selected.stock || "제목 없음"}</span>
                  <span style={{ fontSize: 13, color: "#666" }}>{selected.date}</span>
                  {selected.title && selected.stock && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      {selected.stock.split(",").map(s => s.trim()).filter(Boolean).map((s, i) => (
                        <span key={i} style={{ fontSize: 11, background: "#1e2130", border: "1px solid #2a2d3a", borderRadius: 10, padding: "1px 8px", color: "#8abeee" }}>{s}</span>
                      ))}
                    </div>
                  )}
                  <button onClick={() => { if (editTrade) return; window.history.pushState({ ...(window.history.state || {}), liveView: "edit", liveId: selected.id }, ""); setEditForm({ ...selected }); setEditTrade(true); setFeedback(""); setDeleteConfirmId(null); }}
                    style={{ marginLeft: "auto", padding: "4px 10px", background: "#2a2d3a", border: "none", color: "#aaa", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>수정</button>
                  {deleteConfirmId === selected.id ? (
                    <>
                      <span style={{ fontSize: 12, color: "#e74c3c" }}>삭제하시겠습니까?</span>
                      <button onClick={() => handleDelete(selected.id)} style={{ padding: "4px 10px", background: "#e74c3c", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>확인</button>
                      <button onClick={() => setDeleteConfirmId(null)} style={{ padding: "4px 10px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>취소</button>
                    </>
                  ) : (
                    <button onClick={() => setDeleteConfirmId(selected.id)} style={{ padding: "4px 10px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>🗑️ 삭제</button>
                  )}
                </div>

                {/* 슬라이드쇼 — 고정 높이, 이미지 가운데 */}
                {selected.images?.length > 0 && (
                  <div style={{ position: "relative", background: "#0f1117", borderRadius: 8, overflow: "hidden", height: 500, display: "flex", alignItems: "center", justifyContent: "center", marginBottom: 14 }}>
                    <img
                      key={imgIdx}
                      src={`data:image/jpeg;base64,${selected.images[Math.min(imgIdx, selected.images.length - 1)]?.d}`}
                      alt="chart"
                      onLoad={e => {
                        const { naturalWidth: w, naturalHeight: h } = e.target;
                        setImgScale(w < 400 && h < 300 ? 2 : 1);
                      }}
                      style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", transform: imgScale > 1 ? `scale(${imgScale})` : "none", transition: "transform 0.2s" }}
                    />
                    {(() => { const tag = selected.images[Math.min(imgIdx, selected.images.length - 1)]?.s; return tag ? (
                      <span style={{ position: "absolute", top: 8, left: 8, background: "rgba(18,48,26,0.85)", color: "#8ee0a0", border: "1px solid #2e7d32", borderRadius: 4, fontSize: 11, padding: "2px 8px" }}>📌 {tag}</span>
                    ) : null; })()}
                    {selected.images.length > 1 && (
                      <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 10px", background: "rgba(0,0,0,0.6)" }}>
                        <button onClick={() => { setImgIdx(p => Math.max(0, p - 1)); setImgScale(1); }} disabled={imgIdx === 0}
                          style={{ background: "none", border: "none", color: imgIdx > 0 ? "#fff" : "#444", cursor: imgIdx > 0 ? "pointer" : "default", fontSize: 18, padding: "0 8px" }}>◀</button>
                        <span style={{ fontSize: 12, color: "#ccc" }}>{imgIdx + 1} / {selected.images.length}</span>
                        <button onClick={() => { setImgIdx(p => Math.min(selected.images.length - 1, p + 1)); setImgScale(1); }} disabled={imgIdx >= selected.images.length - 1}
                          style={{ background: "none", border: "none", color: imgIdx < selected.images.length - 1 ? "#fff" : "#444", cursor: imgIdx < selected.images.length - 1 ? "pointer" : "default", fontSize: 18, padding: "0 8px" }}>▶</button>
                      </div>
                    )}
                  </div>
                )}

                {/* 요약/전체 탭 */}
                <div style={{ marginBottom: 16 }}>
                  <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                    {[["summary", "요약"], ["full", "전체"]].map(([key, label]) => (
                      <button key={key} onClick={() => setContentTab(key)}
                        style={{ padding: "4px 14px", borderRadius: 5, border: "none", cursor: "pointer", fontSize: 12, background: contentTab === key ? "#e74c3c" : "#2a2d3a", color: contentTab === key ? "#fff" : "#aaa" }}>{label}</button>
                    ))}
                  </div>

                  {contentTab === "summary" && (
                    <div>
                      {selected.summary ? (
                        <div>
                          <div style={val14}>{selected.summary}</div>
                          <button onClick={async () => {
                            try {
                              await sbPatchLive(selected.id, { summary: null });
                              const updated = { ...selected, summary: null };
                              setSelected(updated); setLTrades(p => p.map(t => t.id === selected.id ? updated : t));
                            } catch (e) { setFeedback(`❌ ${e.message}`); }
                          }} style={{ marginTop: 6, padding: "2px 8px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 4, cursor: "pointer", fontSize: 11 }}>삭제</button>
                        </div>
                      ) : aiSummary ? (
                        <div>
                          <div style={val14}>{aiSummary}</div>
                          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                            <button onClick={saveSummary} style={{ padding: "4px 12px", background: "#4f8ef7", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>💾 저장</button>
                            <button onClick={() => setAiSummary("")} style={{ padding: "4px 10px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>초기화</button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <button onClick={generateSummary} disabled={summaryLoading}
                            style={{ padding: "8px 18px", background: summaryLoading ? "#333" : "#e74c3c", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer", fontSize: 13, alignSelf: "flex-start" }}>
                            {summaryLoading ? "생성 중..." : "🤖 AI 요약 생성"}
                          </button>
                          <div style={{ fontSize: 12, color: "#555" }}>텍스트 내용을 AI로 요약합니다.</div>
                        </div>
                      )}
                    </div>
                  )}

                  {contentTab === "full" && (
                    <div style={{ ...val14, maxHeight: "224px", overflowY: "auto" }}>
                      {selected.textContent ? (search.trim() ? highlightText(selected.textContent, searchTerms(search)) : selected.textContent) : <span style={{ color: "#555" }}>내용 없음</span>}
                    </div>
                  )}
                </div>

                {/* AI 분석 섹션 */}
                {selected.aiAnalysis && (
                  <div style={{ marginBottom: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                      <span style={label11}>🤖 AI 분석 (저장됨)</span>
                      <button onClick={async () => {
                        try {
                          await sbPatchLive(selected.id, { ai_analysis: null });
                          const updated = { ...selected, aiAnalysis: null };
                          setSelected(updated); setLTrades(p => p.map(t => t.id === selected.id ? updated : t)); setRecLectureId(null);
                          setFeedback("✅ AI 분석 삭제됨");
                        } catch (e) { setFeedback(`❌ ${e.message}`); }
                      }} style={{ padding: "2px 8px", background: "#3a1a1a", border: "none", color: "#e74c3c", borderRadius: 4, cursor: "pointer", fontSize: 11 }}>삭제</button>
                    </div>
                    <div style={{ ...val14, background: "#1a1330", border: "1px solid #8e44ad", whiteSpace: "normal" }}><MD text={stripLec(selected.aiAnalysis)} /></div>
                    {recLectureId && (() => {
                      const rec = techniques.find(t => t.id === recLectureId);
                      if (!rec) return null;
                      const li = techniques.findIndex(t => t.id === recLectureId);
                      return (
                        <button onClick={() => onOpenLecture?.(recLectureId)}
                          style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "9px 12px", background: "#12301a", border: "1px solid #2e7d32", borderRadius: 8, color: "#8ee0a0", cursor: "pointer", fontSize: 13, textAlign: "left" }}>
                          <span style={{ fontSize: 15 }}>📚</span>
                          <span style={{ fontWeight: 600 }}>추천 강의{li >= 0 && li < 51 ? ` ${li + 1}강` : ""}: {rec.name}</span>
                          <span style={{ marginLeft: "auto", color: "#4caf50" }}>보러가기 →</span>
                        </button>
                      );
                    })()}
                  </div>
                )}
                <div style={{ marginTop: 4 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 12, color: "#8e44ad", fontWeight: 600 }}>🤖 AI 분석</span>
                    <button onClick={analyzeDetail} disabled={aiLoading}
                      style={{ padding: "3px 12px", background: aiLoading ? "#333" : "#8e44ad", color: "#fff", border: "none", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>
                      {aiLoading ? "분석 중..." : selected.aiAnalysis ? "재분석" : "분석 시작"}
                    </button>
                    {aiLoading && <span style={{ fontSize: 11, color: "#888" }}>완료 시 자동 저장됩니다. 다른 화면으로 이동해도 됩니다.</span>}
                  </div>
                  {similarTrades.length > 0 && (
                    <div style={{ marginTop: 10, padding: "10px 12px", background: "#12161e", border: "1px solid #2a2d3a", borderRadius: 8 }}>
                      <div style={{ fontSize: 11, color: "#888", marginBottom: 8 }}>📎 AI 선정 유사 실전매매 ({similarTrades.length}건)</div>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {similarTrades.map(t => (
                          <button key={t.id} onClick={() => openDetail(t)}
                            style={{ padding: "4px 12px", background: "#1a2030", border: "1px solid #2a2d3a", borderRadius: 20, cursor: "pointer", fontSize: 11, color: "#aaa", whiteSpace: "nowrap" }}>
                            {t.date} / {t.stock}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                {feedback && <div style={{ marginTop: 8, fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</div>}
              </div>
            ) : (
              <div style={box}>
                <div style={{ fontSize: 14, fontWeight: 600, color: "#aaa", marginBottom: 10 }}>수정 중: {editForm.title || editForm.stock}</div>
                <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 10, marginBottom: 10 }}>
                  <div>
                    <div style={label11}>제목</div>
                    <input value={editForm.title || ""} onChange={e => setEditForm(f => ({ ...f, title: e.target.value }))} placeholder="제목 (예: 눌림목 매매)" style={iStyle} />
                  </div>
                  <div>
                    <div style={label11}>날짜</div>
                    <input type="date" value={editForm.date || ""} onChange={e => setEditForm(f => ({ ...f, date: e.target.value }))} style={{ ...iStyle, colorScheme: "dark" }} />
                  </div>
                </div>
                <div style={{ marginBottom: 12 }}>
                  <div style={label11}>종목명 (선택, 콤마로 여러 종목 입력 가능)</div>
                  <input value={editForm.stock || ""} onChange={e => setEditForm(f => ({ ...f, stock: e.target.value }))} placeholder="예: 삼성전자, SK하이닉스" style={iStyle} />
                </div>
                <div style={{ marginBottom: 12 }}>
                  <div style={label11}>분류</div>
                  <select value={editForm.category || ""} onChange={e => setEditForm(f => ({ ...f, category: e.target.value }))} style={{ ...iStyle, colorScheme: "dark" }}>
                    <option value="">일반 실전매매</option>
                    <option value="강의">📚 강의 (모든 매매일지 AI 분석 레퍼런스로 활용)</option>
                    <option value="시황">📰 시황·요약 (테마맵·시장 정리 — 매매 차트로 쓰지 않음)</option>
                  </select>
                </div>
                <div style={{ marginBottom: 12 }}>
                  <div style={label11}>내용 (Ctrl+V로 카카오톡 추가 가능)</div>
                  <textarea
                    value={editForm.textContent || ""}
                    onChange={e => setEditForm(f => ({ ...f, textContent: e.target.value }))}
                    onPaste={e => {
                      const text = e.clipboardData?.getData("text");
                      if (text) {
                        e.preventDefault();
                        const filtered = filterKakaoText(text);
                        if (!filtered) return;
                        const ta = e.target;
                        const start = ta.selectionStart ?? ta.value.length;
                        const end = ta.selectionEnd ?? ta.value.length;
                        const next = ta.value.slice(0, start) + filtered + ta.value.slice(end);
                        setEditForm(f => ({ ...f, textContent: next }));
                        requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = start + filtered.length; });
                      }
                    }}
                    style={{ ...iStyle, minHeight: 120, resize: "vertical", lineHeight: 1.6, textAlign: "left" }}
                  />
                </div>
                <div style={{ marginBottom: 12 }}>
                  <div style={label11}>📷 카톡 스크린샷 → 텍스트 자동 변환 (이미지는 저장 안 됨)</div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div tabIndex={0} onPaste={e => handleKakaoPaste(e, "edit")} onClick={e => e.currentTarget.focus()}
                      style={{ padding: "6px 12px", background: "#2a2d3a", border: "1px dashed #f0b232", borderRadius: 6, cursor: "text", fontSize: 12, color: "#aaa", outline: "none" }}>
                      🖼️ Ctrl+V로 카톡 캡처 붙여넣기
                    </div>
                    <label style={{ padding: "6px 12px", background: "#2a2d3a", border: "1px solid #3a3d4a", borderRadius: 6, cursor: "pointer", fontSize: 12, color: "#aaa" }}>
                      📎 파일선택
                      <input type="file" accept="image/*" multiple style={{ display: "none" }} onChange={e => { handleKakaoShots(Array.from(e.target.files), "edit"); e.target.value = ""; }} />
                    </label>
                    {kakaoLoading && <span style={{ fontSize: 12, color: "#f0b232" }}>⏳ 변환 중...</span>}
                  </div>
                </div>
                <div style={{ marginBottom: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <div style={label11}>차트 이미지</div>
                    <label style={{ fontSize: 12, color: "#4f8ef7", cursor: "pointer" }}>
                      + 파일추가
                      <input type="file" accept="image/*" multiple style={{ display: "none" }}
                        onChange={e => { Array.from(e.target.files).forEach(f => handleAddImage(f, "edit")); e.target.value = ""; }} />
                    </label>
                  </div>
                  <div ref={editImgPasteRef} tabIndex={0} onPaste={e => handlePasteImg(e, "edit")} onClick={() => editImgPasteRef.current?.focus()}
                    style={{ padding: "6px 12px", background: "#2a2d3a", border: "1px dashed #3a3d4a", borderRadius: 6, color: "#555", fontSize: 12, cursor: "pointer", outline: "none", marginBottom: 8 }}>
                    🖼️ Ctrl+V로 이미지 추가
                  </div>
                  <ImgGrid images={editForm.images}
                    onRemove={i => setEditForm(f => ({ ...f, images: f.images.filter((_, j) => j !== i) }))}
                    onReorder={arr => setEditForm(f => ({ ...f, images: arr }))}
                    stockOpts={stockList(editForm.stock)}
                    onTag={(i, s) => setEditForm(f => ({ ...f, images: f.images.map((im, j) => j === i ? { ...im, s } : im) }))} />
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <button onClick={handleEditSave} style={{ padding: "8px 20px", background: "#e74c3c", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer" }}>저장</button>
                  <button onClick={() => { if (selected) histRest("detail", selected.id); setEditTrade(false); setFeedback(""); }} style={{ padding: "8px 14px", background: "#2a2d3a", color: "#aaa", border: "none", borderRadius: 6, cursor: "pointer" }}>취소</button>
                  {feedback && <span style={{ fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</span>}
                </div>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}

// ==================== 통계 탭 ====================
const StatRow = ({ label, v }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0", borderBottom: "1px solid #2a2d3a" }}>
    <span style={{ fontSize: 13, flex: 1, textAlign: "left" }}>{label}</span>
    <span style={{ fontSize: 12, color: "#777" }}>{v.total}건</span>
    <span style={{ fontSize: 12, color: v.wins / v.total >= 0.5 ? "#4caf50" : "#e74c3c" }}>{((v.wins / v.total) * 100).toFixed(0)}%</span>
    <span style={{ fontSize: 13, fontWeight: 600, color: pnlColor(v.pnl) }}>{v.pnl.toLocaleString()}원</span>
  </div>
);

function StatsTab() {
  const [trades, setTrades] = useState([]);
  const [loading, setLoading] = useState(true);
  const [subTab, setSubTab] = useState("overview");
  const [groupMode, setGroupMode] = useState("detail");

  useEffect(() => {
    sbGetTrades().then(rows => { setTrades(rows.map(rowToTrade)); setLoading(false); }).catch(() => setLoading(false));
  }, []);

  // 서브탭도 브라우저 뒤로가기/앞으로가기 지원
  useEffect(() => {
    window.history.replaceState({ ...(window.history.state || {}), statSub: "overview" }, "");
    const handlePop = (e) => { const v = e.state?.statSub; if (v) setSubTab(v); };
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, []);
  const changeSub = (k) => { window.history.pushState({ ...(window.history.state || {}), statSub: k }, ""); setSubTab(k); };

  if (loading) return <div style={{ color: "#555", padding: 40, textAlign: "center" }}>로딩 중...</div>;
  if (!trades.length) return <div style={{ color: "#555", marginTop: 40, textAlign: "center" }}>매매 데이터 없음</div>;

  const scored = trades.filter(t => t.pnlRate !== "" && t.pnlRate != null && t.pnlRate !== undefined);
  const total = scored.length;
  const wins = scored.filter(t => parseFloat(t.pnlRate) > 0).length;
  const totalPnl = trades.reduce((s, t) => s + (parseFloat(t.pnl) || 0), 0);
  const avgRate = total ? (scored.reduce((s, t) => s + (parseFloat(t.pnlRate) || 0), 0) / total).toFixed(2) : "0.00";

  const aggregate = (keyFn) => {
    const m = {};
    scored.forEach(t => {
      const k = keyFn(t);
      if (!m[k]) m[k] = { total: 0, wins: 0, pnl: 0 };
      m[k].total++; if (parseFloat(t.pnlRate) > 0) m[k].wins++; m[k].pnl += parseFloat(t.pnl) || 0;
    });
    return m;
  };

  const SUB_TABS = [
    ["overview", "개요"],
    ["technique", "기법별"],
    ["monthly", "월별"],
    ["weekday", "요일별"],
    ["stock", "종목별"],
  ];

  return (
    <div style={{ color: "#e0e0e0" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 10, marginBottom: 16 }}>
        {[["총 매매", total, "#ddd"], ["승률", `${((wins/total)*100).toFixed(1)}%`, wins/total >= 0.5 ? "#4caf50" : "#e74c3c"],
          ["총 손익", totalPnl.toLocaleString()+"원", pnlColor(totalPnl)], ["평균 수익률", `${avgRate}%`, pnlColor(parseFloat(avgRate))]
        ].map(([l, v, c]) => (
          <div key={l} style={{ ...box, textAlign: "center" }}>
            <div style={{ fontSize: 11, color: "#555", marginBottom: 4 }}>{l}</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: c }}>{v}</div>
          </div>
        ))}
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
        {SUB_TABS.map(([k, lbl]) => (
          <button key={k} onClick={() => changeSub(k)}
            style={{ padding: "5px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, background: subTab === k ? "#4f8ef7" : "#2a2d3a", color: subTab === k ? "#fff" : "#aaa" }}>{lbl}</button>
        ))}
      </div>

      {subTab === "overview" && (() => {
        const recent = [...trades].sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.id - a.id).slice(0, 10);
        return (
          <div style={box}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>최근 매매 10건</div>
            {recent.map(t => (
              <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0", borderBottom: "1px solid #2a2d3a" }}>
                <span style={{ fontSize: 12, color: "#666", width: 80 }}>{t.date}</span>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{t.stock}</span>
                {t.technique && <span style={{ background: categoryColor(t.technique), fontSize: 11, padding: "2px 7px", borderRadius: 4, color: "#fff" }}>{t.technique}</span>}
                <span style={{ marginLeft: "auto", fontSize: 13, fontWeight: 600, color: pnlColor(parseFloat(t.pnlRate)) }}>{parseFloat(t.pnlRate) > 0 ? "+" : ""}{t.pnlRate}%</span>
              </div>
            ))}
          </div>
        );
      })()}

      {subTab === "technique" && (() => {
        const byTech = aggregate(t => {
          const tech = t.technique || "미분류";
          if (groupMode === "group") return techGroupOf(tech);
          if (groupMode === "timing") return techTimingOf(tech);
          return tech;
        });
        const entries = Object.entries(byTech).sort((a, b) => b[1].pnl - a[1].pnl);
        return (
          <div style={box}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>기법별 통계</div>
              <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                {[["detail", "세부기법"], ["group", "기법군"], ["timing", "진입시점"]].map(([k, lbl]) => (
                  <button key={k} onClick={() => setGroupMode(k)}
                    style={{ padding: "3px 10px", borderRadius: 5, border: "none", cursor: "pointer", fontSize: 11, background: groupMode === k ? "#4f8ef7" : "#2a2d3a", color: groupMode === k ? "#fff" : "#aaa" }}>{lbl}</button>
                ))}
              </div>
            </div>
            {entries.map(([k, v]) => <StatRow key={k} label={k} v={v} />)}
          </div>
        );
      })()}

      {subTab === "monthly" && (() => {
        const byMonth = aggregate(t => (t.date || "").slice(0, 7) || "날짜없음");
        const entries = Object.entries(byMonth).sort((a, b) => b[0].localeCompare(a[0]));
        return (
          <div style={box}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>월별 통계</div>
            {entries.map(([k, v]) => <StatRow key={k} label={k} v={v} />)}
          </div>
        );
      })()}

      {subTab === "weekday" && (() => {
        const byDay = aggregate(t => {
          const d = dayOfWeek(t.date);
          return d === null ? "날짜없음" : DAY_NAMES[d];
        });
        const order = ["월", "화", "수", "목", "금", "토", "일", "날짜없음"];
        const entries = order.filter(k => byDay[k]).map(k => [k, byDay[k]]);
        return (
          <div style={box}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>요일별 통계</div>
            {entries.map(([k, v]) => <StatRow key={k} label={k} v={v} />)}
          </div>
        );
      })()}

      {subTab === "stock" && (() => {
        const byStock = aggregate(t => t.stock || "종목없음");
        const entries = Object.entries(byStock).sort((a, b) => b[1].pnl - a[1].pnl);
        return (
          <div style={box}>
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 12 }}>종목별 통계 (손익순)</div>
            {entries.map(([k, v]) => <StatRow key={k} label={k} v={v} />)}
          </div>
        );
      })()}
    </div>
  );
}

// ==================== 메인 앱 ====================
// ==================== 월간 복기 탭 ====================
function MonthlyReviewTab({ techniques = [], onOpenTrade, onOpenLecture, onBg }) {
  // 매매로 이동했다가 뒤로가기로 복귀하는 경우(reviewReturnScroll 플래그 존재)엔 보던 월을 그대로 복원, 그 외엔 이번 달
  const [month, setMonth] = useState(() => {
    try { if (sessionStorage.getItem("reviewReturnScroll") != null) return sessionStorage.getItem("reviewMonth") || new Date().toISOString().slice(0, 7); } catch { /* 저장소 접근 불가 → 이번 달 */ }
    return new Date().toISOString().slice(0, 7);
  }); // YYYY-MM
  useEffect(() => { try { sessionStorage.setItem("reviewMonth", month); } catch { /* 저장소 접근 불가 — 무시 */ } }, [month]);
  const [trades, setTrades] = useState([]);
  const [lives, setLives] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [saved, setSaved] = useState(null);   // { content, at }
  const [feedback, setFeedback] = useState("");
  const isMobile = useIsMobile();

  useEffect(() => {
    Promise.all([sbGetTrades(), sbGetLiveTrades()])
      .then(([tr, lv]) => { setTrades(tr.map(rowToTrade)); setLives(lv.map(rowToLiveTrade)); setLoading(false); })
      .catch(e => { setFeedback(`❌ 로드 실패: ${e.message}`); setLoading(false); });
  }, []);

  useEffect(() => {
    let alive = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 월이 바뀌면 로컬 캐시를 즉시 보여주고 클라우드본으로 갱신(저장소 동기화)
    setFeedback(""); setSaved(loadReview(month));   // 우선 로컬 캐시 즉시 표시
    (async () => {
      const cloud = await sbGetReview(month);        // 클라우드가 있으면 최신본으로 대체 + 로컬 캐시 갱신
      if (!alive || !cloud) return;
      setSaved(cloud); saveReview(month, cloud.content, cloud.at);
    })();
    return () => { alive = false; };
  }, [month]);

  // 매매로 이동했다가 뒤로가기로 돌아온 경우, 리포트가 렌더된 뒤(=loading 종료) 저장해둔 스크롤 위치 복원
  useEffect(() => {
    if (loading) return;
    let v;
    try { v = sessionStorage.getItem("reviewReturnScroll"); } catch { /* 저장소 접근 불가 → 스크롤 복원 생략 */ }
    if (v == null) return;
    try { sessionStorage.removeItem("reviewReturnScroll"); } catch { /* 저장소 접근 불가 — 무시 */ }
    const y = parseInt(v) || 0;
    const r1 = requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)));
    const tid = setTimeout(() => window.scrollTo(0, y), 150);   // 레이아웃 지연 대비 폴백
    return () => { cancelAnimationFrame(r1); clearTimeout(tid); };
  }, [loading]);

  const shiftMonth = (delta) => {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };

  // 이번 달 데이터 + 계산
  const monthTrades = trades.filter(t => (t.date || "").startsWith(month) && !t.deletedAt);
  const monthLives = lives.filter(t => (t.date || "").startsWith(month) && !t.deletedAt && isLiveTradeEntry(t));   // 강의·시황 제외
  const scored = monthTrades.filter(t => t.pnlRate !== "" && t.pnlRate != null);
  const wins = scored.filter(t => parseFloat(t.pnlRate) > 0).length;
  const principledN = scored.filter(isPrincipledStop).length;   // 원칙에 맞는 손절
  const violationN = scored.filter(isViolationStop).length;     // 원칙 위반(늦은 손절)
  const rawWinRate = scored.length ? Math.round(wins / scored.length * 100) : 0;
  const adjWinRate = scored.length ? Math.round((wins + principledN) / scored.length * 100) : 0;  // 원칙 손절을 성공적 실행으로 보정
  const totalPnl = monthTrades.reduce((s, t) => s + (parseFloat(t.pnl) || 0), 0);
  const analyzedN = monthTrades.filter(t => t.aiAnalysis).length;
  const observeN = monthTrades.filter(isObserveTrade).length;       // 관망(미진입)
  const executedN = monthTrades.length - observeN;                  // 실제 진입 매매

  // 강사 진입 (날짜|종목) 목록(중복 제거, 원본 실전매매 참조 유지)
  const teacherPairs = (() => {
    const seen = new Set(); const out = [];
    monthLives.forEach(L => stockList(L.stock).forEach(s => {
      const key = `${L.date}|${s}`;
      if (seen.has(key)) return; seen.add(key);
      out.push({ date: L.date, stock: s, live: L });
    }));
    return out;
  })();
  const executed = monthTrades.filter(t => !isObserveTrade(t));   // 실제 진입
  const observed = monthTrades.filter(isObserveTrade);            // 관망(미진입)
  const teacherIn = (date, stock) => teacherPairs.some(p => p.date === date && matchStockName(p.stock, stock));
  const iExecuted = (date, stock) => executed.some(t => t.date === date && matchStockName(t.stock, stock));

  // 3그룹 복기 (관망/미인지는 '안 산 것'으로 통합)
  const g1 = executed.filter(t => teacherIn(t.date, t.stock));    // 강사 진입 + 나 실행
  const g3 = executed.filter(t => !teacherIn(t.date, t.stock));   // 강사 미진입 + 나 단독 실행
  const g2 = teacherPairs
    .filter(p => !iExecuted(p.date, p.stock))                     // 강사 진입 + 나 미실행(관망 or 기록없음)
    .map(p => ({ ...p, obs: observed.find(t => t.date === p.date && matchStockName(t.stock, p.stock)) }))
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));

  const generate = async () => {
    if (!monthTrades.length && !monthLives.length) { setFeedback("❌ 이번 달 데이터가 없습니다."); return; }
    setGenerating(true); setFeedback(""); onBg?.("monthly", `${month} 월간복기 생성 중…`);
    try {
      // 기법별 요약
      const byTech = {};
      scored.forEach(t => { const k = t.technique || "미분류"; (byTech[k] = byTech[k] || { n: 0, w: 0, pnl: 0 }); byTech[k].n++; if (parseFloat(t.pnlRate) > 0) byTech[k].w++; byTech[k].pnl += parseFloat(t.pnl) || 0; });
      const techLine = Object.entries(byTech).sort((a, b) => b[1].pnl - a[1].pnl)
        .map(([k, v]) => `${k}: ${v.n}건 승률${Math.round(v.w / v.n * 100)}% 손익${v.pnl.toLocaleString()}`).join(" / ") || "(없음)";
      // 매매 digest(저장된 AI 분석 재활용 → 개별 재분석 비용 없음). 손실은 원칙손절/원칙위반 표기
      const dg = (t) => {
        const a = stripLec(t.aiAnalysis || "");
        const stopTag = isPrincipledStop(t) ? " [원칙손절✓]" : isViolationStop(t) ? ` [원칙위반 손절: 기준 ${stopLimitOf(t.technique)}% 초과]` : "";
        return `[id:${t.id} | ${t.date} ${t.stock} ${t.technique || "-"} 수익률${t.pnlRate}%${stopTag}]${t.reason ? ` 이유:${t.reason.slice(0, 120)}` : ""}${a ? `\n  ▶분석요약: ${a.slice(0, 600)}` : " (AI분석 없음)"}`;
      };
      const byDate = (a, b) => (a.date || "").localeCompare(b.date || "");
      const g1txt = g1.length ? [...g1].sort(byDate).map(dg).join("\n\n") : "(없음)";
      const g3txt = g3.length ? [...g3].sort(byDate).map(dg).join("\n\n") : "(없음)";
      const g2txt = g2.length ? g2.map(p => {
        const mine = p.obs ? `내 기록=관망(id:${p.obs.id})${p.obs.reason ? ` 이유:${p.obs.reason.slice(0, 90)}` : ""}` : "내 기록=없음";
        return `- ${p.date} ${p.stock}${p.live.title ? ` (${p.live.title})` : ""} | ${mine}\n  강사카톡:${(p.live.textContent || "").replace(/\s+/g, " ").slice(0, 200)}`;
      }).join("\n") : "(없음 — 강사가 진입한 종목은 모두 나도 실행함)";
      const techNames = techniques.map((t, i) => `[ID:${t.id}]${i < 51 ? ` ${i + 1}강` : ""} ${t.name}`).join("\n");

      const prompt =
        `[이번 달: ${month}] 실행 매매 ${executedN}건 + 관망(미진입) ${observeN}건 = 기록 ${monthTrades.length}건, 채점가능 ${scored.length}건, 승률 ${rawWinRate}%, 보정승률(원칙손절 반영) ${adjWinRate}%, 총손익 ${totalPnl.toLocaleString()}원(괄호숫자=만원)\n` +
        `※ [승률 보정 원칙] 손실이라도 '원칙에 맞는 손절'(기법별 허용 손절폭 이내 — 예: 상따는 -2% 이내)은 규율을 지킨 좋은 실행이므로 실패로 보지 말 것. 반대로 기준을 초과한 손실은 '원칙 위반(늦은/깊은 손절)'로 개선 대상이다. 이번 달 원칙손절 ${principledN}건 / 원칙위반 ${violationN}건. 손실 매매는 digest의 [원칙손절✓]/[원칙위반...] 표기를 근거로 '원칙대로 끊었는지 vs 늦게 끊었는지'로 구분해 평가하고, 원칙위반 손절을 집중적으로 지적할 것. 보정승률로 '실행 규율'을, 원승률·손익으로 '결과'를 함께 언급.\n` +
        `[기법별] ${techLine}\n\n` +
        `아래처럼 매매를 강사 진입 여부 × 내 실행 여부로 3그룹으로 나눴다. (관망이든 아예 미인지든 '내가 안 산 것'은 그룹2로 통합)\n\n` +
        `[그룹1: 강사도 진입 + 나도 실행] ${g1.length}건 — 저장된 분석의 정답매매/개선점 포함\n${g1txt}\n\n` +
        `[그룹2: 강사는 진입, 나는 미실행(관망 or 미인지)] ${g2.length}건 — 강사 당일 카톡 발췌\n${g2txt}\n\n` +
        `[그룹3: 강사는 미진입, 나만 단독 실행] ${g3.length}건\n${g3txt}\n\n` +
        `[강의록 목록]\n${techNames || "(없음)"}\n\n` +
        `위 데이터로 한 달 매매를 종합 복기하라. 반드시 실제 매매 날짜·종목을 구체적으로 인용하고, 일반론은 금지.\n` +
        `[매매 인용 규칙] 특정 매매를 예시로 콕 집어 언급할 때는 그 종목명을 반드시 \`[YYYY-MM-DD 종목명](t:ID)\` 형식의 링크로 표기(ID는 위 각 항목 맨앞 id 값). 예: [2026-05-14 코스모로보틱스](t:123). 링크는 예시로 지목하는 첫 언급에만 쓰고 남발하지 말 것. 그룹2에서 내 id가 없는(기록없음) 종목은 링크 없이 종목명만 쓸 것.\n` +
        `마크다운으로 아래 순서:\n` +
        `## 1. 한 달 총평 (수치·기법 편중·3그룹 분포·전반 경향)\n` +
        `## 2. 반복되는 미흡·실수 패턴 (그룹을 가로질러 이 달에 되풀이된 공통 실수 — 예: 손절 지연, 조급한 진입, 특정 기법 편중, 진입 자리를 반복해서 관망 등. 반드시 개별 매매를 2건 이상 인용해 '왜 반복되는지'까지)\n` +
        `## 3. 강사도 진입 + 나도 실행 [그룹1] — 교본 대비 내 진입/청산이 어땠는지, 정답매매 vs 실제매매의 공통 갭(타이밍·손절·물량)\n` +
        `## 4. 강사 진입 + 나는 미실행 [그룹2] — 강사는 샀는데 나는 못/안 산 종목들. 왜 안 샀는지(관망 사유 포함)·진입 자리였는지·다음엔 무엇을 보고 잡을지\n` +
        `## 5. 강사 미진입 + 나만 단독 실행 [그룹3] — 강사 없이 독자 진입한 매매의 근거가 강의록에 부합했는지, 성과/리스크(무리한 진입은 아니었는지)\n` +
        `## 6. 다음 달 개선 액션 (3~5개, 바로 실행 가능한 체크리스트로. 위 2번의 반복 실수를 직접 겨냥할 것)\n\n` +
        `※ 응답 맨 끝에 다른 텍스트 없이 딱 한 줄: LECTURE:id1,id2,id3  (이 달 복기상 다시 보면 가장 도움될 강의 최대 3개. 반드시 위 [강의록 목록]의 [ID:...] 안 숫자를 그대로 쓸 것 — '강 번호'가 아니라 ID값. 없으면 이 줄 생략)`;

      // 긴 리포트: 출력 한도 32000, 그래도 잘리면 한도 2배로 1회 재시도(11월 복기가 16000에서 잘려 저장된 문제)
      const result = await claudeFull(
        "주식 단기매매 복기 코치. 한 달치 매매 데이터를 종합해 구체적이고 실행가능한 개선점을 도출한다. 반드시 제공된 실제 매매/강사 데이터에 근거하고, 날짜·종목을 인용하며, 근거 없는 일반론을 쓰지 않는다.",
        prompt, 32000, AI_MODEL, AI_EFFORT);
      const lecMatch = result.match(/LECTURE:\s*([\d,\s]+)/);
      const lecIds = lecMatch ? lecMatch[1].split(",").map(s => parseInt(s.trim())).filter(n => !isNaN(n)).slice(0, 3) : [];
      const body = result.replace(/\n?LECTURE:\s*[\d,\s]+\s*$/, "").trim();
      const rec = { content: withLecs(body, lecIds), at: new Date().toISOString() };
      saveReview(month, rec.content, rec.at); setSaved(rec);
      try { await sbSaveReview(month, rec.content); }   // 클라우드 동기화(기기 간 공유)
      catch { setFeedback("⚠️ 클라우드 저장 실패(로컬엔 저장됨). monthly_reviews 테이블 생성 SQL을 실행해 주세요."); }
    } catch (e) { setFeedback(`❌ ${e.message}`); }
    setGenerating(false); onBg?.("monthly", null);
  };

  const btn = (extra) => ({ padding: "6px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, ...extra });

  return (
    <div style={{ color: "#e0e0e0" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
        <button onClick={() => shiftMonth(-1)} style={btn({ background: "#2a2d3a", color: "#aaa" })}>◀</button>
        <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)}
          style={{ background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "6px 10px", fontSize: 14, colorScheme: "dark" }} />
        <button onClick={() => shiftMonth(1)} style={btn({ background: "#2a2d3a", color: "#aaa" })}>▶</button>
        <button onClick={generate} disabled={generating || loading}
          style={btn({ background: generating ? "#333" : "#8e44ad", color: "#fff", marginLeft: "auto" })}>
          {generating ? "복기 생성 중… (수십 초)" : saved ? "🔄 다시 복기" : "🧠 월간 복기 생성"}
        </button>
      </div>

      {loading ? <div style={{ color: "#555", padding: 40, textAlign: "center" }}>로딩 중...</div> : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2,1fr)" : "repeat(4,1fr)", gap: 10, marginBottom: 14 }}>
            {[["강사O·나 실행", `${g1.length}건`, "#4caf50"], ["강사O·나 미실행", `${g2.length}건`, g2.length ? "#e74c3c" : "#4caf50"],
              ["강사X·나 단독", `${g3.length}건`, g3.length ? "#f39c12" : "#666"], ["AI분석 완료", `${analyzedN}/${monthTrades.length}`, analyzedN === monthTrades.length ? "#4caf50" : "#f39c12"]
            ].map(([l, v, c]) => (
              <div key={l} style={{ ...box, textAlign: "center" }}>
                <div style={{ fontSize: 11, color: "#555", marginBottom: 4 }}>{l}</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: c }}>{v}</div>
              </div>
            ))}
          </div>

          <div style={{ ...box, display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center", marginBottom: 14, fontSize: 12.5, color: "#aaa" }}>
            <span>총손익 <b style={{ color: pnlColor(totalPnl) }}>{totalPnl.toLocaleString()}원</b></span>
            <span>승률 <b style={{ color: "#ddd" }}>{rawWinRate}%</b></span>
            <span title="원칙에 맞는 손절(예: 상따 -2% 이내)을 성공적 실행으로 보정한 승률">보정승률 <b style={{ color: "#8ee0a0" }}>{adjWinRate}%</b> <span style={{ color: "#666" }}>(원칙손절 반영)</span></span>
            <span>손절 규율: <b style={{ color: "#4caf50" }}>원칙 {principledN}</b> / <b style={{ color: "#e74c3c" }}>위반 {violationN}</b></span>
          </div>

          {analyzedN < monthTrades.length && monthTrades.length > 0 && (
            <div style={{ fontSize: 12, color: "#f39c12", marginBottom: 12 }}>
              💡 이번 달 매매 중 {monthTrades.length - analyzedN}건은 아직 AI 분석 전입니다. 매매일지에서 각 매매를 분석해두면 복기 품질이 올라갑니다.
            </div>
          )}

          {g2.length > 0 && (
            <div style={{ ...box, marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10, color: "#e74c3c" }}>🎯 강사는 진입했는데 내가 안 산 종목 ({g2.length}) — 관망/미인지 포함</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {g2.map((p, i) => (
                  <span key={i} title={p.obs ? "관망 기록 있음" : "기록 없음"}
                    style={{ background: "#2a1a1a", border: "1px solid #5a2d2d", borderRadius: 20, padding: "3px 11px", fontSize: 12, color: "#e0a0a0" }}>
                    {p.date?.slice(5)} {p.stock} {p.obs ? "👀" : ""}
                  </span>
                ))}
              </div>
            </div>
          )}

          {feedback && <div style={{ marginBottom: 12, fontSize: 13, color: feedback.startsWith("✅") ? "#4caf50" : "#e74c3c" }}>{feedback}</div>}

          {saved ? (
            <div style={{ ...box }}>
              <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: "#8e44ad" }}>🧠 {month} 월간 복기</span>
                <span style={{ marginLeft: "auto", fontSize: 11, color: "#555" }}>생성 {new Date(saved.at).toLocaleString("ko-KR")}</span>
              </div>
              <div style={{ ...val14, background: "#1a1330", border: "1px solid #8e44ad", whiteSpace: "normal", lineHeight: 1.7 }}><MD text={stripLecs(saved.content)} onTradeLink={onOpenTrade} /></div>
              {(() => {
                // 마커값이 DB id면 그대로, 작은 수면 '강 번호'(index+1)로 해석 — 기존 리포트(강번호 저장) 호환
                const seen = new Set();
                const ids = parseLecs(saved.content)
                  .map(id => techniques.find(t => t.id === id) || (id >= 1 && id <= techniques.length ? techniques[id - 1] : null))
                  .filter(t => t && !seen.has(t.id) && seen.add(t.id));
                if (!ids.length) return null;
                return (
                  <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontSize: 11, color: "#888" }}>📚 이 달 복습 추천 강의</div>
                    {ids.map(rec => {
                      const li = techniques.findIndex(t => t.id === rec.id);
                      return (
                        <button key={rec.id} onClick={() => onOpenLecture?.(rec.id)}
                          style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "9px 12px", background: "#12301a", border: "1px solid #2e7d32", borderRadius: 8, color: "#8ee0a0", cursor: "pointer", fontSize: 13, textAlign: "left" }}>
                          <span style={{ fontSize: 15 }}>📚</span>
                          <span style={{ fontWeight: 600 }}>추천 강의{li >= 0 && li < 51 ? ` ${li + 1}강` : ""}: {rec.name}</span>
                          <span style={{ marginLeft: "auto", color: "#4caf50" }}>보러가기 →</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          ) : !generating && (
            <div style={{ color: "#555", padding: 30, textAlign: "center", ...box }}>
              위 <b>월간 복기 생성</b>을 누르면 이번 달 매매·강사 실전매매·놓친 매매를 종합해 개선점을 정리합니다.
            </div>
          )}
        </>
      )}
    </div>
  );
}

function MainApp({ onLogout }) {
  const [activeTab, setActiveTab] = useState(0);
  const [techniques, setTechniques] = useState([]);
  const [pendingLecture, setPendingLecture] = useState(null);
  const [pendingTradeId, setPendingTradeId] = useState(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [bgTasks, setBgTasks] = useState({});   // 진행 중 분석 작업들 {id: 문구} - 탭 이동해도 유지(App 최상위)
  const setBg = useCallback((id, text) => setBgTasks(p => { const n = { ...p }; if (text) n[id] = text; else delete n[id]; return n; }), []);
  const isMobile = useIsMobile();

  // 강의록으로 크로스탭 이동 (매매일지 분석의 추천 강의 버튼 등)
  const openLecture = (id) => {
    window.history.pushState({ appTab: 3 }, "");
    setActiveTab(3);
    setPendingLecture(id);
  };

  // 매매일지의 특정 매매로 크로스탭 이동 (월간복기 리포트의 예시 링크 등).
  // 별도 히스토리 항목을 push하지 않음 → 이후 openDetail이 push하는 항목이 복기 탭(appTab)을 상속하므로
  // 뒤로가기 '한 번'에 복기 탭으로 복귀. 복귀 시 스크롤 복원을 위해 현재 스크롤 위치를 저장.
  const openTrade = (id) => {
    try { sessionStorage.setItem("reviewReturnScroll", String(window.scrollY)); } catch { /* 저장소 접근 불가 → 스크롤 복원 생략 */ }
    setActiveTab(1);
    setPendingTradeId(id);
  };

  useEffect(() => {
    sbGet("techniques").then(rows => setTechniques(rows.map(rowToTech))).catch(() => {});
  }, []);

  const handleTabChange = (i) => {
    window.history.pushState({ appTab: i }, "");
    setActiveTab(i);
  };

  useEffect(() => {
    window.history.replaceState({ appTab: 0 }, "");
    const handlePop = (e) => {
      if (e.state?.appTab !== undefined) setActiveTab(e.state.appTab);
    };
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, []);

  useEffect(() => {
    const onScroll = () => setShowScrollTop(window.scrollY > 300);
    window.addEventListener("scroll", onScroll);
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div style={{ fontFamily: "sans-serif", background: "#0f1117", minHeight: "100vh", color: "#e0e0e0" }}>
      <div style={{ position: "sticky", top: 0, zIndex: 100, background: "#1a1d27", borderBottom: "1px solid #2a2d3a" }}>
        {/* 모바일: 타이틀 행 */}
        {isMobile && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", borderBottom: "1px solid #2a2d3a" }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: "#fff" }}>📈 매매 시스템</span>
            <button onClick={onLogout} style={{ background: "none", border: "1px solid #3a3d4a", color: "#888", borderRadius: 5, cursor: "pointer", fontSize: 11, padding: "3px 8px" }}>로그아웃</button>
          </div>
        )}
        {/* 탭 바 */}
        <div style={{ display: "flex", alignItems: "center", overflowX: "auto", padding: isMobile ? "0 4px" : "0 20px", scrollbarWidth: "none" }}>
          {!isMobile && <span style={{ fontSize: 15, fontWeight: 700, color: "#fff", padding: "14px 0", marginRight: 20, whiteSpace: "nowrap" }}>📈 매매 시스템</span>}
          {TABS.map((t, i) => (
            <button key={i} onClick={() => handleTabChange(i)}
              style={{ padding: isMobile ? "12px 12px" : "14px 18px", background: "none", border: "none",
                borderBottom: activeTab === i ? "2px solid #4f8ef7" : "2px solid transparent",
                color: activeTab === i ? "#fff" : "#666", cursor: "pointer",
                fontSize: isMobile ? 12 : 14, fontWeight: activeTab === i ? 600 : 400, whiteSpace: "nowrap", flexShrink: 0 }}>{t}</button>
          ))}
          {!isMobile && <button onClick={onLogout} style={{ marginLeft: "auto", background: "none", border: "1px solid #3a3d4a", color: "#888", borderRadius: 5, cursor: "pointer", fontSize: 12, padding: "4px 10px", flexShrink: 0 }}>로그아웃</button>}
        </div>
      </div>
      <div style={{ padding: isMobile ? 12 : 20, maxWidth: 960, margin: "0 auto" }}>
        {activeTab === 0 && <DashboardTab onNavigate={handleTabChange} />}
        {activeTab === 1 && <JournalTab techniques={techniques} onOpenLecture={openLecture} pendingTradeId={pendingTradeId} onPendingTradeConsumed={() => setPendingTradeId(null)} onBg={setBg} />}
        {activeTab === 2 && <StatsTab />}
        {activeTab === 3 && <LectureTab pendingLecture={pendingLecture} onConsumed={() => setPendingLecture(null)} />}
        {activeTab === 4 && <RealTradeTab techniques={techniques} onOpenLecture={openLecture} onBg={setBg} />}
        {activeTab === 5 && <MonthlyReviewTab techniques={techniques} onOpenTrade={openTrade} onOpenLecture={openLecture} onBg={setBg} />}
      </div>
      {showScrollTop && (
        <button onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          title="맨 위로"
          style={{ position: "fixed", right: 20, bottom: 20, width: 44, height: 44, borderRadius: "50%", background: "#4f8ef7", color: "#fff", border: "none", cursor: "pointer", fontSize: 18, boxShadow: "0 2px 8px rgba(0,0,0,0.4)", zIndex: 150 }}>
          ↑
        </button>
      )}
      {/* 진행 중 분석 배너 - App 최상위라 어느 탭에서도 유지. 뷰포트 우측 하단 고정, 여러 작업 동시 표시 */}
      {Object.keys(bgTasks).length > 0 && (
        <div style={{ position: "fixed", right: 12, bottom: 74, zIndex: 200, maxWidth: "min(90vw, 320px)", boxSizing: "border-box", background: "#161a24", border: "1px solid #8e44ad", borderRadius: 12, padding: "9px 14px", boxShadow: "0 4px 16px rgba(0,0,0,0.5)", display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5, color: "#d6b8f0", lineHeight: 1.4 }}>
          {Object.entries(bgTasks).map(([id, text]) => (
            <div key={id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 15, flexShrink: 0 }}>🧠</span>
              <span>{text}<span style={{ color: "#8a8a9a" }}> · 자동 저장(이동해도 계속)</span></span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ==================== 로그인 ====================
// 앱 전체를 Supabase 로그인으로 잠금. 데이터는 RLS로 로그인 사용자만, AI·시세 수집 서버 함수도 세션 확인
// (회원가입은 Supabase 대시보드에서 막고 계정은 대시보드에서만 생성)
function LoginScreen() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr("");
    const { error } = await supa.auth.signInWithPassword({ email: email.trim(), password });
    if (error) setErr(error.message === "Invalid login credentials" ? "이메일 또는 비밀번호가 틀렸습니다" : error.message);
    setBusy(false);
  };
  const inp = { width: "100%", background: "#13151f", border: "1px solid #2a2d3a", borderRadius: 6, color: "#e0e0e0", padding: "10px 12px", fontSize: 14, boxSizing: "border-box" };
  return (
    <div style={{ fontFamily: "sans-serif", background: "#0f1117", minHeight: "100vh", color: "#e0e0e0", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, boxSizing: "border-box" }}>
      <form onSubmit={submit} style={{ width: "100%", maxWidth: 340, background: "#1a1d27", border: "1px solid #2a2d3a", borderRadius: 12, padding: 24, display: "grid", gap: 12 }}>
        <div style={{ fontSize: 17, fontWeight: 700, color: "#fff" }}>📈 매매 시스템</div>
        <div style={{ fontSize: 12, color: "#777" }}>로그인한 기기에서는 계속 유지됩니다.</div>
        <input id="login-email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} placeholder="이메일" style={inp} required />
        <input id="login-password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} placeholder="비밀번호" style={inp} required />
        {err && <div style={{ fontSize: 13, color: "#e74c3c" }}>{err}</div>}
        <button type="submit" disabled={busy}
          style={{ padding: "10px 0", background: busy ? "#2a2d3a" : "#4f8ef7", color: "#fff", border: "none", borderRadius: 6, cursor: busy ? "default" : "pointer", fontSize: 14, fontWeight: 600 }}>
          {busy ? "로그인 중…" : "로그인"}
        </button>
      </form>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState(undefined);   // undefined = 확인 중
  useEffect(() => {
    supa.auth.getSession().then(({ data }) => { setAuthToken(data.session?.access_token); setSession(data.session); });
    // 로그인·로그아웃·토큰 자동 갱신 시 DB 요청 헤더도 교체
    const { data: sub } = supa.auth.onAuthStateChange((_e, s) => { setAuthToken(s?.access_token); setSession(s); });
    return () => sub.subscription.unsubscribe();
  }, []);
  if (session === undefined) return <div style={{ background: "#0f1117", minHeight: "100vh" }} />;
  if (!session) return <LoginScreen />;
  return <MainApp onLogout={() => supa.auth.signOut()} />;
}
