// 전체 데이터 백업·복원 (사이드바 하단 "데이터 백업" 버튼)
// - COLLECTIONS에 있는 모든 컬렉션을 JSON 파일 하나로 내려받기 / 텍스트 복사
//   → 3단계 이후 COLLECTIONS에 새 컬렉션을 추가하면 자동으로 백업에 포함된다.
// - JSON 파일 선택 또는 텍스트 붙여넣기로 복원 (컬렉션별 개수 미리보기 → 합치기 / 전체 덮어쓰기 → 확인 창)
// - 마지막 백업 날짜는 users/{uid}/appMeta/backup 문서에 저장 (PC·휴대폰 공통), 7일 넘으면 알림
// - 운동 메뉴의 "운동 데이터 전용" 백업 기능은 그대로 따로 있다.

import { COLLECTIONS } from './constants.js';
import {
  closeFormModal,
  copyToClipboard,
  emitDataChanged,
  escapeHtml,
  openConfirmModal,
  openFormModal,
  showToast,
  todayStr
} from './ui.js';
import { db } from './firebase.js';

const BACKUP_FORMAT = 'trainer-manager-full-backup';
const BACKUP_VERSION = 1;
const BACKUP_META_COLLECTION = COLLECTIONS.appMeta;   // 백업 날짜 기록용 (백업 대상에서는 제외)
const BACKUP_META_DOC = 'backup';
const BACKUP_WARN_DAYS = 7;

const COLLECTION_LABELS = {
  workoutData: '운동 데이터',
  workplaces: '근무지',
  workShifts: '근무 시간표',
  workLogs: '근무 기록',
  profile: '프로필',
  members: '회원',
  payments: '결제',
  sessions: '출석 기록',
  lessonLogs: '수업 기록',
  memberBodyRecords: '회원 체성분',
  schedules: '일정',
  transactions: '가계부 내역',
  ledgerMonthly: '가계부 월별 합계',
  recurringItems: '가계부 정기 항목',
  ledgerSettings: '가계부 분류 설정',
  todos: '할 일 메모',
  certificates: '자격증',
  prRecords: 'PR 기록',
  bodyRecords: '내 신체 기록'
};

const backupState = {
  lastBackupAt: null,
  metaLoaded: false,
  warnedThisSession: false,
  pending: null        // 미리보기까지 끝난 복원 데이터
};

function backupCollections() {
  return Object.values(COLLECTIONS).filter(c => c !== BACKUP_META_COLLECTION);
}

function labelOf(col) {
  return COLLECTION_LABELS[col] || col;
}

function daysSince(ts) {
  if (!ts) return null;
  return Math.floor((Date.now() - Number(ts)) / 86400000);
}

function isBackupStale() {
  const d = daysSince(backupState.lastBackupAt);
  return d === null || d >= BACKUP_WARN_DAYS;
}

function lastBackupText() {
  if (!backupState.metaLoaded) return '마지막 백업: 확인 중…';
  if (!backupState.lastBackupAt) return '아직 백업한 적이 없어요';
  const d = new Date(Number(backupState.lastBackupAt));
  const ds = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  const ago = daysSince(backupState.lastBackupAt);
  return `마지막 백업: ${ds} (${ago === 0 ? '오늘' : `${ago}일 전`})`;
}

// ---------- 사이드바 표시 ----------
function renderBackupSidebar() {
  const btn = document.getElementById('backupBtn');
  const meta = document.getElementById('backupMetaText');
  if (!btn || !meta) return;
  const stale = backupState.metaLoaded && isBackupStale();
  btn.classList.toggle('stale', stale);
  meta.classList.toggle('stale', stale);
  meta.textContent = lastBackupText();
  btn.title = lastBackupText();
  emitDataChanged();
}

