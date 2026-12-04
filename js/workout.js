// 운동 메뉴 (기존 역도 매니저 기능 그대로)

import { COLLECTIONS, LEGACY_LOCAL_KEY, defaultWorkoutState, normalizeRecord } from './constants.js';
import {
  copyToClipboard,
  daysBetween,
  escapeHtml,
  formatDateStr,
  getKoreanDow,
  openConfirmModal,
  parseDateStr,
  setSaveStatus,
  showToast,
  todayStr
} from './ui.js';
import { db } from './firebase.js';
import { activeMenu, currentUser, switchMainMenu } from './app.js';

// =========================================================================
// 6. EXISTING WORKOUT MODULE (기존 역도 기능 100% 보존 + Firebase 저장)
// =========================================================================
let state = defaultWorkoutState();
let viewYear = 2026;
let viewMonth = 11;
let selectedDate = state.settings.startDate || '2026-12-03';
let activeWorkoutSubtab = 'workout';
let activeRoutineTab = 'snatch';
let activeNoteFilter = '전체';
let warmupCollapsed = false;
let cooldownCollapsed = false;

let memoSaveTimer = null;
let workoutInitialized = false;

let timerTotal = 120;
let timerLeft = 120;
let timerInterval = null;
let timerRunning = false;

function updateTimerPillVisibility() {
  const pill = document.getElementById('timerToggleBtn');
  if (pill) pill.classList.toggle('visible', activeMenu === 'workout' || timerRunning);
}

function playTripleBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [0, 0.22, 0.44].forEach(offset => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime + offset);
      gain.gain.setValueAtTime(0.24, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.19);
    });
  } catch (e) {}
}

function updateTimerUI() {
  const m = String(Math.floor(timerLeft / 60)).padStart(2, '0');
  const s = String(timerLeft % 60).padStart(2, '0');
  const txt = `${m}:${s}`;
  const disp = document.getElementById('timerDisplay');
  const pill = document.getElementById('timerToggleBtn');
  const pillTxt = document.getElementById('timerPillText');
  const startBtn = document.getElementById('timerStartBtn');
  if (disp) disp.textContent = txt;
  if (pill && pillTxt) {
    if (timerRunning) {
      pill.classList.add('running');
      pillTxt.textContent = txt;
    } else {
      pill.classList.remove('running');
      pillTxt.textContent = '타이머';
    }
  }
  if (startBtn) startBtn.textContent = timerRunning ? '일시정지' : '시작';
  updateTimerPillVisibility();
}

function setTimerSeconds(sec) {
  clearInterval(timerInterval);
  timerRunning = false;
  timerTotal = sec;
  timerLeft = sec;
  updateTimerUI();
}

function startPauseTimer() {
  if (timerRunning) {
    clearInterval(timerInterval);
    timerRunning = false;
    updateTimerUI();
    return;
  }
  if (timerLeft <= 0) timerLeft = timerTotal;
  timerRunning = true;
  updateTimerUI();
  timerInterval = setInterval(() => {
    timerLeft--;
    if (timerLeft <= 0) {
      timerLeft = 0;
      clearInterval(timerInterval);
      timerRunning = false;
      playTripleBeep();
      showToast('휴식 종료! 다음 세트 들어가세요 💪');
    }
    updateTimerUI();
  }, 1000);
}

function resetTimer() {
  clearInterval(timerInterval);
  timerRunning = false;
  timerLeft = timerTotal;
  updateTimerUI();
}

// 운동 기록이 저장될 때 알림 받을 함수 목록 (내 정보 메뉴의 PR 갱신 제안에서 사용)
const workoutSaveListeners = [];
function addWorkoutSaveListener(fn) { workoutSaveListeners.push(fn); }
function notifyWorkoutSaved() {
  workoutSaveListeners.forEach(fn => { try { fn(state); } catch (e) { console.error('[workout save listener]', e); } });
}

function saveWorkoutState(immediate = true) {
  clearTimeout(memoSaveTimer);
  if (immediate) {
    db.save(COLLECTIONS.workoutData, state, 'main').catch(() => {});
    notifyWorkoutSaved();
  } else {
    setSaveStatus('saving');
    memoSaveTimer = setTimeout(() => {
      db.save(COLLECTIONS.workoutData, state, 'main').catch(() => {});
      notifyWorkoutSaved();
    }, 650);
  }
}

function isInProgramRange(dateStr) {
  return dateStr >= state.settings.startDate && dateStr <= state.settings.endDate;
}

function getDayType(dateStr) {
  const log = state.logs[dateStr];
  if (log && log.typeOverride) return log.typeOverride;
  if (!isInProgramRange(dateStr)) return 'rest';
  return state.settings.dowSchedule[parseDateStr(dateStr).getDay()] || 'rest';
}

function ensureLog(dateStr) {
  if (!state.logs[dateStr]) {
    state.logs[dateStr] = { completed: false, note: '', warmupDone: {}, cooldownDone: {}, exercises: {} };
  }
  const log = state.logs[dateStr];
  if (!log.warmupDone) log.warmupDone = {};
  if (!log.cooldownDone) log.cooldownDone = {};
  if (!log.exercises) log.exercises = {};
  return log;
}

function getExerciseEntry(dateStr, ex) {
  const log = ensureLog(dateStr);
  if (!log.exercises[ex.id]) {
    log.exercises[ex.id] = {
      weight: ex.currentWeight,
      setsChecked: Array(Number(ex.sets) || 1).fill(false)
    };
  } else {
    const targetSets = Number(ex.sets) || 1;
    const arr = log.exercises[ex.id].setsChecked || [];
    while (arr.length < targetSets) arr.push(false);
    if (arr.length > targetSets) arr.length = targetSets;
    log.exercises[ex.id].setsChecked = arr;
  }
  return log.exercises[ex.id];
}

function updateWorkoutPeriodLabel() {
  const s = state.settings.startDate.replace(/-/g, '.');
  const e = state.settings.endDate.replace(/-/g, '.');
  const el = document.getElementById('workoutPeriodLabel');
  if (el) el.textContent = `프로그램 기간: ${s} ~ ${e}`;
}

function rerenderWorkoutSubtab() {
  updateWorkoutPeriodLabel();
  if (activeWorkoutSubtab === 'workout') { renderCalendar(); renderDayDetail(); }
  if (activeWorkoutSubtab === 'routine') renderRoutineEditor();
  if (activeWorkoutSubtab === 'stats') renderStats();
  if (activeWorkoutSubtab === 'notes') renderNotes();
  if (activeWorkoutSubtab === 'settings') renderWorkoutSettings();
}

