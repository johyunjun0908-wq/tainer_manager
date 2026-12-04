// 대시보드 (7단계 · 로그인 후 첫 화면)
// 다른 메뉴가 이미 구독·불러온 데이터만 다시 사용한다 → 대시보드 때문에 늘어나는 Firestore 읽기 없음
// (근무지·시간표·근무 기록 / 회원 / 일정 / 가계부 내역·월별 합계 / PR·자격증 / 백업 날짜)
// 데이터가 바뀌면 ui.js의 onDataChanged 알림으로 다시 그림

import { escapeHtml, onDataChanged, parseDateStr, todayStr } from './ui.js';
import { activeMenu, switchMainMenu } from './app.js';
import { addDays, calcHours, fmtHours, fmtWon, getWeekStart, getWorkplace, shiftValidOn, sortedWorkplaces, wpColor, wpData, wpEstimate } from './workplaces.js';
import { getMember, mbData, memberStats, openMemberDetail, setMemberListFilter } from './members.js';
import { PT_STATUS, focusScheduleDay, itemsFor } from './schedule.js';
import { monthTotals, setLedgerMonth, settlementPaid } from './ledger.js';
import { certStatus, pfData, recentPrs, setProfileTab, workoutDataSize } from './profile.js';
import { backupAlertInfo, openBackupModal } from './backup.js';
import { shiftMonth, monthLabelKo } from './rangeLoader.js';

const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const LIST_MAX = 5;

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function fmtDate(ds) { return ds ? ds.replace(/-/g, '.') : '-'; }
function fmtKg(v) { const n = num(v); return `${Number.isInteger(n) ? n : n.toFixed(1).replace(/\.0$/, '')}kg`; }
function lastDay(mk) { const [y, m] = mk.split('-').map(Number); return new Date(y, m, 0).getDate(); }
function wpDot(id) {
  const wp = getWorkplace(id);
  return wp ? `<span class="wp-dot" style="background:${wpColor(wp.colorIndex).dot};"></span>` : '<span class="wp-dot" style="background:var(--wp-personal-dot);"></span>';
}

function card({ key, icon, title, go, body, extraClass = '', right = '' }) {
  return `
    <section class="card db-card ${extraClass}" data-db-go="${go}" data-db-key="${key}" role="button" tabindex="0" aria-label="${escapeHtml(title)} 열기">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">${icon}</span>${escapeHtml(title)}</h2>
        <span class="db-go">${right}<span aria-hidden="true">›</span></span>
      </div>
      ${body}
    </section>`;
}

// ---------- 오늘 일정 ----------
function todayCard() {
  const today = todayStr();
  const items = itemsFor(today, { filtered: false });
  const rows = items.map(it => {
    let title; let sub; let badge = '';
    if (it.kind === 'work') {
      title = `${getWorkplace(it.workplaceId)?.name || ''} 근무`;
      sub = it.title || '근무';
      badge = it.log ? '<span class="badge badge-success">기록됨</span>' : '<span class="badge badge-muted">근무</span>';
    } else if (it.kind === 'pt') {
      const m = getMember(it.memberId);
      title = m ? `${m.name} PT` : 'PT 수업';
      sub = getWorkplace(it.workplaceId)?.name || '';
      const s = PT_STATUS[it.status || 'scheduled'];
      badge = `<span class="badge ${s.badge}">${s.label}</span>`;
    } else {
      title = it.title || (it.kind === 'workout' ? '개인 운동' : '개인 일정');
      sub = it.kind === 'workout' ? '개인 운동' : '개인 일정';
    }
    return `
      <div class="db-today-row ${it.kind === 'pt' && it.status === 'canceled' ? 'canceled' : ''}">
        <span class="db-today-time tabular">${escapeHtml(it.startTime)}<small>~${escapeHtml(it.endTime)}</small></span>
        ${it.kind === 'work' || it.kind === 'pt' ? wpDot(it.workplaceId) : wpDot('')}
        <span class="db-today-main"><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span>
        ${badge}
      </div>`;
  }).join('');
  const ptCount = items.filter(i => i.kind === 'pt' && i.status !== 'canceled').length;
  const d = parseDateStr(today);
  return card({
    key: 'today', icon: '📅', title: `오늘 일정 · ${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`, go: 'today', extraClass: 'db-wide',
    right: items.length ? `<span class="db-go-text">PT ${ptCount}건 · 전체 ${items.length}건</span>` : '',
    body: items.length ? `<div class="db-today">${rows}</div>` : '<div class="wp-empty-inline">오늘은 일정이 없어요.</div>'
  });
}

