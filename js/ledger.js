// 가계부 메뉴 (5단계)
// 저장: users/{uid}/transactions(내역) · ledgerMonthly(월별 합계) · recurringItems(정기 항목) · ledgerSettings/main(분류)
// - 내역은 최근 3개월 + "이전 데이터 불러오기" (공통 rangeLoader)
// - 12개월 추이는 월별 합계 문서(ledgerMonthly, 한 달에 문서 1개)만 읽는다 → 내역이 많아도 읽기 약 12회
//   내역을 저장·삭제할 때 그 달 합계를 같은 일괄 쓰기로 다시 계산해 저장 (monthSummaryOps)
// - 회원 결제 ↔ "PT 수업료" 수입 자동 연동: members.js가 buildPaymentTxOps를 불러 같은 일괄 쓰기에 넣는다
// - 정기 항목: 문서 id를 rec_{항목id}_{YYYYMM}로 고정해서 같은 달에 두 번 생기지 않게 함

import { COLLECTIONS, generateId } from './constants.js';
import {
  closeFormModal,
  emitDataChanged,
  escapeHtml,
  openConfirmModal,
  openFormModal,
  showToast,
  todayStr
} from './ui.js';
import { db } from './firebase.js';
import { createRangedCollection, monthLabelKo, shiftMonth } from './rangeLoader.js';
import { activeMenu } from './app.js';
import {
  addWorkplaceChangeListener,
  ensureLogMonthLoaded,
  fmtHours,
  fmtWon,
  getWorkplace,
  sortedWorkplaces,
  wpColor,
  wpData,
  wpEstimate,
  wpPayDescription
} from './workplaces.js';

const DEFAULT_INCOME = ['근무지 정산(급여)', 'PT 수업료', '그룹 수업', '개인 레슨', '기타'];
const DEFAULT_EXPENSE = ['센터 수수료·임대료', '장비·용품', '교육·자격증', '식비', '교통', '보험·세금', '기타'];
const CAT_SETTLEMENT = '근무지 정산(급여)';
const CAT_PT = 'PT 수업료';
const LOCKED_CATS = [CAT_SETTLEMENT, CAT_PT];   // 자동 연동에 쓰여서 이름 변경·삭제 불가
const METHODS = ['계좌이체', '카드', '현금', '기타'];
const COLOR_INCOME = '#1DA1C2';   // 디자인 가이드 스카이 시안 (차트 색 검사 통과)
const COLOR_EXPENSE = '#F06A35';  // 디자인 가이드 코랄 오렌지
const SOURCE_LABEL = { payment: '회원 결제', settlement: '정산 입금', recurring: '정기' };

const lgData = { settings: null, recurring: [], monthly: [], recurringLoaded: false };
const lgUI = {
  month: todayStr().slice(0, 7),
  catType: 'expense',
  period: 'month',      // month | custom
  from: '',
  to: '',
  type: 'all',
  category: 'all',
  workplace: 'all',
  search: ''
};

const lgOnChange = () => {
  if (activeMenu === 'finance') renderLedgerMenu();
  scheduleHeal();
  emitDataChanged();
};
const lgTx = createRangedCollection({ collection: COLLECTIONS.transactions, onChange: lgOnChange });
let monthlyUnsub = null;

// ---------- 도우미 ----------
function won(n) { return fmtWon(n); }
function signedWon(t) { return `${t.type === 'income' ? '+' : '−'}${won(t.amount)}`; }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function fmtDate(ds) { return ds ? ds.replace(/-/g, '.') : '-'; }
function monthOf(ds) { return (ds || '').slice(0, 7); }
function lastDayOf(mk) { const [y, m] = mk.split('-').map(Number); return new Date(y, m, 0).getDate(); }

function incomeCats() {
  const s = lgData.settings;
  return s && Array.isArray(s.incomeCategories) && s.incomeCategories.length ? s.incomeCategories : DEFAULT_INCOME;
}
function expenseCats() {
  const s = lgData.settings;
  return s && Array.isArray(s.expenseCategories) && s.expenseCategories.length ? s.expenseCategories : DEFAULT_EXPENSE;
}
function catsOf(type) { return type === 'income' ? incomeCats() : expenseCats(); }

function wpLabel(id) {
  const wp = getWorkplace(id);
  if (!wp) return id ? '<span class="text-muted">삭제된 근무지</span>' : '';
  return `<span class="mb-wp"><span class="wp-dot" style="background:${wpColor(wp.colorIndex).dot};"></span>${escapeHtml(wp.name)}</span>`;
}

// ---------- 월별 합계 ----------
function summarize(list, mk) {
  const sum = { month: mk, income: 0, expense: 0, count: 0, byCategory: {}, byWorkplace: {} };
  list.forEach(t => {
    const a = num(t.amount);
    if (t.type === 'income') {
      sum.income += a;
      if (t.workplaceId) sum.byWorkplace[t.workplaceId] = (sum.byWorkplace[t.workplaceId] || 0) + a;
    } else sum.expense += a;
    const key = `${t.type === 'income' ? 'i' : 'e'}:${t.category || '기타'}`;
    sum.byCategory[key] = (sum.byCategory[key] || 0) + a;
    sum.count++;
  });
  return sum;
}

async function monthTx(mk) {
  if (lgTx.hasMonth(mk)) return lgTx.list.filter(t => monthOf(t.date) === mk);
  try {
    return await db.loadWhere(COLLECTIONS.transactions, [['date', '>=', `${mk}-01`], ['date', '<', `${shiftMonth(mk, 1)}-01`]]);
  } catch (err) {
    console.error('[ledger month load]', err);
    return lgTx.list.filter(t => monthOf(t.date) === mk);
  }
}

// changes: [{ id, data(null = 삭제) }] → 영향받는 달의 합계 문서 저장 작업
async function monthSummaryOps(changes) {
  const months = new Set();
  changes.forEach(c => {
    if (c.data && c.data.date) months.add(monthOf(c.data.date));
    if (c.oldDate) months.add(monthOf(c.oldDate));
  });
  const ops = [];
  for (const mk of months) {
    if (!mk) continue;
    let list = await monthTx(mk);
    changes.forEach(c => {
      list = list.filter(t => t.id !== c.id);
      if (c.data && monthOf(c.data.date) === mk) list.push({ ...c.data, id: c.id });
    });
    ops.push({ type: 'set', collection: COLLECTIONS.ledgerMonthly, id: mk, data: { ...summarize(list, mk), id: mk } });
  }
  return ops;
}

async function writeTx(changes) {
  // changes: [{ id, data|null, oldDate }]
  const ops = changes.map(c => (c.data
    ? { type: 'set', collection: COLLECTIONS.transactions, id: c.id, data: { ...c.data, id: c.id } }
    : { type: 'remove', collection: COLLECTIONS.transactions, id: c.id }));
  ops.push(...await monthSummaryOps(changes));
  for (let i = 0; i < ops.length; i += 450) db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
}

// 불러온 달의 합계 문서가 실제 내역과 다르면 바로잡기 (백업 복원 등으로 어긋난 경우)
let healTimer = null;
function scheduleHeal() {
  clearTimeout(healTimer);
  healTimer = setTimeout(healLoadedMonths, 2500);
}
function healLoadedMonths() {
  if (!db.uid || !lgTx.fromMonth) return;
  const ops = [];
  const cur = todayStr().slice(0, 7);
  for (let mk = lgTx.fromMonth; mk <= cur; mk = shiftMonth(mk, 1)) {
    if (!lgTx.hasMonth(mk)) continue;
    const s = summarize(lgTx.list.filter(t => monthOf(t.date) === mk), mk);
    const stored = lgData.monthly.find(x => x.month === mk);
    if (!stored && !s.count) continue;
    if (!stored || num(stored.income) !== s.income || num(stored.expense) !== s.expense || num(stored.count) !== s.count) {
      ops.push({ type: 'set', collection: COLLECTIONS.ledgerMonthly, id: mk, data: { ...s, id: mk } });
    }
  }
  if (ops.length) db.batchWrite(ops).catch(() => {});
}