function switchWorkoutSubtab(tabName) {
  activeWorkoutSubtab = tabName;
  document.querySelectorAll('.workout-subpanel').forEach(p => p.classList.remove('active'));
  document.getElementById('wtab-' + tabName)?.classList.add('active');
  document.querySelectorAll('#workoutTabs .tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.wtab === tabName);
  });
  rerenderWorkoutSubtab();
  document.getElementById('mainScroll')?.scrollTo({ top: 0, behavior: 'smooth' });
}

// --- Workout Subtab 1: Calendar & Day Detail ---
function renderCalendar() {
  document.getElementById('calMonthLabel').textContent = `${viewYear}년 ${viewMonth + 1}월`;
  const grid = document.getElementById('calGrid');
  const dows = ['일', '월', '화', '수', '목', '금', '토'];
  let html = dows.map((d, i) =>
    `<div class="cal-dow" style="${i === 0 ? 'color:var(--color-danger)' : i === 6 ? 'color:var(--color-cj)' : ''}">${d}</div>`
  ).join('');

  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const lastDate = new Date(viewYear, viewMonth + 1, 0).getDate();
  const today = todayStr();

  for (let i = 0; i < firstDay; i++) {
    html += `<div class="cal-cell empty"></div>`;
  }

  for (let day = 1; day <= lastDate; day++) {
    const ds = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const type = getDayType(ds);
    const log = state.logs[ds];
    const completed = !!(log && log.completed);
    const inRange = isInProgramRange(ds);
    const cls = [
      'cal-cell',
      type === 'snatch' ? 'type-snatch' : type === 'cj' ? 'type-cj' : '',
      completed ? 'completed' : '',
      ds === selectedDate ? 'selected' : '',
      ds === today ? 'today' : '',
      !inRange && !(log && log.typeOverride) ? 'out-range' : ''
    ].filter(Boolean).join(' ');

    const tagHtml = type === 'snatch'
      ? '<span class="cal-tag snatch">인상</span>'
      : type === 'cj'
        ? '<span class="cal-tag cj">용상</span>'
        : '<span class="cal-tag rest">휴식</span>';

    html += `
      <button type="button" class="${cls}" data-cal-date="${ds}" aria-label="${ds} ${type}">
        <span class="cal-num tabular">${day}</span>
        ${tagHtml}
        ${completed ? '<span class="cal-check">✓</span>' : ''}
      </button>
    `;
  }

  grid.innerHTML = html;
  grid.querySelectorAll('[data-cal-date]').forEach(el => {
    el.addEventListener('click', () => {
      selectedDate = el.dataset.calDate;
      renderCalendar();
      renderDayDetail();
    });
  });
}

function needsProgressionAlert(ex, dateStr) {
  const refDate = ex.lastWeightChanged || state.settings.startDate;
  return daysBetween(refDate, dateStr) >= (Number(ex.progressionDays) || 14);
}

