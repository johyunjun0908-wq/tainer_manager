// 일정관리 메뉴 (4단계 · 월간/주간/일간 캘린더)
// - 근무: 근무지 시간표(workShifts)에서 화면에만 자동 생성 (저장하지 않음). "근무 완료" → 근무 기록(workLogs) 추가
// - PT 수업 / 개인 운동 / 개인 일정: schedules 컬렉션 (최근 3개월 + 이전 데이터 불러오기, 앞으로의 일정은 모두 구독)
// - PT 상태(예정/완료/노쇼/취소): 완료·노쇼 = 회원 사용 횟수 +1(잔여 -1) + 출석 기록(sessions) 생성,
//   되돌리면 둘 다 되돌림. 일정·회원·출석 기록·근무 기록 수업 수를 한 번의 일괄 쓰기(writeBatch)로 처리
// - 근무 기록 수업 수: 일정관리에서 만든 근무 기록(fromSchedule)에는 그날 그 근무지에서 "완료"한 PT 수를 자동 반영

import { COLLECTIONS, generateId } from './constants.js';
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
import {
  addDays,
  addWorkplaceChangeListener,
  calcHours,
  ensureLogMonthLoaded,
  fmtHours,
  getWeekStart,
  getWorkplace,
  shiftValidOn,
  sortedWorkplaces,
  timeToMin,
  wpColor,
  wpData
} from './workplaces.js';
import {
  addMembersChangeListener,
  computeMemberAggregate,
  getMember,
  mbData,
  mbSessions,
  memberStats,
  openLessonForm
} from './members.js';

const SD_TYPES = {
  work: { label: '근무', icon: '🏢' },
  pt: { label: 'PT 수업', icon: '💪' },
  workout: { label: '개인 운동', icon: '🏋️' },
  personal: { label: '개인 일정', icon: '📌' }
};
const PT_STATUS = {
  scheduled: { label: '예정', badge: 'badge-primary' },
  completed: { label: '완료', badge: 'badge-success' },
  noshow: { label: '노쇼', badge: 'badge-danger' },
  canceled: { label: '취소', badge: 'badge-muted' }
};
const DEDUCT_STATUSES = ['completed', 'noshow'];   // 잔여 횟수 차감 + 출석 기록이 있는 상태
const DOW_SHORT = ['일', '월', '화', '수', '목', '금', '토'];
const PT_DEFAULT_MIN = 50;
const HOUR_PX = 52;
const MONTH_CHIPS = 3;

const sdUI = {
  view: null,            // 'month' | 'week' | 'day' (처음 열 때 모바일은 일간)
  date: todayStr(),
  workplace: 'all',
  types: { work: true, pt: true, workout: true, personal: true }
};

const sdOnChange = () => { if (activeMenu === 'schedule') renderScheduleMenu(); emitDataChanged(); };
const sdSchedules = createRangedCollection({ collection: COLLECTIONS.schedules, onChange: sdOnChange });
addWorkplaceChangeListener(sdOnChange);
addMembersChangeListener(sdOnChange);

// ---------- 시간 도우미 ----------
function minToTime(m) {
  const v = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
}

function endMin(start, end) {
  const s = timeToMin(start);
  let e = timeToMin(end);
  if (s === null) return null;
  if (e === null) e = s + 60;
  if (e <= s) e = 1440; // 자정을 넘기면 그날 화면에서는 24:00까지
  return e;
}

function overlap(a, b) {
  const as = timeToMin(a.startTime); const bs = timeToMin(b.startTime);
  if (as === null || bs === null) return false;
  return as < endMin(b.startTime, b.endTime) && bs < endMin(a.startTime, a.endTime);
}

function dateLabel(ds, withYear = false) {
  const d = parseDateStr(ds);
  return `${withYear ? `${d.getFullYear()}년 ` : ''}${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW_SHORT[d.getDay()]})`;
}