// ---------- 회원 결제 ↔ PT 수업료 (members.js에서 호출) ----------
// payment: 저장할 결제(null이면 삭제), oldPayment: 수정·삭제 전 결제
async function buildPaymentTxOps(payment, member, oldPayment = null) {
  const oldTxId = oldPayment && oldPayment.linkedTransactionId;
  const changes = [];
  let txId = '';
  if (payment && num(payment.amount) > 0) {
    txId = oldTxId || generateId(COLLECTIONS.transactions);
    changes.push({
      id: txId,
      oldDate: oldPayment ? oldPayment.date : '',
      data: {
        date: payment.date,
        type: 'income',
        category: CAT_PT,
        amount: num(payment.amount),
        workplaceId: payment.workplaceId || '',
        method: payment.method || '카드',
        memo: `${member ? member.name : '회원'} · ${payment.productName || 'PT'}`,
        memberId: payment.memberId,
        linkedPaymentId: payment.id,
        source: 'payment'
      }
    });
  } else if (oldTxId) {
    changes.push({ id: oldTxId, oldDate: oldPayment.date, data: null });
  }
  const ops = changes.map(c => (c.data
    ? { type: 'set', collection: COLLECTIONS.transactions, id: c.id, data: { ...c.data, id: c.id } }
    : { type: 'remove', collection: COLLECTIONS.transactions, id: c.id }));
  ops.push(...await monthSummaryOps(changes));
  return { ops, txId };
}

// 회원 삭제 시 결제 여러 건의 연결 내역 삭제
async function buildPaymentsRemovalOps(payments) {
  const changes = payments.filter(p => p.linkedTransactionId).map(p => ({ id: p.linkedTransactionId, oldDate: p.date, data: null }));
  if (!changes.length) return [];
  const ops = changes.map(c => ({ type: 'remove', collection: COLLECTIONS.transactions, id: c.id }));
  ops.push(...await monthSummaryOps(changes));
  return ops;
}

// 이 기능 이전에 등록한 회원 결제 가져오기
async function importOldPayments() {
  let pays;
  let members;
  try {
    [pays, members] = await Promise.all([db.load(COLLECTIONS.payments), db.load(COLLECTIONS.members)]);
  } catch (err) {
    showToast('회원 결제를 불러오지 못했습니다.');
    return;
  }
  const todo = pays.filter(p => !p.linkedTransactionId && num(p.amount) > 0);
  if (!todo.length) { showToast('가계부에 추가할 회원 결제가 없습니다. (이미 모두 연결됨)'); return; }
  const total = todo.reduce((s, p) => s + num(p.amount), 0);
  openConfirmModal(
    '회원 결제를 가계부에 추가할까요?',
    `가계부에 아직 없는 회원 결제 ${todo.length}건 (합계 ${won(total)})을 "PT 수업료" 수입으로 추가합니다.`,
    `${todo.length}건 추가`,
    'btn-primary',
    async () => {
      const ops = [];
      const changes = [];
      todo.forEach(p => {
        const m = members.find(x => x.id === p.memberId);
        const id = generateId(COLLECTIONS.transactions);
        const data = {
          date: p.date, type: 'income', category: CAT_PT, amount: num(p.amount), workplaceId: p.workplaceId || '',
          method: p.method || '카드', memo: `${m ? m.name : '회원'} · ${p.productName || 'PT'}`, memberId: p.memberId, linkedPaymentId: p.id, source: 'payment'
        };
        changes.push({ id, data });
        ops.push({ type: 'set', collection: COLLECTIONS.transactions, id, data: { ...data, id } });
        ops.push({ type: 'set', collection: COLLECTIONS.payments, id: p.id, data: { ...p, linkedTransactionId: id } });
      });
      ops.push(...await monthSummaryOps(changes));
      for (let i = 0; i < ops.length; i += 450) db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
      closeFormModal();
      showToast(`회원 결제 ${todo.length}건을 가계부에 추가했습니다.`);
    }
  );
}

// ---------- 정기 항목 자동 생성 ----------
async function generateRecurring() {
  if (!db.uid || !lgData.recurringLoaded) return;
  const cur = todayStr().slice(0, 7);
  const changes = [];
  const itemOps = [];
  lgData.recurring.filter(r => r.active !== false && num(r.amount) > 0).forEach(r => {
    let mk = r.lastGeneratedMonth ? shiftMonth(r.lastGeneratedMonth, 1) : (r.startMonth || cur);
    if (mk < shiftMonth(cur, -11)) mk = shiftMonth(cur, -11);   // 아주 오래 안 열었어도 최대 12개월만
    let last = '';
    for (; mk <= cur; mk = shiftMonth(mk, 1)) {
      const day = Math.min(Math.max(1, num(r.dayOfMonth) || 1), lastDayOf(mk));
      const id = `rec_${r.id}_${mk.replace('-', '')}`;
      changes.push({
        id,
        data: {
          date: `${mk}-${String(day).padStart(2, '0')}`, type: r.type || 'expense', category: r.category || '기타', amount: num(r.amount),
          workplaceId: r.workplaceId || '', method: r.method || '계좌이체', memo: r.title || r.memo || '정기 항목', recurringId: r.id, source: 'recurring'
        }
      });
      last = mk;
    }
    if (last) itemOps.push({ type: 'set', collection: COLLECTIONS.recurringItems, id: r.id, data: { ...r, lastGeneratedMonth: last } });
  });
  if (!changes.length) return;
  const ops = changes.map(c => ({ type: 'set', collection: COLLECTIONS.transactions, id: c.id, data: { ...c.data, id: c.id } }));
  ops.push(...itemOps, ...await monthSummaryOps(changes));
  for (let i = 0; i < ops.length; i += 450) db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
  showToast(`정기 항목 ${changes.length}건을 가계부에 자동으로 추가했습니다.`);
}

// ---------- 데이터 구독 ----------
let listenerAdded = false;
function subscribeLedgerData() {
  if (!listenerAdded) { addWorkplaceChangeListener(() => { if (activeMenu === 'finance') renderLedgerMenu(); }); listenerAdded = true; }
  lgTx.start();
  db.subscribe(COLLECTIONS.ledgerSettings, data => { lgData.settings = data; lgOnChange(); }, 'main');
  db.subscribe(COLLECTIONS.recurringItems, (list, meta) => {
    lgData.recurring = list;
    if (!meta || !meta.fromCache) {
      const first = !lgData.recurringLoaded;
      lgData.recurringLoaded = true;
      if (first) generateRecurring();
    }
    lgOnChange();
  });
  // 12개월 추이용 월별 합계 (12개 문서)
  const from = shiftMonth(todayStr().slice(0, 7), -11);
  monthlyUnsub = db.subscribeWhere(COLLECTIONS.ledgerMonthly, [['month', '>=', from]], list => { lgData.monthly = list; lgOnChange(); });
}

function resetLedgerData() {
  lgTx.reset();
  lgData.settings = null;
  lgData.recurring = [];
  lgData.monthly = [];
  lgData.recurringLoaded = false;
  if (monthlyUnsub) { try { monthlyUnsub(); } catch (e) { /* 이미 해제 */ } monthlyUnsub = null; }
  clearTimeout(healTimer);
}