function renderDayDetail() {
  const container = document.getElementById('dayDetailCard');
  const ds = selectedDate;
  const dow = getKoreanDow(ds);
  const type = getDayType(ds);
  const log = state.logs[ds] || { completed: false, note: '', warmupDone: {}, cooldownDone: {}, exercises: {} };

  const typeBadge = type === 'snatch'
    ? '<span class="badge badge-snatch">인상 데이</span>'
    : type === 'cj'
      ? '<span class="badge badge-cj">용상 데이</span>'
      : '<span class="badge badge-muted">휴식일</span>';

  let html = `
    <div class="day-header">
      <div>
        <div class="day-date-title tabular">
          <span>${ds} (${dow})</span>
          ${typeBadge}
          ${log.completed ? '<span class="badge badge-success">완료 ✓</span>' : ''}
        </div>
        <div class="text-muted" style="margin-top:4px;">
          ${isInProgramRange(ds) ? '4~5개월 훈련 프로그램 기간' : '프로그램 기간 외 날짜 (우측 버튼으로 수동 전환 가능)'}
        </div>
      </div>
      <div class="type-switcher" role="group" aria-label="날짜 운동 구분 전환">
        <button type="button" class="type-opt ${type === 'snatch' ? 'active-snatch' : ''}" data-day-type="snatch">인상</button>
        <button type="button" class="type-opt ${type === 'cj' ? 'active-cj' : ''}" data-day-type="cj">용상</button>
        <button type="button" class="type-opt ${type === 'rest' ? 'active-rest' : ''}" data-day-type="rest">휴식</button>
      </div>
    </div>
  `;

  if (type === 'rest') {
    html += `
      <div style="padding:28px 16px; text-align:center; background:var(--color-surface-soft); border-radius:var(--radius-md); border:1px dashed var(--color-border-strong);">
        <div style="font-size:16px; font-weight:800; margin-bottom:6px;">충분한 회복과 휴식의 날 🛌</div>
        <div class="text-secondary">수면·식단·가동성 회복에 집중하세요. 일정이 바뀌어 오늘 운동하신다면 위 버튼으로 <b>인상</b> 또는 <b>용상</b>으로 바로 전환할 수 있습니다.</div>
      </div>
    `;
  } else {
    const wuTotal = state.templates.warmup.length;
    const wuDoneCount = state.templates.warmup.filter(i => log.warmupDone && log.warmupDone[i.id]).length;
    html += `
      <button type="button" class="section-toggle" id="toggleWarmupBtn">
        <span>🔥 공통 웜업 (모든 운동일) · ${wuDoneCount}/${wuTotal}</span>
        <span>${warmupCollapsed ? '펼치기 ▼' : '접기 ▲'}</span>
      </button>
    `;
    if (!warmupCollapsed) {
      state.templates.warmup.forEach(item => {
        const checked = !!(log.warmupDone && log.warmupDone[item.id]);
        html += `
          <div class="prep-item ${checked ? 'checked' : ''}" data-prep="warmup:${item.id}">
            <div>
              <div style="font-weight:700; font-size:14px;">${escapeHtml(item.name)}</div>
              <div class="text-muted">${escapeHtml(item.detail)}</div>
            </div>
            <div class="prep-check">${checked ? '✓' : ''}</div>
          </div>
        `;
      });
    }

    const list = state.templates[type] || [];
    html += `
      <div class="section-label-static">
        <span>🏋️ ${type === 'snatch' ? '인상 메인 · 백스쿼트 · 보조운동' : '용상 메인 · 프론트 스쿼트 · 보조운동'}</span>
        <span class="text-muted">${list.length}종목</span>
      </div>
    `;

    list.forEach(ex => {
      const entry = getExerciseEntry(ds, ex);
      const allChecked = entry.setsChecked.length > 0 && entry.setsChecked.every(Boolean);
      const progAlert = needsProgressionAlert(ex, ds);
      const catBadgeClass = ex.category === '보조' ? 'badge-warning' : (type === 'snatch' ? 'badge-snatch' : 'badge-cj');
      const weightChanged = Number(entry.weight) !== Number(ex.currentWeight);

      html += `
        <div class="ex-card ${allChecked ? 'all-done' : ''}">
          <div>
            <div class="ex-name">${escapeHtml(ex.name)}</div>
            ${ex.desc ? `<div class="ex-desc">${escapeHtml(ex.desc)}</div>` : ''}
            <div class="ex-meta">
              <span class="badge ${catBadgeClass}">${escapeHtml(ex.category || '메인')}</span>
              <span class="badge badge-muted tabular">${ex.sets}세트 × ${escapeHtml(ex.reps)}</span>
              <span class="badge badge-muted tabular">기준 ${ex.currentWeight}${ex.unit || 'kg'}</span>
              ${progAlert ? '<span class="badge badge-warning">⚡ 증량 시기 체크!</span>' : ''}
              ${allChecked ? '<span class="badge badge-success">완료</span>' : ''}
            </div>
          </div>

          <div class="weight-row">
            <button type="button" class="w-btn tabular" data-w-step="${ex.id}:-5">-5</button>
            <button type="button" class="w-btn tabular" data-w-step="${ex.id}:-2.5">-2.5</button>
            <div class="w-input-wrap">
              <input type="number" class="tabular" step="0.5" min="0" value="${entry.weight}" data-w-direct="${ex.id}" aria-label="${escapeHtml(ex.name)} 중량">
              <span class="w-unit">${ex.unit || 'kg'}</span>
            </div>
            <button type="button" class="w-btn plus tabular" data-w-step="${ex.id}:2.5">+2.5</button>
            <button type="button" class="w-btn plus tabular" data-w-step="${ex.id}:5">+5</button>
            <button type="button" class="apply-future-btn ${weightChanged ? 'highlight' : ''}" data-apply-future="${ex.id}">
              ${weightChanged ? `⚡ ${entry.weight}kg 이후 일괄 적용` : '이후 일괄 적용'}
            </button>
          </div>

          <div class="sets-row">
            ${entry.setsChecked.map((chk, idx) => `
              <button type="button" class="set-pill ${chk ? 'checked' : ''}" data-set-toggle="${ex.id}:${idx}">
                ${idx + 1}세트 ${chk ? '✓' : ''}
              </button>
            `).join('')}
          </div>
        </div>
      `;
    });

    const cdTotal = state.templates.cooldown.length;
    const cdDoneCount = state.templates.cooldown.filter(i => log.cooldownDone && log.cooldownDone[i.id]).length;
    html += `
      <button type="button" class="section-toggle" id="toggleCooldownBtn">
        <span>🧘 공통 마무리 운동 (권장) · ${cdDoneCount}/${cdTotal}</span>
        <span>${cooldownCollapsed ? '펼치기 ▼' : '접기 ▲'}</span>
      </button>
    `;
    if (!cooldownCollapsed) {
      state.templates.cooldown.forEach(item => {
        const checked = !!(log.cooldownDone && log.cooldownDone[item.id]);
        html += `
          <div class="prep-item ${checked ? 'checked' : ''}" data-prep="cooldown:${item.id}">
            <div>
              <div style="font-weight:700; font-size:14px;">${escapeHtml(item.name)}</div>
              <div class="text-muted">${escapeHtml(item.detail)}</div>
            </div>
            <div class="prep-check">${checked ? '✓' : ''}</div>
          </div>
        `;
      });
    }
  }

  html += `
    <div style="margin-top:16px;">
      <label class="field-label" for="dayMemoTextarea">오늘 컨디션 / 훈련 메모</label>
      <textarea id="dayMemoTextarea" class="textarea" placeholder="예: 흉추 신전 잘 잡힘, 백스쿼트 160kg 가벼워서 다음 주 165kg 도전">${escapeHtml(log.note || '')}</textarea>
    </div>
    <div style="margin-top:12px;">
      <button type="button" id="toggleCompleteDayBtn" class="btn ${log.completed ? 'btn-success' : 'btn-primary'} btn-block" style="min-height:48px; font-size:15px;">
        ${log.completed ? '✓ 오늘 운동 수행 완료됨 (탭하여 해제)' : '오늘 운동 수행 완료 체크하기'}
      </button>
    </div>
  `;

  container.innerHTML = html;

  container.querySelectorAll('[data-day-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      const newType = btn.dataset.dayType;
      ensureLog(ds).typeOverride = newType;
      saveWorkoutState(true);
      renderCalendar();
      renderDayDetail();
      const label = newType === 'snatch' ? '인상 데이' : newType === 'cj' ? '용상 데이' : '휴식일';
      showToast(`${ds} → ${label}로 변경`);
    });
  });

  const wuBtn = document.getElementById('toggleWarmupBtn');
  if (wuBtn) wuBtn.addEventListener('click', () => { warmupCollapsed = !warmupCollapsed; renderDayDetail(); });

  const cdBtn = document.getElementById('toggleCooldownBtn');
  if (cdBtn) cdBtn.addEventListener('click', () => { cooldownCollapsed = !cooldownCollapsed; renderDayDetail(); });

  container.querySelectorAll('[data-prep]').forEach(item => {
    item.addEventListener('click', () => {
      const [kind, id] = item.dataset.prep.split(':');
      const l = ensureLog(ds);
      const map = kind === 'warmup' ? l.warmupDone : l.cooldownDone;
      map[id] = !map[id];
      saveWorkoutState(true);
      renderDayDetail();
    });
  });

  container.querySelectorAll('[data-w-step]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [exId, deltaStr] = btn.dataset.wStep.split(':');
      const ex = state.templates[type].find(x => x.id === exId);
      if (!ex) return;
      const entry = getExerciseEntry(ds, ex);
      entry.weight = Math.max(0, Math.round((Number(entry.weight) + parseFloat(deltaStr)) * 10) / 10);
      saveWorkoutState(true);
      renderDayDetail();
    });
  });

  container.querySelectorAll('[data-w-direct]').forEach(inp => {
    inp.addEventListener('change', () => {
      const exId = inp.dataset.wDirect;
      const ex = state.templates[type].find(x => x.id === exId);
      if (!ex) return;
      const num = parseFloat(inp.value);
      if (isNaN(num) || num < 0) return;
      getExerciseEntry(ds, ex).weight = Math.round(num * 10) / 10;
      saveWorkoutState(true);
      renderDayDetail();
    });
  });

  container.querySelectorAll('[data-apply-future]').forEach(btn => {
    btn.addEventListener('click', () => {
      const exId = btn.dataset.applyFuture;
      const ex = state.templates[type].find(x => x.id === exId);
      if (!ex) return;
      const newWeight = Number(getExerciseEntry(ds, ex).weight);
      ex.currentWeight = newWeight;
      ex.lastWeightChanged = ds;

      Object.keys(state.logs).forEach(dKey => {
        if (dKey > ds && !state.logs[dKey].completed && state.logs[dKey].exercises && state.logs[dKey].exercises[exId]) {
          state.logs[dKey].exercises[exId].weight = newWeight;
        }
      });

      saveWorkoutState(true);
      renderDayDetail();
      showToast(`${ex.name} 기본 중량 ${newWeight}kg으로 이후 일정 일괄 적용!`);
    });
  });

  container.querySelectorAll('[data-set-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [exId, idxStr] = btn.dataset.setToggle.split(':');
      const ex = state.templates[type].find(x => x.id === exId);
      if (!ex) return;
      const entry = getExerciseEntry(ds, ex);
      const idx = Number(idxStr);
      entry.setsChecked[idx] = !entry.setsChecked[idx];
      saveWorkoutState(true);
      renderDayDetail();
    });
  });

  const memoEl = document.getElementById('dayMemoTextarea');
  if (memoEl) {
    memoEl.addEventListener('input', () => {
      ensureLog(ds).note = memoEl.value;
      saveWorkoutState(false);
    });
    memoEl.addEventListener('blur', () => {
      ensureLog(ds).note = memoEl.value;
      saveWorkoutState(true);
    });
  }

  const compBtn = document.getElementById('toggleCompleteDayBtn');
  if (compBtn) {
    compBtn.addEventListener('click', () => {
      const l = ensureLog(ds);
      l.completed = !l.completed;
      saveWorkoutState(true);
      renderCalendar();
      renderDayDetail();
      showToast(l.completed ? '오늘 훈련 완료 체크! 수고하셨습니다 💪' : '완료 표시를 해제했습니다.');
    });
  }
}

