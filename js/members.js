// 회원관리 메뉴 (3단계 · 회원 목록 / 회원 상세: 기본 정보·결제 이력·출석 기록·수업 기록·체성분·주요 기록)
// 저장: users/{uid}/members · payments · sessions(출석) · lessonLogs(수업 기록) · memberBodyRecords(체성분)
// - 회원 목록은 개수가 적어서 전체 구독
// - 결제·출석·수업 기록·체성분은 계속 쌓이므로 공통 함수(rangeLoader.js)로 최근 3개월만 구독 + "이전 데이터 불러오기"
// - 회원 문서의 totalSessions / remainingSessions / expiresAt / lastSessionDate 는
//   결제·수업 기록을 저장·삭제할 때 그 회원의 기록 전체를 조회해 다시 계산해서 함께 저장한다 (일괄 쓰기)
// - usedSessions(사용 횟수)는 회원 정보에서 직접 조정 가능, 4단계부터는 PT 완료·노쇼 시 자동 차감
// - 회원 화면의 "− 횟수 차감"은 manual 출석 기록 + usedSessions 증가를 한 번에 저장 (출석 기록 탭에서 취소)

import { COLLECTIONS, generateId } from './constants.js';
import {
  closeFormModal,
  emitDataChanged,
  escapeHtml,
  openConfirmModal,
  openFormModal,
  parseDateStr,
  showToast,
  todayStr
} from './ui.js';
import { db } from './firebase.js';
import { createRangedCollection } from './rangeLoader.js';
import { activeMenu } from './app.js';
import { getWorkoutExerciseNames } from './workout.js';
import { buildPaymentTxOps, buildPaymentsRemovalOps } from './ledger.js';
import { fmtWon, getWorkplace, sortedWorkplaces, wpColor, wpData } from './workplaces.js';

const MB_GENDERS = ['', '남', '여'];
const MB_METHODS = ['카드', '현금', '계좌이체'];
const MB_CONDITIONS = ['최상', '좋음', '보통', '피곤함', '통증 있음'];
const MB_RENEW_THRESHOLD = 3;   // 잔여 3회 이하 → 재등록 필요
const MB_DORMANT_DAYS = 30;     // 30일 이상 수업 없음 → 휴면
const MB_COMMON_LIFTS = ['스내치', '클린앤저크', '클린', '저크', '백스쿼트', '프론트스쿼트', '오버헤드스쿼트', '데드리프트', '벤치프레스', '스트릭트프레스'];
const MB_STATUS = {
  active: { label: '활성', badge: 'badge-primary' },
  renew: { label: '재등록 필요', badge: 'badge-warning' },
  expired: { label: '만료', badge: 'badge-danger' },
  dormant: { label: '휴면', badge: 'badge-muted' }
};
const MB_TABS = [
  { key: 'info', label: '기본 정보' },
  { key: 'payments', label: '결제 이력' },
  { key: 'attendance', label: '출석 기록' },
  { key: 'lessons', label: '수업 기록' },
  { key: 'body', label: '체성분' },
  { key: 'records', label: '주요 기록' }
];
const MB_BODY_METRICS = [
  { key: 'weight', label: '체중', unit: 'kg' },
  { key: 'skeletalMuscle', label: '골격근량', unit: 'kg' },
  { key: 'bodyFatPercent', label: '체지방률', unit: '%' },
  { key: 'bodyFatMass', label: '체지방량', unit: 'kg' }
];

const mbData = { members: [], loaded: false };
const mbUI = {
  detailId: null,
  tab: 'info',
  search: '',
  workplace: 'all',
  status: 'all',
  sort: 'name',
  bodyMetric: 'weight',
  recordExercise: ''
};

// 다른 메뉴(일정관리 등)가 회원 데이터 변경을 알 수 있게 하는 알림 목록
const mbChangeListeners = [];
function addMembersChangeListener(fn) { mbChangeListeners.push(fn); }
const mbOnChange = () => {
  if (activeMenu === 'members') renderMembersMenu();
  mbChangeListeners.forEach(fn => { try { fn(); } catch (e) { console.error('[members listener]', e); } });
  emitDataChanged();
};
const mbPayments = createRangedCollection({ collection: COLLECTIONS.payments, onChange: mbOnChange });
const mbSessions = createRangedCollection({ collection: COLLECTIONS.sessions, onChange: mbOnChange });
const mbLessons = createRangedCollection({ collection: COLLECTIONS.lessonLogs, onChange: mbOnChange });
const mbBody = createRangedCollection({ collection: COLLECTIONS.memberBodyRecords, onChange: mbOnChange });
const MB_RANGED = { payments: mbPayments, attendance: mbSessions, lessons: mbLessons, body: mbBody, records: mbLessons };

// ---------- 공통 도우미 ----------
function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function fmtDate(ds) {
  return ds ? String(ds).replace(/-/g, '.') : '-';
}

function fmtNum(n, digits = 1) {
  const v = num(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(digits).replace(/\.?0+$/, '');
}

function daysSince(ds) {
  if (!ds) return null;
  return Math.floor((parseDateStr(todayStr()) - parseDateStr(ds)) / 86400000);
}

function agoText(ds) {
  const d = daysSince(ds);
  if (d === null) return '';
  return d <= 0 ? '오늘' : `${d}일 전`;
}

function ageOf(birth) {
  if (!birth) return null;
  const b = parseDateStr(birth);
  const t = parseDateStr(todayStr());
  let a = t.getFullYear() - b.getFullYear();
  if (t.getMonth() < b.getMonth() || (t.getMonth() === b.getMonth() && t.getDate() < b.getDate())) a--;
  return a >= 0 ? a : null;
}

function mbField(id) {
  const el = document.getElementById(id);
  return el ? el.value : '';
}

function optionList(list, current, labelFn = (x) => x) {
  return list.map(x => `<option value="${escapeHtml(x)}" ${x === current ? 'selected' : ''}>${escapeHtml(labelFn(x))}</option>`).join('');
}

function mbWorkplaceOptions(currentId, emptyLabel = '소속 없음') {
  return `<option value="">${escapeHtml(emptyLabel)}</option>` + sortedWorkplaces().map(w =>
    `<option value="${escapeHtml(w.id)}" ${w.id === currentId ? 'selected' : ''}>${escapeHtml(w.name)}${w.status === '종료' ? ' (종료)' : ''}</option>`
  ).join('');
}

function workplaceBadge(id) {
  const wp = getWorkplace(id);
  if (!wp) return id ? '<span class="text-muted">삭제된 근무지</span>' : '<span class="text-muted">-</span>';
  const c = wpColor(wp.colorIndex);
  return `<span class="mb-wp"><span class="wp-dot" style="background:${c.dot};"></span>${escapeHtml(wp.name)}</span>`;
}

function getMember(id) {
  return mbData.members.find(m => m.id === id) || null;
}

function memberRecords(rc, memberId) {
  return rc.list.filter(r => r.memberId === memberId);
}

function sortByDateDesc(list) {
  return [...list].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.startTime || '').localeCompare(a.startTime || '') || (b.createdAt || 0) - (a.createdAt || 0));
}

// ---------- 상태 자동 계산 ----------
function memberStats(m) {
  const total = Math.max(0, num(m.totalSessions));
  const used = Math.max(0, num(m.usedSessions));
  const remaining = total - used;
  const today = todayStr();
  // 마지막 수업일: 저장된 값 + 지금 불러온 출석·수업 기록 중 가장 최근
  let last = m.lastSessionDate || '';
  memberRecords(mbLessons, m.id).forEach(l => { if (l.date && l.date <= today && l.date > last) last = l.date; });
  memberRecords(mbSessions, m.id).forEach(s => { if (s.status === 'attended' && s.date && s.date <= today && s.date > last) last = s.date; });
  const expiredByDate = !!(m.expiresAt && m.expiresAt < today);
  const ref = last || m.registeredAt || '';
  const idle = ref ? daysSince(ref) : null;
  let status = 'active';
  if (remaining <= 0 || expiredByDate) status = 'expired';
  else if (idle !== null && idle >= MB_DORMANT_DAYS) status = 'dormant';
  else if (remaining <= MB_RENEW_THRESHOLD) status = 'renew';
  return { total, used, remaining, last, idle, status, expiredByDate, noPayment: total === 0 };
}

function statusBadge(st) {
  const s = MB_STATUS[st.status];
  let label = s.label;
  if (st.status === 'expired' && st.noPayment) label = '만료 (결제 없음)';
  else if (st.status === 'expired' && st.expiredByDate && st.remaining > 0) label = '만료 (기간 지남)';
  return `<span class="badge ${s.badge}">${escapeHtml(label)}</span>`;
}