// 로그인 후 app.js에서 호출
function subscribeBackupMeta() {
  backupState.lastBackupAt = null;
  backupState.metaLoaded = false;
  backupState.warnedThisSession = false;
  renderBackupSidebar();
  db.subscribe(BACKUP_META_COLLECTION, (data, meta) => {
    if (!data && meta.fromCache) return; // 서버 응답을 기다림 (캐시에 없을 뿐일 수 있음)
    backupState.lastBackupAt = data ? data.lastBackupAt || null : null;
    backupState.metaLoaded = true;
    renderBackupSidebar();
    if (!backupState.warnedThisSession && isBackupStale()) {
      backupState.warnedThisSession = true;
      setTimeout(() => showToast(backupState.lastBackupAt
        ? `마지막 백업 후 ${daysSince(backupState.lastBackupAt)}일이 지났어요. 데이터 백업을 해 주세요.`
        : '아직 데이터 백업을 한 적이 없어요. 사이드바의 "데이터 백업"에서 백업해 주세요.'), 1200);
    }
  }, BACKUP_META_DOC);
}

function resetBackupState() {
  backupState.lastBackupAt = null;
  backupState.metaLoaded = false;
  backupState.warnedThisSession = false;
  backupState.pending = null;
  renderBackupSidebar();
}

function markBackupDone(method) {
  backupState.lastBackupAt = Date.now();
  backupState.metaLoaded = true;
  renderBackupSidebar();
  db.save(BACKUP_META_COLLECTION, { lastBackupAt: backupState.lastBackupAt, lastBackupMethod: method }, BACKUP_META_DOC).catch(() => {});
  const el = document.getElementById('bkLastText');
  if (el) el.textContent = lastBackupText();
}

// ---------- 백업 만들기 ----------
async function buildBackupJson() {
  const cols = backupCollections();
  const lists = await Promise.all(cols.map(c => db.load(c)));
  const collections = {};
  cols.forEach((c, i) => { collections[c] = lists[i] || []; });
  return JSON.stringify({
    format: BACKUP_FORMAT,
    backupVersion: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    collections
  }, null, 2);
}