// --- Workout Subtab 2: Routine Editor ---
function renderRoutineEditor() {
  const tabs = [
    { key: 'snatch', label: '인상 데이' },
    { key: 'cj', label: '용상 데이' },
    { key: 'warmup', label: '공통 웜업' },
    { key: 'cooldown', label: '공통 마무리' }
  ];

  const subtabsEl = document.getElementById('routineSubtabs');
  subtabsEl.innerHTML = tabs.map(t => `
    <button type="button" class="tab-btn ${activeRoutineTab === t.key ? 'active' : ''}" data-rtab="${t.key}">${t.label}</button>
  `).join('');
  subtabsEl.querySelectorAll('[data-rtab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeRoutineTab = btn.dataset.rtab;
      renderRoutineEditor();
    });
  });

  const list = state.templates[activeRoutineTab] || [];
  const isPrep = activeRoutineTab === 'warmup' || activeRoutineTab === 'cooldown';
  const body = document.getElementById('routineEditorBody');

  let html = list.map((item, idx) => {
    if (isPrep) {
      return `
        <div class="edit-row">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <strong>#${idx + 1} ${escapeHtml(item.name)}</strong>
            <div style="display:flex; gap:5px;">
              <button type="button" class="btn btn-secondary btn-sm" data-rmove="${idx}:-1">↑</button>
              <button type="button" class="btn btn-secondary btn-sm" data-rmove="${idx}:1">↓</button>
              <button type="button" class="btn btn-danger btn-sm" data-rdel="${idx}">삭제</button>
            </div>
          </div>
          <div class="form-grid-2">
            <div>
              <label class="field-label">종목명</label>
              <input type="text" class="input" value="${escapeHtml(item.name)}" data-rfield="${idx}:name">
            </div>
            <div>
              <label class="field-label">시간 / 횟수</label>
              <input type="text" class="input" value="${escapeHtml(item.detail)}" data-rfield="${idx}:detail">
            </div>
          </div>
        </div>
      `;
    }
    return `
      <div class="edit-row">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
          <strong>#${idx + 1} ${escapeHtml(item.name)}</strong>
          <div style="display:flex; gap:5px;">
            <button type="button" class="btn btn-secondary btn-sm" data-rmove="${idx}:-1">↑</button>
            <button type="button" class="btn btn-secondary btn-sm" data-rmove="${idx}:1">↓</button>
            <button type="button" class="btn btn-danger btn-sm" data-rdel="${idx}">삭제</button>
          </div>
        </div>
        <div class="form-grid-2">
          <div>
            <label class="field-label">종목명</label>
            <input type="text" class="input" value="${escapeHtml(item.name)}" data-rfield="${idx}:name">
          </div>
          <div>
            <label class="field-label">구분</label>
            <select class="select" data-rfield="${idx}:category">
              <option value="메인" ${item.category === '메인' ? 'selected' : ''}>메인</option>
              <option value="스쿼트" ${item.category === '스쿼트' ? 'selected' : ''}>스쿼트</option>
              <option value="보조" ${item.category === '보조' ? 'selected' : ''}>보조</option>
            </select>
          </div>
        </div>
        <div style="margin-top:10px;">
          <label class="field-label">세부 구성 메모</label>
          <input type="text" class="input" value="${escapeHtml(item.desc || '')}" data-rfield="${idx}:desc">
        </div>
        <div class="form-grid-3" style="margin-top:10px;">
          <div>
            <label class="field-label">기준 중량(kg)</label>
            <input type="number" class="input tabular" step="0.5" min="0" value="${item.currentWeight}" data-rfield="${idx}:currentWeight">
          </div>
          <div>
            <label class="field-label">세트 수</label>
            <input type="number" class="input tabular" min="1" max="20" value="${item.sets}" data-rfield="${idx}:sets">
          </div>
          <div>
            <label class="field-label">횟수/시간</label>
            <input type="text" class="input" value="${escapeHtml(item.reps)}" data-rfield="${idx}:reps">
          </div>
        </div>
        <div style="margin-top:10px;">
          <label class="field-label">증량 알림 주기 (일)</label>
          <input type="number" class="input tabular" min="1" max="60" value="${item.progressionDays || 14}" data-rfield="${idx}:progressionDays">
        </div>
      </div>
    `;
  }).join('');

  html += `<button type="button" class="btn btn-lime btn-block" id="addTemplateExBtn">+ 종목 추가</button>`;
  body.innerHTML = html;

  body.querySelectorAll('[data-rfield]').forEach(el => {
    el.addEventListener('change', () => {
      const [idxStr, field] = el.dataset.rfield.split(':');
      const item = state.templates[activeRoutineTab][Number(idxStr)];
      if (!item) return;
      const val = el.value;
      if (field === 'currentWeight' || field === 'sets' || field === 'progressionDays') {
        const num = parseFloat(val);
        if (!isNaN(num) && num >= 0) {
          if (field === 'currentWeight' && item.currentWeight !== num) item.lastWeightChanged = todayStr();
          item[field] = num;
        }
      } else {
        item[field] = val;
      }
      saveWorkoutState(true);
      showToast('루틴 변경 사항을 저장했습니다.');
    });
  });

  body.querySelectorAll('[data-rmove]').forEach(btn => {
    btn.addEventListener('click', () => {
      const [idxStr, dirStr] = btn.dataset.rmove.split(':');
      const idx = Number(idxStr);
      const target = idx + Number(dirStr);
      const arr = state.templates[activeRoutineTab];
      if (target < 0 || target >= arr.length) return;
      [arr[idx], arr[target]] = [arr[target], arr[idx]];
      saveWorkoutState(true);
      renderRoutineEditor();
    });
  });

  body.querySelectorAll('[data-rdel]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.rdel);
      const targetName = state.templates[activeRoutineTab][idx]?.name || '이 종목';
      openConfirmModal(
        '종목을 삭제할까요?',
        `'${targetName}'을(를) 기본 템플릿에서 삭제합니다. (이미 기록된 과거 로그 데이터는 유지됩니다.)`,
        '삭제',
        'btn-danger',
        () => {
          state.templates[activeRoutineTab].splice(idx, 1);
          saveWorkoutState(true);
          renderRoutineEditor();
          showToast('종목을 삭제했습니다.');
        }
      );
    });
  });

  document.getElementById('addTemplateExBtn').addEventListener('click', () => {
    const id = activeRoutineTab + '_' + Date.now();
    if (isPrep) {
      state.templates[activeRoutineTab].push({ id, name: '새 스트레칭/보강', detail: '30초 × 3세트' });
    } else {
      state.templates[activeRoutineTab].push({
        id,
        name: '새 종목',
        desc: '세부 구성 입력',
        category: '보조',
        startWeight: 20,
        currentWeight: 20,
        sets: 3,
        reps: '10회',
        unit: 'kg',
        progressionDays: 7,
        lastWeightChanged: todayStr()
      });
    }
    saveWorkoutState(true);
    renderRoutineEditor();
    showToast('새 종목을 추가했습니다.');
  });
}