function monthKeysBetween(from, to) {
  const keys = [];
  let mk = from.slice(0, 7);
  while (mk <= to.slice(0, 7)) {
    keys.push(mk);
    const [y, m] = mk.split('-').map(Number);
    const d = new Date(y, m, 1);
    mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  return keys;
}

function memberName(id) {
  const m = getMember(id);
  return m ? m.name : (id ? '삭제된 회원' : '회원 미지정');
}

// ---------- 일정 모으기 ----------
function workItemsFor(date) {
  const dow = parseDateStr(date).getDay();
  return wpData.shifts.filter(s => {
    const wp = getWorkplace(s.workplaceId);
    return wp && wp.status !== '종료' && Number(s.dayOfWeek) === dow && shiftValidOn(s, date);
  }).map(s => ({
    kind: 'work',
    id: `work:${s.id}:${date}`,
    shift: s,
    date,
    startTime: s.startTime,
    endTime: s.endTime,
    workplaceId: s.workplaceId,
    title: s.taskType || '근무',
    log: wpData.logs.find(l => l.date === date && l.sourceShiftId === s.id) || null
  }));
}

function scheduleItemsFor(date) {
  return sdSchedules.list.filter(s => s.date === date).map(s => ({ ...s, kind: s.type || 'pt' }));
}

function passesFilter(it) {
  if (!sdUI.types[it.kind]) return false;
  if ((it.kind === 'work' || it.kind === 'pt') && sdUI.workplace !== 'all' && it.workplaceId !== sdUI.workplace) return false;
  return true;
}

function itemsFor(date, { filtered = true } = {}) {
  const all = [...workItemsFor(date), ...scheduleItemsFor(date)];
  return (filtered ? all.filter(passesFilter) : all)
    .sort((a, b) => (timeToMin(a.startTime) || 0) - (timeToMin(b.startTime) || 0) || (a.kind === 'work' ? -1 : 1));
}

function itemTitle(it) {
  if (it.kind === 'pt') return memberName(it.memberId);
  if (it.kind === 'work') return `${getWorkplace(it.workplaceId)?.name || '근무'} 근무`;
  return it.title || SD_TYPES[it.kind].label;
}

function itemColors(it) {
  if (it.kind === 'work' || it.kind === 'pt') {
    const wp = getWorkplace(it.workplaceId);
    if (wp) return wpColor(wp.colorIndex);
  }
  return { bg: 'var(--wp-personal-bg)', text: 'var(--wp-personal-text)', dot: 'var(--wp-personal-dot)' };
}

function itemStateClass(it) {
  if (it.kind === 'work') return it.log ? 'done' : '';
  if (it.kind === 'pt') return { completed: 'done', noshow: 'noshow', canceled: 'canceled' }[it.status] || '';
  return '';
}

function findItem(id) {
  if (id.startsWith('work:')) {
    const [, shiftId, date] = id.split(':');
    return workItemsFor(date).find(w => w.shift.id === shiftId) || null;
  }
  const s = sdSchedules.list.find(x => x.id === id);
  return s ? { ...s, kind: s.type || 'pt' } : null;
}

// ---------- 보이는 기간 ----------
function visibleRange() {
  if (sdUI.view === 'day') return { from: sdUI.date, to: sdUI.date, days: [sdUI.date] };
  if (sdUI.view === 'week') {
    const from = getWeekStart(sdUI.date);
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
    return { from, to: days[6], days };
  }
  const first = `${sdUI.date.slice(0, 7)}-01`;
  const from = getWeekStart(first);
  const last = formatDateStr(new Date(parseDateStr(first).getFullYear(), parseDateStr(first).getMonth() + 1, 0));
  const lastDow = parseDateStr(last).getDay();
  const to = addDays(last, lastDow === 0 ? 0 : 7 - lastDow);
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return { from, to, days };
}

function periodLabel() {
  if (sdUI.view === 'day') return dateLabel(sdUI.date, true);
  if (sdUI.view === 'week') {
    const r = visibleRange();
    const a = parseDateStr(r.from); const b = parseDateStr(r.to);
    return `${a.getFullYear()}년 ${a.getMonth() + 1}.${a.getDate()} ~ ${b.getMonth() + 1}.${b.getDate()}`;
  }
  const [y, m] = sdUI.date.split('-').map(Number);
  return `${y}년 ${m}월`;
}

function movePeriod(dir) {
  if (sdUI.view === 'day') sdUI.date = addDays(sdUI.date, dir);
  else if (sdUI.view === 'week') sdUI.date = addDays(sdUI.date, dir * 7);
  else {
    const d = parseDateStr(sdUI.date);
    sdUI.date = formatDateStr(new Date(d.getFullYear(), d.getMonth() + dir, 1));
  }
}

// ---------- 데이터 구독 ----------
function subscribeScheduleData() {
  sdSchedules.start();
}

function resetScheduleData() {
  sdSchedules.reset();
}

// ---------- 근무 기록 수업 수 자동 반영 ----------
// 그날 그 근무지의 "일정관리에서 만든 근무 기록"들에 완료한 PT 수를 나눠 넣는다
// (PT 시작 시간이 들어가는 근무 기록에, 해당 없으면 첫 근무 기록에)
async function workLogSessionOps(date, workplaceId, { schOverride = null, schRemovedId = null, extraLog = null, logsOfDay = null, removedLogId = null } = {}) {
  if (!workplaceId) return [];
  let logs = logsOfDay;
  if (!logs) {
    try {
      logs = await db.loadWhere(COLLECTIONS.workLogs, [['date', '==', date]]);
    } catch (err) {
      console.error('[workLogs load]', err);
      logs = wpData.logs.filter(l => l.date === date);
    }
  }
  const targets = logs.filter(l => l.workplaceId === workplaceId && l.fromSchedule && l.id !== removedLogId);
  if (extraLog) targets.push(extraLog);
  if (!targets.length) return [];
  targets.sort((a, b) => (timeToMin(a.startTime) || 0) - (timeToMin(b.startTime) || 0));
  let pts = sdSchedules.list.filter(s => s.type === 'pt' && s.date === date && s.workplaceId === workplaceId && s.id !== schRemovedId);
  if (schOverride) pts = [...pts.filter(s => s.id !== schOverride.id), ...(schOverride.date === date && schOverride.workplaceId === workplaceId ? [schOverride] : [])];
  const counts = new Map(targets.map(t => [t.id, 0]));
  pts.filter(s => s.status === 'completed').forEach(s => {
    const st = timeToMin(s.startTime);
    const hit = targets.find(t => {
      const ts = timeToMin(t.startTime);
      if (ts === null || st === null) return false;
      let te = timeToMin(t.endTime);
      if (te === null || te <= ts) te = (te ?? ts) + 1440;
      return st >= ts && st < te;
    }) || targets[0];
    counts.set(hit.id, counts.get(hit.id) + 1);
  });
  return targets
    .filter(t => t === extraLog || Number(t.completedSessions) !== counts.get(t.id))
    .map(t => ({ type: 'set', collection: COLLECTIONS.workLogs, id: t.id, data: { ...t, completedSessions: counts.get(t.id) } }));
}

// ---------- PT 상태 변경 (일괄 쓰기 작업 만들기) ----------
// newStatus 대신 remove:true 면 일정 삭제 (차감돼 있었으면 되돌림)
async function buildPtOps(sch, newStatus, { remove = false } = {}) {
  const ops = [];
  const oldStatus = sch.status || 'scheduled';
  const target = remove ? 'scheduled' : newStatus;
  const wasDeducted = DEDUCT_STATUSES.includes(oldStatus);
  const willDeduct = !remove && DEDUCT_STATUSES.includes(target);
  const member = getMember(sch.memberId);
  const newSch = { ...sch, status: target };
  delete newSch.kind;
  let memberChange = null;
  let usedDelta = 0;

  if (!wasDeducted && willDeduct) {
    const sessionId = generateId(COLLECTIONS.sessions);
    const session = {
      memberId: sch.memberId, workplaceId: sch.workplaceId, scheduleId: sch.id, date: sch.date,
      startTime: sch.startTime, endTime: sch.endTime, status: target === 'completed' ? 'attended' : 'noshow',
      lessonLogId: sch.lessonLogId || '', content: '', feedback: ''
    };
    ops.push({ type: 'set', collection: COLLECTIONS.sessions, id: sessionId, data: session });
    newSch.sessionId = sessionId;
    memberChange = { collection: COLLECTIONS.sessions, id: sessionId, data: session };
    usedDelta = 1;
  } else if (wasDeducted && willDeduct) {
    const prev = mbSessions.list.find(x => x.id === sch.sessionId);
    const sessionId = sch.sessionId || generateId(COLLECTIONS.sessions);
    const session = {
      ...(prev || {}), memberId: sch.memberId, workplaceId: sch.workplaceId, scheduleId: sch.id, date: sch.date,
      startTime: sch.startTime, endTime: sch.endTime, status: target === 'completed' ? 'attended' : 'noshow', lessonLogId: sch.lessonLogId || (prev && prev.lessonLogId) || ''
    };
    ops.push({ type: 'set', collection: COLLECTIONS.sessions, id: sessionId, data: session });
    newSch.sessionId = sessionId;
    memberChange = { collection: COLLECTIONS.sessions, id: sessionId, data: session };
  } else if (wasDeducted && !willDeduct) {
    if (sch.sessionId) {
      ops.push({ type: 'remove', collection: COLLECTIONS.sessions, id: sch.sessionId });
      memberChange = { collection: COLLECTIONS.sessions, id: sch.sessionId, data: null };
    }
    newSch.sessionId = '';
    usedDelta = -1;
  }

  if (member && memberChange) {
    const used = Math.max(0, Number(member.usedSessions || 0) + usedDelta);
    const updated = await computeMemberAggregate({ ...member, usedSessions: used }, memberChange);
    ops.push({ type: 'set', collection: COLLECTIONS.members, id: member.id, data: updated });
  }

  if (remove) ops.push({ type: 'remove', collection: COLLECTIONS.schedules, id: sch.id });
  else ops.push({ type: 'set', collection: COLLECTIONS.schedules, id: sch.id, data: newSch });

  if (oldStatus === 'completed' || target === 'completed') {
    const wl = await workLogSessionOps(sch.date, sch.workplaceId, remove ? { schRemovedId: sch.id } : { schOverride: newSch });
    ops.push(...wl);
  }
  return { ops, newSch, usedDelta, member };
}

function statusToast(newStatus, usedDelta, member) {
  const label = PT_STATUS[newStatus].label;
  if (usedDelta > 0) return `수업 ${label} 처리 및 잔여 횟수 1회 차감됨${member ? '' : ' (회원 정보 없음)'}`;
  if (usedDelta < 0) return `'${label}'(으)로 되돌렸습니다. 차감한 1회와 출석 기록을 되돌렸어요`;
  return `상태를 '${label}'(으)로 바꿨습니다`;
}

async function changePtStatus(id, newStatus) {
  const sch = sdSchedules.list.find(x => x.id === id);
  if (!sch || (sch.status || 'scheduled') === newStatus) return;
  const { ops, usedDelta, member } = await buildPtOps(sch, newStatus);
  db.batchWrite(ops).catch(() => {});
  showToast(statusToast(newStatus, usedDelta, member));
  closeFormModal();
}

// ---------- 근무 완료 ----------
async function completeWork(item) {
  let logs;
  try {
    logs = await db.loadWhere(COLLECTIONS.workLogs, [['date', '==', item.date]]);
  } catch (err) {
    console.error('[workLogs load]', err);
    logs = wpData.logs.filter(l => l.date === item.date);
  }
  if (logs.some(l => l.sourceShiftId === item.shift.id)) {
    showToast('이미 같은 날 같은 시간표로 근무 기록이 있어요. 중복으로 추가하지 않았습니다.');
    closeFormModal();
    return;
  }
  const newLog = {
    id: generateId(COLLECTIONS.workLogs),
    workplaceId: item.workplaceId,
    date: item.date,
    startTime: item.startTime,
    endTime: item.endTime,
    hours: calcHours(item.startTime, item.endTime),
    tasks: item.shift.taskType ? [item.shift.taskType] : [],
    completedSessions: 0,
    ptRevenue: 0,
    memo: '',
    sourceShiftId: item.shift.id,
    fromSchedule: true
  };
  const ops = await workLogSessionOps(item.date, item.workplaceId, { extraLog: newLog, logsOfDay: logs });
  const mine = ops.find(o => o.id === newLog.id);
  db.batchWrite(ops).catch(() => {});
  closeFormModal();
  showToast(`근무 기록에 추가했습니다 (${fmtHours(newLog.hours)}${mine && mine.data.completedSessions ? ` · 완료 PT ${mine.data.completedSessions}회 반영` : ''})`);
}

function undoWork(item) {
  const log = item.log;
  if (!log) return;
  openConfirmModal(
    '근무 완료를 취소할까요?',
    `${dateLabel(item.date)} ${getWorkplace(item.workplaceId)?.name || ''} ${item.startTime}~${item.endTime} 근무 기록을 삭제합니다. 되돌릴 수 없습니다.`,
    '근무 기록 삭제',
    'btn-danger',
    async () => {
      const ops = [{ type: 'remove', collection: COLLECTIONS.workLogs, id: log.id }];
      ops.push(...await workLogSessionOps(item.date, item.workplaceId, { removedLogId: log.id }));
      db.batchWrite(ops).catch(() => {});
      closeFormModal();
      showToast('근무 기록을 삭제했습니다.');
    }
  );
}

// ---------- 일정 상세 창 ----------
function infoRow(label, valueHtml) {
  return `<div class="wp-info-item"><div class="wp-info-label">${label}</div><div class="wp-info-val">${valueHtml}</div></div>`;
}

function wpName(id) {
  const wp = getWorkplace(id);
  if (!wp) return '<span class="text-muted">-</span>';
  return `<span class="mb-wp"><span class="wp-dot" style="background:${wpColor(wp.colorIndex).dot};"></span>${escapeHtml(wp.name)}</span>`;
}

function openItemDetail(id) {
  const it = findItem(id);
  if (!it) return;
  const timeText = `${dateLabel(it.date, true)} · ${escapeHtml(it.startTime)}~${escapeHtml(it.endTime)}`;

  if (it.kind === 'work') {
    const log = it.log;
    openFormModal({
      title: `🏢 ${getWorkplace(it.workplaceId)?.name || ''} 근무`,
      bodyHtml: `
        <div class="wp-info-grid">
          ${infoRow('날짜·시간', timeText)}
          ${infoRow('근무지', wpName(it.workplaceId))}
          ${infoRow('업무', escapeHtml(it.title))}
          ${infoRow('상태', log ? '<span class="badge badge-success">근무 기록됨</span>' : '<span class="badge badge-muted">기록 전</span>')}
        </div>
        ${log ? `<div class="wp-hint" style="margin-top:10px;">근무 기록: ${fmtHours(log.hours)} · 수업 ${Number(log.completedSessions) || 0}회${log.fromSchedule ? ' · 이 날 완료한 PT 수가 자동 반영됩니다.' : ' · 근무지 메뉴에서 기록한 근무입니다.'}</div>`
        : '<div class="wp-hint" style="margin-top:10px;">근무지 시간표에서 자동으로 표시된 근무입니다. "근무 완료"를 누르면 근무지의 근무 기록에 추가되고, 이 날 이 근무지에서 완료한 PT 수가 수업 수에 반영됩니다.</div>'}`,
      actions: [
        ...(log && log.fromSchedule ? [{ label: '근무 완료 취소', className: 'btn-danger', alignLeft: true, onClick: () => undoWork(it) }] : []),
        { label: '닫기', className: 'btn-secondary', onClick: closeFormModal },
        ...(!log ? [{ label: '근무 완료', className: 'btn-primary', onClick: (btn) => { if (btn) btn.disabled = true; completeWork(it); } }] : [])
      ]
    });
    return;
  }

  if (it.kind === 'pt') {
    const m = getMember(it.memberId);
    const st = m ? memberStats(m) : null;
    const status = it.status || 'scheduled';
    const statusBtns = Object.entries(PT_STATUS).map(([k, s]) =>
      `<button type="button" class="sd-status-btn ${k === status ? `active ${k}` : ''}" data-sd-status="${k}">${s.label}</button>`).join('');
    openFormModal({
      title: `💪 PT 수업 · ${memberName(it.memberId)}`,
      bodyHtml: `
        <div class="wp-info-grid">
          ${infoRow('날짜·시간', timeText)}
          ${infoRow('근무지', wpName(it.workplaceId))}
          ${infoRow('회원', m ? `${escapeHtml(m.name)} <span class="text-muted tabular">(잔여 ${st.remaining} / ${st.total}회)</span>` : '<span class="text-muted">삭제된 회원</span>')}
          ${infoRow('반복', it.repeatGroupId ? '매주 반복 일정' : '한 번')}
        </div>
        ${it.memo ? `<div class="wp-memo">${escapeHtml(it.memo)}</div>` : ''}
        <label class="field-label" style="margin-top:14px;">수업 상태</label>
        <div class="sd-status-row">${statusBtns}</div>
        <div class="wp-hint">완료·노쇼 → 잔여 1회 차감 + 출석 기록 추가 · 취소 → 차감 없음 · 다시 예정으로 바꾸면 차감과 출석 기록을 되돌립니다.</div>
        ${status === 'completed' && m ? `
          <div class="sd-lesson-box">
            ${it.lessonLogId ? '<span>✅ 수업 기록이 저장되어 있어요.</span>' : '<span>이 수업에서 한 운동과 피드백을 남겨 보세요.</span>'}
            <button type="button" class="btn btn-lime btn-sm" id="sdLessonBtn">${it.lessonLogId ? '수업 기록 보기' : '+ 수업 기록 입력'}</button>
          </div>` : ''}`,
      actions: [
        { label: '삭제', className: 'btn-danger', alignLeft: true, onClick: () => confirmDeleteSchedule(it.id) },
        { label: '수정', className: 'btn-secondary', onClick: () => openScheduleForm({ id: it.id }) },
        { label: '닫기', className: 'btn-secondary', onClick: closeFormModal }
      ],
      onMount: (body) => {
        body.querySelectorAll('[data-sd-status]').forEach(b => b.addEventListener('click', () => {
          body.querySelectorAll('[data-sd-status]').forEach(x => { x.disabled = true; });
          changePtStatus(it.id, b.dataset.sdStatus);
        }));
        const lb = body.querySelector('#sdLessonBtn');
        if (lb) lb.addEventListener('click', () => {
          const sch = sdSchedules.list.find(x => x.id === it.id);
          if (sch.lessonLogId) {
            openLessonForm(sch.memberId, sch.lessonLogId);
            return;
          }
          const session = mbSessions.list.find(x => x.id === sch.sessionId) || (sch.sessionId ? {
            id: sch.sessionId, memberId: sch.memberId, workplaceId: sch.workplaceId, scheduleId: sch.id, date: sch.date,
            startTime: sch.startTime, endTime: sch.endTime, status: 'attended', lessonLogId: '', content: '', feedback: ''
          } : null);
          openLessonForm(sch.memberId, null, { date: sch.date, workplaceId: sch.workplaceId, session, schedule: sch });
        });
      }
    });
    return;
  }

  // 개인 운동 / 개인 일정
  openFormModal({
    title: `${SD_TYPES[it.kind].icon} ${it.title || SD_TYPES[it.kind].label}`,
    bodyHtml: `
      <div class="wp-info-grid">
        ${infoRow('날짜·시간', timeText)}
        ${infoRow('종류', SD_TYPES[it.kind].label)}
        ${infoRow('반복', it.repeatGroupId ? '매주 반복 일정' : '한 번')}
      </div>
      ${it.memo ? `<div class="wp-memo">${escapeHtml(it.memo)}</div>` : ''}`,
    actions: [
      { label: '삭제', className: 'btn-danger', alignLeft: true, onClick: () => confirmDeleteSchedule(it.id) },
      { label: '수정', className: 'btn-secondary', onClick: () => openScheduleForm({ id: it.id }) },
      { label: '닫기', className: 'btn-secondary', onClick: closeFormModal }
    ]
  });
}

// ---------- 일정 삭제 ----------
async function confirmDeleteSchedule(id) {
  const sch = sdSchedules.list.find(x => x.id === id);
  if (!sch) return;
  const deducted = sch.type === 'pt' && DEDUCT_STATUSES.includes(sch.status);
  const label = sch.type === 'pt' ? `${memberName(sch.memberId)} PT 수업` : (sch.title || SD_TYPES[sch.type]?.label || '일정');
  const removeOne = async () => {
    if (sch.type === 'pt') {
      const { ops } = await buildPtOps(sch, null, { remove: true });
      db.batchWrite(ops).catch(() => {});
    } else {
      db.remove(COLLECTIONS.schedules, sch.id).catch(() => {});
    }
  };
  const revertNote = deducted ? '\n이 수업은 이미 차감되어 있어서, 삭제하면 잔여 1회와 출석 기록도 되돌립니다.' : '';

  let future = [];
  if (sch.repeatGroupId) {
    try {
      future = await db.loadWhere(COLLECTIONS.schedules, [['repeatGroupId', '==', sch.repeatGroupId]]);
    } catch (err) {
      future = sdSchedules.list.filter(x => x.repeatGroupId === sch.repeatGroupId);
    }
    future = future.filter(x => x.id !== sch.id && x.date >= sch.date && !(x.type === 'pt' && DEDUCT_STATUSES.includes(x.status)));
  }

  if (!future.length) {
    openConfirmModal('일정을 삭제할까요?', `${dateLabel(sch.date)} ${sch.startTime} ${label}을 삭제합니다. 되돌릴 수 없습니다.${revertNote}`, '삭제', 'btn-danger', async () => {
      await removeOne();
      closeFormModal();
      showToast(deducted ? '일정을 삭제하고 차감을 되돌렸습니다.' : '일정을 삭제했습니다.');
    });
    return;
  }
  openFormModal({
    title: '반복 일정을 삭제할까요?',
    bodyHtml: `<p class="text-secondary" style="margin:0; line-height:1.6;">${escapeHtml(dateLabel(sch.date))} ${escapeHtml(sch.startTime)} ${escapeHtml(label)}은 매주 반복 일정입니다.<br>이 일정만 지울지, 이 날짜 이후의 반복 일정(${future.length}건)도 함께 지울지 골라 주세요. 되돌릴 수 없습니다.${deducted ? '<br>이 일정은 이미 차감되어 있어서 잔여 1회와 출석 기록도 되돌립니다.' : ''}<br><span class="text-muted">이미 완료·노쇼 처리된 다른 수업은 지우지 않습니다.</span></p>`,
    actions: [
      { label: '취소', className: 'btn-secondary', alignLeft: true, onClick: closeFormModal },
      { label: '이 일정만', className: 'btn-secondary', onClick: async () => { await removeOne(); closeFormModal(); showToast('일정을 삭제했습니다.'); } },
      {
        label: `이후 반복 모두 (${future.length + 1}건)`, className: 'btn-danger',
        onClick: async () => {
          await removeOne();
          const ops = future.map(x => ({ type: 'remove', collection: COLLECTIONS.schedules, id: x.id }));
          for (let i = 0; i < ops.length; i += 450) db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
          closeFormModal();
          showToast(`반복 일정 ${future.length + 1}건을 삭제했습니다.`);
        }
      }
    ]
  });
}

// ---------- 일정 등록·수정 ----------
function memberOptions(currentId) {
  const list = [...mbData.members].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
  return '<option value="">회원 선택</option>' + list.map(m => {
    const st = memberStats(m);
    const wp = getWorkplace(m.workplaceId);
    return `<option value="${escapeHtml(m.id)}" data-wp="${escapeHtml(m.workplaceId || '')}" ${m.id === currentId ? 'selected' : ''}>${escapeHtml(m.name)} · 잔여 ${st.remaining}회${wp ? ` · ${escapeHtml(wp.name)}` : ''}</option>`;
  }).join('');
}

function workplaceOptions(currentId) {
  return '<option value="">근무지 선택</option>' + sortedWorkplaces().filter(w => w.status !== '종료' || w.id === currentId)
    .map(w => `<option value="${escapeHtml(w.id)}" ${w.id === currentId ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
}

function conflictsFor(cand, ignoreId) {
  return itemsFor(cand.date, { filtered: false }).filter(it => {
    if (it.id === ignoreId) return false;
    if (it.kind !== 'work' && it.status === 'canceled') return false;
    // PT 수업이 같은 근무지 근무 시간 안에 있는 것은 정상
    if (it.kind === 'work' && cand.type === 'pt' && it.workplaceId === cand.workplaceId) return false;
    return overlap(cand, it);
  });
}

function openScheduleForm({ id = null, date = null, time = null, type = 'pt' } = {}) {
  const sch = id ? sdSchedules.list.find(x => x.id === id) : null;
  const kind = sch ? sch.type : type;
  const deducted = sch && sch.type === 'pt' && DEDUCT_STATUSES.includes(sch.status);
  const start = sch ? sch.startTime : (time || '10:00');
  const dur = sch ? Math.max(5, (endMin(sch.startTime, sch.endTime) || 0) - (timeToMin(sch.startTime) || 0)) : PT_DEFAULT_MIN;
  const firstWp = (sortedWorkplaces().find(w => w.status !== '종료') || {}).id || '';
  const v = sch || { date: date || sdUI.date, startTime: start, endTime: minToTime((timeToMin(start) || 600) + 60), workplaceId: sdUI.workplace !== 'all' ? sdUI.workplace : firstWp, memberId: '', title: '', memo: '' };
  const lock = deducted ? 'disabled' : '';
  const typeSeg = sch ? `<div class="wp-hint" style="margin:0 0 10px;">종류: <b>${SD_TYPES[kind].label}</b>${sch.repeatGroupId ? ' · 반복 일정 중 이 일정만 수정됩니다.' : ''}</div>` : `
    <div class="form-section">
      <label class="field-label">일정 종류</label>
      <div class="tabs" id="sfType" role="tablist">
        ${['pt', 'workout', 'personal'].map(k => `<button type="button" class="tab-btn ${k === kind ? 'active' : ''}" data-type="${k}">${SD_TYPES[k].icon} ${SD_TYPES[k].label}</button>`).join('')}
      </div>
    </div>`;
  const bodyHtml = `
    ${typeSeg}
    ${deducted ? '<div class="wp-alert"><strong>완료·노쇼 처리된 수업입니다</strong>날짜·근무지·회원을 바꾸려면 상태를 "예정"으로 되돌린 뒤 수정하세요. 시간과 메모는 바꿀 수 있어요.</div>' : ''}
    <div class="form-section" data-for="workout personal">
      <label class="field-label" for="sfTitle">제목 *</label>
      <input type="text" id="sfTitle" class="input" maxlength="40" value="${escapeHtml(v.title || '')}" placeholder="예: 스내치 훈련, 병원 예약">
    </div>
    <div class="form-grid-2 form-section" data-for="pt">
      <div>
        <label class="field-label" for="sfMember">회원 *</label>
        <select id="sfMember" class="select" ${lock}>${memberOptions(v.memberId)}</select>
        ${mbData.members.length ? '' : '<div class="wp-hint">회원관리 메뉴에서 회원을 먼저 등록해 주세요.</div>'}
      </div>
      <div>
        <label class="field-label" for="sfWorkplace">근무지 *</label>
        <select id="sfWorkplace" class="select" ${lock}>${workplaceOptions(v.workplaceId)}</select>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="sfDate">날짜 *</label>
        <input type="date" id="sfDate" class="input tabular" value="${escapeHtml(v.date)}" ${lock}>
      </div>
      <div>
        <label class="field-label" for="sfStart">시작 시간 *</label>
        <input type="time" id="sfStart" class="input tabular" value="${escapeHtml(v.startTime)}" step="300">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div data-for="pt">
        <label class="field-label" for="sfDuration">소요 시간 (분)</label>
        <input type="number" id="sfDuration" class="input tabular" min="10" max="240" step="5" value="${dur}">
      </div>
      <div data-for="workout personal">
        <label class="field-label" for="sfEnd">종료 시간 *</label>
        <input type="time" id="sfEnd" class="input tabular" value="${escapeHtml(v.endTime)}" step="300">
      </div>
      <div>
        <label class="field-label">끝나는 시간</label>
        <div class="sd-endtime tabular" id="sfEndPreview">-</div>
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="sfMemo">메모</label>
      <input type="text" id="sfMemo" class="input" maxlength="100" value="${escapeHtml(v.memo || '')}">
    </div>
    ${sch ? '' : `
    <div class="form-section sd-repeat">
      <label class="sd-check"><input type="checkbox" id="sfRepeat"> 매주 같은 요일 반복</label>
      <div class="sd-repeat-weeks" id="sfRepeatBox" hidden>
        <input type="number" id="sfWeeks" class="input tabular" min="2" max="52" step="1" value="8"> 주 동안 (총 횟수)
      </div>
    </div>`}
    <div class="wp-hint" id="sfConflictHint"></div>`;

  let curType = kind;
  const syncType = (body) => {
    body.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(curType); });
    body.querySelectorAll('#sfType [data-type]').forEach(b => b.classList.toggle('active', b.dataset.type === curType));
    if (curType === 'workout' && !body.querySelector('#sfTitle').value) body.querySelector('#sfTitle').value = '개인 운동';
    if (curType !== 'workout' && body.querySelector('#sfTitle').value === '개인 운동' && !sch) body.querySelector('#sfTitle').value = '';
    updatePreview(body);
  };
  const computeEnd = (body) => {
    const s = timeToMin(body.querySelector('#sfStart').value);
    if (s === null) return '';
    if (curType === 'pt') {
      const d = Number(body.querySelector('#sfDuration').value);
      return Number.isFinite(d) && d > 0 ? minToTime(s + d) : '';
    }
    return body.querySelector('#sfEnd').value;
  };
  const updatePreview = (body) => {
    const e = computeEnd(body);
    body.querySelector('#sfEndPreview').textContent = e || '-';
  };

  const save = (btn) => {
    const body = document.getElementById('formModalBody');
    const date = body.querySelector('#sfDate').value;
    const startTime = body.querySelector('#sfStart').value;
    const endTime = computeEnd(body);
    if (!date) { showToast('날짜를 입력해 주세요.'); return; }
    if (!startTime) { showToast('시작 시간을 입력해 주세요.'); return; }
    if (!endTime) { showToast(curType === 'pt' ? '소요 시간을 확인해 주세요.' : '종료 시간을 입력해 주세요.'); return; }
    if (timeToMin(endTime) <= timeToMin(startTime)) { showToast('끝나는 시간이 시작 시간보다 늦어야 합니다. (자정을 넘기는 일정은 나눠서 등록해 주세요)'); return; }
    const data = {
      ...(sch || {}),
      type: curType,
      date,
      startTime,
      endTime,
      memo: body.querySelector('#sfMemo').value.trim()
    };
    if (curType === 'pt') {
      data.memberId = body.querySelector('#sfMember').value;
      data.workplaceId = body.querySelector('#sfWorkplace').value;
      data.title = '';
      if (!data.memberId) { showToast('회원을 선택해 주세요.'); return; }
      if (!data.workplaceId) { showToast('근무지를 선택해 주세요.'); return; }
      if (!sch) data.status = 'scheduled';
    } else {
      data.title = body.querySelector('#sfTitle').value.trim();
      data.memberId = '';
      data.workplaceId = '';
      data.status = 'scheduled';
      if (!data.title) { showToast('제목을 입력해 주세요.'); return; }
    }
    // 반복
    let dates = [date];
    let repeatGroupId = sch ? sch.repeatGroupId || '' : '';
    const rep = body.querySelector('#sfRepeat');
    if (rep && rep.checked) {
      const weeks = Number(body.querySelector('#sfWeeks').value);
      if (!Number.isInteger(weeks) || weeks < 2 || weeks > 52) { showToast('반복 주 수는 2~52 사이로 입력해 주세요.'); return; }
      dates = Array.from({ length: weeks }, (_, i) => addDays(date, i * 7));
      repeatGroupId = generateId('repeat');
    }
    // 겹침 확인 (불러온 기간 안의 일정 기준)
    const conflicts = [];
    dates.forEach(d => {
      conflictsFor({ ...data, date: d }, sch ? sch.id : null).forEach(c => conflicts.push({ d, c }));
    });
    const doSave = () => {
      if (btn) btn.disabled = true;
      if (sch) {
        const ops = [{ type: 'set', collection: COLLECTIONS.schedules, id: sch.id, data: { ...data, id: sch.id } }];
        if (deducted && sch.sessionId) {
          const sess = mbSessions.list.find(x => x.id === sch.sessionId);
          if (sess) ops.push({ type: 'set', collection: COLLECTIONS.sessions, id: sess.id, data: { ...sess, startTime, endTime } });
        }
        const finish = (more) => { db.batchWrite([...ops, ...more]).catch(() => {}); };
        if (sch.type === 'pt' && sch.status === 'completed' && sch.startTime !== startTime) {
          workLogSessionOps(sch.date, sch.workplaceId, { schOverride: { ...data, id: sch.id } }).then(finish);
        } else finish([]);
        closeFormModal();
        showToast('일정을 수정했습니다.');
      } else {
        const ops = dates.map(d => {
          const nid = generateId(COLLECTIONS.schedules);
          return { type: 'set', collection: COLLECTIONS.schedules, id: nid, data: { ...data, id: nid, date: d, repeatGroupId, sessionId: '', lessonLogId: '' } };
        });
        for (let i = 0; i < ops.length; i += 450) db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
        closeFormModal();
        sdUI.date = date;
        showToast(dates.length > 1 ? `매주 반복 일정 ${dates.length}건을 등록했습니다.` : '일정을 등록했습니다.');
      }
    };
    if (conflicts.length) {
      const lines = conflicts.slice(0, 6).map(({ d, c }) => `· ${dateLabel(d)} ${c.startTime}~${c.endTime} ${SD_TYPES[c.kind].label} ${itemTitle(c)}`).join('\n');
      openConfirmModal(
        '같은 시간에 다른 일정이 있어요',
        `${lines}${conflicts.length > 6 ? `\n외 ${conflicts.length - 6}건` : ''}\n\n그래도 ${sch ? '저장' : '등록'}할까요?`,
        sch ? '그래도 저장' : '그래도 등록',
        'btn-primary',
        doSave
      );
      return;
    }
    doSave();
  };

  openFormModal({
    title: sch ? '일정 수정' : '새 일정',
    bodyHtml,
    actions: [
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      { label: sch ? '수정 저장' : '일정 등록', className: 'btn-primary', onClick: save }
    ],
    onMount: (body) => {
      syncType(body);
      body.querySelectorAll('#sfType [data-type]').forEach(b => b.addEventListener('click', () => { curType = b.dataset.type; syncType(body); }));
      ['#sfStart', '#sfDuration', '#sfEnd'].forEach(sel => body.querySelector(sel).addEventListener('input', () => updatePreview(body)));
      const memberSel = body.querySelector('#sfMember');
      memberSel.addEventListener('change', () => {
        const opt = memberSel.selectedOptions[0];
        const wp = opt && opt.dataset.wp;
        if (wp && getWorkplace(wp)) body.querySelector('#sfWorkplace').value = wp;
      });
      const rep = body.querySelector('#sfRepeat');
      if (rep) rep.addEventListener('change', () => { body.querySelector('#sfRepeatBox').hidden = !rep.checked; });
      // 끝나는 시간 기본값: 개인 일정은 시작 +1시간
      body.querySelector('#sfStart').addEventListener('change', () => {
        if (!sch && curType !== 'pt') {
          const s = timeToMin(body.querySelector('#sfStart').value);
          if (s !== null) body.querySelector('#sfEnd').value = minToTime(Math.min(s + 60, 1439));
          updatePreview(body);
        }
      });
    }
  });
}

// ---------- 화면: 월간 ----------
function chipHtml(it, compact = false) {
  const c = itemColors(it);
  const cls = itemStateClass(it);
  const label = it.kind === 'work' ? `${getWorkplace(it.workplaceId)?.name || ''} 근무` : itemTitle(it);
  const icon = it.kind === 'workout' ? '🏋️ ' : it.kind === 'personal' ? '📌 ' : '';
  return `<button type="button" class="sd-chip ${it.kind === 'work' ? 'work' : ''} ${cls}" data-sd-item="${escapeHtml(it.id)}"
    style="--ev-bg:${c.bg}; --ev-text:${c.text}; --ev-dot:${c.dot};" title="${escapeHtml(`${it.startTime}~${it.endTime} ${label}`)}">
    ${compact ? '' : `<span class="tabular sd-chip-time">${escapeHtml(it.startTime)}</span>`}<span class="sd-chip-label">${icon}${escapeHtml(label)}</span>
  </button>`;
}

function monthHtml(range) {
  const today = todayStr();
  const mk = sdUI.date.slice(0, 7);
  const head = [1, 2, 3, 4, 5, 6, 0].map(d => `<div class="sd-mhead ${d === 0 ? 'sun' : d === 6 ? 'sat' : ''}">${DOW_SHORT[d]}</div>`).join('');
  const cells = range.days.map(d => {
    const items = itemsFor(d);
    const dt = parseDateStr(d);
    const dow = dt.getDay();
    const more = items.length - MONTH_CHIPS;
    return `
      <div class="sd-mcell ${d.slice(0, 7) !== mk ? 'other' : ''} ${d === today ? 'today' : ''}" data-sd-day="${d}">
        <div class="sd-mdate ${dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''}">${dt.getDate()}</div>
        <div class="sd-mchips">${items.slice(0, MONTH_CHIPS).map(it => chipHtml(it)).join('')}${more > 0 ? `<div class="sd-more">+${more}</div>` : ''}</div>
        <div class="sd-mdots">${items.slice(0, 4).map(it => `<span class="sd-dot ${itemStateClass(it)}" style="background:${itemColors(it).dot};"></span>`).join('')}${items.length > 4 ? `<span class="sd-dot-more">+${items.length - 4}</span>` : ''}</div>
      </div>`;
  }).join('');
  return `<div class="sd-month"><div class="sd-mgrid">${head}${cells}</div></div>`;
}

// ---------- 화면: 주간·일간 타임라인 ----------
function layoutEvents(items) {
  // 근무는 배경 띠로, 나머지는 겹치면 옆으로 나란히
  const evs = items.filter(i => i.kind !== 'work').map(i => ({ it: i, s: timeToMin(i.startTime) || 0, e: endMin(i.startTime, i.endTime) || 0 }))
    .sort((a, b) => a.s - b.s || b.e - a.e);
  const clusters = [];
  let cur = null;
  evs.forEach(ev => {
    if (!cur || ev.s >= cur.end) { cur = { end: ev.e, cols: [], items: [] }; clusters.push(cur); }
    cur.end = Math.max(cur.end, ev.e);
    let col = cur.cols.findIndex(endAt => endAt <= ev.s);
    if (col === -1) { col = cur.cols.length; cur.cols.push(ev.e); } else cur.cols[col] = ev.e;
    ev.col = col;
    cur.items.push(ev);
  });
  clusters.forEach(c => c.items.forEach(ev => { ev.ncols = c.cols.length; }));
  return evs;
}

function timelineHtml(range) {
  const today = todayStr();
  const perDay = range.days.map(d => itemsFor(d));
  let minH = 7; let maxH = 22;
  perDay.flat().forEach(it => {
    const s = timeToMin(it.startTime); const e = endMin(it.startTime, it.endTime);
    if (s !== null) minH = Math.min(minH, Math.floor(s / 60));
    if (e !== null) maxH = Math.max(maxH, Math.ceil(e / 60));
  });
  maxH = Math.min(24, maxH);
  const startMin = minH * 60;
  const height = (maxH - minH) * HOUR_PX;
  const px = (m) => ((m - startMin) / 60) * HOUR_PX;
  const hours = Array.from({ length: maxH - minH + 1 }, (_, i) => minH + i);
  const isDay = range.days.length === 1;

  const heads = range.days.map(d => {
    const dt = parseDateStr(d);
    return `<button type="button" class="sd-tl-head ${d === today ? 'today' : ''} ${dt.getDay() === 0 ? 'sun' : dt.getDay() === 6 ? 'sat' : ''}" data-sd-goday="${d}">
      <span>${DOW_SHORT[dt.getDay()]}</span><b class="tabular">${dt.getDate()}</b></button>`;
  }).join('');

  const cols = range.days.map((d, idx) => {
    const items = perDay[idx];
    const works = items.filter(i => i.kind === 'work').map(it => {
      const s = timeToMin(it.startTime); const e = endMin(it.startTime, it.endTime);
      const c = itemColors(it);
      return `<button type="button" class="sd-ev work ${itemStateClass(it)}" data-sd-item="${escapeHtml(it.id)}"
        style="top:${px(s)}px; height:${Math.max(px(e) - px(s), 20)}px; --ev-bg:${c.bg}; --ev-text:${c.text}; --ev-dot:${c.dot};">
        <span class="sd-ev-title">${it.log ? '✅ ' : ''}${escapeHtml(getWorkplace(it.workplaceId)?.name || '')} 근무</span>
        <span class="sd-ev-time tabular">${escapeHtml(it.startTime)}~${escapeHtml(it.endTime)}</span>
      </button>`;
    }).join('');
    // 근무 띠가 있는 날은 왼쪽 22px를 비워 근무 띠를 언제든 누를 수 있게
    const hasWork = items.some(i => i.kind === 'work');
    const evs = layoutEvents(items).map(ev => {
      const it = ev.it;
      const c = itemColors(it);
      const h = Math.max(px(ev.e) - px(ev.s), 22);
      const status = it.kind === 'pt' && it.status && it.status !== 'scheduled' ? ` <span class="sd-ev-status">${PT_STATUS[it.status].label}</span>` : '';
      const icon = it.kind === 'workout' ? '🏋️ ' : it.kind === 'personal' ? '📌 ' : '';
      return `<button type="button" class="sd-ev ${it.kind} ${itemStateClass(it)}" data-sd-item="${escapeHtml(it.id)}"
        style="top:${px(ev.s)}px; height:${h}px; left:calc(${hasWork ? 22 : 2}px + (100% - ${hasWork ? 24 : 4}px) * ${ev.col} / ${ev.ncols}); width:calc((100% - ${hasWork ? 24 : 4}px) / ${ev.ncols} - 2px); --ev-bg:${c.bg}; --ev-text:${c.text}; --ev-dot:${c.dot};">
        <span class="sd-ev-title">${icon}${escapeHtml(itemTitle(it))}${status}</span>
        ${h >= 34 ? `<span class="sd-ev-time tabular">${escapeHtml(it.startTime)}~${escapeHtml(it.endTime)}</span>` : ''}
      </button>`;
    }).join('');
    let nowLine = '';
    if (d === today) {
      const n = new Date();
      const nm = n.getHours() * 60 + n.getMinutes();
      if (nm >= startMin && nm <= maxH * 60) nowLine = `<div class="sd-now" style="top:${px(nm)}px;"></div>`;
    }
    return `<div class="sd-tl-col ${d === today ? 'today' : ''}" data-sd-slot="${d}" data-start-min="${startMin}">${works}${evs}${nowLine}</div>`;
  }).join('');

  const timeLabels = hours.map(h => `<div class="sd-tl-hour tabular" style="top:${(h - minH) * HOUR_PX}px;">${String(h).padStart(2, '0')}:00</div>`).join('');

  // 일간 보기에서는 아래에 목록도 함께 (휴대폰에서 누르기 쉽게)
  const dayList = isDay ? (() => {
    const items = perDay[0];
    if (!items.length) return '<div class="wp-empty-inline">이 날은 일정이 없습니다. 시간표의 빈 곳을 누르거나 <b>+ 새 일정</b>으로 등록하세요.</div>';
    return `<div class="sd-daylist">${items.map(it => {
      const c = itemColors(it);
      const badge = it.kind === 'pt' ? `<span class="badge ${PT_STATUS[it.status || 'scheduled'].badge}">${PT_STATUS[it.status || 'scheduled'].label}</span>`
        : it.kind === 'work' ? (it.log ? '<span class="badge badge-success">근무 기록됨</span>' : '<span class="badge badge-muted">근무 예정</span>') : '';
      return `<button type="button" class="sd-dayrow ${itemStateClass(it)}" data-sd-item="${escapeHtml(it.id)}" style="--ev-dot:${c.dot};">
        <span class="sd-dayrow-time tabular">${escapeHtml(it.startTime)}<br><small>${escapeHtml(it.endTime)}</small></span>
        <span class="sd-dayrow-main"><b>${it.kind === 'work' ? `${escapeHtml(getWorkplace(it.workplaceId)?.name || '')} 근무` : escapeHtml(itemTitle(it))}</b>
          <small>${SD_TYPES[it.kind].label}${it.kind === 'pt' && getWorkplace(it.workplaceId) ? ` · ${escapeHtml(getWorkplace(it.workplaceId).name)}` : ''}${it.kind === 'work' ? ` · ${escapeHtml(it.title)}` : ''}${it.memo ? ` · ${escapeHtml(it.memo)}` : ''}</small></span>
        ${badge}
      </button>`;
    }).join('')}</div>`;
  })() : '';

  return `
    <div class="sd-tl-scroll ${isDay ? 'day' : 'week'}">
      <div class="sd-tl" style="--days:${range.days.length};">
        <div class="sd-tl-headrow"><div></div>${heads}</div>
        <div class="sd-tl-body" style="height:${height}px; --hour-px:${HOUR_PX}px;">
          <div class="sd-tl-times">${timeLabels}</div>
          ${cols}
        </div>
      </div>
    </div>
    ${dayList}`;
}

// ---------- 화면 전체 ----------
function legendHtml() {
  const wps = sortedWorkplaces().filter(w => w.status !== '종료');
  return `<div class="sd-legend">${wps.map(w => `<span><i style="background:${wpColor(w.colorIndex).dot};"></i>${escapeHtml(w.name)}</span>`).join('')}<span><i style="background:var(--wp-personal-dot);"></i>개인 일정·운동</span></div>`;
}

function renderScheduleMenu() {
  const root = document.getElementById('sdRoot');
  if (!root) return;
  if (!sdUI.view) sdUI.view = window.matchMedia('(max-width: 768px)').matches ? 'day' : 'month';
  const range = visibleRange();
  // 보이는 달의 일정·근무 기록이 없으면 불러오기
  monthKeysBetween(range.from, range.to).forEach(mk => { sdSchedules.ensureMonth(mk); ensureLogMonthLoaded(mk); });
  const loading = monthKeysBetween(range.from, range.to).some(mk => sdSchedules.isMonthLoading(mk));
  const wpOpts = sortedWorkplaces().map(w => `<option value="${escapeHtml(w.id)}" ${sdUI.workplace === w.id ? 'selected' : ''}>${escapeHtml(w.name)}</option>`).join('');
  const typeChips = Object.entries(SD_TYPES).map(([k, t]) =>
    `<button type="button" class="wp-chip ${sdUI.types[k] ? 'selected' : ''}" data-sd-type="${k}">${t.icon} ${t.label}</button>`).join('');
  root.innerHTML = `
    <div class="sd-toolbar">
      <div class="sd-nav">
        <button type="button" class="btn btn-secondary btn-sm" data-sd-action="today">오늘</button>
        <button type="button" class="btn btn-ghost btn-icon" data-sd-action="prev" aria-label="이전">‹</button>
        <div class="sd-period">${escapeHtml(periodLabel())}</div>
        <button type="button" class="btn btn-ghost btn-icon" data-sd-action="next" aria-label="다음">›</button>
      </div>
      <div class="tabs sd-view-tabs" role="tablist">
        ${[['month', '월간'], ['week', '주간'], ['day', '일간']].map(([k, l]) => `<button type="button" class="tab-btn ${sdUI.view === k ? 'active' : ''}" data-sd-view="${k}">${l}</button>`).join('')}
      </div>
      <button type="button" class="btn btn-lime btn-sm sd-new-btn" data-sd-action="new">+ 새 일정</button>
    </div>
    <div class="sd-filters">
      <select class="select" data-sd-filter="workplace" aria-label="근무지 필터">
        <option value="all" ${sdUI.workplace === 'all' ? 'selected' : ''}>전체 근무지</option>${wpOpts}
      </select>
      <div class="wp-chip-group">${typeChips}</div>
    </div>
    <div class="card sd-card">
      ${loading ? '<div class="wp-hint" style="margin:0 0 8px;">이 기간의 일정을 불러오는 중입니다…</div>' : ''}
      ${sdUI.view === 'month' ? monthHtml(range) : timelineHtml(range)}
      ${legendHtml()}
      ${sdSchedules.fromMonth ? `
        <div class="range-bar">
          <span>📂 <b>${escapeHtml(sdSchedules.fromLabel)}</b>부터의 일정을 불러왔어요 (앞으로의 일정은 모두)${sdSchedules.isLoadingEarlier ? ' · 불러오는 중…' : ''}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-sd-action="load-earlier" ${sdSchedules.isLoadingEarlier ? 'disabled' : ''}>이전 데이터 불러오기 (3개월)</button>
        </div>` : ''}
    </div>`;
}

// ---------- 이벤트 ----------
document.getElementById('view-schedule').addEventListener('click', (e) => {
  const item = e.target.closest('[data-sd-item]');
  if (item) { openItemDetail(item.dataset.sdItem); return; }
  const act = e.target.closest('[data-sd-action]');
  if (act) {
    const a = act.dataset.sdAction;
    if (a === 'today') sdUI.date = todayStr();
    if (a === 'prev') movePeriod(-1);
    if (a === 'next') movePeriod(1);
    if (a === 'new') { openScheduleForm({ date: sdUI.view === 'month' && sdUI.date.slice(0, 7) !== todayStr().slice(0, 7) ? sdUI.date : (sdUI.view === 'month' ? todayStr() : sdUI.date) }); return; }
    if (a === 'load-earlier') { sdSchedules.loadEarlier(); return; }
    renderScheduleMenu();
    return;
  }
  const view = e.target.closest('[data-sd-view]');
  if (view) { sdUI.view = view.dataset.sdView; renderScheduleMenu(); return; }
  const type = e.target.closest('[data-sd-type]');
  if (type) { sdUI.types[type.dataset.sdType] = !sdUI.types[type.dataset.sdType]; renderScheduleMenu(); return; }
  const goday = e.target.closest('[data-sd-goday]');
  if (goday) { sdUI.date = goday.dataset.sdGoday; sdUI.view = 'day'; renderScheduleMenu(); return; }
  const day = e.target.closest('[data-sd-day]');
  if (day) { sdUI.date = day.dataset.sdDay; sdUI.view = 'day'; renderScheduleMenu(); return; }
  const slot = e.target.closest('[data-sd-slot]');
  if (slot && e.target === slot) {
    const y = e.clientY - slot.getBoundingClientRect().top;
    const m = Number(slot.dataset.startMin) + Math.floor((y / HOUR_PX) * 2) * 30;
    openScheduleForm({ date: slot.dataset.sdSlot, time: minToTime(Math.max(0, Math.min(m, 1410))) });
  }
});

document.getElementById('view-schedule').addEventListener('change', (e) => {
  const f = e.target.closest('[data-sd-filter="workplace"]');
  if (!f) return;
  sdUI.workplace = f.value;
  renderScheduleMenu();
});

// 대시보드에서 "오늘 일정" 카드를 누르면 그 날짜 일간 보기로
function focusScheduleDay(date) {
  sdUI.date = date;
  sdUI.view = 'day';
}

export { PT_STATUS, focusScheduleDay, itemsFor, renderScheduleMenu, resetScheduleData, subscribeScheduleData };