// ---------- 알림 (자격증·백업) ----------
function alertsCard() {
  const certs = pfData.certs.map(c => ({ c, s: certStatus(c) })).filter(x => ['soon', 'expired'].includes(x.s.key))
    .sort((a, b) => (a.c.expiryDate || '').localeCompare(b.c.expiryDate || ''));
  const bk = backupAlertInfo();
  const lines = [];
  if (bk.stale) {
    lines.push(`<button type="button" class="db-alert warn" data-db-go="backup"><span>💾</span><span><b>${bk.days === null ? '아직 백업한 적이 없어요' : `마지막 백업 후 ${bk.days}일 지났어요`}</b><small>눌러서 전체 데이터를 백업하세요</small></span></button>`);
  }
  const ws = workoutDataSize();
  if (ws && ws.level === 'danger') {
    lines.push(`<button type="button" class="db-alert danger" data-db-go="data"><span>🏋️</span><span><b>운동 데이터가 ${ws.pct.toFixed(0)}% 찼어요</b><small>문서 한도(1MB) 전에 월별 분리가 필요해요</small></span></button>`);
  }
  certs.forEach(({ c, s }) => {
    lines.push(`<div class="db-alert ${s.key === 'expired' ? 'danger' : 'warn'}"><span>📜</span><span><b>${escapeHtml(c.name)}</b><small>${escapeHtml(s.label)} · ${fmtDate(c.expiryDate)}</small></span></div>`);
  });
  return card({
    key: 'alerts', icon: '🔔', title: '알림', go: certs.length ? 'certs' : 'backup',
    body: lines.length ? `<div class="db-alerts">${lines.join('')}</div>`
      : `<div class="db-ok">✅ 확인할 알림이 없어요<small>${escapeHtml(bk.loaded ? bk.text : '')}</small></div>`
  });
}

// ---------- 이번 달 수입·지출 ----------
function moneyCard() {
  const mk = todayStr().slice(0, 7);
  const cur = monthTotals(mk);
  const prev = monthTotals(shiftMonth(mk, -1));
  const net = num(cur.income) - num(cur.expense);
  const prevNet = num(prev.income) - num(prev.expense);
  const hasPrev = num(prev.count) > 0 || num(prev.income) > 0 || num(prev.expense) > 0;
  const diff = (a, b, upGood) => {
    if (!hasPrev) return '<span class="text-muted">지난달 기록 없음</span>';
    const d = a - b;
    if (!d) return '<span class="text-muted">지난달과 같음</span>';
    const good = upGood ? d > 0 : d < 0;
    return `<span class="${good ? 'mb-up' : 'mb-down'} tabular">${d > 0 ? '▲' : '▼'} ${fmtWon(Math.abs(d))}</span>`;
  };
  return card({
    key: 'money', icon: '💰', title: `${monthLabelKo(mk)} 수입·지출`, go: 'finance',
    body: `
      <div class="db-net">
        <div class="wp-metric-label">순이익</div>
        <div class="db-net-val tabular ${net < 0 ? 'neg' : ''}">${net < 0 ? '−' : ''}${fmtWon(Math.abs(net))}</div>
        <div class="db-sub">지난달 대비 ${diff(net, prevNet, true)}</div>
      </div>
      <div class="db-money-row">
        <div><div class="wp-metric-label">수입</div><div class="tabular db-money lg-in">${fmtWon(cur.income)}</div><div class="db-sub">${diff(num(cur.income), num(prev.income), true)}</div></div>
        <div><div class="wp-metric-label">지출</div><div class="tabular db-money lg-out">${fmtWon(cur.expense)}</div><div class="db-sub">${diff(num(cur.expense), num(prev.expense), false)}</div></div>
      </div>`
  });
}