// ---------- 회원 집계값 다시 계산 (그 회원의 기록 전체 기준) ----------
// change: { collection, id, data(null이면 삭제) } — 아직 저장 전인 변경을 반영해서 계산
async function computeMemberAggregate(member, change = null) {
  const filters = [['memberId', '==', member.id]];
  let pays, lessons, sessions;
  try {
    [pays, lessons, sessions] = await Promise.all([
      db.loadWhere(COLLECTIONS.payments, filters),
      db.loadWhere(COLLECTIONS.lessonLogs, filters),
      db.loadWhere(COLLECTIONS.sessions, filters)
    ]);
  } catch (err) {
    console.error('[member aggregate load]', err);
    pays = memberRecords(mbPayments, member.id);
    lessons = memberRecords(mbLessons, member.id);
    sessions = memberRecords(mbSessions, member.id);
  }
  const apply = (list, col) => {
    if (!change || change.collection !== col) return list;
    const rest = list.filter(x => x.id !== change.id);
    return change.data ? [...rest, { ...change.data, id: change.id }] : rest;
  };
  pays = apply(pays, COLLECTIONS.payments);
  lessons = apply(lessons, COLLECTIONS.lessonLogs);
  sessions = apply(sessions, COLLECTIONS.sessions);

  const total = pays.reduce((s, p) => s + Math.max(0, num(p.sessionsAdded)), 0);
  const expiresAt = pays.reduce((mx, p) => (p.validUntil && p.validUntil > mx ? p.validUntil : mx), '');
  const today = todayStr();
  let last = '';
  lessons.forEach(l => { if (l.date && l.date <= today && l.date > last) last = l.date; });
  sessions.forEach(s => { if (s.status === 'attended' && s.date && s.date <= today && s.date > last) last = s.date; });
  const used = Math.max(0, num(member.usedSessions));
  return { ...member, totalSessions: total, remainingSessions: total - used, expiresAt, lastSessionDate: last };
}

// 기록 하나를 저장/삭제하면서 회원 집계값도 같은 일괄 쓰기로 저장
// extraOps: 같은 일괄 쓰기에 함께 넣을 작업 (예: 일정관리에서 수업 기록을 쓸 때 일정·출석 기록에 연결 id 저장)
async function writeRecordWithAggregate(member, collection, id, data, extraOps = []) {
  const updated = await computeMemberAggregate(member, { collection, id, data });
  const ops = [
    data ? { type: 'set', collection, id, data: { ...data, id } } : { type: 'remove', collection, id },
    { type: 'set', collection: COLLECTIONS.members, id: member.id, data: updated },
    ...extraOps
  ];
  db.batchWrite(ops).catch(() => {});
}

// ---------- 데이터 구독 ----------
function subscribeMembersData() {
  db.subscribe(COLLECTIONS.members, list => { mbData.members = list; mbData.loaded = true; mbOnChange(); });
  mbPayments.start();
  mbSessions.start();
  mbLessons.start();
  mbBody.start();
}

function resetMembersData() {
  mbData.members = [];
  mbData.loaded = false;
  [mbPayments, mbSessions, mbLessons, mbBody].forEach(rc => rc.reset());
  mbUI.detailId = null;
  mbUI.tab = 'info';
}

// ---------- 회원 등록·수정 ----------
function openMemberForm(id = null) {
  const m = id ? getMember(id) : null;
  const v = m || { name: '', phone: '', gender: '', birthDate: '', workplaceId: (sortedWorkplaces().find(w => w.status !== '종료') || {}).id || '', registeredAt: todayStr(), goal: '', experience: '', cautions: '', memo: '', usedSessions: 0 };
  const hasWp = wpData.workplaces.length > 0;
  const bodyHtml = `
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="mfName">이름 *</label>
        <input type="text" id="mfName" class="input" maxlength="30" value="${escapeHtml(v.name)}" placeholder="예: 김회원">
      </div>
      <div>
        <label class="field-label" for="mfPhone">연락처</label>
        <input type="tel" id="mfPhone" class="input tabular" maxlength="20" value="${escapeHtml(v.phone)}" placeholder="010-0000-0000">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="mfGender">성별</label>
        <select id="mfGender" class="select">${optionList(MB_GENDERS, v.gender, x => x || '선택 안 함')}</select>
      </div>
      <div>
        <label class="field-label" for="mfBirth">생년월일</label>
        <input type="date" id="mfBirth" class="input tabular" value="${escapeHtml(v.birthDate)}">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="mfWorkplace">소속 근무지</label>
        <select id="mfWorkplace" class="select">${mbWorkplaceOptions(v.workplaceId)}</select>
        ${hasWp ? '' : '<div class="wp-hint">근무지 메뉴에서 근무지를 등록하면 여기서 고를 수 있습니다.</div>'}
      </div>
      <div>
        <label class="field-label" for="mfRegistered">등록일</label>
        <input type="date" id="mfRegistered" class="input tabular" value="${escapeHtml(v.registeredAt)}">
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="mfGoal">운동 목표</label>
      <input type="text" id="mfGoal" class="input" maxlength="100" value="${escapeHtml(v.goal)}" placeholder="예: 체지방 감량, 스쿼트 100kg">
    </div>
    <div class="form-section">
      <label class="field-label" for="mfExperience">운동 경력</label>
      <input type="text" id="mfExperience" class="input" maxlength="100" value="${escapeHtml(v.experience)}" placeholder="예: 헬스 1년, 운동 처음">
    </div>
    <div class="form-section">
      <label class="field-label" for="mfCautions">부상·통증·주의사항</label>
      <textarea id="mfCautions" class="textarea" placeholder="예: 왼쪽 무릎 통증, 허리 디스크 이력">${escapeHtml(v.cautions)}</textarea>
    </div>
    <div class="form-section">
      <label class="field-label" for="mfMemo">메모</label>
      <textarea id="mfMemo" class="textarea">${escapeHtml(v.memo)}</textarea>
    </div>
    <div class="form-section">
      <label class="field-label" for="mfUsed">사용한 PT 횟수</label>
      <input type="number" id="mfUsed" class="input tabular" min="0" step="1" value="${num(v.usedSessions)}" style="max-width:160px;">
      <div class="wp-hint">이미 진행한 수업 횟수를 직접 맞출 때만 고치세요. 잔여 횟수 = 결제로 늘어난 전체 횟수 − 사용한 횟수. (4단계 일정관리부터는 PT 완료 시 자동 차감)</div>
    </div>`;

  const save = () => {
    const name = mbField('mfName').trim();
    if (!name) { showToast('이름을 입력해 주세요.'); document.getElementById('mfName').focus(); return; }
    const usedRaw = mbField('mfUsed');
    const used = usedRaw === '' ? 0 : Number(usedRaw);
    if (!Number.isFinite(used) || used < 0 || !Number.isInteger(used)) { showToast('사용한 PT 횟수는 0 이상의 정수로 입력해 주세요.'); return; }
    const base = m ? { ...m } : {};
    const total = Math.max(0, num(base.totalSessions));
    const data = {
      ...base,
      name,
      phone: mbField('mfPhone').trim(),
      gender: mbField('mfGender'),
      birthDate: mbField('mfBirth'),
      workplaceId: mbField('mfWorkplace'),
      registeredAt: mbField('mfRegistered') || todayStr(),
      goal: mbField('mfGoal').trim(),
      experience: mbField('mfExperience').trim(),
      cautions: mbField('mfCautions').trim(),
      memo: mbField('mfMemo').trim(),
      usedSessions: used,
      totalSessions: total,
      remainingSessions: total - used
    };
    const docId = m ? m.id : generateId(COLLECTIONS.members);
    db.save(COLLECTIONS.members, { ...data, id: docId }, docId).catch(() => {});
    // 화면 즉시 반영 (구독이 곧 최신값으로 덮어씀)
    const local = { ...data, id: docId };
    mbData.members = m ? mbData.members.map(x => (x.id === docId ? { ...x, ...local } : x)) : [...mbData.members, local];
    closeFormModal();
    showToast(m ? '회원 정보를 수정했습니다.' : `'${name}' 회원을 등록했습니다. 결제를 등록하면 PT 횟수가 늘어납니다.`);
    if (!m) { mbUI.detailId = docId; mbUI.tab = 'info'; }
    renderMembersMenu();
  };

  const actions = [];
  if (m) actions.push({ label: '삭제', className: 'btn-danger', alignLeft: true, onClick: () => confirmDeleteMember(m.id) });
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: m ? '수정 저장' : '회원 등록', className: 'btn-primary', onClick: save });
  openFormModal({
    title: m ? '회원 정보 수정' : '새 회원 등록',
    bodyHtml,
    actions,
    onMount: (body) => { if (!m) body.querySelector('#mfName').focus(); }
  });
}