// ---------- 내역 입력 ----------
function openTxForm({ id = null, type = 'expense' } = {}) {
  const t = id ? lgTx.list.find(x => x.id === id) : null;
  if (t && t.source === 'payment') {
    openFormModal({
      title: '회원 결제에서 자동으로 추가된 수입',
      bodyHtml: `
        <div class="wp-info-grid">
          <div class="wp-info-item"><div class="wp-info-label">날짜</div><div class="wp-info-val tabular">${fmtDate(t.date)}</div></div>
          <div class="wp-info-item"><div class="wp-info-label">금액</div><div class="wp-info-val tabular">${won(t.amount)}</div></div>
          <div class="wp-info-item wide"><div class="wp-info-label">내용</div><div class="wp-info-val">${escapeHtml(t.memo)}</div></div>
        </div>
        <div class="wp-hint" style="margin-top:10px;">회원관리 → 회원 상세 → 결제 이력에서 결제를 수정·삭제하면 이 내역도 같이 바뀝니다.</div>`,
      actions: [{ label: '닫기', className: 'btn-secondary', onClick: closeFormModal }]
    });
    return;
  }
  let curType = t ? t.type : type;
  const v = t || { date: lgUI.month === todayStr().slice(0, 7) ? todayStr() : `${lgUI.month}-01`, category: '', amount: '', workplaceId: '', method: '계좌이체', memo: '' };
  const wpOpts = '<option value="">선택 안 함</option>' + sortedWorkplaces().map(w => `<option value="${escapeHtml(w.id)}" ${w.id === v.workplaceId ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
  const catOptions = (tp, cur) => catsOf(tp).map(c => `<option value="${escapeHtml(c)}" ${c === cur ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')
    + (cur && !catsOf(tp).includes(cur) ? `<option value="${escapeHtml(cur)}" selected>${escapeHtml(cur)}</option>` : '');
  const bodyHtml = `
    <div class="form-section">
      <label class="field-label">구분</label>
      <div class="tabs" id="txType">
        <button type="button" class="tab-btn ${curType === 'income' ? 'active' : ''}" data-type="income">수입</button>
        <button type="button" class="tab-btn ${curType === 'expense' ? 'active' : ''}" data-type="expense">지출</button>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="txDate">날짜 *</label>
        <input type="date" id="txDate" class="input tabular" value="${escapeHtml(v.date)}">
      </div>
      <div>
        <label class="field-label" for="txAmount">금액 (원) *</label>
        <input type="text" inputmode="numeric" id="txAmount" class="input tabular" value="${v.amount === '' ? '' : num(v.amount).toLocaleString('ko-KR')}" placeholder="예: 50,000">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="txCategory">분류 *</label>
        <select id="txCategory" class="select">${catOptions(curType, v.category)}</select>
      </div>
      <div>
        <label class="field-label" for="txMethod">결제 수단</label>
        <select id="txMethod" class="select">${METHODS.map(m => `<option ${m === v.method ? 'selected' : ''}>${m}</option>`).join('')}</select>
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="txWorkplace">근무지 (선택)</label>
      <select id="txWorkplace" class="select">${wpOpts}</select>
    </div>
    <div class="form-section">
      <label class="field-label" for="txMemo">메모</label>
      <input type="text" id="txMemo" class="input" maxlength="100" value="${escapeHtml(v.memo || '')}" placeholder="예: 덤벨 구매, 3월 보험료">
    </div>
    ${t && t.source === 'recurring' ? '<div class="wp-hint">정기 항목에서 자동으로 만든 내역입니다. 이 달 것만 수정됩니다.</div>' : ''}`;

  const save = (btn) => {
    const date = document.getElementById('txDate').value;
    const amount = Number(String(document.getElementById('txAmount').value).replace(/[,\s원]/g, ''));
    const category = document.getElementById('txCategory').value;
    if (!date) { showToast('날짜를 입력해 주세요.'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { showToast('금액은 0보다 큰 숫자로 입력해 주세요.'); return; }
    if (!Number.isInteger(amount)) { showToast('금액은 원 단위 정수로 입력해 주세요.'); return; }
    if (!category) { showToast('분류를 선택해 주세요.'); return; }
    if (btn) btn.disabled = true;
    const txId = t ? t.id : generateId(COLLECTIONS.transactions);
    const data = {
      ...(t || { source: 'manual' }),
      date, type: curType, category, amount,
      workplaceId: document.getElementById('txWorkplace').value,
      method: document.getElementById('txMethod').value,
      memo: document.getElementById('txMemo').value.trim()
    };
    writeTx([{ id: txId, data, oldDate: t ? t.date : '' }]);
    closeFormModal();
    showToast(t ? '내역을 수정했습니다.' : `${curType === 'income' ? '수입' : '지출'} ${won(amount)}을 기록했습니다.`);
  };

  const actions = [];
  if (t) actions.push({ label: '삭제', className: 'btn-danger', alignLeft: true, onClick: () => confirmDeleteTx(t.id) });
  actions.push({ label: '취소', className: 'btn-secondary', onClick: closeFormModal });
  actions.push({ label: t ? '수정 저장' : '기록하기', className: 'btn-primary', onClick: save });
  openFormModal({
    title: t ? '내역 수정' : '내역 추가',
    bodyHtml,
    actions,
    onMount: (body) => {
      body.querySelectorAll('#txType [data-type]').forEach(b => b.addEventListener('click', () => {
        curType = b.dataset.type;
        body.querySelectorAll('#txType [data-type]').forEach(x => x.classList.toggle('active', x === b));
        body.querySelector('#txCategory').innerHTML = catOptions(curType, '');
      }));
      const amt = body.querySelector('#txAmount');
      amt.addEventListener('input', () => {
        const digits = amt.value.replace(/[^\d]/g, '');
        amt.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
      });
      if (!t) amt.focus();
    }
  });
}

function confirmDeleteTx(id) {
  const t = lgTx.list.find(x => x.id === id);
  if (!t) return;
  openConfirmModal(
    '내역을 삭제할까요?',
    `${fmtDate(t.date)} ${t.category} ${signedWon(t)}${t.memo ? ` (${t.memo})` : ''}\n삭제하면 되돌릴 수 없습니다.${t.source === 'recurring' ? '\n정기 항목은 그대로 남고, 이 달 내역만 삭제됩니다.' : ''}${t.source === 'settlement' ? '\n근무지 정산이 다시 "입금 전"으로 표시됩니다.' : ''}`,
    '삭제',
    'btn-danger',
    () => {
      writeTx([{ id: t.id, data: null, oldDate: t.date }]);
      closeFormModal();
      showToast('내역을 삭제했습니다.');
    }
  );
}

// ---------- 근무지 정산 입금 확인 ----------
function settlementRows(mk) {
  return sortedWorkplaces().map(wp => {
    const logs = wpData.logs.filter(l => l.workplaceId === wp.id && monthOf(l.date) === mk);
    const est = wpEstimate(wp, logs);
    const deposits = lgTx.list.filter(t => t.source === 'settlement' && t.settlementMonth === mk && t.workplaceId === wp.id);
    const paid = deposits.reduce((s, t) => s + num(t.amount), 0);
    return { wp, est, logs, deposits, paid };
  }).filter(r => r.wp.status !== '종료' || r.logs.length || r.deposits.length);
}

function openSettlementForm(workplaceId, mk) {
  const wp = getWorkplace(workplaceId);
  if (!wp) return;
  const logs = wpData.logs.filter(l => l.workplaceId === wp.id && monthOf(l.date) === mk);
  const est = wpEstimate(wp, logs);
  const payDay = Math.min(num(wp.payDay) || 25, 28);
  const bodyHtml = `
    <div class="wp-info-grid">
      <div class="wp-info-item"><div class="wp-info-label">정산 방식</div><div class="wp-info-val">${escapeHtml(wpPayDescription(wp))}</div></div>
      <div class="wp-info-item"><div class="wp-info-label">${escapeHtml(monthLabelKo(mk))} 근무</div><div class="wp-info-val tabular">${fmtHours(est.hours)} · 수업 ${est.sessions}회</div></div>
      <div class="wp-info-item wide"><div class="wp-info-label">예상 정산 금액</div><div class="wp-info-val tabular" style="font-size:18px;">${won(est.amount)}</div></div>
    </div>
    <div class="form-grid-2 form-section" style="margin-top:12px;">
      <div>
        <label class="field-label" for="stDate">입금일 *</label>
        <input type="date" id="stDate" class="input tabular" value="${todayStr()}">
      </div>
      <div>
        <label class="field-label" for="stAmount">실제 입금 금액 (원) *</label>
        <input type="text" inputmode="numeric" id="stAmount" class="input tabular" value="${est.amount ? est.amount.toLocaleString('ko-KR') : ''}">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="stMethod">입금 방식</label>
        <select id="stMethod" class="select">${METHODS.map(m => `<option ${m === '계좌이체' ? 'selected' : ''}>${m}</option>`).join('')}</select>
      </div>
      <div>
        <label class="field-label" for="stMemo">메모</label>
        <input type="text" id="stMemo" class="input" maxlength="100" placeholder="예: 세금 3.3% 공제">
      </div>
    </div>
    <div class="wp-hint" id="stDiff"></div>
    <div class="wp-hint">정산일: 매달 ${payDay}일 · 예상 금액은 근무지 메뉴의 근무 기록 기준입니다.</div>`;
  const updateDiff = () => {
    const a = Number(String(document.getElementById('stAmount').value).replace(/[^\d]/g, ''));
    const d = a - est.amount;
    document.getElementById('stDiff').innerHTML = a && d ? `예상보다 <b class="${d > 0 ? 'mb-up' : 'mb-down'} tabular">${d > 0 ? '+' : '−'}${won(Math.abs(d))}</b>` : '';
  };
  openFormModal({
    title: `${wp.name} · ${monthLabelKo(mk)} 정산 입금 확인`,
    bodyHtml,
    actions: [
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      {
        label: '입금 기록', className: 'btn-primary',
        onClick: (btn) => {
          const date = document.getElementById('stDate').value;
          const amount = Number(String(document.getElementById('stAmount').value).replace(/[^\d]/g, ''));
          if (!date) { showToast('입금일을 입력해 주세요.'); return; }
          if (!Number.isFinite(amount) || amount <= 0) { showToast('실제 입금 금액을 입력해 주세요.'); return; }
          if (btn) btn.disabled = true;
          const id = generateId(COLLECTIONS.transactions);
          writeTx([{
            id,
            data: {
              date, type: 'income', category: CAT_SETTLEMENT, amount, workplaceId: wp.id, method: document.getElementById('stMethod').value,
              memo: `${wp.name} ${monthLabelKo(mk)} 정산${document.getElementById('stMemo').value.trim() ? ` · ${document.getElementById('stMemo').value.trim()}` : ''}`,
              settlementMonth: mk, source: 'settlement'
            }
          }]);
          closeFormModal();
          showToast(`${wp.name} 정산 ${won(amount)}을 수입으로 기록했습니다.`);
        }
      }
    ],
    onMount: (body) => {
      const amt = body.querySelector('#stAmount');
      amt.addEventListener('input', () => {
        const digits = amt.value.replace(/[^\d]/g, '');
        amt.value = digits ? Number(digits).toLocaleString('ko-KR') : '';
        updateDiff();
      });
      updateDiff();
    }
  });
}

// ---------- 정기 항목 ----------
function openRecurringList() {
  const rows = lgData.recurring.length ? lgData.recurring.map(r => `
    <div class="lg-rec-row">
      <div class="lg-rec-main">
        <b>${escapeHtml(r.title || r.category)}</b>
        <small>${r.type === 'income' ? '수입' : '지출'} · ${escapeHtml(r.category)} · 매달 ${num(r.dayOfMonth) >= 31 ? '말일' : `${num(r.dayOfMonth)}일`}${r.active === false ? ' · <span class="badge badge-muted">중지</span>' : ''}</small>
      </div>
      <span class="tabular ${r.type === 'income' ? 'lg-in' : 'lg-out'}">${won(r.amount)}</span>
      <button type="button" class="btn btn-secondary btn-sm" data-rec-edit="${escapeHtml(r.id)}">수정</button>
    </div>`).join('') : '<div class="wp-empty-inline">등록된 정기 항목이 없습니다.<br>보험료·통신비처럼 매달 나가는 돈을 등록하면 매달 자동으로 기록됩니다.</div>';
  openFormModal({
    title: '정기 항목 (매달 자동 기록)',
    bodyHtml: `<div class="lg-rec-list">${rows}</div>
      <div class="wp-hint" style="margin-top:10px;">매달 1번만 만들어집니다. 앱을 열면 그 달 것이 없을 때 자동으로 추가돼요.</div>`,
    actions: [
      { label: '닫기', className: 'btn-secondary', onClick: closeFormModal },
      { label: '+ 정기 항목', className: 'btn-lime', onClick: () => openRecurringForm() }
    ],
    onMount: (body) => body.querySelectorAll('[data-rec-edit]').forEach(b => b.addEventListener('click', () => openRecurringForm(b.dataset.recEdit)))
  });
}

function openRecurringForm(id = null) {
  const r = id ? lgData.recurring.find(x => x.id === id) : null;
  let curType = r ? r.type : 'expense';
  const v = r || { title: '', category: '보험·세금', amount: '', dayOfMonth: 25, method: '계좌이체', workplaceId: '', active: true, startMonth: todayStr().slice(0, 7) };
  const catOptions = (tp, cur) => catsOf(tp).map(c => `<option value="${escapeHtml(c)}" ${c === cur ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');
  const bodyHtml = `
    <div class="form-section">
      <div class="tabs" id="rcType">
        <button type="button" class="tab-btn ${curType === 'expense' ? 'active' : ''}" data-type="expense">지출</button>
        <button type="button" class="tab-btn ${curType === 'income' ? 'active' : ''}" data-type="income">수입</button>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="rcTitle">이름 *</label>
        <input type="text" id="rcTitle" class="input" maxlength="40" value="${escapeHtml(v.title)}" placeholder="예: 실비 보험료">
      </div>
      <div>
        <label class="field-label" for="rcAmount">금액 (원) *</label>
        <input type="text" inputmode="numeric" id="rcAmount" class="input tabular" value="${v.amount === '' ? '' : num(v.amount).toLocaleString('ko-KR')}">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="rcCategory">분류</label>
        <select id="rcCategory" class="select">${catOptions(curType, v.category)}</select>
      </div>
      <div>
        <label class="field-label" for="rcDay">매달 며칠</label>
        <select id="rcDay" class="select">${Array.from({ length: 31 }, (_, i) => i + 1).map(d => `<option value="${d}" ${num(v.dayOfMonth) === d ? 'selected' : ''}>${d === 31 ? '말일' : `${d}일`}</option>`).join('')}</select>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="rcMethod">결제 수단</label>
        <select id="rcMethod" class="select">${METHODS.map(m => `<option ${m === v.method ? 'selected' : ''}>${m}</option>`).join('')}</select>
      </div>
      <div>
        <label class="field-label" for="rcStart">시작 월</label>
        <input type="month" id="rcStart" class="input tabular" value="${escapeHtml(v.startMonth || todayStr().slice(0, 7))}" ${r && r.lastGeneratedMonth ? 'disabled' : ''}>
      </div>
    </div>
    ${r ? `<label class="sd-check"><input type="checkbox" id="rcActive" ${r.active !== false ? 'checked' : ''}> 매달 자동 기록 사용</label>` : ''}
    <div class="wp-hint">이미 만들어진 달의 내역은 바뀌지 않습니다. 다음 달부터 새 금액으로 기록돼요.</div>`;
  const save = (btn) => {
    const title = document.getElementById('rcTitle').value.trim();
    const amount = Number(String(document.getElementById('rcAmount').value).replace(/[^\d]/g, ''));
    if (!title) { showToast('이름을 입력해 주세요.'); return; }
    if (!amount || amount <= 0) { showToast('금액을 입력해 주세요.'); return; }
    if (btn) btn.disabled = true;
    const rid = r ? r.id : generateId(COLLECTIONS.recurringItems);
    const data = {
      ...(r || { lastGeneratedMonth: '' }),
      title, type: curType, amount,
      category: document.getElementById('rcCategory').value,
      dayOfMonth: Number(document.getElementById('rcDay').value),
      method: document.getElementById('rcMethod').value,
      startMonth: (r && r.lastGeneratedMonth) ? r.startMonth : (document.getElementById('rcStart').value || todayStr().slice(0, 7)),
      active: r ? document.getElementById('rcActive').checked : true
    };
    db.save(COLLECTIONS.recurringItems, { ...data, id: rid }, rid).catch(() => {});
    lgData.recurring = r ? lgData.recurring.map(x => (x.id === rid ? { ...data, id: rid } : x)) : [...lgData.recurring, { ...data, id: rid }];
    closeFormModal();
    showToast(r ? '정기 항목을 수정했습니다.' : '정기 항목을 등록했습니다.');
    generateRecurring();
  };
  const actions = [];
  if (r) {
    actions.push({
      label: '삭제', className: 'btn-danger', alignLeft: true,
      onClick: () => openConfirmModal('정기 항목을 삭제할까요?', `"${r.title}" 정기 항목을 삭제합니다. 이미 기록된 달의 내역은 남아 있습니다.`, '삭제', 'btn-danger', () => {
        db.remove(COLLECTIONS.recurringItems, r.id).catch(() => {});
        lgData.recurring = lgData.recurring.filter(x => x.id !== r.id);
        closeFormModal();
        showToast('정기 항목을 삭제했습니다.');
      })
    });
  }
  actions.push({ label: '취소', className: 'btn-secondary', onClick: openRecurringList });
  actions.push({ label: r ? '수정 저장' : '등록', className: 'btn-primary', onClick: save });
  openFormModal({
    title: r ? '정기 항목 수정' : '정기 항목 등록',
    bodyHtml,
    actions,
    onMount: (body) => {
      body.querySelectorAll('#rcType [data-type]').forEach(b => b.addEventListener('click', () => {
        curType = b.dataset.type;
        body.querySelectorAll('#rcType [data-type]').forEach(x => x.classList.toggle('active', x === b));
        body.querySelector('#rcCategory').innerHTML = catOptions(curType, '');
      }));
      const amt = body.querySelector('#rcAmount');
      amt.addEventListener('input', () => { const d = amt.value.replace(/[^\d]/g, ''); amt.value = d ? Number(d).toLocaleString('ko-KR') : ''; });
    }
  });
}

// ---------- 분류 관리 ----------
function saveCategories(income, expense) {
  const data = { ...(lgData.settings || {}), incomeCategories: income, expenseCategories: expense };
  lgData.settings = { ...data, id: 'main' };
  db.save(COLLECTIONS.ledgerSettings, { ...data, id: 'main' }, 'main').catch(() => {});
}

function openCategoryManager(type = 'expense') {
  const list = catsOf(type);
  const rows = list.map((c, i) => `
    <div class="lg-cat-row">
      <input type="text" class="input" data-cat-idx="${i}" value="${escapeHtml(c)}" maxlength="20" ${LOCKED_CATS.includes(c) ? 'disabled' : ''}>
      ${LOCKED_CATS.includes(c) ? '<span class="lg-lock" title="자동 연동에 쓰이는 분류라 바꿀 수 없어요">🔒</span>'
        : `<button type="button" class="btn btn-ghost btn-sm" data-cat-del="${i}" aria-label="삭제">✕</button>`}
    </div>`).join('');
  openFormModal({
    title: '분류 관리',
    bodyHtml: `
      <div class="tabs" id="catType" style="margin-bottom:12px;">
        <button type="button" class="tab-btn ${type === 'income' ? 'active' : ''}" data-type="income">수입 분류</button>
        <button type="button" class="tab-btn ${type === 'expense' ? 'active' : ''}" data-type="expense">지출 분류</button>
      </div>
      <div class="lg-cat-list">${rows}</div>
      <div class="lg-cat-row" style="margin-top:10px;">
        <input type="text" class="input" id="catNew" maxlength="20" placeholder="새 분류 이름">
        <button type="button" class="btn btn-secondary btn-sm" id="catAddBtn">추가</button>
      </div>
      <div class="wp-hint">이름을 고치고 "저장"을 누르세요. 이름을 바꾸면 이미 기록한 내역의 분류 이름도 같이 바뀝니다. 🔒 분류는 회원 결제·근무지 정산 자동 기록에 쓰여서 바꿀 수 없어요.</div>`,
    actions: [
      { label: '닫기', className: 'btn-secondary', onClick: closeFormModal },
      {
        label: '저장', className: 'btn-primary',
        onClick: async (btn) => {
          const inputs = [...document.querySelectorAll('[data-cat-idx]')];
          const next = inputs.map(i => i.value.trim());
          if (next.some(n => !n)) { showToast('빈 분류 이름이 있습니다.'); return; }
          if (new Set(next).size !== next.length) { showToast('같은 이름의 분류가 있습니다.'); return; }
          if (btn) btn.disabled = true;
          const renames = list.map((old, i) => [old, next[i]]).filter(([a, b]) => a !== b);
          saveCategories(type === 'income' ? next : incomeCats(), type === 'expense' ? next : expenseCats());
          if (renames.length) await renameCategoryInTx(type, renames);
          closeFormModal();
          showToast(renames.length ? `분류 이름을 바꾸고 기존 내역에도 반영했습니다.` : '분류를 저장했습니다.');
        }
      }
    ],
    onMount: (body) => {
      body.querySelectorAll('#catType [data-type]').forEach(b => b.addEventListener('click', () => openCategoryManager(b.dataset.type)));
      body.querySelector('#catAddBtn').addEventListener('click', () => {
        const name = body.querySelector('#catNew').value.trim();
        if (!name) return;
        if (list.includes(name)) { showToast('이미 있는 분류입니다.'); return; }
        // '기타'가 맨 끝에 있으면 그 앞에 넣기
        const next = list[list.length - 1] === '기타' ? [...list.slice(0, -1), name, '기타'] : [...list, name];
        saveCategories(type === 'income' ? next : incomeCats(), type === 'expense' ? next : expenseCats());
        showToast(`'${name}' 분류를 추가했습니다.`);
        openCategoryManager(type);
      });
      body.querySelectorAll('[data-cat-del]').forEach(b => b.addEventListener('click', () => {
        const name = list[Number(b.dataset.catDel)];
        openConfirmModal('분류를 삭제할까요?', `'${name}' 분류를 목록에서 뺍니다. 이미 기록한 내역은 그대로 남아 있습니다.`, '삭제', 'btn-danger', () => {
          const next = list.filter(c => c !== name);
          saveCategories(type === 'income' ? next : incomeCats(), type === 'expense' ? next : expenseCats());
          showToast(`'${name}' 분류를 뺐습니다.`);
          openCategoryManager(type);
        });
      }));
    }
  });
}

async function renameCategoryInTx(type, renames) {
  const changes = [];
  for (const [oldName, newName] of renames) {
    let list;
    try {
      list = await db.loadWhere(COLLECTIONS.transactions, [['category', '==', oldName]]);
    } catch (err) {
      list = lgTx.list.filter(t => t.category === oldName);
    }
    list.filter(t => t.type === type).forEach(t => changes.push({ id: t.id, data: { ...t, category: newName } }));
    lgData.recurring.filter(r => r.type === type && r.category === oldName).forEach(r => {
      db.save(COLLECTIONS.recurringItems, { ...r, category: newName }, r.id).catch(() => {});
    });
  }
  if (changes.length) await writeTx(changes);
}

// 12개월 합계 다시 계산 (월별 합계가 어긋났을 때만 쓰는 버튼)
async function rebuildMonthly() {
  const cur = todayStr().slice(0, 7);
  const from = shiftMonth(cur, -11);
  let list;
  try {
    list = await db.loadWhere(COLLECTIONS.transactions, [['date', '>=', `${from}-01`]]);
  } catch (err) {
    showToast('내역을 불러오지 못했습니다.');
    return;
  }
  const ops = [];
  for (let mk = from; mk <= cur; mk = shiftMonth(mk, 1)) {
    ops.push({ type: 'set', collection: COLLECTIONS.ledgerMonthly, id: mk, data: { ...summarize(list.filter(t => monthOf(t.date) === mk), mk), id: mk } });
  }
  db.batchWrite(ops).catch(() => {});
  showToast('최근 12개월 합계를 다시 계산했습니다.');
}

// ---------- 화면 ----------
function monthTotals(mk) {
  if (lgTx.hasMonth(mk)) return summarize(lgTx.list.filter(t => monthOf(t.date) === mk), mk);
  const stored = lgData.monthly.find(x => x.month === mk);
  return stored || summarize([], mk);
}

function diffBadge(cur, prev, goodWhenUp = true, hasPrev = true) {
  if (!hasPrev) return '<span class="text-muted">지난달 기록 없음</span>';
  const d = cur - prev;
  if (!d) return '<span class="text-muted">지난달과 같음</span>';
  const up = d > 0;
  const good = goodWhenUp ? up : !up;
  return `<span class="${good ? 'mb-up' : 'mb-down'}">지난달보다 ${up ? '▲' : '▼'} ${won(Math.abs(d))}</span>`;
}

function summaryCardsHtml(mk) {
  const cur = monthTotals(mk);
  const prev = monthTotals(shiftMonth(mk, -1));
  const net = cur.income - cur.expense;
  const prevNet = prev.income - prev.expense;
  const hasPrev = num(prev.count) > 0 || num(prev.income) > 0 || num(prev.expense) > 0;
  return `
    <div class="lg-kpis">
      <div class="lg-kpi"><div class="wp-metric-label"><i class="lg-swatch" style="background:${COLOR_INCOME};"></i>수입</div><div class="lg-kpi-val tabular">${won(cur.income)}</div><div class="lg-kpi-sub">${diffBadge(cur.income, prev.income, true, hasPrev)}</div></div>
      <div class="lg-kpi"><div class="wp-metric-label"><i class="lg-swatch" style="background:${COLOR_EXPENSE};"></i>지출</div><div class="lg-kpi-val tabular">${won(cur.expense)}</div><div class="lg-kpi-sub">${diffBadge(cur.expense, prev.expense, false, hasPrev)}</div></div>
      <div class="lg-kpi lg-kpi-net"><div class="wp-metric-label">순이익</div><div class="lg-kpi-val tabular">${net < 0 ? '−' : ''}${won(Math.abs(net))}</div><div class="lg-kpi-sub">${diffBadge(net, prevNet, true, hasPrev)}</div></div>
    </div>`;
}

function settlementCardHtml(mk) {
  const rows = settlementRows(mk);
  if (!rows.length) return '';
  const items = rows.map(r => {
    const done = r.paid > 0;
    return `
      <div class="lg-st-row">
        <div class="lg-st-main">
          <div>${wpLabel(r.wp.id)}</div>
          <small class="text-secondary">${fmtHours(r.est.hours)} · 수업 ${r.est.sessions}회 · ${escapeHtml(wpPayDescription(r.wp))}</small>
        </div>
        <div class="lg-st-nums">
          <div class="wp-metric-label">예상</div><div class="tabular"><b>${won(r.est.amount)}</b></div>
        </div>
        <div class="lg-st-nums">
          <div class="wp-metric-label">입금</div><div class="tabular ${done ? 'lg-in' : 'text-muted'}">${done ? won(r.paid) : '입금 전'}</div>
        </div>
        <button type="button" class="btn ${done ? 'btn-secondary' : 'btn-primary'} btn-sm" data-lg-action="settle" data-wp="${escapeHtml(r.wp.id)}">${done ? '추가 입금' : '입금 확인'}</button>
      </div>`;
  }).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🏢</span>${escapeHtml(monthLabelKo(mk))} 근무지 정산</h2>
      </div>
      <div class="lg-st-list">${items}</div>
      <div class="wp-hint" style="margin-top:8px;">예상 금액은 근무지 메뉴의 ${escapeHtml(monthLabelKo(mk))} 근무 기록과 정산 방식으로 계산합니다. "입금 확인"을 누르면 실제 받은 금액을 "근무지 정산(급여)" 수입으로 기록해요.</div>
    </div>`;
}

function categoryCardHtml(mk) {
  const t = monthTotals(mk);
  const type = lgUI.catType;
  const prefix = type === 'income' ? 'i:' : 'e:';
  const entries = Object.entries(t.byCategory || {}).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(2), num(v)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, v]) => s + v, 0);
  const color = type === 'income' ? COLOR_INCOME : COLOR_EXPENSE;
  const rows = entries.map(([name, v]) => {
    const pct = total ? (v / total) * 100 : 0;
    return `
      <div class="lg-bar-row" title="${escapeHtml(`${name} ${won(v)} (${pct.toFixed(1)}%)`)}">
        <div class="lg-bar-label">${escapeHtml(name)}</div>
        <div class="lg-bar-track"><div class="lg-bar-fill" style="width:${Math.max(pct, 1.5)}%; background:${color};"></div></div>
        <div class="lg-bar-val tabular">${won(v)} <span class="text-muted">${pct.toFixed(0)}%</span></div>
      </div>`;
  }).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">📊</span>분류별 합계</h2>
        <div class="tabs" style="margin:0;">
          <button type="button" class="tab-btn ${type === 'income' ? 'active' : ''}" data-lg-cat="income">수입</button>
          <button type="button" class="tab-btn ${type === 'expense' ? 'active' : ''}" data-lg-cat="expense">지출</button>
        </div>
      </div>
      ${entries.length ? `<div class="lg-bars">${rows}</div><div class="lg-bar-total tabular">합계 ${won(total)}</div>` : `<div class="wp-empty-inline">${escapeHtml(monthLabelKo(mk))} ${type === 'income' ? '수입' : '지출'} 기록이 없습니다.</div>`}
    </div>`;
}

function workplaceCardHtml(mk) {
  const t = monthTotals(mk);
  const entries = Object.entries(t.byWorkplace || {}).map(([id, v]) => [id, num(v)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const noWp = num(t.income) - entries.reduce((s, [, v]) => s + v, 0);
  const max = Math.max(...entries.map(([, v]) => v), noWp, 1);
  const row = (label, v, color) => `
    <div class="lg-bar-row" title="${escapeHtml(`${won(v)}`)}">
      <div class="lg-bar-label">${label}</div>
      <div class="lg-bar-track"><div class="lg-bar-fill" style="width:${Math.max((v / max) * 100, 1.5)}%; background:${color};"></div></div>
      <div class="lg-bar-val tabular">${won(v)}</div>
    </div>`;
  const rows = entries.map(([id, v]) => {
    const wp = getWorkplace(id);
    return row(wp ? escapeHtml(wp.name) : '삭제된 근무지', v, wp ? wpColor(wp.colorIndex).dot : 'var(--color-text-muted)');
  }).join('') + (noWp > 0 ? row('근무지 없음', noWp, 'var(--color-border-strong)') : '');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🏷️</span>근무지별 수입</h2>
      </div>
      ${entries.length || noWp > 0 ? `<div class="lg-bars">${rows}</div>` : `<div class="wp-empty-inline">${escapeHtml(monthLabelKo(mk))} 수입 기록이 없습니다.</div>`}
    </div>`;
}

function trendCardHtml() {
  const cur = todayStr().slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(cur, i - 11));
  const data = months.map(mk => { const t = monthTotals(mk); return { mk, income: num(t.income), expense: num(t.expense) }; });
  const max = Math.max(...data.map(d => Math.max(d.income, d.expense)), 1);
  const W = 720; const H = 230; const padL = 56; const padR = 8; const padT = 14; const padB = 28;
  const step = (W - padL - padR) / 12;
  const bw = Math.min(16, (step - 10) / 2);
  const niceMax = (() => { const p = Math.pow(10, Math.floor(Math.log10(max))); return Math.ceil(max / p) * p; })();
  const y = (v) => padT + (1 - v / niceMax) * (H - padT - padB);
  const grid = [0, 0.5, 1].map(f => {
    const v = niceMax * f;
    return `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--color-border);"/><text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end" class="mb-chart-axis">${v >= 10000 ? `${Math.round(v / 10000).toLocaleString('ko-KR')}만` : v.toLocaleString('ko-KR')}</text>`;
  }).join('');
  const bar = (x, v, color, label) => {
    if (v <= 0) return '';
    const top = y(v); const h = y(0) - top;
    const r = Math.min(4, h);
    // 위쪽만 둥근 막대 (아래는 기준선에 붙음)
    return `<path d="M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y(0)} Z" style="fill:${color};"><title>${label}</title></path>`;
  };
  const bars = data.map((d, i) => {
    const cx = padL + step * i + step / 2;
    const [yy, mm] = d.mk.split('-');
    const lab = `${yy}년 ${Number(mm)}월`;
    return `<g class="lg-trend-col">
      <rect x="${padL + step * i}" y="${padT}" width="${step}" height="${H - padT - padB}" class="lg-trend-hit"><title>${lab}\n수입 ${won(d.income)}\n지출 ${won(d.expense)}\n순이익 ${won(d.income - d.expense)}</title></rect>
      ${bar(cx - bw - 1, d.income, COLOR_INCOME, `${lab} 수입 ${won(d.income)}`)}
      ${bar(cx + 1, d.expense, COLOR_EXPENSE, `${lab} 지출 ${won(d.expense)}`)}
      <text x="${cx}" y="${H - 9}" text-anchor="middle" class="mb-chart-axis ${d.mk === lgUI.month ? 'lg-axis-sel' : ''}">${Number(mm)}월</text>
    </g>`;
  }).join('');
  const table = data.map(d => `<tr><td class="tabular">${d.mk.replace('-', '.')}</td><td class="tabular">${won(d.income)}</td><td class="tabular">${won(d.expense)}</td><td class="tabular">${won(d.income - d.expense)}</td></tr>`).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">📈</span>최근 12개월 수입·지출</h2>
        <div class="lg-legend"><span><i style="background:${COLOR_INCOME};"></i>수입</span><span><i style="background:${COLOR_EXPENSE};"></i>지출</span></div>
      </div>
      <div class="mb-chart lg-trend"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="최근 12개월 수입·지출 막대 그래프">${grid}${bars}<line x1="${padL}" x2="${W - padR}" y1="${y(0)}" y2="${y(0)}" style="stroke:var(--color-border-strong);"/></svg></div>
      <details class="lg-details">
        <summary>표로 보기 · 합계 다시 계산</summary>
        <div class="table-wrap"><table class="table"><thead><tr><th>월</th><th>수입</th><th>지출</th><th>순이익</th></tr></thead><tbody>${table}</tbody></table></div>
        <div class="wp-hint" style="margin-top:8px;">그래프는 달마다 저장된 합계(한 달에 1개)만 읽어서 그려요. 숫자가 이상하면 아래 버튼으로 최근 12개월을 한 번 다시 계산하세요.</div>
        <button type="button" class="btn btn-secondary btn-sm" data-lg-action="rebuild" style="margin-top:6px;">12개월 합계 다시 계산</button>
      </details>
    </div>`;
}

function filteredTx() {
  let from; let to;
  if (lgUI.period === 'custom' && lgUI.from && lgUI.to) { from = lgUI.from; to = lgUI.to; } else { from = `${lgUI.month}-01`; to = `${lgUI.month}-${String(lastDayOf(lgUI.month)).padStart(2, '0')}`; }
  const q = lgUI.search.trim().toLowerCase();
  return lgTx.list.filter(t => t.date >= from && t.date <= to)
    .filter(t => lgUI.type === 'all' || t.type === lgUI.type)
    .filter(t => lgUI.category === 'all' || t.category === lgUI.category)
    .filter(t => lgUI.workplace === 'all' || (lgUI.workplace === 'none' ? !t.workplaceId : t.workplaceId === lgUI.workplace))
    .filter(t => !q || `${t.memo} ${t.category} ${getWorkplace(t.workplaceId)?.name || ''}`.toLowerCase().includes(q))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
}

function txListBodyHtml() {
  const list = filteredTx();
  const inc = list.filter(t => t.type === 'income').reduce((s, t) => s + num(t.amount), 0);
  const exp = list.filter(t => t.type === 'expense').reduce((s, t) => s + num(t.amount), 0);
  const tag = (t) => (SOURCE_LABEL[t.source] ? `<span class="badge badge-muted">${SOURCE_LABEL[t.source]}</span>` : '');
  const rows = list.map(t => `
    <tr class="mb-row" data-lg-tx="${escapeHtml(t.id)}">
      <td class="tabular">${fmtDate(t.date)}</td>
      <td><span class="badge ${t.type === 'income' ? 'lg-badge-in' : 'lg-badge-out'}">${escapeHtml(t.category)}</span></td>
      <td>${escapeHtml(t.memo || '')} ${tag(t)}</td>
      <td>${wpLabel(t.workplaceId) || '<span class="text-muted">-</span>'}</td>
      <td class="text-secondary">${escapeHtml(t.method || '')}</td>
      <td class="tabular lg-amt ${t.type === 'income' ? 'lg-in' : 'lg-out'}">${signedWon(t)}</td>
    </tr>`).join('');
  const cards = list.map(t => `
    <button type="button" class="lg-tx-card" data-lg-tx="${escapeHtml(t.id)}">
      <div class="lg-tx-top"><span class="badge ${t.type === 'income' ? 'lg-badge-in' : 'lg-badge-out'}">${escapeHtml(t.category)}</span><b class="tabular ${t.type === 'income' ? 'lg-in' : 'lg-out'}">${signedWon(t)}</b></div>
      <div class="lg-tx-memo">${escapeHtml(t.memo || '')} ${tag(t)}</div>
      <div class="lg-tx-meta"><span class="tabular">${fmtDate(t.date)}</span>${t.workplaceId ? wpLabel(t.workplaceId) : ''}<span>${escapeHtml(t.method || '')}</span></div>
    </button>`).join('');
  return `
    <div class="lg-list-sum tabular">${list.length}건 · 수입 <b class="lg-in">${won(inc)}</b> · 지출 <b class="lg-out">${won(exp)}</b></div>
    ${list.length ? `
      <div class="table-wrap mb-table-view"><table class="table"><thead><tr><th>날짜</th><th>분류</th><th>내용</th><th>근무지</th><th>결제 수단</th><th style="text-align:right;">금액</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="mb-card-list">${cards}</div>` : '<div class="wp-empty-inline">조건에 맞는 내역이 없습니다.</div>'}`;
}

function txListCardHtml() {
  const cats = [...new Set([...incomeCats(), ...expenseCats(), ...lgTx.list.map(t => t.category)])];
  const sel = (a, b) => (a === b ? 'selected' : '');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🧾</span>내역</h2>
        <button type="button" class="btn btn-lime btn-sm" data-lg-action="new">+ 내역 추가</button>
      </div>
      <div class="lg-filters">
        <select class="select" data-lg-filter="period" aria-label="기간">
          <option value="month" ${sel('month', lgUI.period)}>${escapeHtml(monthLabelKo(lgUI.month))}</option>
          <option value="custom" ${sel('custom', lgUI.period)}>기간 직접 선택</option>
        </select>
        ${lgUI.period === 'custom' ? `
          <input type="date" class="input tabular" data-lg-filter="from" value="${escapeHtml(lgUI.from)}" aria-label="시작일">
          <input type="date" class="input tabular" data-lg-filter="to" value="${escapeHtml(lgUI.to)}" aria-label="종료일">` : ''}
        <select class="select" data-lg-filter="type" aria-label="구분">
          <option value="all" ${sel('all', lgUI.type)}>수입·지출</option><option value="income" ${sel('income', lgUI.type)}>수입</option><option value="expense" ${sel('expense', lgUI.type)}>지출</option>
        </select>
        <select class="select" data-lg-filter="category" aria-label="분류">
          <option value="all">전체 분류</option>${cats.map(c => `<option value="${escapeHtml(c)}" ${sel(c, lgUI.category)}>${escapeHtml(c)}</option>`).join('')}
        </select>
        <select class="select" data-lg-filter="workplace" aria-label="근무지">
          <option value="all">전체 근무지</option>${sortedWorkplaces().map(w => `<option value="${escapeHtml(w.id)}" ${sel(w.id, lgUI.workplace)}>${escapeHtml(w.name)}</option>`).join('')}<option value="none" ${sel('none', lgUI.workplace)}>근무지 없음</option>
        </select>
        <input type="search" class="input lg-search" data-lg-filter="search" placeholder="메모·분류 검색" value="${escapeHtml(lgUI.search)}" aria-label="검색">
      </div>
      <div id="lgListBody">${txListBodyHtml()}</div>
      ${lgTx.fromMonth ? `
        <div class="range-bar">
          <span>📂 <b>${escapeHtml(lgTx.fromLabel)}</b>부터의 내역을 불러왔어요${lgTx.isLoadingEarlier ? ' · 불러오는 중…' : ''}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-lg-action="load-earlier" ${lgTx.isLoadingEarlier ? 'disabled' : ''}>이전 데이터 불러오기 (3개월)</button>
        </div>` : ''}
    </div>`;
}

function ensureVisibleMonths() {
  lgTx.ensureMonth(lgUI.month);
  lgTx.ensureMonth(shiftMonth(lgUI.month, -1));
  ensureLogMonthLoaded(lgUI.month);
  if (lgUI.period === 'custom' && lgUI.from && lgUI.to && lgUI.from <= lgUI.to) {
    for (let mk = lgUI.from.slice(0, 7); mk <= lgUI.to.slice(0, 7); mk = shiftMonth(mk, 1)) lgTx.ensureMonth(mk);
  }
}

function renderLedgerMenu(force = false) {
  const root = document.getElementById('lgRoot');
  if (!root) return;
  ensureVisibleMonths();
  // 검색창 입력 중이면 목록만 다시 그림
  const search = root.querySelector('[data-lg-filter="search"]');
  if (!force && search && document.activeElement === search && document.getElementById('lgListBody')) {
    document.getElementById('lgListBody').innerHTML = txListBodyHtml();
    return;
  }
  const loading = lgTx.isMonthLoading(lgUI.month);
  root.innerHTML = `
    <div class="lg-toolbar">
      <div class="sd-nav">
        <button type="button" class="btn btn-secondary btn-sm" data-lg-action="this-month">이번 달</button>
        <button type="button" class="btn btn-ghost btn-icon" data-lg-action="prev" aria-label="이전 달">‹</button>
        <div class="sd-period">${escapeHtml(monthLabelKo(lgUI.month))}</div>
        <button type="button" class="btn btn-ghost btn-icon" data-lg-action="next" aria-label="다음 달">›</button>
      </div>
      <div class="lg-tool-btns">
        <button type="button" class="btn btn-secondary btn-sm" data-lg-action="recurring">🔁 정기 항목 ${lgData.recurring.length ? `(${lgData.recurring.length})` : ''}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-lg-action="categories">분류 관리</button>
        <button type="button" class="btn btn-secondary btn-sm" data-lg-action="import">회원 결제 가져오기</button>
        <button type="button" class="btn btn-lime btn-sm" data-lg-action="new">+ 내역 추가</button>
      </div>
    </div>
    ${loading ? '<div class="wp-hint" style="margin-bottom:10px;">이 달의 내역을 불러오는 중입니다…</div>' : ''}
    ${summaryCardsHtml(lgUI.month)}
    ${settlementCardHtml(lgUI.month)}
    <div class="lg-two">${categoryCardHtml(lgUI.month)}${workplaceCardHtml(lgUI.month)}</div>
    ${trendCardHtml()}
    ${txListCardHtml()}`;
}

// ---------- 이벤트 ----------
document.getElementById('view-finance').addEventListener('click', (e) => {
  const tx = e.target.closest('[data-lg-tx]');
  if (tx) { openTxForm({ id: tx.dataset.lgTx }); return; }
  const cat = e.target.closest('[data-lg-cat]');
  if (cat) { lgUI.catType = cat.dataset.lgCat; renderLedgerMenu(true); return; }
  const a = e.target.closest('[data-lg-action]');
  if (!a) return;
  switch (a.dataset.lgAction) {
    case 'prev': lgUI.month = shiftMonth(lgUI.month, -1); renderLedgerMenu(true); break;
    case 'next': lgUI.month = shiftMonth(lgUI.month, 1); renderLedgerMenu(true); break;
    case 'this-month': lgUI.month = todayStr().slice(0, 7); renderLedgerMenu(true); break;
    case 'new': openTxForm({ type: 'expense' }); break;
    case 'settle': openSettlementForm(a.dataset.wp, lgUI.month); break;
    case 'recurring': openRecurringList(); break;
    case 'categories': openCategoryManager(); break;
    case 'import': importOldPayments(); break;
    case 'rebuild': rebuildMonthly(); break;
    case 'load-earlier': lgTx.loadEarlier(); break;
    default: break;
  }
});

document.getElementById('view-finance').addEventListener('input', (e) => {
  const el = e.target.closest('[data-lg-filter="search"]');
  if (!el) return;
  lgUI.search = el.value;
  document.getElementById('lgListBody').innerHTML = txListBodyHtml();
});

document.getElementById('view-finance').addEventListener('change', (e) => {
  const el = e.target.closest('[data-lg-filter]');
  if (!el || el.dataset.lgFilter === 'search') return;
  const k = el.dataset.lgFilter;
  lgUI[k] = el.value;
  if (k === 'period' && el.value === 'custom' && !lgUI.from) {
    lgUI.from = `${lgUI.month}-01`;
    lgUI.to = `${lgUI.month}-${String(lastDayOf(lgUI.month)).padStart(2, '0')}`;
  }
  renderLedgerMenu(true);
});

// 대시보드용: 그 근무지·그 달 정산으로 이미 기록된 입금 합계
function settlementPaid(workplaceId, mk) {
  return lgTx.list.filter(t => t.source === 'settlement' && t.settlementMonth === mk && t.workplaceId === workplaceId).reduce((s, t) => s + num(t.amount), 0);
}

function setLedgerMonth(mk) { lgUI.month = mk; }

export { buildPaymentTxOps, buildPaymentsRemovalOps, monthTotals, renderLedgerMenu, resetLedgerData, setLedgerMonth, settlementPaid, subscribeLedgerData };