async function downloadBackup(btn) {
  if (btn) btn.disabled = true;
  try {
    const json = await buildBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `트레이너매니저_전체백업_${todayStr()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    markBackupDone('download');
    showToast('전체 데이터 백업 파일을 내려받았습니다.');
  } catch (err) {
    console.error('[backup download]', err);
    showToast('백업 파일을 만들지 못했습니다. 네트워크를 확인해 주세요.');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function copyBackupText(btn) {
  if (btn) btn.disabled = true;
  try {
    const json = await buildBackupJson();
    copyToClipboard(json, '백업 텍스트를 복사했습니다. 메모장 등에 붙여넣어 보관하세요.');
    markBackupDone('copy');
  } catch (err) {
    console.error('[backup copy]', err);
    showToast('백업 텍스트를 만들지 못했습니다. 네트워크를 확인해 주세요.');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ---------- 복원 ----------
function parseBackupText(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    throw new Error('JSON 형식이 올바르지 않습니다. 백업 파일 또는 복사한 텍스트 전체를 넣어 주세요.');
  }
  if (!obj || typeof obj !== 'object' || !obj.collections || typeof obj.collections !== 'object') {
    if (obj && (obj.templates || obj.logs || obj.settings)) {
      throw new Error('운동 데이터 전용 백업입니다. 운동 메뉴 → 설정·동기화에서 복원해 주세요.');
    }
    throw new Error('전체 데이터 백업 파일이 아닙니다.');
  }
  const known = backupCollections();
  const data = {};
  const unknown = [];
  Object.entries(obj.collections).forEach(([col, list]) => {
    if (!known.includes(col)) { unknown.push(col); return; }
    if (!Array.isArray(list)) return;
    data[col] = list.filter(d => d && typeof d === 'object' && d.id);
  });
  if (!Object.keys(data).length) throw new Error('복원할 데이터가 없습니다.');
  return { data, unknown, exportedAt: obj.exportedAt || '' };
}

async function previewRestore(text) {
  const box = document.getElementById('bkPreview');
  if (!box) return;
  if (!text.trim()) { showToast('백업 파일을 고르거나 텍스트를 붙여넣어 주세요.'); return; }
  let parsed;
  try {
    parsed = parseBackupText(text);
  } catch (err) {
    backupState.pending = null;
    box.innerHTML = `<div class="wp-alert"><strong>불러올 수 없습니다</strong>${escapeHtml(err.message)}</div>`;
    return;
  }
  box.innerHTML = '<div class="wp-hint">현재 저장된 데이터와 비교하는 중…</div>';
  const cols = Object.keys(parsed.data);
  let current;
  try {
    current = await Promise.all(cols.map(c => db.load(c)));
  } catch (err) {
    console.error('[restore preview]', err);
    box.innerHTML = '<div class="wp-alert"><strong>현재 데이터를 확인하지 못했습니다</strong>네트워크를 확인한 뒤 다시 시도해 주세요.</div>';
    return;
  }
  const currentIds = {};
  cols.forEach((c, i) => { currentIds[c] = (current[i] || []).map(d => d.id); });
  backupState.pending = { ...parsed, currentIds };

  const when = parsed.exportedAt ? new Date(parsed.exportedAt) : null;
  const whenText = when && !isNaN(when) ? `${when.getFullYear()}.${String(when.getMonth() + 1).padStart(2, '0')}.${String(when.getDate()).padStart(2, '0')} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}` : '알 수 없음';
  const rows = cols.map(c => `
    <tr>
      <td>${escapeHtml(labelOf(c))}</td>
      <td class="tabular">${parsed.data[c].length}개</td>
      <td class="tabular">${currentIds[c].length}개</td>
    </tr>`).join('');

  box.innerHTML = `
    <div class="wp-hint" style="margin-bottom:8px;">백업 만든 날짜: <b>${escapeHtml(whenText)}</b></div>
    <div class="table-wrap" style="margin-bottom:12px;">
      <table class="table">
        <thead><tr><th>항목</th><th>백업 파일</th><th>지금 저장됨</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${parsed.unknown.length ? `<div class="wp-hint" style="margin-bottom:8px;">이 사이트에서 쓰지 않는 항목(${escapeHtml(parsed.unknown.join(', '))})은 건너뜁니다.</div>` : ''}
    <label class="field-label">복원 방식</label>
    <div class="bk-mode">
      <label class="bk-mode-opt"><input type="radio" name="bkMode" value="merge" checked>
        <span><b>합치기</b><br><small>지금 데이터는 그대로 두고 백업 내용을 더합니다. 같은 항목은 백업 내용으로 바뀝니다.</small></span></label>
      <label class="bk-mode-opt"><input type="radio" name="bkMode" value="overwrite">
        <span><b>전체 덮어쓰기</b><br><small>위 표의 항목을 백업 파일과 똑같이 만듭니다. 백업에 없는 지금 데이터는 삭제됩니다.</small></span></label>
    </div>
    <button type="button" class="btn btn-primary btn-block" id="bkRestoreBtn" style="margin-top:12px;">복원하기</button>`;
  box.querySelector('#bkRestoreBtn').addEventListener('click', () => {
    const mode = box.querySelector('input[name="bkMode"]:checked')?.value || 'merge';
    confirmRestore(mode);
  });
}

function confirmRestore(mode) {
  const p = backupState.pending;
  if (!p) return;
  const cols = Object.keys(p.data);
  const ops = [];
  let setCount = 0;
  let removeCount = 0;
  cols.forEach(c => {
    const ids = new Set(p.data[c].map(d => d.id));
    p.data[c].forEach(d => { ops.push({ type: 'set', collection: c, id: d.id, data: d }); setCount++; });
    if (mode === 'overwrite') {
      p.currentIds[c].filter(id => !ids.has(id)).forEach(id => { ops.push({ type: 'remove', collection: c, id }); removeCount++; });
    }
  });
  const desc = mode === 'overwrite'
    ? `백업 파일 내용 ${setCount}개를 저장하고, 백업에 없는 지금 데이터 ${removeCount}개를 삭제합니다. 되돌릴 수 없습니다.\n\n복원 전에 지금 데이터를 먼저 백업해 두는 것을 권장합니다.`
    : `백업 파일 내용 ${setCount}개를 지금 데이터에 합칩니다. 같은 항목은 백업 내용으로 바뀝니다.\n\n복원 전에 지금 데이터를 먼저 백업해 두는 것을 권장합니다.`;
  openConfirmModal(
    mode === 'overwrite' ? '전체 덮어쓰기로 복원할까요?' : '합치기로 복원할까요?',
    desc,
    '복원',
    mode === 'overwrite' ? 'btn-danger' : 'btn-primary',
    () => {
      for (let i = 0; i < ops.length; i += 450) {
        db.batchWrite(ops.slice(i, i + 450)).catch(() => {});
      }
      backupState.pending = null;
      closeFormModal();
      showToast(`복원했습니다. (저장 ${setCount}개${removeCount ? ` · 삭제 ${removeCount}개` : ''})`);
    }
  );
}

// ---------- 백업 창 ----------
function openBackupModal() {
  backupState.pending = null;
  const names = backupCollections().map(labelOf).join(', ');
  openFormModal({
    title: '전체 데이터 백업·복원',
    bodyHtml: `
      <div class="form-section">
        <label class="field-label">백업하기</label>
        <div class="wp-hint" style="margin:0 0 8px;" id="bkLastText">${escapeHtml(lastBackupText())}</div>
        <div class="bk-btn-row">
          <button type="button" class="btn btn-primary" id="bkDownloadBtn">⬇ 백업 파일 내려받기</button>
          <button type="button" class="btn btn-secondary" id="bkCopyBtn">📋 백업 텍스트 복사</button>
        </div>
        <div class="wp-hint">${escapeHtml(names)} — 모든 데이터가 파일 하나에 담깁니다. 파일 내려받기가 안 되면 텍스트 복사를 이용하세요.</div>
      </div>
      <div class="bk-divider"></div>
      <div class="form-section">
        <label class="field-label" for="bkFileInput">복원하기 · JSON 파일 고르기</label>
        <input type="file" id="bkFileInput" class="input" accept=".json,application/json" style="padding:8px;">
      </div>
      <div class="form-section">
        <label class="field-label" for="bkTextArea">또는 백업 텍스트 붙여넣기</label>
        <textarea id="bkTextArea" class="textarea" placeholder="복사해 둔 백업 텍스트 전체를 붙여넣으세요."></textarea>
        <button type="button" class="btn btn-secondary btn-block" id="bkPreviewBtn" style="margin-top:8px;">붙여넣은 내용 확인</button>
      </div>
      <div id="bkPreview"></div>`,
    actions: [{ label: '닫기', className: 'btn-secondary', onClick: closeFormModal }],
    onMount: (body) => {
      body.querySelector('#bkDownloadBtn').addEventListener('click', (e) => downloadBackup(e.currentTarget));
      body.querySelector('#bkCopyBtn').addEventListener('click', (e) => copyBackupText(e.currentTarget));
      body.querySelector('#bkPreviewBtn').addEventListener('click', () => previewRestore(body.querySelector('#bkTextArea').value));
      body.querySelector('#bkFileInput').addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          body.querySelector('#bkTextArea').value = '';
          previewRestore(String(reader.result || ''));
        };
        reader.onerror = () => showToast('파일을 읽지 못했습니다.');
        reader.readAsText(file);
      });
    }
  });
}

// 전체 백업에 들어가는 항목의 한글 이름 목록 (내 정보 → 데이터 관리에서 표시)
function backupCollectionLabels() {
  return backupCollections().map(labelOf);
}

// 대시보드용 백업 알림 상태
function backupAlertInfo() {
  return { loaded: backupState.metaLoaded, stale: backupState.metaLoaded && isBackupStale(), text: lastBackupText(), days: daysSince(backupState.lastBackupAt) };
}

export { backupAlertInfo, backupCollectionLabels, lastBackupText, openBackupModal, resetBackupState, subscribeBackupMeta };