// ---------- 회원 삭제 (기록 같이 삭제 / 기록 남김 선택) ----------
async function confirmDeleteMember(id) {
  const m = getMember(id);
  if (!m) return;
  const filters = [['memberId', '==', id]];
  const cols = [COLLECTIONS.payments, COLLECTIONS.sessions, COLLECTIONS.lessonLogs, COLLECTIONS.memberBodyRecords];
  let lists;
  try {
    lists = await Promise.all(cols.map(c => db.loadWhere(c, filters)));
  } catch (err) {
    console.error('[member delete load]', err);
    lists = [mbPayments, mbSessions, mbLessons, mbBody].map(rc => memberRecords(rc, id));
  }
  const [pays, sess, lessons, bodies] = lists;
  const total = lists.reduce((s, l) => s + l.length, 0);
  const finish = (msg) => {
    closeFormModal();
    mbData.members = mbData.members.filter(x => x.id !== id);
    mbUI.detailId = null;
    renderMembersMenu();
    showToast(msg);
  };
  openFormModal({
    title: `'${m.name}' 회원을 삭제할까요?`,
    bodyHtml: `
      <p class="text-secondary" style="margin:0 0 12px; line-height:1.6;">이 회원과 연결된 기록이 있습니다. 기록을 같이 삭제할지, 남겨둘지 골라 주세요. 삭제는 되돌릴 수 없습니다.</p>
      <div class="wp-info-grid">
        <div class="wp-info-item"><div class="wp-info-label">결제</div><div class="wp-info-val tabular">${pays.length}건</div></div>
        <div class="wp-info-item"><div class="wp-info-label">출석 기록</div><div class="wp-info-val tabular">${sess.length}건</div></div>
        <div class="wp-info-item"><div class="wp-info-label">수업 기록</div><div class="wp-info-val tabular">${lessons.length}건</div></div>
        <div class="wp-info-item"><div class="wp-info-label">체성분</div><div class="wp-info-val tabular">${bodies.length}건</div></div>
      </div>
      <div class="wp-hint" style="margin-top:10px;">기록을 남기면 회원 목록에서는 사라지지만, 결제 내역 등은 그대로 보관됩니다. (5단계 가계부 수입 내역 등)</div>`,
    actions: [
      { label: '취소', className: 'btn-secondary', alignLeft: true, onClick: closeFormModal },
      {
        label: '회원만 삭제 (기록 남김)', className: 'btn-secondary',
        onClick: () => {
          db.remove(COLLECTIONS.members, id).catch(() => {});
          finish('회원을 삭제했습니다. 연결된 기록은 남겨두었습니다.');
        }
      },
      {
        label: `기록까지 모두 삭제 (${total}건)`, className: 'btn-danger',
        onClick: async (btn) => {
          if (btn) btn.disabled = true;
          const ops = [{ type: 'remove', collection: COLLECTIONS.members, id }];
          cols.forEach((c, i) => lists[i].forEach(r => ops.push({ type: 'remove', collection: c, id: r.id })));
          // 결제와 연결된 가계부 수입(PT 수업료)도 함께 삭제
          ops.push(...await buildPaymentsRemovalOps(pays));
          for (let i = 0; i < ops.length; i += 450) db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
          finish('회원과 연결된 기록을 모두 삭제했습니다.');
        }
      }
    ]
  });
}

// ---------- 결제 등록·수정 ----------
function openPaymentForm(memberId, paymentId = null) {
  const m = getMember(memberId);
  if (!m) return;
  const p = paymentId ? mbPayments.list.find(x => x.id === paymentId) : null;
  const v = p || { date: todayStr(), productName: '', sessionsAdded: 10, amount: '', method: '카드', validUntil: '', workplaceId: m.workplaceId, memo: '' };
  const bodyHtml = `
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="pfDate">결제일 *</label>
        <input type="date" id="pfDate" class="input tabular" value="${escapeHtml(v.date)}">
      </div>
      <div>
        <label class="field-label" for="pfProduct">상품</label>
        <input type="text" id="pfProduct" class="input" maxlength="40" value="${escapeHtml(v.productName)}" placeholder="예: PT 10회">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="pfSessions">PT 횟수 *</label>
        <input type="number" id="pfSessions" class="input tabular" min="0" step="1" value="${escapeHtml(String(v.sessionsAdded))}">
      </div>
      <div>
        <label class="field-label" for="pfAmount">금액 (원)</label>
        <input type="number" id="pfAmount" class="input tabular" min="0" step="1000" value="${escapeHtml(String(v.amount))}" placeholder="예: 600000">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="pfMethod">결제 수단</label>
        <select id="pfMethod" class="select">${optionList(MB_METHODS, v.method)}</select>
      </div>
      <div>
        <label class="field-label" for="pfValid">유효기간 (마지막 날)</label>
        <input type="date" id="pfValid" class="input tabular" value="${escapeHtml(v.validUntil)}">
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="pfWorkplace">근무지</label>
      <select id="pfWorkplace" class="select">${mbWorkplaceOptions(v.workplaceId, '선택 안 함')}</select>
    </div>
    <div class="form-section">
      <label class="field-label" for="pfMemo">메모</label>
      <input type="text" id="pfMemo" class="input" maxlength="100" value="${escapeHtml(v.memo)}">
    </div>
    <div class="wp-hint">저장하면 이 회원의 전체·잔여 PT 횟수가 자동으로 다시 계산되고, 금액은 가계부에 "PT 수업료" 수입으로 자동 기록됩니다.</div>`;

  const save = async (btn) => {
    const date = mbField('pfDate');
    if (!date) { showToast('결제일을 입력해 주세요.'); return; }
    const sessions = Number(mbField('pfSessions'));
    if (mbField('pfSessions') === '' || !Number.isInteger(sessions) || sessions < 0) { showToast('PT 횟수는 0 이상의 정수로 입력해 주세요.'); return; }
    const amountRaw = mbField('pfAmount');
    const amount = amountRaw === '' ? 0 : Number(amountRaw);
    if (!Number.isFinite(amount) || amount < 0) { showToast('금액은 0 이상으로 입력해 주세요.'); return; }
    if (sessions === 0 && amount === 0) { showToast('PT 횟수나 금액을 입력해 주세요.'); return; }
    const validUntil = mbField('pfValid');
    if (validUntil && validUntil < date) { showToast('유효기간이 결제일보다 빠릅니다.'); return; }
    const id = p ? p.id : generateId(COLLECTIONS.payments);
    const data = {
      ...(p || {}),
      memberId: m.id,
      workplaceId: mbField('pfWorkplace'),
      date,
      productName: mbField('pfProduct').trim() || `PT ${sessions}회`,
      sessionsAdded: sessions,
      amount,
      method: mbField('pfMethod'),
      validUntil,
      linkedTransactionId: p ? p.linkedTransactionId || '' : '',
      memo: mbField('pfMemo').trim()
    };
    if (btn) btn.disabled = true;
    // 가계부 "PT 수업료" 수입 자동 추가·수정 (결제와 같은 일괄 쓰기)
    const { ops: txOps, txId } = await buildPaymentTxOps({ ...data, id }, m, p);
    data.linkedTransactionId = txId;
    await writeRecordWithAggregate(m, COLLECTIONS.payments, id, data, txOps);
    closeFormModal();
    showToast(p ? '결제 내역을 수정했습니다.' : `결제를 등록했습니다. PT ${sessions}회가 추가되었습니다.`);
  };

  const actions = [];
  if (p) actions.push({ label: '삭제', className: 'btn-danger', alignLeft: true, onClick: () => confirmDeletePayment(m.id, p.id) });
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: p ? '수정 저장' : '결제 등록', className: 'btn-primary', onClick: save });
  openFormModal({ title: p ? '결제 내역 수정' : `${m.name} · 결제 등록`, bodyHtml, actions });
}

function confirmDeletePayment(memberId, paymentId) {
  const m = getMember(memberId);
  const p = mbPayments.list.find(x => x.id === paymentId);
  if (!m || !p) return;
  openConfirmModal(
    '결제 내역을 삭제할까요?',
    `${fmtDate(p.date)} ${p.productName} (PT ${num(p.sessionsAdded)}회 · ${fmtWon(p.amount)})\n삭제하면 이 회원의 전체·잔여 PT 횟수에서 ${num(p.sessionsAdded)}회가 빠집니다. 되돌릴 수 없습니다.`,
    '삭제',
    'btn-danger',
    async () => {
      const { ops: txOps } = await buildPaymentTxOps(null, m, p);
      await writeRecordWithAggregate(m, COLLECTIONS.payments, p.id, null, txOps);
      closeFormModal();
      showToast('결제 내역을 삭제했습니다.');
    }
  );
}

// ---------- PT 횟수 직접 차감 ----------
// 일정관리 없이 회원 화면에서 바로 횟수를 차감한다.
// 출석 기록(sessions)에 manual: true 로 남기고, 회원의 usedSessions를 올리는 일을 한 번의 일괄 쓰기로 처리.
// 취소는 출석 기록 탭의 "차감 취소"에서 (직접 차감한 기록만).
function openDeductForm(memberId) {
  const m = getMember(memberId);
  if (!m) return;
  const st = memberStats(m);
  if (st.remaining <= 0) {
    showToast(st.noPayment ? '결제 등록으로 PT 횟수를 먼저 추가해 주세요.' : '잔여 횟수가 없어요. 재등록(결제 등록) 후에 차감할 수 있어요.');
    return;
  }
  const bodyHtml = `
    <div class="mb-deduct-now">
      <div class="wp-metric-label">현재 잔여 / 전체</div>
      <div class="wp-kpi-val tabular"><span id="dfNow">${st.remaining}</span> / ${st.total}회</div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="dfDate">수업 날짜 *</label>
        <input type="date" id="dfDate" class="input tabular" value="${escapeHtml(todayStr())}" max="${escapeHtml(todayStr())}">
      </div>
      <div>
        <label class="field-label" for="dfCount">차감 횟수 *</label>
        <input type="number" id="dfCount" class="input tabular" min="1" max="${st.remaining}" step="1" value="1">
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="dfWorkplace">근무지</label>
      <select id="dfWorkplace" class="select">${mbWorkplaceOptions(m.workplaceId)}</select>
    </div>
    <div class="form-section">
      <label class="field-label" for="dfMemo">메모</label>
      <input type="text" id="dfMemo" class="input" maxlength="100" placeholder="예: 일정 없이 진행한 수업">
      <div class="wp-hint">차감하면 출석 기록에 "직접 차감"으로 남고 마지막 수업일도 이 날짜로 바뀝니다. 잘못 눌렀으면 출석 기록 탭에서 취소할 수 있어요.</div>
    </div>
    <div class="mb-deduct-after wp-hint" id="dfAfter"></div>`;

  const refreshAfter = (body) => {
    const n = Number(body.querySelector('#dfCount').value);
    const el = body.querySelector('#dfAfter');
    if (Number.isInteger(n) && n >= 1 && n <= st.remaining) el.innerHTML = `차감 후 잔여: <b class="tabular">${st.remaining - n}회</b>`;
    else el.textContent = '';
  };

  const save = async () => {
    const date = mbField('dfDate');
    const count = Number(mbField('dfCount'));
    if (!date) { showToast('수업 날짜를 입력해 주세요.'); return; }
    if (date > todayStr()) { showToast('오늘 이후 날짜로는 차감할 수 없어요.'); return; }
    if (!Number.isInteger(count) || count < 1) { showToast('차감 횟수는 1 이상의 정수로 입력해 주세요.'); return; }
    if (count > st.remaining) { showToast(`잔여 횟수(${st.remaining}회)보다 많이 차감할 수 없어요.`); return; }
    const sessionId = generateId(COLLECTIONS.sessions);
    const session = {
      memberId: m.id, workplaceId: mbField('dfWorkplace'), scheduleId: '', date,
      startTime: '', endTime: '', status: 'attended', lessonLogId: '', content: '', feedback: '',
      manual: true, count, memo: mbField('dfMemo').trim()
    };
    const used = Math.max(0, num(m.usedSessions)) + count;
    const updated = await computeMemberAggregate({ ...m, usedSessions: used }, { collection: COLLECTIONS.sessions, id: sessionId, data: session });
    db.batchWrite([
      { type: 'set', collection: COLLECTIONS.sessions, id: sessionId, data: { ...session, id: sessionId } },
      { type: 'set', collection: COLLECTIONS.members, id: m.id, data: updated }
    ]).catch(() => {});
    closeFormModal();
    showToast(`${m.name} 회원 PT ${count}회를 차감했어요. (잔여 ${st.remaining - count}회)`);
    emitDataChanged();
  };

  openFormModal({
    title: `${m.name} · PT 횟수 차감`,
    bodyHtml,
    actions: [
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      { label: '차감하기', className: 'btn-primary', onClick: save }
    ],
    onMount: (body) => {
      refreshAfter(body);
      body.querySelector('#dfCount').addEventListener('input', () => refreshAfter(body));
    }
  });
}

