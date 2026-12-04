// 계속 쌓이는 데이터용 공통 불러오기 (Firestore 무료 읽기 한도 대비)
// - 처음엔 오늘 기준 최근 3개월만 실시간 구독
// - loadEarlier(): "이전 데이터 불러오기" 버튼 → 그 이전 3개월씩 추가로 구독
// - ensureMonth('YYYY-MM'): 월 이동으로 불러온 범위보다 예전 달을 보면 그 달만 자동으로 구독
// 3단계 이후 메뉴(회원 결제·출석·수업 기록, 일정, 가계부 등)도 이 함수로 만든다.
//
// 사용 예)
//   const logs = createRangedCollection({ collection: COLLECTIONS.workLogs, onChange: () => render() });
//   logs.start();            // 로그인 후
//   logs.list                // 지금까지 불러온 문서 배열 (중복 제거)
//   logs.reset();            // 로그아웃 시

import { db } from './firebase.js';
import { todayStr } from './ui.js';

const RANGE_STEP_MONTHS = 3;

function shiftMonth(mk, delta) {
  const [y, m] = mk.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabelKo(mk) {
  const [y, m] = mk.split('-').map(Number);
  return `${y}년 ${m}월`;
}

function createRangedCollection({ collection, dateField = 'date', months = RANGE_STEP_MONTHS, onChange = () => {} }) {
  const st = {
    fromMonth: null,        // 이 달(YYYY-MM)부터 오늘 이후까지 빠짐없이 구독 중
    chunks: new Map(),      // 범위 키 → 문서 배열
    loading: new Set(),     // 불러오는 중인 범위 키
    unsubs: [],
    list: []
  };

  function rebuild() {
    const merged = new Map();
    st.chunks.forEach(arr => arr.forEach(d => { if (!merged.has(d.id)) merged.set(d.id, d); }));
    st.list = [...merged.values()];
  }

  function subscribeRange(key, filters) {
    st.loading.add(key);
    const unsub = db.subscribeWhere(collection, filters, list => {
      st.chunks.set(key, list);
      st.loading.delete(key);
      rebuild();
      onChange();
    });
    st.unsubs.push(unsub);
  }

  const api = {
    get list() { return st.list; },
    get fromMonth() { return st.fromMonth; },
    get fromLabel() { return st.fromMonth ? monthLabelKo(st.fromMonth) : ''; },
    get isLoadingEarlier() { return [...st.loading].some(k => k.startsWith('range:')); },

    start() {
      api.reset();
      st.fromMonth = shiftMonth(todayStr().slice(0, 7), -(months - 1));
      st.recentFrom = st.fromMonth;
      subscribeRange('recent', [[dateField, '>=', `${st.fromMonth}-01`]]);
    },

    // 이전 3개월 더 불러오기
    loadEarlier() {
      if (!st.fromMonth || !db.uid) return;
      const prevFrom = st.fromMonth;
      const newFrom = shiftMonth(prevFrom, -months);
      st.fromMonth = newFrom;
      subscribeRange(`range:${newFrom}`, [[dateField, '>=', `${newFrom}-01`], [dateField, '<', `${prevFrom}-01`]]);
      onChange();
    },

    // 그 달 데이터가 아직 없으면 그 달만 불러오기
    ensureMonth(mk) {
      if (!mk || !st.fromMonth || !db.uid) return;
      if (mk >= st.fromMonth) return;
      const key = `month:${mk}`;
      if (st.chunks.has(key) || st.loading.has(key)) return;
      subscribeRange(key, [[dateField, '>=', `${mk}-01`], [dateField, '<', `${shiftMonth(mk, 1)}-01`]]);
    },

    // 그 달 데이터가 빠짐없이 메모리에 있는지 (불러오는 중이면 false)
    hasMonth(mk) {
      if (!mk || !st.fromMonth || api.isMonthLoading(mk)) return false;
      if (st.recentFrom && mk >= st.recentFrom) return st.chunks.has('recent');
      if (st.chunks.has(`month:${mk}`)) return true;
      for (const k of st.chunks.keys()) {
        if (k.startsWith('range:')) {
          const from = k.slice(6);
          if (mk >= from && mk < shiftMonth(from, months)) return true;
        }
      }
      return false;
    },

    isMonthLoading(mk) {
      if (!mk) return false;
      if (st.loading.has(`month:${mk}`)) return true;
      for (const k of st.loading) {
        if (k === 'recent' && mk >= (st.fromMonth || '')) return true;
        if (k.startsWith('range:')) {
          const from = k.slice(6);
          if (mk >= from && mk < shiftMonth(from, months)) return true;
        }
      }
      return false;
    },

    reset() {
      st.unsubs.forEach(u => { try { u(); } catch (e) { /* 이미 해제됨 */ } });
      st.unsubs = [];
      st.chunks = new Map();
      st.loading = new Set();
      st.fromMonth = null;
      st.recentFrom = null;
      st.list = [];
    }
  };
  return api;
}

export { createRangedCollection, shiftMonth, monthLabelKo };