// ---------- 이번 주 근무 시간 ----------
function weekCard() {
  const start = getWeekStart(todayStr());
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const end = days[6];
  const rec = new Map(); const plan = new Map();
  wpData.logs.filter(l => l.date >= start && l.date <= end).forEach(l => rec.set(l.workplaceId, (rec.get(l.workplaceId) || 0) + num(l.hours)));
  days.forEach(d => {
    const dow = parseDateStr(d).getDay();
    wpData.shifts.forEach(s => {
      const wp = getWorkplace(s.workplaceId);
      if (!wp || wp.status === '종료' || Number(s.dayOfWeek) !== dow || !shiftValidOn(s, d)) return;
      plan.set(s.workplaceId, (plan.get(s.workplaceId) || 0) + calcHours(s.startTime, s.endTime));
    });
  });
  const recTotal = [...rec.values()].reduce((a, b) => a + b, 0);
  const planTotal = [...plan.values()].reduce((a, b) => a + b, 0);
  const useRec = recTotal > 0;
  const base = useRec ? rec : plan;
  const total = useRec ? recTotal : planTotal;
  const entries = [...base.entries()].filter(([, h]) => h > 0).sort((a, b) => b[1] - a[1]);
  const seg = entries.map(([id, h]) => {
    const wp = getWorkplace(id);
    return `<span class="db-seg" style="width:${(h / total) * 100}%; background:${wp ? wpColor(wp.colorIndex).dot : 'var(--color-border-strong)'};" title="${escapeHtml(`${wp ? wp.name : '삭제된 근무지'} ${fmtHours(h)}`)}"></span>`;
  }).join('');
  const legend = entries.map(([id, h]) => {
    const wp = getWorkplace(id);
    return `<div class="db-leg-row">${wpDot(id)}<span>${escapeHtml(wp ? wp.name : '삭제된 근무지')}</span><b class="tabular">${fmtHours(h)}</b><span class="text-muted tabular">${Math.round((h / total) * 100)}%</span></div>`;
  }).join('');
  const a = parseDateStr(start); const b = parseDateStr(end);
  return card({
    key: 'week', icon: '⏱️', title: `이번 주 근무 (${a.getMonth() + 1}.${a.getDate()}~${b.getMonth() + 1}.${b.getDate()})`, go: 'workplaces',
    body: total ? `
      <div class="db-big tabular">${fmtHours(recTotal)}</div>
      <div class="db-sub">근무 기록 합계 · 시간표 기준 이번 주 예정 ${fmtHours(planTotal)}</div>
      <div class="db-bar" role="img" aria-label="근무지별 비율">${seg}</div>
      <div class="db-legend">${legend}</div>
      ${useRec ? '' : '<div class="wp-hint" style="margin-top:6px;">아직 이번 주 근무 기록이 없어 시간표 기준 비율을 보여줘요.</div>'}`
      : '<div class="wp-empty-inline">이번 주 근무 기록과 시간표가 없어요.</div>'
  });
}

// ---------- 정산 예정 ----------
// 이번 달 정산일에 들어오는 돈 = 지난달 근무분으로 계산 (가계부 "입금 확인"의 정산 대상 월과 같은 기준)
function settlementCard() {
  const today = todayStr();
  const mk = today.slice(0, 7);
  const workMk = shiftMonth(mk, -1);
  const rows = sortedWorkplaces().map(wp => {
    const logs = wpData.logs.filter(l => l.workplaceId === wp.id && l.date.slice(0, 7) === workMk);
    const est = wpEstimate(wp, logs);
    const paid = settlementPaid(wp.id, workMk);
    const day = Math.min(num(wp.payDay) || 25, lastDay(mk));
    const payDate = `${mk}-${String(day).padStart(2, '0')}`;
    return { wp, est, paid, payDate, dday: Math.round((parseDateStr(payDate) - parseDateStr(today)) / 86400000) };
  }).filter(r => r.est.amount > 0 || r.paid > 0).sort((a, b) => a.payDate.localeCompare(b.payDate));
  const pending = rows.filter(r => !r.paid).reduce((s, r) => s + r.est.amount, 0);
  const list = rows.map(r => `
    <div class="db-st-row">
      ${wpDot(r.wp.id)}
      <span class="db-st-main"><b>${escapeHtml(r.wp.name)}</b><small>${Number(r.payDate.slice(8))}일 지급 · ${r.paid ? '입금 완료' : (r.dday > 0 ? `D-${r.dday}` : r.dday === 0 ? '오늘' : `${-r.dday}일 지남`)}</small></span>
      <span class="tabular ${r.paid ? 'lg-in' : ''}">${r.paid ? `✓ ${fmtWon(r.paid)}` : fmtWon(r.est.amount)}</span>
    </div>`).join('');
  return card({
    key: 'settle', icon: '🏢', title: `${monthLabelKo(mk)} 정산 예정`, go: 'settle',
    body: rows.length ? `
      <div class="db-big tabular">${fmtWon(pending)}</div>
      <div class="db-sub">아직 입금 전인 예상 금액 · ${escapeHtml(monthLabelKo(workMk))} 근무분 기준</div>
      <div class="db-st">${list}</div>`
      : `<div class="wp-empty-inline">${escapeHtml(monthLabelKo(workMk))} 근무 기록이 없어 정산 예정 금액이 없어요.</div>`
  });
}