function confirmUndoDeduct(memberId, sessionId) {
  const m = getMember(memberId);
  const s = mbSessions.list.find(x => x.id === sessionId);
  if (!m || !s || !s.manual) return;
  const count = Math.max(1, num(s.count, 1));
  openConfirmModal(
    '횟수 차감을 취소할까요?',
    `${fmtDate(s.date)} 직접 차감 ${count}회\n취소하면 이 출석 기록이 지워지고 잔여 횟수가 ${count}회 돌아옵니다.`,
    '차감 취소',
    'btn-danger',
    async () => {
      const used = Math.max(0, num(m.usedSessions) - count);
      const updated = await computeMemberAggregate({ ...m, usedSessions: used }, { collection: COLLECTIONS.sessions, id: s.id, data: null });
      db.batchWrite([
        { type: 'remove', collection: COLLECTIONS.sessions, id: s.id },
        { type: 'set', collection: COLLECTIONS.members, id: m.id, data: updated }
      ]).catch(() => {});
      closeFormModal();
      showToast(`차감을 취소했어요. 잔여 횟수가 ${count}회 돌아왔습니다.`);
      emitDataChanged();
    }
  );
}

// ---------- 수업 기록 등록·수정 ----------
function exerciseNameSuggestions(memberId) {
  const names = [];
  const add = (n) => { const t = String(n || '').trim(); if (t && !names.includes(t)) names.push(t); };
  getWorkoutExerciseNames().forEach(add);
  MB_COMMON_LIFTS.forEach(add);
  memberRecords(mbLessons, memberId).forEach(l => (l.exercises || []).forEach(e => add(e.name)));
  return names;
}

function exerciseRowHtml(ex = {}) {
  return `
    <div class="mb-ex-row" data-ex-row>
      <input type="text" class="input" data-ex="name" list="mbExerciseList" maxlength="40" placeholder="운동 이름 (고르거나 직접 입력)" value="${escapeHtml(ex.name || '')}">
      <input type="number" class="input tabular" data-ex="weight" min="0" step="0.5" placeholder="중량 kg" value="${ex.weight === undefined || ex.weight === '' ? '' : escapeHtml(String(ex.weight))}">
      <input type="number" class="input tabular" data-ex="sets" min="0" step="1" placeholder="세트" value="${ex.sets === undefined || ex.sets === '' ? '' : escapeHtml(String(ex.sets))}">
      <span class="mb-ex-x">×</span>
      <input type="number" class="input tabular" data-ex="reps" min="0" step="1" placeholder="횟수" value="${ex.reps === undefined || ex.reps === '' ? '' : escapeHtml(String(ex.reps))}">
      <button type="button" class="btn btn-ghost btn-sm" data-ex-remove aria-label="이 운동 삭제">✕</button>
    </div>`;
}