// --- Workout Subtab 3: Stats & SVG Line Chart ---
function getAllMainExercises() {
  return [
    ...state.templates.snatch.map(e => ({ ...e, dayType: '인상' })),
    ...state.templates.cj.map(e => ({ ...e, dayType: '용상' }))
  ];
}

function renderStats() {
  const start = parseDateStr(state.settings.startDate);
  const end = parseDateStr(state.settings.endDate);
  const curMonthPrefix = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`;
  let totalScheduled = 0, totalDone = 0, monthScheduled = 0, monthDone = 0;

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const ds = formatDateStr(d);
    const t = getDayType(ds);
    const done = !!(state.logs[ds] && state.logs[ds].completed);
    if (t !== 'rest') {
      totalScheduled++;
      if (done) totalDone++;
      if (ds.startsWith(curMonthPrefix)) {
        monthScheduled++;
        if (done) monthDone++;
      }
    }
  }

  const totalPct = totalScheduled ? Math.round((totalDone / totalScheduled) * 100) : 0;
  const monthPct = monthScheduled ? Math.round((monthDone / monthScheduled) * 100) : 0;
  const allEx = getAllMainExercises();

  document.getElementById('statsSummaryGrid').innerHTML = `
    <div class="stat-box">
      <div class="stat-label">총 완료 일수</div>
      <div class="stat-val tabular" style="color:var(--color-success)">${totalDone}일</div>
      <div class="stat-sub tabular">전체 예정 ${totalScheduled}일</div>
    </div>
    <div class="stat-box">
      <div class="stat-label">전체 달성률</div>
      <div class="stat-val tabular">${totalPct}%</div>
      <div class="stat-sub">4~5개월 사이클</div>
    </div>
    <div class="stat-box">
      <div class="stat-label">${viewMonth + 1}월 달성률</div>
      <div class="stat-val tabular" style="color:var(--color-primary)">${monthPct}%</div>
      <div class="stat-sub tabular">${monthDone} / ${monthScheduled}일 완료</div>
    </div>
    <div class="stat-box">
      <div class="stat-label">등록 종목 수</div>
      <div class="stat-val tabular" style="color:var(--color-warning)">${allEx.length}개</div>
      <div class="stat-sub">인상·용상 통합</div>
    </div>
  `;

  const sel = document.getElementById('chartExerciseSelect');
  const prevVal = sel.value;
  sel.innerHTML = allEx.map(ex => `<option value="${ex.id}">[${ex.dayType}] ${escapeHtml(ex.name)}</option>`).join('');
  if (prevVal && allEx.some(e => e.id === prevVal)) sel.value = prevVal;

  renderChart();

  const rows = allEx.map(ex => {
    let maxW = Number(ex.currentWeight) || 0;
    let count = 0;
    Object.keys(state.logs).forEach(ds => {
      const log = state.logs[ds];
      if (log && log.exercises && log.exercises[ex.id]) {
        const entry = log.exercises[ex.id];
        if (log.completed || (entry.setsChecked && entry.setsChecked.some(Boolean))) {
          count++;
          if (Number(entry.weight) > maxW) maxW = Number(entry.weight);
        }
      }
    });
    const diff = Math.round((Number(ex.currentWeight) - Number(ex.startWeight)) * 10) / 10;
    const diffTxt = diff > 0
      ? `<span style="color:var(--color-success); font-weight:700;">+${diff}kg</span>`
      : diff < 0
        ? `<span style="color:var(--color-danger); font-weight:700;">${diff}kg</span>`
        : '<span class="text-muted">0kg</span>';

    return `
      <tr>
        <td><span class="badge ${ex.dayType === '인상' ? 'badge-snatch' : 'badge-cj'}">${ex.dayType}</span> ${escapeHtml(ex.name)}</td>
        <td class="tabular">${ex.startWeight}kg</td>
        <td class="tabular"><strong>${ex.currentWeight}kg</strong> (${diffTxt})</td>
        <td class="tabular">${maxW}kg</td>
        <td class="tabular">${count}회</td>
      </tr>
    `;
  }).join('');

  document.getElementById('statsTableWrap').innerHTML = `
    <table class="table">
      <thead>
        <tr><th>종목</th><th>시작</th><th>현재 기준</th><th>최고 수행</th><th>기록 수</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function renderChart() {
  const exId = document.getElementById('chartExerciseSelect').value;
  const ex = getAllMainExercises().find(e => e.id === exId);
  const box = document.getElementById('chartContainer');
  if (!ex) { box.innerHTML = ''; return; }

  const pts = [{ date: state.settings.startDate, weight: Number(ex.startWeight) }];
  Object.keys(state.logs).sort().forEach(ds => {
    const log = state.logs[ds];
    if (log && log.exercises && log.exercises[exId]) {
      const entry = log.exercises[exId];
      if (log.completed || (entry.setsChecked && entry.setsChecked.some(Boolean))) {
        pts.push({ date: ds, weight: Number(entry.weight) });
      }
    }
  });
  if (pts.length === 1 && Number(ex.currentWeight) !== Number(ex.startWeight)) {
    pts.push({ date: todayStr(), weight: Number(ex.currentWeight) });
  }

  const W = 580, H = 215, padL = 48, padR = 24, padT = 24, padB = 36;
  const weights = pts.map(p => p.weight);
  const minW = Math.max(0, Math.floor((Math.min(...weights) - 10) / 5) * 5);
  const maxW = Math.ceil((Math.max(...weights) + 10) / 5) * 5 || 20;
  const spanW = Math.max(5, maxW - minW);

  const coords = pts.map((p, i) => ({
    ...p,
    x: pts.length === 1 ? padL + (W - padL - padR) / 2 : padL + (i / (pts.length - 1)) * (W - padL - padR),
    y: padT + (1 - (p.weight - minW) / spanW) * (H - padT - padB)
  }));

  const polyPoints = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const strokeCol = ex.dayType === '인상' ? '#E85A3C' : '#2D7FF9';
  const areaPath = coords.length > 1
    ? `M ${coords[0].x.toFixed(1)},${(H - padB).toFixed(1)} ` +
      coords.map(c => `L ${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ') +
      ` L ${coords[coords.length - 1].x.toFixed(1)},${(H - padB).toFixed(1)} Z`
    : '';

  const yTicks = [minW, Math.round((minW + maxW) / 2), maxW];
  const gridLines = yTicks.map(v => {
    const y = padT + (1 - (v - minW) / spanW) * (H - padT - padB);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#CFDCD8" stroke-dasharray="4,4"/>
      <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" fill="#52605B" font-size="11" text-anchor="end">${v}kg</text>
    `;
  }).join('');

  const labelStep = Math.max(1, Math.ceil(coords.length / 8));
  const dots = coords.map((c, idx) => {
    const showLbl = idx === 0 || idx === coords.length - 1 || idx % labelStep === 0;
    return `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4.8" fill="${strokeCol}" stroke="#FFFFFF" stroke-width="2.4"/>
      ${showLbl ? `<text x="${c.x.toFixed(1)}" y="${(c.y - 10).toFixed(1)}" fill="#141C19" font-size="11" font-weight="800" text-anchor="middle">${c.weight}</text>` : ''}
      ${showLbl ? `<text x="${c.x.toFixed(1)}" y="${H - 11}" fill="#52605B" font-size="10.5" text-anchor="middle">${c.date.slice(5)}</text>` : ''}
    `;
  }).join('');

  box.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="auto" style="display:block; min-width:300px;" role="img" aria-label="${escapeHtml(ex.name)} 중량 추이 그래프">
      <defs>
        <linearGradient id="grad_${ex.id}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${strokeCol}" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="${strokeCol}" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      ${gridLines}
      ${areaPath ? `<path d="${areaPath}" fill="url(#grad_${ex.id})"/>` : ''}
      ${coords.length > 1 ? `<polyline fill="none" stroke="${strokeCol}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="${polyPoints}"/>` : ''}
      ${dots}
    </svg>
    <div class="text-muted" style="margin-top:8px;">
      ${pts.length <= 1 ? '운동을 체크하거나 완료하면 날짜별 중량 추이 그래프가 자동으로 그려집니다.' : `총 ${pts.length - 1}회 수행 기록 반영됨`}
    </div>
  `;
}

// --- Workout Subtab 4: Notes ---
function renderNotes() {
  const filters = ['전체', '추가할 기능', '뺄 기능/수정', '훈련 피드백', '자유 메모'];
  const filterEl = document.getElementById('noteFilterTabs');
  filterEl.innerHTML = filters.map(f => {
    const cnt = f === '전체' ? state.notes.length : state.notes.filter(n => n.category === f).length;
    return `<button type="button" class="tab-btn ${activeNoteFilter === f ? 'active' : ''}" data-nfilter="${f}">${f} (${cnt})</button>`;
  }).join('');
  filterEl.querySelectorAll('[data-nfilter]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeNoteFilter = btn.dataset.nfilter;
      renderNotes();
    });
  });

  const filtered = state.notes
    .filter(n => activeNoteFilter === '전체' || n.category === activeNoteFilter)
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));

  const listEl = document.getElementById('notesList');
  if (!filtered.length) {
    listEl.innerHTML = '<div class="card text-muted" style="text-align:center;">아직 등록된 메모가 없습니다.</div>';
    return;
  }

  listEl.innerHTML = filtered.map(n => `
    <div class="note-item ${n.pinned ? 'pinned' : ''} ${n.done ? 'done' : ''}">
      <div class="note-head">
        <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
          <span class="badge ${n.category === '추가할 기능' ? 'badge-cj' : n.category === '뺄 기능/수정' ? 'badge-snatch' : 'badge-warning'}">${escapeHtml(n.category)}</span>
          ${n.pinned ? '<span class="badge badge-warning">📌 고정</span>' : ''}
        </div>
        <span class="text-muted tabular">${escapeHtml(n.createdAt)}</span>
      </div>
      <div class="note-body">${escapeHtml(n.text)}</div>
      <div class="note-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-npin="${n.id}">${n.pinned ? '고정 해제' : '📌 고정'}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-ndone="${n.id}">${n.done ? '미완료로' : '✓ 완료 체크'}</button>
        <button type="button" class="btn btn-danger btn-sm" data-ndel="${n.id}">삭제</button>
      </div>
    </div>
  `).join('');

  listEl.querySelectorAll('[data-npin]').forEach(btn => {
    btn.addEventListener('click', () => {
      const n = state.notes.find(x => x.id === btn.dataset.npin);
      if (!n) return;
      n.pinned = !n.pinned;
      saveWorkoutState(true);
      renderNotes();
    });
  });

  listEl.querySelectorAll('[data-ndone]').forEach(btn => {
    btn.addEventListener('click', () => {
      const n = state.notes.find(x => x.id === btn.dataset.ndone);
      if (!n) return;
      n.done = !n.done;
      saveWorkoutState(true);
      renderNotes();
    });
  });

  listEl.querySelectorAll('[data-ndel]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.ndel;
      openConfirmModal(
        '노트를 삭제할까요?',
        '삭제한 노트는 복구할 수 없습니다.',
        '삭제',
        'btn-danger',
        () => {
          state.notes = state.notes.filter(x => x.id !== id);
          saveWorkoutState(true);
          renderNotes();
          showToast('노트를 삭제했습니다.');
        }
      );
    });
  });
}

// --- Workout Subtab 5: Settings & Backup ---
function renderWorkoutSettings() {
  const infoEl = document.getElementById('firebaseWorkoutInfo');
  if (currentUser && infoEl) {
    infoEl.innerHTML = `
      현재 계정 <b>${escapeHtml(currentUser.email || currentUser.uid)}</b> 전용 경로
      (<code>users/${escapeHtml(currentUser.uid)}/workoutData/main</code>)에 실시간 자동 저장 중입니다.<br>
      인터넷이 끊겨도 기록이 유지되며 연결 시 자동 동기화됩니다.
    `;
  }

  document.getElementById('setStartDate').value = state.settings.startDate;
  document.getElementById('setEndDate').value = state.settings.endDate;

  const dows = [
    { k: 1, name: '월요일' }, { k: 2, name: '화요일' }, { k: 3, name: '수요일' },
    { k: 4, name: '목요일' }, { k: 5, name: '금요일' }, { k: 6, name: '토요일' }, { k: 0, name: '일요일' }
  ];
  document.getElementById('dowScheduleEditor').innerHTML = dows.map(d => {
    const val = state.settings.dowSchedule[d.k] || 'rest';
    return `
      <div>
        <label class="field-label" for="dowSel_${d.k}">${d.name}</label>
        <select id="dowSel_${d.k}" class="select">
          <option value="snatch" ${val === 'snatch' ? 'selected' : ''}>인상 데이</option>
          <option value="cj" ${val === 'cj' ? 'selected' : ''}>용상 데이</option>
          <option value="rest" ${val === 'rest' ? 'selected' : ''}>휴식</option>
        </select>
      </div>
    `;
  }).join('');
}

function applyImportedJson(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed.templates || !parsed.settings) throw new Error('invalid');
    state = normalizeRecord(COLLECTIONS.workoutData, parsed, 'main');
    saveWorkoutState(true);
    rerenderWorkoutSubtab();
    showToast('백업 데이터를 Firebase로 복원했습니다!');
  } catch (err) {
    showToast('올바른 백업 JSON 형식이 아닙니다.');
  }
}

// --- Legacy localStorage Migration (원본 localStorage 삭제 금지) ---
function getLegacyLocalWorkoutData() {
  try {
    const raw = localStorage.getItem(LEGACY_LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.templates || !parsed.settings) return null;
    return normalizeRecord(COLLECTIONS.workoutData, parsed, 'main');
  } catch (e) {
    return null;
  }
}

function promptLegacyMigration(uid, forceAsk = false) {
  const legacy = getLegacyLocalWorkoutData();
  if (!legacy) {
    if (forceAsk) showToast('이 브라우저의 localStorage에 저장된 기존 운동 데이터가 없습니다.');
    return;
  }

  const flagKey = `trainer_migrated_workout_${uid}`;
  if (!forceAsk && localStorage.getItem(flagKey)) return;

  const logCount = Object.keys(legacy.logs || {}).length;
  const noteCount = (legacy.notes || []).length;

  openConfirmModal(
    '기존 데이터를 가져올까요?',
    `이 브라우저(localStorage)에 저장된 기존 역도 기록(날짜 기록 ${logCount}건, 노트 ${noteCount}건)이 발견되었습니다.\nFirebase로 안전하게 옮길까요? 옮긴 뒤에도 브라우저 원본 데이터는 지우지 않고 그대로 보관됩니다.`,
    '가져오기',
    'btn-primary',
    async () => {
      state = legacy;
      await db.save(COLLECTIONS.workoutData, state, 'main');
      localStorage.setItem(flagKey, 'done');
      rerenderWorkoutSubtab();
      showToast('기존 운동 데이터를 Firebase로 성공적으로 옮겼습니다!');
    },
    '나중에',
    () => {
      localStorage.setItem(flagKey, 'skipped');
    }
  );
}

// ---------- 운동 메뉴 종목 이름 목록 (회원 수업 기록에서 종목 고를 때 사용) ----------
function getWorkoutExerciseNames() {
  const t = (state && state.templates) || {};
  const names = [];
  ['snatch', 'cj', 'warmup', 'cooldown'].forEach(k => {
    (Array.isArray(t[k]) ? t[k] : []).forEach(ex => {
      const n = String((ex && ex.name) || '').trim();
      if (n && !names.includes(n)) names.push(n);
    });
  });
  return names;
}

// ---------- 로그인 후 Firebase에서 받은 운동 데이터 반영 (app.js 시작 처리에서 호출) ----------
function applyRemoteWorkoutState(remoteData) {
  if (remoteData) {
    state = remoteData;
  } else {
    state = defaultWorkoutState();
  }

  if (!workoutInitialized) {
    const t = todayStr();
    selectedDate = isInProgramRange(t) ? t : state.settings.startDate;
    const initDate = parseDateStr(selectedDate);
    viewYear = initDate.getFullYear();
    viewMonth = initDate.getMonth();
    workoutInitialized = true;
  }
}

function resetWorkoutInitialized() {
  workoutInitialized = false;
}

// =========================================================================
// 7. WORKOUT STATIC EVENT LISTENERS
// =========================================================================
document.querySelectorAll('#workoutTabs .tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchWorkoutSubtab(btn.dataset.wtab));
});

document.getElementById('timerToggleBtn').addEventListener('click', () => {
  if (activeMenu !== 'workout') switchMainMenu('workout');
  document.getElementById('timerDrawer').classList.toggle('open');
});
document.getElementById('timerCloseBtn').addEventListener('click', () => {
  document.getElementById('timerDrawer').classList.remove('open');
});
document.getElementById('timerStartBtn').addEventListener('click', startPauseTimer);
document.getElementById('timerResetBtn').addEventListener('click', resetTimer);
document.querySelectorAll('[data-preset]').forEach(btn => {
  btn.addEventListener('click', () => setTimerSeconds(Number(btn.dataset.preset)));
});

document.getElementById('prevMonthBtn').addEventListener('click', () => {
  viewMonth--;
  if (viewMonth < 0) { viewMonth = 11; viewYear--; }
  renderCalendar();
});
document.getElementById('nextMonthBtn').addEventListener('click', () => {
  viewMonth++;
  if (viewMonth > 11) { viewMonth = 0; viewYear++; }
  renderCalendar();
});
document.getElementById('jumpTodayBtn').addEventListener('click', () => {
  const t = todayStr();
  const target = isInProgramRange(t) ? t : state.settings.startDate;
  selectedDate = target;
  const d = parseDateStr(target);
  viewYear = d.getFullYear();
  viewMonth = d.getMonth();
  renderCalendar();
  renderDayDetail();
});

document.getElementById('chartExerciseSelect').addEventListener('change', renderChart);

document.getElementById('addNoteBtn').addEventListener('click', () => {
  const cat = document.getElementById('noteCatInput').value;
  const textEl = document.getElementById('noteTextInput');
  const text = textEl.value.trim();
  if (!text) { showToast('노트 내용을 입력해 주세요.'); return; }
  state.notes.unshift({
    id: 'n_' + Date.now(),
    category: cat,
    text,
    pinned: false,
    done: false,
    createdAt: todayStr()
  });
  textEl.value = '';
  saveWorkoutState(true);
  renderNotes();
  showToast('노트에 저장했습니다.');
});

document.getElementById('copyAllNotesBtn').addEventListener('click', () => {
  if (!state.notes.length) { showToast('복사할 노트가 없습니다.'); return; }
  const lines = ['[조현준의 역도선수 되는 길 - 업데이트 & 훈련 노트]', ''];
  state.notes.forEach((n, i) => {
    lines.push(`${i + 1}. ${n.done ? '[완료]' : '[진행중]'} (${n.category} / ${n.createdAt}) ${n.text}`);
  });
  copyToClipboard(lines.join('\n'), '전체 노트를 복사했습니다! 채팅창에 바로 붙여넣으세요.');
});

document.getElementById('manualMigrateBtn').addEventListener('click', () => {
  if (currentUser) promptLegacyMigration(currentUser.uid, true);
});

document.getElementById('saveScheduleBtn').addEventListener('click', () => {
  const s = document.getElementById('setStartDate').value;
  const e = document.getElementById('setEndDate').value;
  if (!s || !e || s > e) { showToast('시작일과 종료일을 올바르게 입력해 주세요.'); return; }
  state.settings.startDate = s;
  state.settings.endDate = e;
  [0, 1, 2, 3, 4, 5, 6].forEach(k => {
    const el = document.getElementById('dowSel_' + k);
    if (el) state.settings.dowSchedule[k] = el.value;
  });
  saveWorkoutState(true);
  updateWorkoutPeriodLabel();
  showToast('프로그램 일정 설정을 저장했습니다.');
});

document.getElementById('exportJsonBtn').addEventListener('click', () => {
  try {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `weightlifting_backup_${todayStr()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('JSON 백업 파일을 저장했습니다.');
  } catch (err) {
    showToast('파일 저장에 실패했습니다. [백업 텍스트 복사]를 이용해 주세요.');
  }
});