// ---------- 회원 ----------
function membersCard() {
  const all = mbData.members.map(m => ({ m, st: memberStats(m) }));
  const renew = all.filter(x => x.st.total > 0 && x.st.remaining <= 3).sort((a, b) => a.st.remaining - b.st.remaining);
  const dormant = all.filter(x => x.st.idle !== null && x.st.idle >= 30).sort((a, b) => b.st.idle - a.st.idle);
  const list = (arr, fmt) => arr.slice(0, LIST_MAX).map(x => `<button type="button" class="db-mem" data-db-member="${escapeHtml(x.m.id)}"><span>${escapeHtml(x.m.name)}</span><span class="tabular">${fmt(x)}</span></button>`).join('')
    + (arr.length > LIST_MAX ? `<div class="text-muted db-more">외 ${arr.length - LIST_MAX}명</div>` : '');
  return card({
    key: 'members', icon: '👥', title: '회원 관리 필요', go: 'members',
    right: `<span class="db-go-text">전체 ${all.length}명</span>`,
    body: !all.length ? '<div class="wp-empty-inline">등록된 회원이 없어요.</div>' : `
      <div class="db-mem-group">
        <div class="db-mem-head" data-db-go="members-renew">재등록 필요 <span class="badge badge-warning">${renew.length}명</span><small>잔여 3회 이하</small></div>
        ${renew.length ? list(renew, x => (x.st.remaining <= 0 ? '잔여 0회' : `잔여 ${x.st.remaining}회`)) : '<div class="text-muted db-none">없음</div>'}
      </div>
      <div class="db-mem-group">
        <div class="db-mem-head" data-db-go="members-dormant">30일 이상 수업 없음 <span class="badge badge-muted">${dormant.length}명</span></div>
        ${dormant.length ? list(dormant, x => `${x.st.idle}일째`) : '<div class="text-muted db-none">없음</div>'}
      </div>`
  });
}

// ---------- 최근 PR ----------
function prCard() {
  const prs = recentPrs(3);
  return card({
    key: 'pr', icon: '🏆', title: '최근 갱신한 PR', go: 'pr',
    body: prs.length ? `<div class="db-pr">${prs.map(r => `
      <div class="db-pr-row">
        <span class="db-pr-main"><b>${escapeHtml(r.name)}</b><small class="tabular">${fmtDate(r.date)} · ${num(r.reps) || 1}RM</small></span>
        <span class="db-pr-val tabular">${fmtKg(r.weight)}</span>
        ${r.increase ? `<span class="mb-up tabular db-pr-inc">▲${fmtKg(r.increase)}</span>` : '<span class="badge badge-muted">첫 기록</span>'}
      </div>`).join('')}</div>` : '<div class="wp-empty-inline">아직 PR 기록이 없어요.</div>'
  });
}

function renderDashboard() {
  const root = document.getElementById('dbRoot');
  if (!root) return;
  root.innerHTML = `
    <div class="db-grid">
      ${todayCard()}
      ${alertsCard()}
      ${moneyCard()}
      ${weekCard()}
      ${settlementCard()}
      ${membersCard()}
      ${prCard()}
    </div>`;
}

// ---------- 이동 ----------
function go(target) {
  switch (target) {
    case 'today': focusScheduleDay(todayStr()); switchMainMenu('schedule'); break;
    case 'finance': setLedgerMonth(todayStr().slice(0, 7)); switchMainMenu('finance'); break;
    case 'settle': setLedgerMonth(shiftMonth(todayStr().slice(0, 7), -1)); switchMainMenu('finance'); break;
    case 'workplaces': switchMainMenu('workplaces'); break;
    case 'members': setMemberListFilter('all'); switchMainMenu('members'); break;
    case 'members-renew': setMemberListFilter('renew'); switchMainMenu('members'); break;
    case 'members-dormant': setMemberListFilter('dormant'); switchMainMenu('members'); break;
    case 'pr': setProfileTab('pr'); switchMainMenu('profile'); break;
    case 'certs': setProfileTab('certs'); switchMainMenu('profile'); break;
    case 'data': setProfileTab('data'); switchMainMenu('profile'); break;
    case 'backup': openBackupModal(); break;
    default: break;
  }
}

const view = document.getElementById('view-dashboard');
view.addEventListener('click', (e) => {
  const mem = e.target.closest('[data-db-member]');
  if (mem) { openMemberDetail(mem.dataset.dbMember); switchMainMenu('members'); return; }
  const el = e.target.closest('[data-db-go]');
  if (el) go(el.dataset.dbGo);
});
view.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const el = e.target.closest('.db-card[data-db-go]');
  if (el && e.target === el) { e.preventDefault(); go(el.dataset.dbGo); }
});

onDataChanged(() => { if (activeMenu === 'dashboard') renderDashboard(); });

export { renderDashboard };