// link: 일정관리에서 완료한 PT 수업으로부터 열 때 { date, workplaceId, session, schedule }
//       → 수업 기록의 sessionId, 일정·출석 기록의 lessonLogId를 같은 일괄 쓰기로 연결
function openLessonForm(memberId, lessonId = null, link = null) {
  const m = getMember(memberId);
  if (!m) return;
  const l = lessonId ? mbLessons.list.find(x => x.id === lessonId) : null;
  const v = l || { date: (link && link.date) || todayStr(), workplaceId: link ? link.workplaceId : m.workplaceId, exercises: [{}], condition: '보통', feedback: '' };
  const exList = (v.exercises && v.exercises.length) ? v.exercises : [{}];
  const bodyHtml = `
    <datalist id="mbExerciseList">${exerciseNameSuggestions(m.id).map(n => `<option value="${escapeHtml(n)}"></option>`).join('')}</datalist>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="lfmDate">수업 날짜 *</label>
        <input type="date" id="lfmDate" class="input tabular" value="${escapeHtml(v.date)}">
      </div>
      <div>
        <label class="field-label" for="lfmWorkplace">근무지</label>
        <select id="lfmWorkplace" class="select">${mbWorkplaceOptions(v.workplaceId, '선택 안 함')}</select>
      </div>
    </div>
    <div class="form-section">
      <label class="field-label">한 운동 (중량 · 세트 × 횟수)</label>
      <div id="lfmExercises">${exList.map(exerciseRowHtml).join('')}</div>
      <button type="button" class="btn btn-secondary btn-sm" id="lfmAddEx" style="margin-top:8px;">+ 운동 추가</button>
      <div class="wp-hint">운동 이름 칸을 누르면 운동 메뉴의 종목 목록이 나옵니다. 목록에 없으면 직접 입력하세요.</div>
    </div>
    <div class="form-section">
      <label class="field-label">회원 컨디션</label>
      <div class="wp-chip-group" id="lfmCondition">
        ${MB_CONDITIONS.map(c => `<button type="button" class="wp-chip ${c === v.condition ? 'selected' : ''}" data-cond="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="lfmFeedback">피드백 메모</label>
      <textarea id="lfmFeedback" class="textarea" placeholder="예: 스쿼트 시 무릎 모임 주의, 다음엔 5kg 증량">${escapeHtml(v.feedback)}</textarea>
    </div>`;

  const collectExercises = () => {
    const rows = [...document.querySelectorAll('#lfmExercises [data-ex-row]')];
    return rows.map(r => {
      const g = (k) => r.querySelector(`[data-ex="${k}"]`).value;
      return { name: g('name').trim(), weight: g('weight'), sets: g('sets'), reps: g('reps') };
    }).filter(e => e.name || e.weight || e.sets || e.reps);
  };

  const save = async (btn) => {
    const date = mbField('lfmDate');
    if (!date) { showToast('수업 날짜를 입력해 주세요.'); return; }
    const raw = collectExercises();
    if (raw.some(e => !e.name)) { showToast('운동 이름이 빈 칸인 줄이 있습니다.'); return; }
    const bad = raw.find(e => [e.weight, e.sets, e.reps].some(x => x !== '' && (!Number.isFinite(Number(x)) || Number(x) < 0)));
    if (bad) { showToast('중량·세트·횟수에는 0 이상의 숫자를 입력해 주세요.'); return; }
    const exercises = raw.map(e => ({
      name: e.name,
      weight: e.weight === '' ? '' : Number(e.weight),
      sets: e.sets === '' ? '' : Number(e.sets),
      reps: e.reps === '' ? '' : Number(e.reps)
    }));
    const feedback = mbField('lfmFeedback').trim();
    if (!exercises.length && !feedback) { showToast('운동이나 피드백 중 하나는 입력해 주세요.'); return; }
    const condEl = document.querySelector('#lfmCondition .wp-chip.selected');
    const id = l ? l.id : generateId(COLLECTIONS.lessonLogs);
    const data = {
      ...(l || {}),
      memberId: m.id,
      workplaceId: mbField('lfmWorkplace'),
      date,
      sessionId: l ? l.sessionId || '' : ((link && link.session && link.session.id) || ''),
      exercises,
      condition: condEl ? condEl.dataset.cond : '',
      feedback
    };
    if (btn) btn.disabled = true;
    const extraOps = [];
    if (link && !l) {
      if (link.schedule) extraOps.push({ type: 'set', collection: COLLECTIONS.schedules, id: link.schedule.id, data: { ...link.schedule, lessonLogId: id } });
      if (link.session) extraOps.push({ type: 'set', collection: COLLECTIONS.sessions, id: link.session.id, data: { ...link.session, lessonLogId: id } });
    }
    await writeRecordWithAggregate(m, COLLECTIONS.lessonLogs, id, data, extraOps);
    closeFormModal();
    showToast(l ? '수업 기록을 수정했습니다.' : '수업 기록을 저장했습니다.');
  };

  const actions = [];
  if (l) {
    actions.push({
      label: '삭제', className: 'btn-danger', alignLeft: true,
      onClick: () => openConfirmModal('수업 기록을 삭제할까요?', `${fmtDate(l.date)} 수업 기록을 삭제합니다. 되돌릴 수 없습니다.`, '삭제', 'btn-danger', async () => {
        await writeRecordWithAggregate(m, COLLECTIONS.lessonLogs, l.id, null);
        closeFormModal();
        showToast('수업 기록을 삭제했습니다.');
      })
    });
  }
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: l ? '수정 저장' : '수업 기록 저장', className: 'btn-primary', onClick: save });
  openFormModal({
    title: l ? '수업 기록 수정' : `${m.name} · 수업 기록`,
    bodyHtml,
    actions,
    onMount: (body) => {
      body.querySelector('#lfmAddEx').addEventListener('click', () => {
        body.querySelector('#lfmExercises').insertAdjacentHTML('beforeend', exerciseRowHtml({}));
        const rows = body.querySelectorAll('#lfmExercises [data-ex-row]');
        rows[rows.length - 1].querySelector('[data-ex="name"]').focus();
      });
      body.querySelector('#lfmExercises').addEventListener('click', (e) => {
        const rm = e.target.closest('[data-ex-remove]');
        if (!rm) return;
        const rows = body.querySelectorAll('#lfmExercises [data-ex-row]');
        if (rows.length <= 1) { rows[0].querySelectorAll('input').forEach(i => { i.value = ''; }); return; }
        rm.closest('[data-ex-row]').remove();
      });
      body.querySelector('#lfmCondition').addEventListener('click', (e) => {
        const chip = e.target.closest('[data-cond]');
        if (!chip) return;
        const was = chip.classList.contains('selected');
        body.querySelectorAll('#lfmCondition .wp-chip').forEach(c => c.classList.remove('selected'));
        if (!was) chip.classList.add('selected');
      });
    }
  });
}

// ---------- 체성분 등록·수정 ----------
function openBodyForm(memberId, recordId = null) {
  const m = getMember(memberId);
  if (!m) return;
  const r = recordId ? mbBody.list.find(x => x.id === recordId) : null;
  const val = (k) => (r && num(r[k]) ? String(r[k]) : '');
  const bodyHtml = `
    <div class="form-section">
      <label class="field-label" for="bfDate">측정 날짜 *</label>
      <input type="date" id="bfDate" class="input tabular" value="${escapeHtml(r ? r.date : todayStr())}" style="max-width:220px;">
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="bfWeight">체중 (kg)</label>
        <input type="number" id="bfWeight" class="input tabular" min="0" step="0.1" value="${val('weight')}">
      </div>
      <div>
        <label class="field-label" for="bfMuscle">골격근량 (kg)</label>
        <input type="number" id="bfMuscle" class="input tabular" min="0" step="0.1" value="${val('skeletalMuscle')}">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="bfFatPct">체지방률 (%)</label>
        <input type="number" id="bfFatPct" class="input tabular" min="0" max="100" step="0.1" value="${val('bodyFatPercent')}">
      </div>
      <div>
        <label class="field-label" for="bfFatMass">체지방량 (kg)</label>
        <input type="number" id="bfFatMass" class="input tabular" min="0" step="0.1" value="${val('bodyFatMass')}">
        <div class="wp-hint">비워두면 체중 × 체지방률로 자동 계산합니다.</div>
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="bfMemo">메모</label>
      <input type="text" id="bfMemo" class="input" maxlength="100" value="${escapeHtml(r ? r.memo : '')}" placeholder="예: 인바디 측정">
    </div>`;

  const save = () => {
    const date = mbField('bfDate');
    if (!date) { showToast('측정 날짜를 입력해 주세요.'); return; }
    const fields = { weight: 'bfWeight', skeletalMuscle: 'bfMuscle', bodyFatPercent: 'bfFatPct', bodyFatMass: 'bfFatMass' };
    const vals = {};
    for (const [k, idv] of Object.entries(fields)) {
      const s = mbField(idv);
      const n = s === '' ? 0 : Number(s);
      if (!Number.isFinite(n) || n < 0) { showToast('체성분 값은 0 이상의 숫자로 입력해 주세요.'); return; }
      vals[k] = n;
    }
    if (vals.bodyFatPercent > 100) { showToast('체지방률은 100% 이하로 입력해 주세요.'); return; }
    if (!vals.weight && !vals.skeletalMuscle && !vals.bodyFatPercent && !vals.bodyFatMass) { showToast('체성분 값을 하나 이상 입력해 주세요.'); return; }
    if (!vals.bodyFatMass && vals.weight && vals.bodyFatPercent) vals.bodyFatMass = Math.round(vals.weight * vals.bodyFatPercent) / 100;
    const id = r ? r.id : generateId(COLLECTIONS.memberBodyRecords);
    db.save(COLLECTIONS.memberBodyRecords, { ...(r || {}), ...vals, memberId: m.id, date, memo: mbField('bfMemo').trim(), id }, id).catch(() => {});
    closeFormModal();
    showToast(r ? '체성분 기록을 수정했습니다.' : '체성분을 기록했습니다.');
  };

  const actions = [];
  if (r) {
    actions.push({
      label: '삭제', className: 'btn-danger', alignLeft: true,
      onClick: () => openConfirmModal('체성분 기록을 삭제할까요?', `${fmtDate(r.date)} 측정 기록을 삭제합니다. 되돌릴 수 없습니다.`, '삭제', 'btn-danger', () => {
        db.remove(COLLECTIONS.memberBodyRecords, r.id).catch(() => {});
        closeFormModal();
        showToast('체성분 기록을 삭제했습니다.');
      })
    });
  }
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: r ? '수정 저장' : '체성분 저장', className: 'btn-primary', onClick: save });
  openFormModal({ title: r ? '체성분 수정' : `${m.name} · 체성분 기록`, bodyHtml, actions });
}

// ---------- 그래프 (SVG 선 그래프) ----------
function lineChartHtml(points, unit, { height = 200, small = false } = {}) {
  const pts = points.filter(p => Number.isFinite(p.value));
  if (pts.length === 0) return '<div class="wp-empty-inline">그래프로 볼 기록이 없습니다.</div>';
  const W = small ? 160 : 640;
  const H = small ? 44 : height;
  const padL = small ? 4 : 44;
  const padR = small ? 4 : 16;
  const padT = small ? 6 : 18;
  const padB = small ? 6 : 30;
  const vals = pts.map(p => p.value);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  min -= span * 0.12; max += span * 0.12;
  const x = (i) => (pts.length === 1 ? (padL + W - padR) / 2 : padL + (i * (W - padL - padR)) / (pts.length - 1));
  const y = (v) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const bestIdx = vals.indexOf(Math.max(...vals));
  if (small) {
    return `<svg class="mb-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <path d="${path}" style="fill:none; stroke:var(--color-primary); stroke-width:2; vector-effect:non-scaling-stroke;"/>
      <circle cx="${x(pts.length - 1).toFixed(1)}" cy="${y(pts[pts.length - 1].value).toFixed(1)}" r="3" style="fill:var(--color-primary);"/>
    </svg>`;
  }
  const grid = [0, 0.5, 1].map(f => {
    const v = min + (max - min) * (1 - f);
    const yy = padT + f * (H - padT - padB);
    return `<line x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}" style="stroke:var(--color-border); stroke-width:1;"/>
      <text x="${padL - 6}" y="${yy + 4}" text-anchor="end" class="mb-chart-axis">${fmtNum(v)}</text>`;
  }).join('');
  const labelEvery = Math.max(1, Math.ceil(pts.length / 6));
  const xLabels = pts.map((p, i) => (i % labelEvery === 0 || i === pts.length - 1)
    ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="mb-chart-axis">${escapeHtml(p.date.slice(5).replace('-', '.'))}</text>` : '').join('');
  const dots = pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${i === bestIdx ? 5 : 3.5}" style="fill:${i === bestIdx ? 'var(--color-accent-lime)' : 'var(--color-card)'}; stroke:var(--color-primary); stroke-width:2;"><title>${escapeHtml(fmtDate(p.date))} · ${fmtNum(p.value)}${escapeHtml(unit)}</title></circle>`).join('');
  return `<div class="mb-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="변화 그래프">
    ${grid}
    <path d="${path}" style="fill:none; stroke:var(--color-primary); stroke-width:2.5; stroke-linejoin:round; stroke-linecap:round;"/>
    ${dots}${xLabels}
  </svg></div>`;
}

// ---------- 화면: 회원 목록 ----------
function filteredMembers() {
  const q = mbUI.search.trim().toLowerCase();
  let list = mbData.members.map(m => ({ m, st: memberStats(m) }));
  if (q) list = list.filter(({ m }) => (m.name || '').toLowerCase().includes(q) || (m.phone || '').replace(/-/g, '').includes(q.replace(/-/g, '')));
  if (mbUI.workplace !== 'all') list = list.filter(({ m }) => (mbUI.workplace === 'none' ? !m.workplaceId : m.workplaceId === mbUI.workplace));
  if (mbUI.status !== 'all') list = list.filter(({ st }) => st.status === mbUI.status);
  const byName = (a, b) => (a.m.name || '').localeCompare(b.m.name || '', 'ko');
  if (mbUI.sort === 'name') list.sort(byName);
  if (mbUI.sort === 'remaining') list.sort((a, b) => a.st.remaining - b.st.remaining || byName(a, b));
  if (mbUI.sort === 'recent') list.sort((a, b) => (b.st.last || '').localeCompare(a.st.last || '') || byName(a, b));
  return list;
}

