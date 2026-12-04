// 근무지 메뉴 (근무지 · 주간 시간표 · 근무 기록 · 월별 요약/정산)

import { COLLECTIONS, generateId, normalizeRecord } from './constants.js';
import {
  closeFormModal,
  emitDataChanged,
  escapeHtml,
  formatDateStr,
  openConfirmModal,
  openFormModal,
  parseDateStr,
  showToast,
  todayStr
} from './ui.js';
import { db } from './firebase.js';
import { createRangedCollection } from './rangeLoader.js';
import { activeMenu } from './app.js';

// =========================================================================
// 7-B. WORKPLACES MODULE (2단계 · 근무지 / 근무 시간표 / 근무 기록 / 정산)
//      저장: users/{uid}/workplaces · workShifts · workLogs (+ profile/main 의 customTaskTypes)
// =========================================================================
const WP_TYPES = ['헬스장', '크로스핏·역도 박스', '개인 레슨', '기타'];
const WP_EMPLOYMENT_TYPES = ['프리랜서', '계약직', '정규직'];
const WP_STATUSES = ['근무 중', '종료'];
const WP_PAY_TYPES = [
  { key: 'hourly', label: '시급' },
  { key: 'perSession', label: '수업 1회당 금액' },
  { key: 'monthly', label: '월급' },
  { key: 'percent', label: 'PT 매출의 %(비율)' },
  { key: 'mixed', label: '혼합' }
];
const WP_PAY_FIELDS = {
  hourly: ['hourlyRate'],
  perSession: ['sessionRate'],
  monthly: ['baseSalary'],
  percent: ['revenuePercent'],
  mixed: ['baseSalary', 'hourlyRate', 'sessionRate', 'revenuePercent']
};
const WP_COLOR_NAMES = ['틸 그린', '코발트 블루', '코랄 오렌지', '바이올렛', '머스타드 골드', '로즈 핑크', '스카이 시안', '올리브 라임'];
const DEFAULT_TASK_TYPES = ['PT 수업', '그룹 수업', '데스크·상담', '프로그램 작성', '청소·관리', '기타'];
const DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];
const WEEK_DOW_ORDER = [1, 2, 3, 4, 5, 6, 0];
const TT_HOUR_PX = 48;

const wpData = { workplaces: [], shifts: [], logs: [], profile: null };
const wpUI = {
  tab: 'list',
  detailId: null,
  detailMonth: todayStr().slice(0, 7),
  logMonth: todayStr().slice(0, 7),
  logWorkplace: 'all',
  summaryMonth: todayStr().slice(0, 7),
  weekStart: null,
  quickDate: todayStr()
};

// ---------- 계산·포맷 헬퍼 ----------
function wpColor(idx) {
  const i = Math.min(8, Math.max(1, Number(idx) || 1));
  return { bg: `var(--wp-${i}-bg)`, text: `var(--wp-${i}-text)`, dot: `var(--wp-${i}-dot)` };
}