document.getElementById('copyJsonBtn').addEventListener('click', () => {
  copyToClipboard(JSON.stringify(state), '백업 JSON 텍스트를 복사했습니다!');
});

document.getElementById('importFileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => applyImportedJson(ev.target.result);
  reader.readAsText(file);
  e.target.value = '';
});

document.getElementById('importTextBtn').addEventListener('click', () => {
  const ta = document.getElementById('importTextArea');
  const raw = ta.value.trim();
  if (!raw) { showToast('복원할 JSON 텍스트를 붙여넣어 주세요.'); return; }
  applyImportedJson(raw);
  ta.value = '';
});

document.getElementById('resetAllBtn').addEventListener('click', () => {
  openConfirmModal(
    '운동 데이터를 초기화할까요?',
    '모든 운동 기록과 「조현준의 역도선수 되는 길」 노트가 초기 프로그램 상태(2026-12-03 시작)로 되돌아갑니다.',
    '전체 초기화',
    'btn-danger',
    () => {
      state = defaultWorkoutState();
      saveWorkoutState(true);
      selectedDate = state.settings.startDate;
      const d = parseDateStr(selectedDate);
      viewYear = d.getFullYear();
      viewMonth = d.getMonth();
      rerenderWorkoutSubtab();
      showToast('초기 프로그램 상태로 리셋했습니다.');
    }
  );
});


export {
  addWorkoutSaveListener,
  getWorkoutExerciseNames,
  applyRemoteWorkoutState,
  getLegacyLocalWorkoutData,
  promptLegacyMigration,
  rerenderWorkoutSubtab,
  resetWorkoutInitialized,
  state,
  updateTimerPillVisibility,
  updateTimerUI,
  updateWorkoutPeriodLabel
};