function memberListBodyHtml() {
  if (!mbData.members.length) {
    return `
      <div class="card">
        <div class="empty-state">
          <div class="empty-icon">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg>
          </div>
          <h2 class="empty-title">${mbData.loaded ? '아직 등록된 회원이 없습니다' : '회원 목록을 불러오는 중입니다'}</h2>
          <p class="empty-desc">회원을 등록하고 결제를 기록하면 잔여 PT 횟수와 상태(재등록 필요·만료·휴면)가 자동으로 계산됩니다.</p>
          <button type="button" class="btn btn-lime" data-mb-action="new-member">+ 새 회원</button>
        </div>
      </div>`;
  }
  const all = mbData.members.map(m => memberStats(m));
  const count = (s) => all.filter(x => x.status === s).length;
  const kpi = (key, label, n) => `
    <button type="button" class="mb-kpi ${mbUI.status === key ? 'active' : ''}" data-mb-action="status-filter" data-status="${key}">
      <div class="wp-metric-label">${label}</div><div class="wp-kpi-val tabular">${n}명</div>
    </button>`;
  const list = filteredMembers();
  const rows = list.map(({ m, st }) => `
    <tr class="mb-row" data-mb-action="open-member" data-id="${escapeHtml(m.id)}">
      <td><strong>${escapeHtml(m.name)}</strong></td>
      <td class="tabular">${escapeHtml(m.phone || '-')}</td>
      <td>${workplaceBadge(m.workplaceId)}</td>
      <td class="tabular">${fmtDate(m.registeredAt)}</td>
      <td class="tabular"><strong class="${st.remaining <= MB_RENEW_THRESHOLD ? 'mb-low' : ''}">${st.remaining}</strong> / ${st.total}회</td>
      <td class="tabular">${st.last ? `${fmtDate(st.last)} <span class="text-muted">(${agoText(st.last)})</span>` : '<span class="text-muted">-</span>'}</td>
      <td>${statusBadge(st)}</td>
    </tr>`).join('');
  const cards = list.map(({ m, st }) => `
    <button type="button" class="mb-card" data-mb-action="open-member" data-id="${escapeHtml(m.id)}">
      <div class="mb-card-top"><strong>${escapeHtml(m.name)}</strong>${statusBadge(st)}</div>
      <div class="mb-card-meta">${workplaceBadge(m.workplaceId)}<span class="tabular">${escapeHtml(m.phone || '')}</span></div>
      <div class="mb-card-nums">
        <div><div class="wp-metric-label">잔여 / 전체</div><div class="tabular"><strong class="${st.remaining <= MB_RENEW_THRESHOLD ? 'mb-low' : ''}">${st.remaining}</strong> / ${st.total}회</div></div>
        <div><div class="wp-metric-label">마지막 수업</div><div class="tabular">${st.last ? fmtDate(st.last) : '-'}</div></div>
        <div><div class="wp-metric-label">등록일</div><div class="tabular">${fmtDate(m.registeredAt)}</div></div>
      </div>
    </button>`).join('');
  return `
    <div class="mb-kpi-row">
      ${kpi('all', '전체', all.length)}
      ${kpi('active', '활성', count('active'))}
      ${kpi('renew', '재등록 필요', count('renew'))}
      ${kpi('expired', '만료', count('expired'))}
      ${kpi('dormant', '휴면', count('dormant'))}
    </div>
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">👥</span>회원 목록 <span class="badge badge-muted tabular">${list.length}명</span></h2>
      </div>
      ${list.length ? `
        <div class="table-wrap mb-table-view">
          <table class="table">
            <thead><tr><th>이름</th><th>연락처</th><th>소속 근무지</th><th>등록일</th><th>잔여/전체 PT</th><th>마지막 수업일</th><th>상태</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="mb-card-list">${cards}</div>` : '<div class="wp-empty-inline">조건에 맞는 회원이 없습니다. 검색어나 필터를 바꿔 보세요.</div>'}
      <div class="wp-hint" style="margin-top:10px;">상태 기준: 재등록 필요 = 잔여 ${MB_RENEW_THRESHOLD}회 이하 · 만료 = 잔여 0회 또는 유효기간 지남 · 휴면 = ${MB_DORMANT_DAYS}일 이상 수업 없음</div>
    </div>`;
}