function timeToMin(t) {
  if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function calcHours(start, end) {
  const s = timeToMin(start);
  const e = timeToMin(end);
  if (s === null || e === null) return 0;
  let diff = e - s;
  if (diff <= 0) diff += 1440; // 자정을 넘기는 근무
  return Math.round((diff / 60) * 100) / 100;
}

function fmtHours(h) {
  const v = Math.round((Number(h) || 0) * 10) / 10;
  return `${v}시간`;
}

function fmtWon(n) {
  return `${Math.round(Number(n) || 0).toLocaleString('ko-KR')}원`;
}

function toNum(v, fallback = 0) {
  const n = parseFloat(v);
  return isNaN(n) || n < 0 ? fallback : n;
}

function addDays(dateStr, n) {
  const d = parseDateStr(dateStr);
  d.setDate(d.getDate() + n);
  return formatDateStr(d);
}

function getWeekStart(dateStr) {
  const d = parseDateStr(dateStr);
  const dow = d.getDay();
  d.setDate(d.getDate() + (dow === 0 ? -6 : 1 - dow));
  return formatDateStr(d);
}

function shiftMonthKey(mk, delta) {
  const [y, m] = mk.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(mk) {
  const [y, m] = mk.split('-');
  return `${y}년 ${Number(m)}월`;
}

function shortDateLabel(ds) {
  return `${ds.slice(5).replace('-', '.')} (${DOW_KO[parseDateStr(ds).getDay()]})`;
}

function shiftValidOn(shift, dateStr) {
  return (!shift.validFrom || dateStr >= shift.validFrom) && (!shift.validTo || dateStr <= shift.validTo);
}

function getWorkplace(id) {
  return wpData.workplaces.find(w => w.id === id) || null;
}

function sortedWorkplaces() {
  return [...wpData.workplaces].sort((a, b) =>
    ((a.status === '종료') - (b.status === '종료')) || ((a.createdAt || 0) - (b.createdAt || 0))
  );
}

function sortShifts(list) {
  return [...list].sort((a, b) =>
    (WEEK_DOW_ORDER.indexOf(Number(a.dayOfWeek)) - WEEK_DOW_ORDER.indexOf(Number(b.dayOfWeek))) ||
    ((timeToMin(a.startTime) || 0) - (timeToMin(b.startTime) || 0))
  );
}

function sortLogsDesc(list) {
  return [...list].sort((a, b) =>
    (b.date || '').localeCompare(a.date || '') || (b.startTime || '').localeCompare(a.startTime || '')
  );
}

function sumHours(logs) {
  return logs.reduce((s, l) => s + (Number(l.hours) || 0), 0);
}

function getTaskTypes() {
  const custom = (wpData.profile && Array.isArray(wpData.profile.customTaskTypes)) ? wpData.profile.customTaskTypes : [];
  return [...DEFAULT_TASK_TYPES, ...custom.filter(t => !DEFAULT_TASK_TYPES.includes(t))];
}

function wpPayTypeLabel(key) {
  return (WP_PAY_TYPES.find(p => p.key === key) || WP_PAY_TYPES[0]).label;
}

function wpPayDescription(wp) {
  const fields = WP_PAY_FIELDS[wp.payType] || [];
  const skipZero = wp.payType === 'mixed';
  const show = (f) => fields.includes(f) && (!skipZero || Number(wp[f]) > 0);
  const parts = [];
  if (show('baseSalary')) parts.push(`월 ${fmtWon(wp.baseSalary)}`);
  if (show('hourlyRate')) parts.push(`시급 ${fmtWon(wp.hourlyRate)}`);
  if (show('sessionRate')) parts.push(`회당 ${fmtWon(wp.sessionRate)}`);
  if (show('revenuePercent')) parts.push(`PT 매출 ${Number(wp.revenuePercent) || 0}%`);
  return parts.join(' + ') || '-';
}

// 정산 방식에 따른 예상 정산 금액 (근무 기록 기준)
function wpEstimate(wp, logs) {
  const hours = sumHours(logs);
  const sessions = logs.reduce((s, l) => s + (Number(l.completedSessions) || 0), 0);
  const revenue = logs.reduce((s, l) => s + (Number(l.ptRevenue) || 0), 0);
  const days = new Set(logs.map(l => l.date)).size;
  const fields = WP_PAY_FIELDS[wp.payType] || [];
  let amount = 0;
  if (fields.includes('baseSalary') && (wp.status !== '종료' || logs.length)) amount += Number(wp.baseSalary) || 0;
  if (fields.includes('hourlyRate')) amount += hours * (Number(wp.hourlyRate) || 0);
  if (fields.includes('sessionRate')) amount += sessions * (Number(wp.sessionRate) || 0);
  if (fields.includes('revenuePercent')) amount += revenue * (Number(wp.revenuePercent) || 0) / 100;
  return { hours, sessions, revenue, days, amount: Math.round(amount) };
}

function nextFreeColorIndex() {
  const used = new Set(wpData.workplaces.map(w => Number(w.colorIndex)));
  for (let i = 1; i <= 8; i++) if (!used.has(i)) return i;
  return (wpData.workplaces.length % 8) + 1;
}

// ---------- 저장 (공통 db 모듈만 사용 · 오프라인에서도 즉시 반영) ----------
function wpPersist(collectionName, data, id = null) {
  const docId = id || data.id || generateId(collectionName);
  db.save(collectionName, { ...data, id: docId }, docId).catch(() => {});
  return docId;
}

function wpBatch(ops) {
  for (let i = 0; i < ops.length; i += 450) {
    db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
  }
}

function addCustomTaskType(name) {
  const t = (name || '').trim();
  if (!t) return null;
  if (getTaskTypes().includes(t)) {
    showToast('이미 있는 업무 종류입니다.');
    return t;
  }
  const profile = wpData.profile || normalizeRecord(COLLECTIONS.profile, {}, 'main');
  const next = { ...profile, customTaskTypes: [...(profile.customTaskTypes || []), t] };
  wpData.profile = next;
  db.save(COLLECTIONS.profile, next, 'main').catch(() => {});
  showToast(`업무 종류 '${t}'을(를) 추가했습니다.`);
  return t;
}

// ---------- 데이터 구독 ----------
// 근무 기록(workLogs)은 계속 쌓이므로 공통 함수(rangeLoader.js)로 최근 3개월만 실시간 구독하고,
// "이전 데이터 불러오기" 버튼으로 3개월씩 더 불러오거나, 예전 달로 이동하면 그 달만 자동으로 불러온다.
// 근무지·시간표·프로필은 개수가 적어서 전체 구독을 유지한다.
const wpLogs = createRangedCollection({
  collection: COLLECTIONS.workLogs,
  onChange: () => { wpData.logs = wpLogs.list; onWorkplaceDataChanged(); }
});

function ensureLogMonthLoaded(mk) {
  wpLogs.ensureMonth(mk);
}

function isLogMonthLoading(mk) {
  return wpLogs.isMonthLoading(mk);
}

function wpMonthLoadingNote(mk) {
  return isLogMonthLoading(mk) ? '<div class="wp-hint" style="margin-bottom:var(--space-3);">이 달의 근무 기록을 불러오는 중입니다…</div>' : '';
}

// "이전 데이터 불러오기" 줄: 지금 몇 월부터 불러왔는지 표시
function wpLoadEarlierBar() {
  if (!wpLogs.fromMonth) return '';
  return `
    <div class="range-bar">
      <span>📂 <b>${escapeHtml(wpLogs.fromLabel)}</b>부터의 근무 기록을 불러왔어요${wpLogs.isLoadingEarlier ? ' · 불러오는 중…' : ''}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-wp-action="load-earlier-logs" ${wpLogs.isLoadingEarlier ? 'disabled' : ''}>이전 데이터 불러오기 (3개월)</button>
    </div>`;
}

function subscribeWorkplaceData() {
  db.subscribe(COLLECTIONS.workplaces, list => { wpData.workplaces = list; onWorkplaceDataChanged(); });
  db.subscribe(COLLECTIONS.workShifts, list => { wpData.shifts = list; onWorkplaceDataChanged(); });
  wpLogs.start();
  db.subscribe(COLLECTIONS.profile, data => { wpData.profile = data; }, 'main');
}

function resetWorkplaceData() {
  wpData.workplaces = [];
  wpData.shifts = [];
  wpData.logs = [];
  wpLogs.reset();
  wpData.profile = null;
  wpUI.detailId = null;
  wpUI.tab = 'list';
  closeFormModal();
}

// 다른 메뉴(일정관리 등)가 근무지·시간표·근무 기록 변경을 알 수 있게 하는 알림 목록
const wpChangeListeners = [];
function addWorkplaceChangeListener(fn) { wpChangeListeners.push(fn); }

function onWorkplaceDataChanged() {
  if (activeMenu === 'workplaces') renderWorkplacesMenu();
  wpChangeListeners.forEach(fn => { try { fn(); } catch (e) { console.error('[workplaces listener]', e); } });
  emitDataChanged();
}

function fieldVal(id) {
  const el = document.getElementById(id);
  return el ? el.value : '';
}

function selectOptions(list, current) {
  return list.map(x => `<option value="${escapeHtml(x)}" ${x === current ? 'selected' : ''}>${escapeHtml(x)}</option>`).join('');
}

function workplaceOptions(currentId) {
  return sortedWorkplaces().map(w =>
    `<option value="${escapeHtml(w.id)}" ${w.id === currentId ? 'selected' : ''}>${escapeHtml(w.name)}${w.status === '종료' ? ' (종료)' : ''}</option>`
  ).join('');
}

function requireWorkplace() {
  if (wpData.workplaces.length) return true;
  showToast('먼저 근무지를 등록해 주세요.');
  openWorkplaceForm();
  return false;
}

// ---------- 근무지 등록·수정 ----------
function openWorkplaceForm(id = null) {
  const wp = id ? getWorkplace(id) : null;
  const v = wp || normalizeRecord(COLLECTIONS.workplaces, { startDate: todayStr() }, 'tmp');
  let colorIdx = wp ? (Number(wp.colorIndex) || 1) : nextFreeColorIndex();

  const swatches = WP_COLOR_NAMES.map((name, i) => {
    const c = wpColor(i + 1);
    return `
      <button type="button" class="wp-swatch ${colorIdx === i + 1 ? 'selected' : ''}" data-color-idx="${i + 1}"
        style="background:${c.bg}; color:${c.text};" aria-label="${name}">
        <span class="wp-dot" style="background:${c.dot};"></span>${name}
      </button>`;
  }).join('');

  const payInput = (field, label, step) => `
    <div data-pay-field="${field}">
      <label class="field-label" for="wpf_${field}">${label}</label>
      <input type="number" id="wpf_${field}" class="input tabular" min="0" step="${step}" value="${Number(v[field]) || 0}">
    </div>`;

  const bodyHtml = `
    <div class="form-section">
      <label class="field-label" for="wpfName">근무지 이름 *</label>
      <input id="wpfName" class="input" value="${escapeHtml(v.name)}" placeholder="예: 강남 OO 피트니스" maxlength="40">
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="wpfType">유형</label>
        <select id="wpfType" class="select">${selectOptions(WP_TYPES, v.type)}</select>
      </div>
      <div>
        <label class="field-label" for="wpfEmployment">고용 형태</label>
        <select id="wpfEmployment" class="select">${selectOptions(WP_EMPLOYMENT_TYPES, v.employmentType)}</select>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="wpfStartDate">근무 시작일</label>
        <input type="date" id="wpfStartDate" class="input" value="${escapeHtml(v.startDate || '')}">
      </div>
      <div>
        <label class="field-label" for="wpfStatus">상태</label>
        <select id="wpfStatus" class="select">${selectOptions(WP_STATUSES, v.status)}</select>
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="wpfAddress">주소</label>
      <input id="wpfAddress" class="input" value="${escapeHtml(v.address)}" placeholder="예: 서울시 강남구 ...">
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="wpfContactName">담당자 이름</label>
        <input id="wpfContactName" class="input" value="${escapeHtml(v.contactName)}" placeholder="예: 김OO 실장">
      </div>
      <div>
        <label class="field-label" for="wpfContactPhone">담당자 연락처</label>
        <input type="tel" id="wpfContactPhone" class="input" value="${escapeHtml(v.contactPhone)}" placeholder="010-0000-0000">
      </div>
    </div>
    <div class="form-section">
      <label class="field-label">대표 색상 (캘린더·목록 구분용)</label>
      <div class="wp-swatch-grid" id="wpfSwatches">${swatches}</div>
    </div>

    <div class="wp-form-divider"></div>

    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="wpfPayType">정산 방식</label>
        <select id="wpfPayType" class="select">
          ${WP_PAY_TYPES.map(p => `<option value="${p.key}" ${p.key === v.payType ? 'selected' : ''}>${p.label}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="field-label" for="wpfPayDay">정산일 (매월 며칠)</label>
        <input type="number" id="wpfPayDay" class="input tabular" min="1" max="31" value="${Number(v.payDay) || 25}">
      </div>
    </div>
    <div class="form-grid-2 form-section" id="wpfPayFields">
      ${payInput('baseSalary', '월급 (원)', 10000)}
      ${payInput('hourlyRate', '시급 (원)', 1000)}
      ${payInput('sessionRate', '수업 1회당 금액 (원)', 1000)}
      ${payInput('revenuePercent', 'PT 매출 비율 (%)', 1)}
    </div>
    <div class="wp-hint" id="wpfPayHint"></div>

    <div class="form-section" style="margin-top:var(--space-3);">
      <label class="field-label" for="wpfMemo">메모</label>
      <textarea id="wpfMemo" class="textarea" placeholder="예: 주차 가능, 월말 근무표 제출">${escapeHtml(v.memo)}</textarea>
    </div>
  `;

  const save = () => {
    const name = fieldVal('wpfName').trim();
    if (!name) {
      showToast('근무지 이름을 입력해 주세요.');
      document.getElementById('wpfName').focus();
      return;
    }
    // 금액·비율 칸에 음수나 숫자가 아닌 값이 있으면 안내 (예전에는 조용히 0으로 바뀜)
    const badPay = ['wpf_baseSalary', 'wpf_hourlyRate', 'wpf_sessionRate', 'wpf_revenuePercent'].find(fid => {
      const raw = fieldVal(fid);
      return raw !== '' && (!Number.isFinite(Number(raw)) || Number(raw) < 0);
    });
    if (badPay) { showToast('정산 금액·비율은 0 이상의 숫자로 입력해 주세요.'); document.getElementById(badPay)?.focus(); return; }
    if (fieldVal('wpf_revenuePercent') !== '' && Number(fieldVal('wpf_revenuePercent')) > 100) { showToast('PT 매출 비율은 100% 이하로 입력해 주세요.'); return; }
    const payType = fieldVal('wpfPayType');
    const payDay = Math.min(31, Math.max(1, Math.round(toNum(fieldVal('wpfPayDay'), 25)) || 25));
    const data = {
      ...(wp || {}),
      name,
      type: fieldVal('wpfType'),
      employmentType: fieldVal('wpfEmployment'),
      startDate: fieldVal('wpfStartDate'),
      status: fieldVal('wpfStatus'),
      address: fieldVal('wpfAddress').trim(),
      contactName: fieldVal('wpfContactName').trim(),
      contactPhone: fieldVal('wpfContactPhone').trim(),
      colorIndex: colorIdx,
      payType,
      payDay,
      baseSalary: toNum(fieldVal('wpf_baseSalary')),
      hourlyRate: toNum(fieldVal('wpf_hourlyRate')),
      sessionRate: toNum(fieldVal('wpf_sessionRate')),
      revenuePercent: Math.min(100, toNum(fieldVal('wpf_revenuePercent'))),
      memo: fieldVal('wpfMemo').trim()
    };
    const savedId = wpPersist(COLLECTIONS.workplaces, data, wp ? wp.id : null);
    closeFormModal();
    if (!wp) {
      wpUI.tab = 'list';
      wpUI.detailId = savedId;
      wpUI.detailMonth = todayStr().slice(0, 7);
    }
    showToast(wp ? '근무지 정보를 수정했습니다.' : `'${name}' 근무지를 등록했습니다. 이제 주간 시간표를 추가해 보세요.`);
    renderWorkplacesMenu();
  };

  const actions = [];
  if (wp) actions.push({ label: '삭제', className: 'btn-danger', alignLeft: true, onClick: () => confirmDeleteWorkplace(wp.id) });
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: wp ? '수정 저장' : '근무지 등록', className: 'btn-primary', onClick: save });

  openFormModal({
    title: wp ? '근무지 정보 수정' : '새 근무지 등록',
    bodyHtml,
    actions,
    onMount: (body) => {
      body.querySelectorAll('[data-color-idx]').forEach(btn => {
        btn.addEventListener('click', () => {
          colorIdx = Number(btn.dataset.colorIdx);
          body.querySelectorAll('[data-color-idx]').forEach(b => b.classList.toggle('selected', b === btn));
        });
      });
      const payTypeEl = body.querySelector('#wpfPayType');
      const hints = {
        hourly: '근무 기록의 근무 시간 × 시급으로 계산합니다.',
        perSession: '근무 기록에 입력한 수업 수 × 회당 금액으로 계산합니다.',
        monthly: '근무 중인 달에는 월급 전액을 예상 정산으로 표시합니다.',
        percent: '근무 기록에 입력한 PT 매출 × 비율로 계산합니다.',
        mixed: '월급 + 시급 × 근무 시간 + 회당 금액 × 수업 수 + PT 매출 × 비율을 모두 더합니다. 해당 없는 칸은 0으로 두세요.'
      };
      const togglePayFields = () => {
        const fields = WP_PAY_FIELDS[payTypeEl.value] || [];
        body.querySelectorAll('[data-pay-field]').forEach(el => {
          el.style.display = fields.includes(el.dataset.payField) ? '' : 'none';
        });
        body.querySelector('#wpfPayHint').textContent = hints[payTypeEl.value] || '';
      };
      payTypeEl.addEventListener('change', togglePayFields);
      togglePayFields();
      if (!wp) body.querySelector('#wpfName').focus();
    }
  });
}

async function confirmDeleteWorkplace(id) {
  const wp = getWorkplace(id);
  if (!wp) return;
  const shifts = wpData.shifts.filter(s => s.workplaceId === id);
  // 근무 기록은 최근 몇 달만 불러와 있으므로, 삭제할 때는 이 근무지의 기록 전체를 따로 조회한다.
  let logs;
  try {
    logs = await db.loadWhere(COLLECTIONS.workLogs, [['workplaceId', '==', id]]);
  } catch (err) {
    console.error('[workLogs load for delete]', err);
    logs = wpData.logs.filter(l => l.workplaceId === id);
  }
  // 연결된 근무 기록을 같이 지울지, 남길지 고르게 한다 (시간표는 근무지 없이는 쓸 수 없어 함께 삭제)
  const finish = (msg) => {
    closeFormModal();
    wpUI.detailId = null;
    renderWorkplacesMenu();
    showToast(msg);
  };
  openFormModal({
    title: `'${wp.name}' 근무지를 삭제할까요?`,
    bodyHtml: `
      <p class="text-secondary" style="margin:0 0 12px; line-height:1.6;">연결된 근무 기록을 같이 삭제할지, 남겨둘지 골라 주세요. 삭제는 되돌릴 수 없습니다.</p>
      <div class="wp-info-grid">
        <div class="wp-info-item"><div class="wp-info-label">근무 시간표</div><div class="wp-info-val tabular">${shifts.length}개 (함께 삭제)</div></div>
        <div class="wp-info-item"><div class="wp-info-label">근무 기록</div><div class="wp-info-val tabular">${logs.length}개</div></div>
      </div>
      <div class="wp-hint" style="margin-top:10px;">기록을 남기면 근무 기록·PT 일정·가계부 내역은 그대로 두고 "삭제된 근무지"로 표시돼요. 그만둔 근무지라면 삭제 대신 근무지 정보에서 상태를 '종료'로 바꾸는 것도 방법이에요.</div>`,
    actions: [
      { label: '취소', className: 'btn-secondary', alignLeft: true, onClick: closeFormModal },
      {
        label: '근무지만 삭제 (기록 남김)', className: 'btn-secondary',
        onClick: () => {
          wpBatch([
            { type: 'remove', collection: COLLECTIONS.workplaces, id },
            ...shifts.map(s => ({ type: 'remove', collection: COLLECTIONS.workShifts, id: s.id }))
          ]);
          finish('근무지를 삭제했습니다. 근무 기록은 남겨두었습니다.');
        }
      },
      {
        label: `기록까지 모두 삭제 (${logs.length}개)`, className: 'btn-danger',
        onClick: () => {
          wpBatch([
            { type: 'remove', collection: COLLECTIONS.workplaces, id },
            ...shifts.map(s => ({ type: 'remove', collection: COLLECTIONS.workShifts, id: s.id })),
            ...logs.map(l => ({ type: 'remove', collection: COLLECTIONS.workLogs, id: l.id }))
          ]);
          finish('근무지와 연결된 기록을 삭제했습니다.');
        }
      }
    ]
  });
}

// ---------- 근무 시간표 등록·수정 ----------
function openShiftForm(workplaceId = null, shiftId = null) {
  if (!requireWorkplace()) return;
  const shift = shiftId ? wpData.shifts.find(s => s.id === shiftId) : null;
  if (shiftId && !shift) return;
  const defaultWp = sortedWorkplaces().find(w => w.status !== '종료') || sortedWorkplaces()[0];
  const wpId = shift ? shift.workplaceId : (workplaceId || defaultWp.id);
  let selectedDays = shift ? [Number(shift.dayOfWeek)] : [];
  const v = shift || normalizeRecord(COLLECTIONS.workShifts, {}, 'tmp');

  const bodyHtml = `
    <div class="form-section">
      <label class="field-label" for="sfWorkplace">근무지</label>
      <select id="sfWorkplace" class="select">${workplaceOptions(wpId)}</select>
    </div>
    <div class="form-section">
      <label class="field-label">요일 ${shift ? '' : '(여러 개 선택 가능)'}</label>
      <div class="wp-chip-group" id="sfDays">
        ${WEEK_DOW_ORDER.map(d => `<button type="button" class="wp-chip ${selectedDays.includes(d) ? 'selected' : ''}" data-dow="${d}">${DOW_KO[d]}</button>`).join('')}
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="sfStart">시작 시간</label>
        <input type="time" id="sfStart" class="input tabular" value="${escapeHtml(v.startTime)}">
      </div>
      <div>
        <label class="field-label" for="sfEnd">종료 시간</label>
        <input type="time" id="sfEnd" class="input tabular" value="${escapeHtml(v.endTime)}">
      </div>
    </div>
    <div class="wp-hours-preview" id="sfHours"></div>
    <div class="form-section" style="margin-top:var(--space-3);">
      <label class="field-label" for="sfTask">업무 종류</label>
      <select id="sfTask" class="select"></select>
      <div class="wp-add-row">
        <input id="sfNewTask" class="input" placeholder="새 업무 종류 직접 추가" maxlength="20">
        <button type="button" class="btn btn-secondary btn-sm" id="sfAddTaskBtn">추가</button>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="sfFrom">적용 시작일</label>
        <input type="date" id="sfFrom" class="input" value="${escapeHtml(v.validFrom || '')}">
      </div>
      <div>
        <label class="field-label" for="sfTo">적용 종료일</label>
        <input type="date" id="sfTo" class="input" value="${escapeHtml(v.validTo || '')}">
      </div>
    </div>
    <div class="wp-hint">
      비워두면 기간 제한 없이 적용됩니다. 시간표가 바뀌면 기존 시간표에 <b>적용 종료일</b>을 넣고 새 시간표를 추가하세요. 이미 저장된 근무 기록은 그대로 유지됩니다.
    </div>
    <div class="form-section" style="margin-top:var(--space-3);">
      <label class="field-label" for="sfMemo">메모</label>
      <input id="sfMemo" class="input" value="${escapeHtml(v.memo)}" placeholder="예: 오전 PT 3타임">
    </div>
  `;

  const save = () => {
    const targetWp = fieldVal('sfWorkplace');
    const start = fieldVal('sfStart');
    const end = fieldVal('sfEnd');
    const from = fieldVal('sfFrom');
    const to = fieldVal('sfTo');
    if (!selectedDays.length) { showToast('요일을 선택해 주세요.'); return; }
    if (timeToMin(start) === null || timeToMin(end) === null) { showToast('시작·종료 시간을 입력해 주세요.'); return; }
    if (start === end) { showToast('시작 시간과 종료 시간이 같습니다.'); return; }
    if (from && to && from > to) { showToast('적용 종료일이 시작일보다 빠릅니다.'); return; }
    const base = {
      workplaceId: targetWp,
      startTime: start,
      endTime: end,
      taskType: fieldVal('sfTask'),
      validFrom: from,
      validTo: to,
      memo: fieldVal('sfMemo').trim()
    };
    if (shift) {
      wpPersist(COLLECTIONS.workShifts, { ...shift, ...base, dayOfWeek: selectedDays[0] }, shift.id);
      showToast('근무 시간표를 수정했습니다.');
    } else {
      selectedDays.forEach(d => wpPersist(COLLECTIONS.workShifts, { ...base, dayOfWeek: d }));
      showToast(`근무 시간표 ${selectedDays.length}개를 추가했습니다.`);
    }
    closeFormModal();
    renderWorkplacesMenu();
  };

  const actions = [];
  if (shift) {
    actions.push({
      label: '삭제', className: 'btn-danger', alignLeft: true,
      onClick: () => openConfirmModal(
        '이 시간표를 삭제할까요?',
        `${DOW_KO[Number(shift.dayOfWeek)]}요일 ${shift.startTime}~${shift.endTime} (${shift.taskType}) 시간표를 삭제합니다.\n이미 저장된 근무 기록은 삭제되지 않습니다.`,
        '삭제',
        'btn-danger',
        () => {
          db.remove(COLLECTIONS.workShifts, shift.id).catch(() => {});
          closeFormModal();
          showToast('시간표를 삭제했습니다.');
        }
      )
    });
  }
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: shift ? '수정 저장' : '시간표 추가', className: 'btn-primary', onClick: save });

  openFormModal({
    title: shift ? '근무 시간표 수정' : '근무 시간표 추가',
    bodyHtml,
    actions,
    onMount: (body) => {
      const taskSel = body.querySelector('#sfTask');
      const fillTasks = (current) => {
        const types = getTaskTypes();
        if (current && !types.includes(current)) types.push(current);
        taskSel.innerHTML = selectOptions(types, current || types[0]);
      };
      fillTasks(v.taskType);

      body.querySelectorAll('[data-dow]').forEach(btn => {
        btn.addEventListener('click', () => {
          const d = Number(btn.dataset.dow);
          if (shift) {
            selectedDays = [d];
          } else {
            selectedDays = selectedDays.includes(d) ? selectedDays.filter(x => x !== d) : [...selectedDays, d];
          }
          body.querySelectorAll('[data-dow]').forEach(b => b.classList.toggle('selected', selectedDays.includes(Number(b.dataset.dow))));
        });
      });

      const hoursEl = body.querySelector('#sfHours');
      const updateHours = () => {
        const h = calcHours(fieldVal('sfStart'), fieldVal('sfEnd'));
        hoursEl.textContent = h ? `⏱ ${fmtHours(h)}${timeToMin(fieldVal('sfEnd')) <= timeToMin(fieldVal('sfStart')) ? ' (자정 넘김)' : ''}` : '';
      };
      body.querySelector('#sfStart').addEventListener('input', updateHours);
      body.querySelector('#sfEnd').addEventListener('input', updateHours);
      updateHours();

      body.querySelector('#sfAddTaskBtn').addEventListener('click', () => {
        const input = body.querySelector('#sfNewTask');
        const added = addCustomTaskType(input.value);
        if (added) {
          fillTasks(added);
          input.value = '';
        }
      });
    }
  });
}

// ---------- 근무 기록 등록·수정 ----------
function findShiftsFor(workplaceId, dateStr) {
  if (!workplaceId || !dateStr) return [];
  const dow = parseDateStr(dateStr).getDay();
  return sortShifts(wpData.shifts.filter(s =>
    s.workplaceId === workplaceId && Number(s.dayOfWeek) === dow && shiftValidOn(s, dateStr)
  ));
}

function openLogForm(logId = null, preset = {}) {
  if (!requireWorkplace()) return;
  const log = logId ? wpData.logs.find(l => l.id === logId) : null;
  if (logId && !log) return;
  const defaultWp = sortedWorkplaces().find(w => w.status !== '종료') || sortedWorkplaces()[0];
  const v = log || normalizeRecord(COLLECTIONS.workLogs, {
    workplaceId: preset.workplaceId || defaultWp.id,
    date: preset.date || todayStr()
  }, 'tmp');
  let tasks = Array.isArray(v.tasks) ? [...v.tasks] : [];

  const bodyHtml = `
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="lfWorkplace">근무지</label>
        <select id="lfWorkplace" class="select">${workplaceOptions(v.workplaceId)}</select>
      </div>
      <div>
        <label class="field-label" for="lfDate">날짜</label>
        <input type="date" id="lfDate" class="input" value="${escapeHtml(v.date)}">
      </div>
    </div>
    <div class="wp-quick-log" style="margin-bottom:var(--space-3);">
      <div class="wp-quick-log-text" id="lfShiftHint"></div>
      <button type="button" class="btn btn-secondary btn-sm" id="lfFillBtn">시간표에서 불러오기</button>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="lfStart">실제 시작 시간</label>
        <input type="time" id="lfStart" class="input tabular" value="${escapeHtml(v.startTime)}">
      </div>
      <div>
        <label class="field-label" for="lfEnd">실제 종료 시간</label>
        <input type="time" id="lfEnd" class="input tabular" value="${escapeHtml(v.endTime)}">
      </div>
    </div>
    <div class="wp-hours-preview" id="lfHours"></div>
    <div class="form-section" style="margin-top:var(--space-3);">
      <label class="field-label">한 업무 (여러 개 선택)</label>
      <div class="wp-chip-group" id="lfTasks"></div>
      <div class="wp-add-row">
        <input id="lfNewTask" class="input" placeholder="새 업무 종류 직접 추가" maxlength="20">
        <button type="button" class="btn btn-secondary btn-sm" id="lfAddTaskBtn">추가</button>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="lfSessions">진행한 수업 수</label>
        <input type="number" id="lfSessions" class="input tabular" min="0" step="1" value="${Number(v.completedSessions) || 0}">
      </div>
      <div>
        <label class="field-label" for="lfRevenue">PT 매출 (원 · 선택)</label>
        <input type="number" id="lfRevenue" class="input tabular" min="0" step="1000" value="${Number(v.ptRevenue) || 0}">
      </div>
    </div>
    <div class="wp-hint" id="lfRevenueHint">PT 매출은 정산 방식이 'PT 매출의 %' 또는 '혼합'인 근무지의 예상 정산에 쓰입니다.</div>
    <div class="form-section" style="margin-top:var(--space-3);">
      <label class="field-label" for="lfMemo">메모</label>
      <textarea id="lfMemo" class="textarea" placeholder="예: 신규 상담 2건, 오후 수업 1건 취소">${escapeHtml(v.memo)}</textarea>
    </div>
  `;

  const save = () => {
    const workplaceId = fieldVal('lfWorkplace');
    const date = fieldVal('lfDate');
    const start = fieldVal('lfStart');
    const end = fieldVal('lfEnd');
    if (!workplaceId) { showToast('근무지를 선택해 주세요.'); return; }
    if (!date) { showToast('날짜를 입력해 주세요.'); return; }
    if (timeToMin(start) === null || timeToMin(end) === null) { showToast('실제 시작·종료 시간을 입력해 주세요.'); return; }
    if (start === end) { showToast('시작 시간과 종료 시간이 같습니다.'); return; }
    const badNum = ['lfSessions', 'lfRevenue'].find(fid => {
      const raw = fieldVal(fid);
      return raw !== '' && (!Number.isFinite(Number(raw)) || Number(raw) < 0);
    });
    if (badNum) { showToast(badNum === 'lfSessions' ? '진행한 수업 수는 0 이상의 숫자로 입력해 주세요.' : 'PT 매출은 0 이상의 금액으로 입력해 주세요.'); return; }
    const data = {
      ...(log || {}),
      workplaceId,
      date,
      startTime: start,
      endTime: end,
      hours: calcHours(start, end),
      tasks,
      completedSessions: Math.round(toNum(fieldVal('lfSessions'))),
      ptRevenue: toNum(fieldVal('lfRevenue')),
      memo: fieldVal('lfMemo').trim(),
      sourceShiftId: log ? (log.sourceShiftId || '') : ''
    };
    wpPersist(COLLECTIONS.workLogs, data, log ? log.id : null);
    closeFormModal();
    showToast(log ? '근무 기록을 수정했습니다.' : `${shortDateLabel(date)} 근무 ${fmtHours(data.hours)}을 기록했습니다.`);
    renderWorkplacesMenu();
  };

  const actions = [];
  if (log) {
    actions.push({
      label: '삭제', className: 'btn-danger', alignLeft: true,
      onClick: () => openConfirmModal(
        '근무 기록을 삭제할까요?',
        `${shortDateLabel(log.date)} ${log.startTime}~${log.endTime} 근무 기록을 삭제합니다.`,
        '삭제',
        'btn-danger',
        () => {
          db.remove(COLLECTIONS.workLogs, log.id).catch(() => {});
          closeFormModal();
          showToast('근무 기록을 삭제했습니다.');
        }
      )
    });
  }
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: log ? '수정 저장' : '기록 저장', className: 'btn-primary', onClick: save });

  openFormModal({
    title: log ? '근무 기록 수정' : '근무 기록 추가',
    bodyHtml,
    actions,
    onMount: (body) => {
      const tasksEl = body.querySelector('#lfTasks');
      const renderTaskChips = () => {
        const types = getTaskTypes();
        tasks.forEach(t => { if (!types.includes(t)) types.push(t); });
        tasksEl.innerHTML = types.map(t =>
          `<button type="button" class="wp-chip ${tasks.includes(t) ? 'selected' : ''}" data-task="${escapeHtml(t)}">${escapeHtml(t)}</button>`
        ).join('');
      };
      tasksEl.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-task]');
        if (!chip) return;
        const t = chip.dataset.task;
        tasks = tasks.includes(t) ? tasks.filter(x => x !== t) : [...tasks, t];
        chip.classList.toggle('selected', tasks.includes(t));
      });
      renderTaskChips();

      body.querySelector('#lfAddTaskBtn').addEventListener('click', () => {
        const input = body.querySelector('#lfNewTask');
        const added = addCustomTaskType(input.value);
        if (added) {
          if (!tasks.includes(added)) tasks.push(added);
          renderTaskChips();
          input.value = '';
        }
      });

      const hoursEl = body.querySelector('#lfHours');
      const updateHours = () => {
        const h = calcHours(fieldVal('lfStart'), fieldVal('lfEnd'));
        hoursEl.textContent = h ? `⏱ 근무 시간 ${fmtHours(h)} (자동 계산)` : '';
      };
      body.querySelector('#lfStart').addEventListener('input', updateHours);
      body.querySelector('#lfEnd').addEventListener('input', updateHours);

      const hintEl = body.querySelector('#lfShiftHint');
      const revenueHint = body.querySelector('#lfRevenueHint');
      const updateHint = () => {
        const shifts = findShiftsFor(fieldVal('lfWorkplace'), fieldVal('lfDate'));
        hintEl.innerHTML = shifts.length
          ? `이 날 시간표: <b>${shifts.map(s => `${escapeHtml(s.startTime)}~${escapeHtml(s.endTime)} ${escapeHtml(s.taskType)}`).join(', ')}</b>`
          : '이 날짜에 등록된 근무 시간표가 없습니다. 시간을 직접 입력하세요.';
        body.querySelector('#lfFillBtn').disabled = !shifts.length;
        const wp = getWorkplace(fieldVal('lfWorkplace'));
        const usesRevenue = wp && (WP_PAY_FIELDS[wp.payType] || []).includes('revenuePercent');
        revenueHint.style.color = usesRevenue ? 'var(--color-primary)' : '';
        return shifts;
      };
      const fillFromShifts = () => {
        const shifts = updateHint();
        if (!shifts.length) return false;
        const first = shifts[0];
        const last = shifts.reduce((a, b) => ((timeToMin(b.endTime) || 0) > (timeToMin(a.endTime) || 0) ? b : a), first);
        body.querySelector('#lfStart').value = first.startTime;
        body.querySelector('#lfEnd').value = last.endTime;
        shifts.forEach(s => { if (s.taskType && !tasks.includes(s.taskType)) tasks.push(s.taskType); });
        renderTaskChips();
        updateHours();
        return true;
      };

      body.querySelector('#lfWorkplace').addEventListener('change', updateHint);
      body.querySelector('#lfDate').addEventListener('change', updateHint);
      body.querySelector('#lfFillBtn').addEventListener('click', () => {
        if (fillFromShifts()) showToast('시간표 내용을 불러왔습니다.');
      });

      updateHint();
      if (!log && !v.startTime) fillFromShifts();
      updateHours();
    }
  });
}

// ---------- 시간표대로 빠른 기록 ----------
function quickLogFromSchedule(dateStr, workplaceId = null) {
  if (!dateStr) { showToast('날짜를 선택해 주세요.'); return; }
  if (!requireWorkplace()) return;
  const dow = parseDateStr(dateStr).getDay();
  const candidates = sortShifts(wpData.shifts.filter(s => {
    const wp = getWorkplace(s.workplaceId);
    if (!wp || wp.status === '종료') return false;
    if (workplaceId && s.workplaceId !== workplaceId) return false;
    return Number(s.dayOfWeek) === dow && shiftValidOn(s, dateStr);
  }));
  if (!candidates.length) {
    showToast(`${shortDateLabel(dateStr)}에 해당하는 근무 시간표가 없습니다.`);
    return;
  }
  // 예전 달이면 그 달 기록을 먼저 불러와야 중복 기록을 막을 수 있음
  const dateMonth = dateStr.slice(0, 7);
  ensureLogMonthLoaded(dateMonth);
  if (isLogMonthLoading(dateMonth)) {
    showToast('이 달의 근무 기록을 불러오는 중입니다. 잠시 후 다시 눌러 주세요.');
    return;
  }
  const fresh = candidates.filter(s => !wpData.logs.some(l => l.date === dateStr && l.sourceShiftId === s.id));
  if (!fresh.length) {
    showToast('이 날짜의 시간표 근무는 이미 모두 기록되어 있습니다.');
    return;
  }
  const lines = fresh.map(s => `· ${getWorkplace(s.workplaceId).name} ${s.startTime}~${s.endTime} (${s.taskType})`).join('\n');
  openConfirmModal(
    '시간표대로 기록할까요?',
    `${shortDateLabel(dateStr)} 근무 ${fresh.length}건을 기록합니다.\n${lines}\n\n진행한 수업 수와 PT 매출은 기록을 눌러 수정할 수 있습니다.`,
    `${fresh.length}건 기록`,
    'btn-primary',
    () => {
      const ops = fresh.map(s => ({
        type: 'set',
        collection: COLLECTIONS.workLogs,
        id: generateId('workLogs'),
        data: {
          workplaceId: s.workplaceId,
          date: dateStr,
          startTime: s.startTime,
          endTime: s.endTime,
          hours: calcHours(s.startTime, s.endTime),
          tasks: s.taskType ? [s.taskType] : [],
          completedSessions: 0,
          ptRevenue: 0,
          memo: '',
          sourceShiftId: s.id
        }
      }));
      wpBatch(ops);
      showToast(`${fresh.length}건의 근무를 시간표대로 기록했습니다.`);
    }
  );
}

// ---------- 화면 렌더링 ----------
function wpEmptyState(title, desc, btnHtml = '') {
  return `
    <div class="card">
      <div class="empty-state">
        <div class="empty-icon">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M3 21h18"/><path d="M5 21V7l8-4v18"/><path d="M19 21V11l-6-4"/>
          </svg>
        </div>
        <h2 class="empty-title">${title}</h2>
        <p class="empty-desc">${desc}</p>
        ${btnHtml}
      </div>
    </div>`;
}

function wpMonthNav(key, mk) {
  return `
    <div class="wp-month-nav">
      <button type="button" class="btn btn-secondary btn-sm" data-wp-action="month-prev" data-key="${key}" aria-label="이전 달">◀</button>
      <span class="wp-month-label tabular">${monthLabel(mk)}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-wp-action="month-next" data-key="${key}" aria-label="다음 달">▶</button>
      ${mk !== todayStr().slice(0, 7) ? `<button type="button" class="btn btn-ghost btn-sm" data-wp-action="month-today" data-key="${key}">이번 달</button>` : ''}
    </div>`;
}

function wpQuickLogBar(workplaceId = '') {
  return `
    <div class="wp-quick-log">
      <div class="wp-quick-log-text">
        <b>시간표대로 일한 날</b>은 날짜를 고르고 버튼 한 번으로 기록하세요.<br>
        ${workplaceId ? '이 근무지의' : '모든 근무지의'} 해당 요일 시간표가 그대로 기록됩니다.
      </div>
      <input type="date" class="input" data-wp-change="quick-date" value="${escapeHtml(wpUI.quickDate)}" aria-label="기록할 날짜">
      <button type="button" class="btn btn-primary btn-sm" data-wp-action="quick-log" data-id="${escapeHtml(workplaceId)}">시간표대로 기록</button>
    </div>`;
}

function wpLogTableHtml(logs, showWorkplace) {
  if (!logs.length) {
    return '<div class="wp-empty-inline">이 기간의 근무 기록이 없습니다.<br>위의 <b>시간표대로 기록</b> 또는 <b>+ 근무 기록</b>으로 추가하세요.</div>';
  }
  const rows = logs.map(l => {
    const wp = getWorkplace(l.workplaceId);
    const c = wpColor(wp ? wp.colorIndex : 1);
    const tasks = (l.tasks || []).map(t => `<span class="badge badge-muted">${escapeHtml(t)}</span>`).join('');
    return `
      <tr>
        <td class="tabular">${escapeHtml(shortDateLabel(l.date))}</td>
        ${showWorkplace ? `<td><span style="display:inline-flex; align-items:center; gap:6px;"><span class="wp-dot" style="background:${c.dot};"></span>${escapeHtml(wp ? wp.name : '(삭제된 근무지)')}</span></td>` : ''}
        <td class="tabular">${escapeHtml(l.startTime)}~${escapeHtml(l.endTime)}</td>
        <td class="tabular"><strong>${fmtHours(l.hours)}</strong></td>
        <td><div class="wp-task-badges">${tasks || '<span class="text-muted">-</span>'}</div></td>
        <td class="tabular">${Number(l.completedSessions) || 0}회</td>
        <td class="wp-memo-cell">${escapeHtml(l.memo || '')}</td>
        <td><button type="button" class="btn btn-secondary btn-sm" data-wp-action="edit-log" data-id="${escapeHtml(l.id)}">수정</button></td>
      </tr>`;
  }).join('');
  return `
    <div class="table-wrap">
      <table class="table">
        <thead>
          <tr>
            <th>날짜</th>${showWorkplace ? '<th>근무지</th>' : ''}<th>시간</th><th>근무 시간</th><th>업무</th><th>수업</th><th>메모</th><th></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderWorkplacesMenu() {
  document.querySelectorAll('#wpTabs [data-wp-tab]').forEach(b => b.classList.toggle('active', b.dataset.wpTab === wpUI.tab));
  ['list', 'timetable', 'logs', 'summary'].forEach(t => {
    document.getElementById('wpPanel-' + t)?.classList.toggle('active', t === wpUI.tab);
  });
  if (wpUI.tab === 'list') renderWpList();
  if (wpUI.tab === 'timetable') renderWpTimetable();
  if (wpUI.tab === 'logs') renderWpLogsTab();
  if (wpUI.tab === 'summary') renderWpSummary();
}

function switchWpTab(tab) {
  wpUI.tab = tab;
  if (tab === 'list') wpUI.detailId = null;
  renderWorkplacesMenu();
  document.getElementById('mainScroll')?.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderWpList() {
  const panel = document.getElementById('wpPanel-list');
  if (wpUI.detailId) {
    const wp = getWorkplace(wpUI.detailId);
    if (wp) { panel.innerHTML = wpDetailHtml(wp); return; }
    wpUI.detailId = null;
  }
  const list = sortedWorkplaces();
  if (!list.length) {
    panel.innerHTML = wpEmptyState(
      '등록된 근무지가 없습니다',
      '일하는 곳을 등록하면 요일별 근무 시간표, 실제 근무 기록, 근무지별 예상 정산 금액을 한곳에서 관리할 수 있습니다.',
      '<button type="button" class="btn btn-lime" data-wp-action="new-workplace">+ 첫 근무지 등록하기</button>'
    );
    return;
  }
  const today = todayStr();
  const ws = getWeekStart(today);
  const we = addDays(ws, 6);
  const mk = today.slice(0, 7);

  panel.innerHTML = `<div class="wp-card-grid">${list.map(wp => {
    const c = wpColor(wp.colorIndex);
    const myLogs = wpData.logs.filter(l => l.workplaceId === wp.id);
    const weekH = sumHours(myLogs.filter(l => l.date >= ws && l.date <= we));
    const monthH = sumHours(myLogs.filter(l => (l.date || '').startsWith(mk)));
    const shiftCount = wpData.shifts.filter(s => s.workplaceId === wp.id && shiftValidOn(s, today)).length;
    return `
      <button type="button" class="wp-card ${wp.status === '종료' ? 'ended' : ''}" data-wp-action="open-detail" data-id="${escapeHtml(wp.id)}">
        <span class="wp-card-bar" style="background:${c.dot};"></span>
        <div class="wp-card-name"><span class="wp-dot" style="background:${c.dot};"></span>${escapeHtml(wp.name)}</div>
        <div class="wp-card-badges">
          <span class="badge" style="background:${c.bg}; color:${c.text};">${escapeHtml(wp.type)}</span>
          <span class="badge ${wp.status === '종료' ? 'badge-muted' : 'badge-success'}">${escapeHtml(wp.status)}</span>
          <span class="badge badge-muted">${escapeHtml(wpPayTypeLabel(wp.payType))}</span>
        </div>
        <div class="wp-metrics">
          <div><div class="wp-metric-label">이번 주 근무</div><div class="wp-metric-val tabular">${fmtHours(weekH)}</div></div>
          <div><div class="wp-metric-label">이번 달 근무</div><div class="wp-metric-val tabular">${fmtHours(monthH)}</div></div>
        </div>
        <div class="text-muted" style="margin-top:10px;">주간 고정 근무 ${shiftCount}개 · 정산일 매월 ${Number(wp.payDay) || '-'}일</div>
      </button>`;
  }).join('')}</div>`;
}

function wpInfoItem(label, value, wide = false) {
  return `
    <div class="wp-info-item ${wide ? 'wide' : ''}">
      <div class="wp-info-label">${label}</div>
      <div class="wp-info-val">${escapeHtml(value || '-')}</div>
    </div>`;
}

function wpDetailHtml(wp) {
  const c = wpColor(wp.colorIndex);
  const today = todayStr();
  const mk = wpUI.detailMonth;
  ensureLogMonthLoaded(mk);
  const monthLogs = sortLogsDesc(wpData.logs.filter(l => l.workplaceId === wp.id && (l.date || '').startsWith(mk)));
  const est = wpEstimate(wp, monthLogs);
  const shifts = sortShifts(wpData.shifts.filter(s => s.workplaceId === wp.id));
  const contact = [wp.contactName, wp.contactPhone].filter(Boolean).join(' · ');

  const shiftRows = shifts.map(s => {
    let statusBadge = '<span class="badge badge-success">적용 중</span>';
    if (s.validTo && s.validTo < today) statusBadge = '<span class="badge badge-muted">지난 시간표</span>';
    else if (s.validFrom && s.validFrom > today) statusBadge = '<span class="badge badge-warning">적용 예정</span>';
    const period = (s.validFrom || s.validTo)
      ? `${s.validFrom ? s.validFrom.replace(/-/g, '.') : '처음'} ~ ${s.validTo ? s.validTo.replace(/-/g, '.') : '계속'}`
      : '기간 제한 없음';
    return `
      <tr>
        <td><strong>${DOW_KO[Number(s.dayOfWeek)]}요일</strong></td>
        <td class="tabular">${escapeHtml(s.startTime)}~${escapeHtml(s.endTime)}</td>
        <td class="tabular">${fmtHours(calcHours(s.startTime, s.endTime))}</td>
        <td><span class="badge badge-primary">${escapeHtml(s.taskType)}</span></td>
        <td class="tabular text-secondary">${period}</td>
        <td>${statusBadge}</td>
        <td><button type="button" class="btn btn-secondary btn-sm" data-wp-action="edit-shift" data-id="${escapeHtml(s.id)}">수정</button></td>
      </tr>`;
  }).join('');

  return `
    <div style="margin-bottom:12px;">
      <button type="button" class="btn btn-ghost btn-sm" data-wp-action="back-list">← 근무지 목록</button>
    </div>

    <div class="card" style="border-top:5px solid ${c.dot};">
      <div class="card-header">
        <h2 class="card-title"><span class="wp-dot" style="background:${c.dot}; width:12px; height:12px;"></span>${escapeHtml(wp.name)}
          <span class="badge ${wp.status === '종료' ? 'badge-muted' : 'badge-success'}">${escapeHtml(wp.status)}</span>
        </h2>
        <div class="wp-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-wp-action="edit-workplace" data-id="${escapeHtml(wp.id)}">정보 수정</button>
          <button type="button" class="btn btn-danger btn-sm" data-wp-action="delete-workplace" data-id="${escapeHtml(wp.id)}">삭제</button>
        </div>
      </div>
      <div class="wp-info-grid">
        ${wpInfoItem('유형', wp.type)}
        ${wpInfoItem('고용 형태', wp.employmentType)}
        ${wpInfoItem('근무 시작일', wp.startDate ? wp.startDate.replace(/-/g, '.') : '-')}
        ${wpInfoItem('정산일', `매월 ${Number(wp.payDay) || '-'}일`)}
        ${wpInfoItem('정산 방식', wpPayTypeLabel(wp.payType))}
        ${wpInfoItem('정산 기준', wpPayDescription(wp))}
        ${wpInfoItem('담당자', contact)}
        ${wpInfoItem('대표 색상', WP_COLOR_NAMES[(Number(wp.colorIndex) || 1) - 1])}
        ${wpInfoItem('주소', wp.address, true)}
      </div>
      ${wp.memo ? `<div class="wp-memo">${escapeHtml(wp.memo)}</div>` : ''}
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🗓️</span>주간 근무 시간표</h2>
        <button type="button" class="btn btn-lime btn-sm" data-wp-action="new-shift" data-id="${escapeHtml(wp.id)}">+ 시간표 추가</button>
      </div>
      ${shifts.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>요일</th><th>시간</th><th>근무 시간</th><th>업무</th><th>적용 기간</th><th>상태</th><th></th></tr></thead>
            <tbody>${shiftRows}</tbody>
          </table>
        </div>` : '<div class="wp-empty-inline">등록된 근무 시간표가 없습니다.<br><b>+ 시간표 추가</b>로 요일별 고정 근무를 등록하세요.</div>'}
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">📝</span>근무 기록</h2>
        <div class="wp-actions">
          ${wpMonthNav('detailMonth', mk)}
          <button type="button" class="btn btn-secondary btn-sm" data-wp-action="new-log" data-id="${escapeHtml(wp.id)}">+ 직접 기록</button>
        </div>
      </div>
      ${wpQuickLogBar(wp.id)}
      <div class="wp-kpi-row">
        <div class="wp-kpi"><div class="wp-metric-label">근무 시간</div><div class="wp-kpi-val tabular">${fmtHours(est.hours)}</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">진행한 수업</div><div class="wp-kpi-val tabular">${est.sessions}회</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">예상 정산</div><div class="wp-kpi-val tabular" style="color:var(--color-primary);">${fmtWon(est.amount)}</div></div>
      </div>
      ${wpMonthLoadingNote(mk)}
      ${wpLogTableHtml(monthLogs, false)}
    </div>`;
}

function renderWpLogsTab() {
  const panel = document.getElementById('wpPanel-logs');
  if (!wpData.workplaces.length) {
    panel.innerHTML = wpEmptyState('먼저 근무지를 등록해 주세요', '근무지를 등록하면 날짜별 실제 근무 기록을 남길 수 있습니다.',
      '<button type="button" class="btn btn-lime" data-wp-action="new-workplace">+ 새 근무지</button>');
    return;
  }
  if (wpUI.logWorkplace !== 'all' && !getWorkplace(wpUI.logWorkplace)) wpUI.logWorkplace = 'all';
  const mk = wpUI.logMonth;
  ensureLogMonthLoaded(mk);
  let logs = wpData.logs.filter(l => (l.date || '').startsWith(mk));
  if (wpUI.logWorkplace !== 'all') logs = logs.filter(l => l.workplaceId === wpUI.logWorkplace);
  logs = sortLogsDesc(logs);
  const hours = sumHours(logs);
  const sessions = logs.reduce((s, l) => s + (Number(l.completedSessions) || 0), 0);
  const days = new Set(logs.map(l => l.date)).size;

  panel.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">📝</span>근무 기록</h2>
        <div class="wp-actions">
          ${wpMonthNav('logMonth', mk)}
          <select class="select" data-wp-change="log-workplace" style="width:auto; min-height:36px; padding:6px 10px; font-size:var(--text-sm);" aria-label="근무지 필터">
            <option value="all" ${wpUI.logWorkplace === 'all' ? 'selected' : ''}>전체 근무지</option>
            ${workplaceOptions(wpUI.logWorkplace)}
          </select>
        </div>
      </div>
      ${wpQuickLogBar('')}
      <div class="wp-kpi-row">
        <div class="wp-kpi"><div class="wp-metric-label">근무 일수</div><div class="wp-kpi-val tabular">${days}일</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">총 근무 시간</div><div class="wp-kpi-val tabular">${fmtHours(hours)}</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">진행한 수업</div><div class="wp-kpi-val tabular">${sessions}회</div></div>
      </div>
      ${wpMonthLoadingNote(mk)}
      ${wpLogTableHtml(logs, true)}
      ${wpLoadEarlierBar()}
    </div>`;
}

function renderWpSummary() {
  const panel = document.getElementById('wpPanel-summary');
  if (!wpData.workplaces.length) {
    panel.innerHTML = wpEmptyState('먼저 근무지를 등록해 주세요', '근무지와 정산 방식을 등록하면 월별 근무 시간과 예상 정산 금액이 자동으로 계산됩니다.',
      '<button type="button" class="btn btn-lime" data-wp-action="new-workplace">+ 새 근무지</button>');
    return;
  }
  const mk = wpUI.summaryMonth;
  ensureLogMonthLoaded(mk);
  const rows = sortedWorkplaces().map(wp => {
    const logs = wpData.logs.filter(l => l.workplaceId === wp.id && (l.date || '').startsWith(mk));
    return { wp, logs, est: wpEstimate(wp, logs) };
  }).filter(r => r.logs.length || r.wp.status !== '종료');

  const total = rows.reduce((acc, r) => ({
    hours: acc.hours + r.est.hours,
    sessions: acc.sessions + r.est.sessions,
    revenue: acc.revenue + r.est.revenue,
    amount: acc.amount + r.est.amount
  }), { hours: 0, sessions: 0, revenue: 0, amount: 0 });

  const tableRows = rows.map(({ wp, est }) => {
    const c = wpColor(wp.colorIndex);
    return `
      <tr>
        <td><span style="display:inline-flex; align-items:center; gap:6px;"><span class="wp-dot" style="background:${c.dot};"></span><strong>${escapeHtml(wp.name)}</strong></span></td>
        <td><div>${escapeHtml(wpPayTypeLabel(wp.payType))}</div><div class="text-muted">${escapeHtml(wpPayDescription(wp))}</div></td>
        <td class="tabular">${est.days}일</td>
        <td class="tabular">${fmtHours(est.hours)}</td>
        <td class="tabular">${est.sessions}회</td>
        <td class="tabular">${est.revenue ? fmtWon(est.revenue) : '-'}</td>
        <td class="tabular"><strong style="color:var(--color-primary);">${fmtWon(est.amount)}</strong></td>
        <td class="tabular">매월 ${Number(wp.payDay) || '-'}일</td>
      </tr>`;
  }).join('');

  panel.innerHTML = `
    <div class="wp-toolbar" style="margin-bottom:var(--space-3);">
      ${wpMonthNav('summaryMonth', mk)}
    </div>
    ${wpMonthLoadingNote(mk)}
    <div class="stats-grid">
      <div class="stat-box">
        <div class="stat-label">예상 정산 합계</div>
        <div class="stat-val tabular" style="color:var(--color-primary);">${fmtWon(total.amount)}</div>
        <div class="stat-sub">${monthLabel(mk)} 근무 기록 기준</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">총 근무 시간</div>
        <div class="stat-val tabular">${fmtHours(total.hours)}</div>
        <div class="stat-sub">근무지 ${rows.length}곳</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">진행한 수업</div>
        <div class="stat-val tabular">${total.sessions}회</div>
        <div class="stat-sub">전체 근무지 합계</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">PT 매출 입력 합계</div>
        <div class="stat-val tabular" style="font-size:22px;">${fmtWon(total.revenue)}</div>
        <div class="stat-sub">비율 정산 계산용</div>
      </div>
    </div>
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">💰</span>근무지별 예상 정산</h2>
      </div>
      ${rows.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>근무지</th><th>정산 방식</th><th>근무 일수</th><th>근무 시간</th><th>수업</th><th>PT 매출</th><th>예상 정산</th><th>정산일</th></tr></thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>` : '<div class="wp-empty-inline">이 달에 해당하는 근무지가 없습니다.</div>'}
      <div class="wp-hint" style="margin-top:var(--space-3);">
        예상 정산은 근무 기록에 입력한 근무 시간·수업 수·PT 매출과 근무지의 정산 방식으로 계산한 참고 금액입니다. 세금·공제는 반영되지 않습니다.
      </div>
    </div>`;
}

function renderWpTimetable() {
  const panel = document.getElementById('wpPanel-timetable');
  if (!wpUI.weekStart) wpUI.weekStart = getWeekStart(todayStr());
  const ws = wpUI.weekStart;
  const we = addDays(ws, 6);
  const today = todayStr();
  const dates = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
  const activeIds = new Set(wpData.workplaces.filter(w => w.status !== '종료').map(w => w.id));

  const dayData = dates.map(ds => {
    const dow = parseDateStr(ds).getDay();
    const items = wpData.shifts
      .filter(s => activeIds.has(s.workplaceId) && Number(s.dayOfWeek) === dow && shiftValidOn(s, ds))
      .map(s => {
        const st = timeToMin(s.startTime) ?? 0;
        let en = timeToMin(s.endTime) ?? st;
        if (en <= st) en = 1440;
        return { shift: s, start: st, end: Math.min(en, 1440) };
      })
      .sort((a, b) => (a.start - b.start) || (a.end - b.end));
    const laneEnds = [];
    items.forEach(it => {
      let lane = laneEnds.findIndex(e => e <= it.start);
      if (lane === -1) { lane = laneEnds.length; laneEnds.push(it.end); } else { laneEnds[lane] = it.end; }
      it.lane = lane;
    });
    items.forEach(it => { it.overlap = items.some(o => o !== it && o.start < it.end && it.start < o.end); });
    return { ds, dow, items, lanes: Math.max(1, laneEnds.length) };
  });

  const overlaps = [];
  dayData.forEach(d => {
    for (let i = 0; i < d.items.length; i++) {
      for (let j = i + 1; j < d.items.length; j++) {
        const a = d.items[i], b = d.items[j];
        if (a.start < b.end && b.start < a.end) {
          const wa = getWorkplace(a.shift.workplaceId), wb = getWorkplace(b.shift.workplaceId);
          overlaps.push(`${shortDateLabel(d.ds)} · ${wa ? wa.name : ''} ${a.shift.startTime}~${a.shift.endTime} ↔ ${wb ? wb.name : ''} ${b.shift.startTime}~${b.shift.endTime}`);
        }
      }
    }
  });

  const all = dayData.flatMap(d => d.items);
  let minH = all.length ? Math.floor(Math.min(...all.map(i => i.start)) / 60) : 8;
  let maxH = all.length ? Math.ceil(Math.max(...all.map(i => i.end)) / 60) : 20;
  minH = Math.max(0, Math.min(minH, 9));
  maxH = Math.min(24, Math.max(maxH, minH + 8));
  const totalH = maxH - minH;

  const hourLabels = Array.from({ length: totalH + 1 }, (_, i) => {
    const h = minH + i;
    return `<span class="tt-hour" style="top:${i * TT_HOUR_PX}px;">${String(h).padStart(2, '0')}:00</span>`;
  }).join('');

  const heads = dates.map(ds => {
    const d = parseDateStr(ds);
    const dow = d.getDay();
    const color = dow === 0 ? 'color:var(--color-danger);' : dow === 6 ? 'color:var(--color-cj);' : '';
    return `<div class="tt-head ${ds === today ? 'today' : ''}" style="${ds === today ? '' : color}">${DOW_KO[dow]}<br><span class="tabular" style="font-weight:600;">${d.getMonth() + 1}.${d.getDate()}</span></div>`;
  }).join('');

  const cols = dayData.map(d => {
    const w = 100 / d.lanes;
    const blocks = d.items.map(it => {
      const s = it.shift;
      const wp = getWorkplace(s.workplaceId);
      const c = wpColor(wp ? wp.colorIndex : 1);
      const top = ((it.start - minH * 60) / 60) * TT_HOUR_PX;
      const height = Math.max(24, ((it.end - it.start) / 60) * TT_HOUR_PX - 2);
      return `
        <button type="button" class="tt-block ${it.overlap ? 'overlap' : ''}" data-wp-action="edit-shift" data-id="${escapeHtml(s.id)}"
          title="${escapeHtml(wp ? wp.name : '')} ${escapeHtml(s.startTime)}~${escapeHtml(s.endTime)} ${escapeHtml(s.taskType)}"
          style="top:${top}px; height:${height}px; left:calc(${it.lane * w}% + 2px); width:calc(${w}% - 4px); background:${c.bg}; color:${c.text}; border-left-color:${c.dot};">
          <strong>${escapeHtml(wp ? wp.name : '')}</strong>
          <span class="tabular">${escapeHtml(s.startTime)}~${escapeHtml(s.endTime)}</span>
          <span>${escapeHtml(s.taskType)}</span>
        </button>`;
    }).join('');
    return `<div class="tt-day ${d.ds === today ? 'today' : ''}" style="height:${totalH * TT_HOUR_PX}px;">${blocks}</div>`;
  }).join('');

  const legend = sortedWorkplaces().filter(w => w.status !== '종료').map(w => {
    const c = wpColor(w.colorIndex);
    return `<span><span class="wp-dot" style="background:${c.dot};"></span>${escapeHtml(w.name)}</span>`;
  }).join('');

  panel.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🗓️</span>주간 시간표 한눈에 보기</h2>
        <div class="wp-month-nav">
          <button type="button" class="btn btn-secondary btn-sm" data-wp-action="week-prev" aria-label="이전 주">◀</button>
          <span class="wp-month-label tabular" style="min-width:150px;">${ws.replace(/-/g, '.')} ~ ${we.slice(5).replace('-', '.')}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-wp-action="week-next" aria-label="다음 주">▶</button>
          ${ws !== getWeekStart(today) ? '<button type="button" class="btn btn-ghost btn-sm" data-wp-action="week-today">이번 주</button>' : ''}
          <button type="button" class="btn btn-lime btn-sm" data-wp-action="new-shift">+ 시간표 추가</button>
        </div>
      </div>
      ${overlaps.length ? `
        <div class="wp-alert">
          <strong>⚠️ 근무 시간이 겹치는 일정이 ${overlaps.length}건 있습니다</strong>
          ${overlaps.map(o => `<div>· ${escapeHtml(o)}</div>`).join('')}
        </div>` : ''}
      ${legend ? `<div class="wp-legend">${legend}</div>` : ''}
      ${all.length ? '' : '<div class="wp-empty-inline" style="margin-bottom:var(--space-3);">이 주에 적용되는 근무 시간표가 없습니다. 근무지 상세 화면이나 <b>+ 시간표 추가</b>로 등록하세요.</div>'}
      <div class="tt-wrap">
        <div class="tt-grid">
          <div class="tt-head corner"></div>
          ${heads}
          <div class="tt-time-col" style="height:${totalH * TT_HOUR_PX}px;">${hourLabels}</div>
          ${cols}
        </div>
      </div>
      <div class="wp-hint" style="margin-top:var(--space-3);">블록을 누르면 해당 시간표를 수정할 수 있습니다. 상태가 '종료'인 근무지는 표시되지 않습니다.</div>
    </div>`;
}

// ---------- 근무지 메뉴 이벤트 (위임 방식 · 다시 그려도 유지) ----------
document.getElementById('view-workplaces').addEventListener('click', (e) => {
  const tabBtn = e.target.closest('[data-wp-tab]');
  if (tabBtn) { switchWpTab(tabBtn.dataset.wpTab); return; }

  const el = e.target.closest('[data-wp-action]');
  if (!el) return;
  const action = el.dataset.wpAction;
  const id = el.dataset.id || null;

  switch (action) {
    case 'new-workplace': openWorkplaceForm(); break;
    case 'edit-workplace': openWorkplaceForm(id); break;
    case 'delete-workplace': confirmDeleteWorkplace(id); break;
    case 'open-detail':
      wpUI.detailId = id;
      wpUI.detailMonth = todayStr().slice(0, 7);
      renderWorkplacesMenu();
      document.getElementById('mainScroll')?.scrollTo({ top: 0, behavior: 'smooth' });
      break;
    case 'back-list':
      wpUI.detailId = null;
      renderWorkplacesMenu();
      break;
    case 'new-shift': openShiftForm(id); break;
    case 'edit-shift': openShiftForm(null, id); break;
    case 'new-log': openLogForm(null, { workplaceId: id || (wpUI.detailId && wpUI.tab === 'list' ? wpUI.detailId : null) || (wpUI.logWorkplace !== 'all' ? wpUI.logWorkplace : null) }); break;
    case 'edit-log': openLogForm(id); break;
    case 'quick-log': quickLogFromSchedule(wpUI.quickDate, id); break;
    case 'load-earlier-logs': wpLogs.loadEarlier(); break;
    case 'month-prev':
    case 'month-next':
    case 'month-today': {
      const key = el.dataset.key;
      if (!key || !(key in wpUI)) break;
      wpUI[key] = action === 'month-today' ? todayStr().slice(0, 7) : shiftMonthKey(wpUI[key], action === 'month-prev' ? -1 : 1);
      renderWorkplacesMenu();
      break;
    }
    case 'week-prev': wpUI.weekStart = addDays(wpUI.weekStart || getWeekStart(todayStr()), -7); renderWorkplacesMenu(); break;
    case 'week-next': wpUI.weekStart = addDays(wpUI.weekStart || getWeekStart(todayStr()), 7); renderWorkplacesMenu(); break;
    case 'week-today': wpUI.weekStart = getWeekStart(todayStr()); renderWorkplacesMenu(); break;
    default: break;
  }
});

document.getElementById('view-workplaces').addEventListener('change', (e) => {
  const el = e.target.closest('[data-wp-change]');
  if (!el) return;
  if (el.dataset.wpChange === 'quick-date') {
    wpUI.quickDate = el.value || todayStr();
    ensureLogMonthLoaded(wpUI.quickDate.slice(0, 7));
  } else if (el.dataset.wpChange === 'log-workplace') {
    wpUI.logWorkplace = el.value;
    renderWorkplacesMenu();
  }
});


export {
  addDays,
  addWorkplaceChangeListener,
  calcHours,
  ensureLogMonthLoaded,
  fmtHours,
  fmtWon,
  getWeekStart,
  getWorkplace,
  shiftValidOn,
  sortShifts,
  timeToMin,
  renderWorkplacesMenu,
  resetWorkplaceData,
  sortedWorkplaces,
  subscribeWorkplaceData,
  wpColor,
  wpData,
  wpEstimate,
  wpPayDescription
};