function memberListHtml() {
  const wpOpts = sortedWorkplaces().map(w => `<option value="${escapeHtml(w.id)}" ${mbUI.workplace === w.id ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
  const sel = (v, cur) => (v === cur ? 'selected' : '');
  return `
    <div class="mb-toolbar">
      <input type="search" class="input mb-search" data-mb-change="search" placeholder="이름·연락처 검색" value="${escapeHtml(mbUI.search)}" aria-label="회원 검색">
      <select class="select" data-mb-change="workplace" aria-label="근무지 필터">
        <option value="all" ${sel('all', mbUI.workplace)}>전체 근무지</option>
        ${wpOpts}
        <option value="none" ${sel('none', mbUI.workplace)}>소속 없음</option>
      </select>
      <select class="select" data-mb-change="status" aria-label="상태 필터">
        <option value="all" ${sel('all', mbUI.status)}>전체 상태</option>
        ${Object.entries(MB_STATUS).map(([k, s]) => `<option value="${k}" ${sel(k, mbUI.status)}>${s.label}</option>`).join('')}
      </select>
      <select class="select" data-mb-change="sort" aria-label="정렬">
        <option value="name" ${sel('name', mbUI.sort)}>이름순</option>
        <option value="remaining" ${sel('remaining', mbUI.sort)}>잔여 횟수 적은 순</option>
        <option value="recent" ${sel('recent', mbUI.sort)}>최근 수업순</option>
      </select>
      <button type="button" class="btn btn-lime btn-sm mb-new-btn" data-mb-action="new-member">+ 새 회원</button>
    </div>
    <div id="mbListBody">${memberListBodyHtml()}</div>`;
}

// ---------- 화면: 회원 상세 ----------
function rangeBarHtml(rc, what) {
  if (!rc.fromMonth) return '';
  return `
    <div class="range-bar">
      <span>📂 <b>${escapeHtml(rc.fromLabel)}</b>부터의 ${escapeHtml(what)}을 불러왔어요${rc.isLoadingEarlier ? ' · 불러오는 중…' : ''}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-mb-action="load-earlier" ${rc.isLoadingEarlier ? 'disabled' : ''}>이전 데이터 불러오기 (3개월)</button>
    </div>`;
}

function infoItem(label, value, wide = false) {
  return `<div class="wp-info-item ${wide ? 'wide' : ''}"><div class="wp-info-label">${label}</div><div class="wp-info-val">${escapeHtml(value || '-')}</div></div>`;
}

function tabInfoHtml(m) {
  const age = ageOf(m.birthDate);
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🪪</span>기본 정보</h2>
        <button type="button" class="btn btn-secondary btn-sm" data-mb-action="edit-member" data-id="${escapeHtml(m.id)}">정보 수정</button>
      </div>
      ${m.cautions ? `<div class="wp-alert"><strong>⚠️ 부상·통증·주의사항</strong><span style="white-space:pre-wrap;">${escapeHtml(m.cautions)}</span></div>` : ''}
      <div class="wp-info-grid">
        ${infoItem('연락처', m.phone)}
        ${infoItem('성별', m.gender)}
        ${infoItem('생년월일', m.birthDate ? `${fmtDate(m.birthDate)}${age !== null ? ` (만 ${age}세)` : ''}` : '')}
        ${infoItem('등록일', fmtDate(m.registeredAt))}
        <div class="wp-info-item"><div class="wp-info-label">소속 근무지</div><div class="wp-info-val">${workplaceBadge(m.workplaceId)}</div></div>
        ${infoItem('운동 경력', m.experience)}
        ${infoItem('운동 목표', m.goal, true)}
      </div>
      ${m.memo ? `<div class="wp-memo">${escapeHtml(m.memo)}</div>` : ''}
    </div>`;
}

function tabPaymentsHtml(m, st) {
  const list = sortByDateDesc(memberRecords(mbPayments, m.id));
  const rows = list.map(p => `
    <tr>
      <td class="tabular">${fmtDate(p.date)}</td>
      <td><strong>${escapeHtml(p.productName || '-')}</strong></td>
      <td class="tabular">${num(p.sessionsAdded)}회</td>
      <td class="tabular">${fmtWon(p.amount)}</td>
      <td><span class="badge badge-muted">${escapeHtml(p.method || '-')}</span></td>
      <td class="tabular">${p.validUntil ? `${fmtDate(p.validUntil)}${p.validUntil < todayStr() ? ' <span class="badge badge-danger">지남</span>' : ''}` : '-'}</td>
      <td><button type="button" class="btn btn-secondary btn-sm" data-mb-action="edit-payment" data-id="${escapeHtml(p.id)}">수정</button></td>
    </tr>`).join('');
  const sum = list.reduce((s, p) => s + num(p.amount), 0);
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">💳</span>결제 이력</h2>
        <button type="button" class="btn btn-lime btn-sm" data-mb-action="new-payment">+ 결제 등록</button>
      </div>
      <div class="wp-kpi-row">
        <div class="wp-kpi"><div class="wp-metric-label">전체 PT</div><div class="wp-kpi-val tabular">${st.total}회</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">사용</div><div class="wp-kpi-val tabular">${st.used}회</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">잔여</div><div class="wp-kpi-val tabular ${st.remaining <= MB_RENEW_THRESHOLD ? 'mb-low' : ''}">${st.remaining}회</div></div>
      </div>
      ${list.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>결제일</th><th>상품</th><th>횟수</th><th>금액</th><th>결제 수단</th><th>유효기간</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="wp-hint" style="margin-top:8px;">불러온 기간의 결제 합계: <b class="tabular">${fmtWon(sum)}</b> · 전체·잔여 횟수는 모든 기간의 결제 기준입니다.</div>`
      : '<div class="wp-empty-inline">불러온 기간에 결제 내역이 없습니다.<br><b>+ 결제 등록</b>으로 PT 횟수를 추가하세요.</div>'}
      ${rangeBarHtml(mbPayments, '결제 이력')}
    </div>`;
}

function tabAttendanceHtml(m) {
  const list = sortByDateDesc(memberRecords(mbSessions, m.id));
  const label = { attended: ['출석', 'badge-success'], noshow: ['노쇼', 'badge-danger'], canceled: ['취소', 'badge-muted'] };
  const rows = list.map(s => {
    const [t, b] = label[s.status] || [s.status || '-', 'badge-muted'];
    const manual = !!s.manual;
    const cnt = Math.max(1, num(s.count, 1));
    return `
      <tr>
        <td class="tabular">${fmtDate(s.date)}</td>
        <td class="tabular">${s.startTime ? `${escapeHtml(s.startTime)}${s.endTime ? `~${escapeHtml(s.endTime)}` : ''}` : '-'}</td>
        <td>${workplaceBadge(s.workplaceId)}</td>
        <td><span class="badge ${b}">${escapeHtml(t)}</span>${manual ? ` <span class="badge badge-muted">직접 차감 ${cnt}회</span>` : ''}${manual && s.memo ? `<div class="text-muted">${escapeHtml(s.memo)}</div>` : ''}</td>
        <td>${manual ? `<button type="button" class="btn btn-secondary btn-sm" data-mb-action="undo-deduct" data-id="${escapeHtml(s.id)}">차감 취소</button>` : ''}</td>
      </tr>`;
  }).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">✅</span>출석 기록</h2>
      </div>
      ${list.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>날짜</th><th>시간</th><th>근무지</th><th>상태</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>` : '<div class="wp-empty-inline">아직 출석 기록이 없습니다.<br>일정관리에서 PT 수업을 <b>완료·노쇼</b> 처리하거나, 위의 <b>− 횟수 차감</b>을 누르면 여기에 쌓이고 잔여 횟수가 차감됩니다.</div>'}
      ${rangeBarHtml(mbSessions, '출석 기록')}
    </div>`;
}

function exerciseText(e) {
  const parts = [];
  if (e.weight !== '' && e.weight !== undefined && e.weight !== null) parts.push(`${fmtNum(e.weight)}kg`);
  if ((e.sets !== '' && e.sets !== undefined) || (e.reps !== '' && e.reps !== undefined)) parts.push(`${e.sets === '' || e.sets === undefined ? '-' : e.sets}×${e.reps === '' || e.reps === undefined ? '-' : e.reps}`);
  return `<span class="mb-ex"><b>${escapeHtml(e.name)}</b>${parts.length ? ` <span class="tabular">${escapeHtml(parts.join(' '))}</span>` : ''}</span>`;
}

function conditionBadge(c) {
  if (!c) return '';
  const cls = c === '최상' || c === '좋음' ? 'badge-success' : c === '보통' ? 'badge-muted' : 'badge-warning';
  return `<span class="badge ${cls}">컨디션 ${escapeHtml(c)}</span>`;
}

function tabLessonsHtml(m) {
  const list = sortByDateDesc(memberRecords(mbLessons, m.id));
  const items = list.map(l => `
    <div class="mb-lesson">
      <div class="mb-lesson-head">
        <div><strong class="tabular">${fmtDate(l.date)}</strong> ${conditionBadge(l.condition)} ${l.workplaceId ? workplaceBadge(l.workplaceId) : ''}</div>
        <button type="button" class="btn btn-secondary btn-sm" data-mb-action="edit-lesson" data-id="${escapeHtml(l.id)}">수정</button>
      </div>
      ${(l.exercises || []).length ? `<div class="mb-ex-list">${l.exercises.map(exerciseText).join('')}</div>` : ''}
      ${l.feedback ? `<div class="mb-feedback">${escapeHtml(l.feedback)}</div>` : ''}
    </div>`).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">📝</span>수업 기록</h2>
        <button type="button" class="btn btn-lime btn-sm" data-mb-action="new-lesson">+ 수업 기록</button>
      </div>
      ${list.length ? `<div class="mb-lesson-list">${items}</div>` : '<div class="wp-empty-inline">불러온 기간에 수업 기록이 없습니다.<br><b>+ 수업 기록</b>으로 그날 한 운동과 피드백을 남기세요.</div>'}
      ${rangeBarHtml(mbLessons, '수업 기록')}
    </div>`;
}

function tabBodyHtml(m) {
  const list = sortByDateDesc(memberRecords(mbBody, m.id));
  const metric = MB_BODY_METRICS.find(x => x.key === mbUI.bodyMetric) || MB_BODY_METRICS[0];
  const chronological = [...list].reverse().filter(r => num(r[metric.key]) > 0).map(r => ({ date: r.date, value: num(r[metric.key]) }));
  const latest = list[0];
  const first = [...list].reverse().find(r => num(r[metric.key]) > 0);
  const lastWith = list.find(r => num(r[metric.key]) > 0);
  const diff = first && lastWith && first !== lastWith ? num(lastWith[metric.key]) - num(first[metric.key]) : null;
  const rows = list.map(r => `
    <tr>
      <td class="tabular">${fmtDate(r.date)}</td>
      <td class="tabular">${num(r.weight) ? `${fmtNum(r.weight)}kg` : '-'}</td>
      <td class="tabular">${num(r.skeletalMuscle) ? `${fmtNum(r.skeletalMuscle)}kg` : '-'}</td>
      <td class="tabular">${num(r.bodyFatPercent) ? `${fmtNum(r.bodyFatPercent)}%` : '-'}</td>
      <td class="tabular">${num(r.bodyFatMass) ? `${fmtNum(r.bodyFatMass)}kg` : '-'}</td>
      <td class="text-secondary">${escapeHtml(r.memo || '')}</td>
      <td><button type="button" class="btn btn-secondary btn-sm" data-mb-action="edit-body" data-id="${escapeHtml(r.id)}">수정</button></td>
    </tr>`).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">⚖️</span>체성분</h2>
        <button type="button" class="btn btn-lime btn-sm" data-mb-action="new-body">+ 체성분 기록</button>
      </div>
      ${list.length ? `
        <div class="wp-kpi-row mb-kpi-4">
          ${MB_BODY_METRICS.map(x => `<div class="wp-kpi"><div class="wp-metric-label">최근 ${x.label}</div><div class="wp-kpi-val tabular">${latest && num(latest[x.key]) ? `${fmtNum(latest[x.key])}${x.unit}` : '-'}</div></div>`).join('')}
        </div>
        <div class="mb-chart-head">
          <div class="tabs" role="tablist">
            ${MB_BODY_METRICS.map(x => `<button type="button" class="tab-btn ${x.key === metric.key ? 'active' : ''}" data-mb-action="body-metric" data-metric="${x.key}">${x.label}</button>`).join('')}
          </div>
          ${diff !== null ? `<span class="text-secondary tabular">처음 대비 <b class="${diff > 0 ? 'mb-up' : diff < 0 ? 'mb-down' : ''}">${diff > 0 ? '+' : ''}${fmtNum(diff)}${metric.unit}</b></span>` : ''}
        </div>
        ${lineChartHtml(chronological, metric.unit)}
        <div class="table-wrap" style="margin-top:12px;">
          <table class="table">
            <thead><tr><th>날짜</th><th>체중</th><th>골격근량</th><th>체지방률</th><th>체지방량</th><th>메모</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>` : '<div class="wp-empty-inline">불러온 기간에 체성분 기록이 없습니다.<br><b>+ 체성분 기록</b>으로 측정 결과를 남기면 변화 그래프가 그려집니다.</div>'}
      ${rangeBarHtml(mbBody, '체성분 기록')}
    </div>`;
}

// 수업 기록에서 종목별 최고 중량과 변화
function exerciseProgress(memberId) {
  const map = new Map();
  memberRecords(mbLessons, memberId).forEach(l => {
    (l.exercises || []).forEach(e => {
      const w = Number(e.weight);
      const name = String(e.name || '').trim();
      if (!name || !Number.isFinite(w) || w <= 0 || e.weight === '') return;
      if (!map.has(name)) map.set(name, new Map());
      const byDate = map.get(name);
      byDate.set(l.date, Math.max(byDate.get(l.date) || 0, w));
    });
  });
  return [...map.entries()].map(([name, byDate]) => {
    const pts = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, value]) => ({ date, value }));
    const best = pts.reduce((b, p) => (p.value > b.value || (p.value === b.value && p.date > b.date) ? p : b), pts[0]);
    return { name, pts, best, first: pts[0], last: pts[pts.length - 1] };
  }).sort((a, b) => b.last.date.localeCompare(a.last.date) || a.name.localeCompare(b.name, 'ko'));
}

function tabRecordsHtml(m) {
  const prog = exerciseProgress(m.id);
  if (prog.length && !prog.some(p => p.name === mbUI.recordExercise)) mbUI.recordExercise = prog[0].name;
  const sel = prog.find(p => p.name === mbUI.recordExercise);
  const rows = prog.map(p => {
    const diff = p.last.value - p.first.value;
    return `
      <tr class="mb-row ${sel && sel.name === p.name ? 'selected' : ''}" data-mb-action="record-exercise" data-name="${escapeHtml(p.name)}">
        <td><strong>${escapeHtml(p.name)}</strong></td>
        <td class="tabular"><strong style="color:var(--color-primary);">${fmtNum(p.best.value)}kg</strong> <span class="text-muted">${fmtDate(p.best.date)}</span></td>
        <td class="tabular">${fmtNum(p.first.value)} → ${fmtNum(p.last.value)}kg ${p.pts.length > 1 ? `<b class="${diff > 0 ? 'mb-up' : diff < 0 ? 'mb-down' : ''}">(${diff > 0 ? '+' : ''}${fmtNum(diff)})</b>` : ''}</td>
        <td class="tabular">${p.pts.length}회</td>
        <td style="width:140px;">${p.pts.length > 1 ? lineChartHtml(p.pts, 'kg', { small: true }) : ''}</td>
      </tr>`;
  }).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🏆</span>주요 기록 (종목별 최고 중량)</h2>
      </div>
      ${prog.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>종목</th><th>최고 중량</th><th>처음 → 최근</th><th>기록 수</th><th>변화</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        ${sel ? `
          <div class="mb-chart-head" style="margin-top:16px;"><strong>${escapeHtml(sel.name)} 중량 변화</strong><span class="text-muted">날짜별 최고 중량 · 연두색 점이 최고 기록</span></div>
          ${lineChartHtml(sel.pts, 'kg')}` : ''}
        <div class="wp-hint" style="margin-top:8px;">불러온 기간의 수업 기록 기준입니다. 더 예전 기록까지 보려면 아래 버튼을 누르세요.</div>`
      : '<div class="wp-empty-inline">중량이 입력된 수업 기록이 없습니다.<br>수업 기록에 운동과 중량을 남기면 종목별 최고 중량과 변화가 자동으로 정리됩니다.</div>'}
      ${rangeBarHtml(mbLessons, '수업 기록')}
    </div>`;
}

function memberDetailHtml(m) {
  const st = memberStats(m);
  const panels = {
    info: () => tabInfoHtml(m),
    payments: () => tabPaymentsHtml(m, st),
    attendance: () => tabAttendanceHtml(m),
    lessons: () => tabLessonsHtml(m),
    body: () => tabBodyHtml(m),
    records: () => tabRecordsHtml(m)
  };
  const wp = getWorkplace(m.workplaceId);
  const c = wp ? wpColor(wp.colorIndex) : null;
  return `
    <div style="margin-bottom:12px;">
      <button type="button" class="btn btn-ghost btn-sm" data-mb-action="back-list">← 회원 목록</button>
    </div>
    <div class="card" ${c ? `style="border-top:5px solid ${c.dot};"` : ''}>
      <div class="card-header">
        <h2 class="card-title">${escapeHtml(m.name)} ${statusBadge(st)}</h2>
        <div class="wp-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-mb-action="edit-member" data-id="${escapeHtml(m.id)}">정보 수정</button>
          <button type="button" class="btn btn-danger btn-sm" data-mb-action="delete-member" data-id="${escapeHtml(m.id)}">삭제</button>
        </div>
      </div>
      <div class="mb-summary">
        <div><div class="wp-metric-label">잔여 / 전체 PT</div><div class="wp-kpi-val tabular"><span class="${st.remaining <= MB_RENEW_THRESHOLD ? 'mb-low' : ''}">${st.remaining}</span> / ${st.total}회</div></div>
        <div><div class="wp-metric-label">마지막 수업일</div><div class="wp-kpi-val tabular">${st.last ? fmtDate(st.last) : '-'}</div>${st.last ? `<div class="text-muted">${agoText(st.last)}</div>` : ''}</div>
        <div><div class="wp-metric-label">유효기간</div><div class="wp-kpi-val tabular">${m.expiresAt ? fmtDate(m.expiresAt) : '-'}</div></div>
        <div><div class="wp-metric-label">소속 근무지</div><div class="wp-kpi-val" style="font-size:15px;">${workplaceBadge(m.workplaceId)}</div></div>
      </div>
      <div class="mb-quick">
        <button type="button" class="btn btn-lime btn-sm" data-mb-action="new-payment">+ 결제 등록</button>
        <button type="button" class="btn btn-primary btn-sm" data-mb-action="deduct-session">− 횟수 차감</button>
        <button type="button" class="btn btn-secondary btn-sm" data-mb-action="new-lesson">+ 수업 기록</button>
        <button type="button" class="btn btn-secondary btn-sm" data-mb-action="new-body">+ 체성분</button>
      </div>
    </div>
    <div class="mb-tabs-wrap">
      <div class="tabs mb-tabs" role="tablist">
        ${MB_TABS.map(t => `<button type="button" class="tab-btn ${t.key === mbUI.tab ? 'active' : ''}" data-mb-action="tab" data-tab="${t.key}">${t.label}</button>`).join('')}
      </div>
    </div>
    ${(panels[mbUI.tab] || panels.info)()}`;
}

function renderMembersMenu() {
  const root = document.getElementById('mbRoot');
  if (!root) return;
  if (mbUI.detailId) {
    const m = getMember(mbUI.detailId);
    if (m) { root.innerHTML = memberDetailHtml(m); return; }
    if (mbData.loaded) mbUI.detailId = null;
  }
  // 목록: 검색창 입력 중에는 목록 부분만 다시 그림 (입력 커서 유지)
  const body = document.getElementById('mbListBody');
  const search = root.querySelector('[data-mb-change="search"]');
  if (body && search && document.activeElement === search) {
    body.innerHTML = memberListBodyHtml();
    return;
  }
  root.innerHTML = memberListHtml();
}

// ---------- 이벤트 (위임 방식) ----------
document.getElementById('view-members').addEventListener('click', (e) => {
  const el = e.target.closest('[data-mb-action]');
  if (!el) return;
  const action = el.dataset.mbAction;
  const id = el.dataset.id || null;
  const memberId = mbUI.detailId;
  switch (action) {
    case 'new-member': openMemberForm(); break;
    case 'edit-member': openMemberForm(id || memberId); break;
    case 'delete-member': confirmDeleteMember(id || memberId); break;
    case 'open-member':
      mbUI.detailId = id;
      mbUI.tab = 'info';
      renderMembersMenu();
      document.getElementById('mainScroll')?.scrollTo({ top: 0, behavior: 'smooth' });
      break;
    case 'back-list': mbUI.detailId = null; renderMembersMenu(); break;
    case 'tab': mbUI.tab = el.dataset.tab; renderMembersMenu(); break;
    case 'status-filter': mbUI.status = el.dataset.status; renderMembersMenu(); break;
    case 'new-payment': openPaymentForm(memberId); break;
    case 'edit-payment': openPaymentForm(memberId, id); break;
    case 'deduct-session': openDeductForm(memberId); break;
    case 'undo-deduct': confirmUndoDeduct(memberId, id); break;
    case 'new-lesson': openLessonForm(memberId); break;
    case 'edit-lesson': openLessonForm(memberId, id); break;
    case 'new-body': openBodyForm(memberId); break;
    case 'edit-body': openBodyForm(memberId, id); break;
    case 'body-metric': mbUI.bodyMetric = el.dataset.metric; renderMembersMenu(); break;
    case 'record-exercise': mbUI.recordExercise = el.dataset.name; renderMembersMenu(); break;
    case 'load-earlier': {
      const rc = MB_RANGED[mbUI.tab];
      if (rc) rc.loadEarlier();
      break;
    }
    default: break;
  }
});

document.getElementById('view-members').addEventListener('input', (e) => {
  const el = e.target.closest('[data-mb-change="search"]');
  if (!el) return;
  mbUI.search = el.value;
  const body = document.getElementById('mbListBody');
  if (body) body.innerHTML = memberListBodyHtml();
});

document.getElementById('view-members').addEventListener('change', (e) => {
  const el = e.target.closest('[data-mb-change]');
  if (!el || el.dataset.mbChange === 'search') return;
  mbUI[el.dataset.mbChange] = el.value;
  const body = document.getElementById('mbListBody');
  if (body) body.innerHTML = memberListBodyHtml();
});

// 대시보드에서 회원 카드를 누르면 상태 필터를 건 목록으로
function setMemberListFilter(status = 'all') {
  mbUI.detailId = null;
  mbUI.status = status;
  mbUI.search = '';
}

function openMemberDetail(id) {
  mbUI.detailId = id;
  mbUI.tab = 'info';
}

export {
  openMemberDetail,
  setMemberListFilter,
  addMembersChangeListener,
  lineChartHtml,
  computeMemberAggregate,
  getMember,
  mbData,
  mbLessons,
  mbSessions,
  memberStats,
  openLessonForm,
  renderMembersMenu,
  resetMembersData,
  subscribeMembersData
};
