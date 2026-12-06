// 내 정보 메뉴 (6단계 · 프로필 / 자격증 / PR 기록 / 신체 기록 / 데이터 관리)
// 저장
// - profile/main: 프로필(사진은 작게 줄인 JPEG data URL — Firebase Storage 안 씀) + PR 종목 목록(prExercises)
//   ※ 근무지 메뉴의 customTaskTypes가 같은 문서에 있으므로 항상 최신 문서와 합쳐서 저장(saveProfilePatch)
// - certificates: 자격증 (개수가 적어 전체 구독)
// - prRecords: PR 기록 (현재 PR·토탈을 정확히 보여주려면 전체 기록이 필요하고, 1년에 수십 건 수준이라 전체 구독)
// - bodyRecords: 내 신체 기록 (계속 쌓이므로 최근 3개월 + 이전 데이터 불러오기)
// - 운동 메뉴 기록 무게가 현재 PR보다 높으면 "PR 갱신할까요?" (workout.js의 addWorkoutSaveListener)

import { COLLECTIONS, generateId, normalizeRecord } from './constants.js';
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
import { addWorkoutSaveListener, state as workoutState } from './workout.js';
import { wpData } from './workplaces.js';
import { lineChartHtml } from './members.js';
import { backupCollectionLabels, lastBackupText, openBackupModal } from './backup.js';
import { DEFAULT_CREDENTIALS, drawPromoPoster, handlePromoAction, resetPromoState, setPromoLoadError, tabPromoHtml } from './promo.js';

const DEFAULT_PR_EXERCISES = ['스내치', '클린앤저크', '클린', '저크', '백스쿼트', '프론트스쿼트', '오버헤드스쿼트', '데드리프트', '벤치프레스', '스트릭트프레스'];
const TOTAL_LIFTS = ['스내치', '클린앤저크'];
const CERT_WARN_DAYS = 30;
const PHOTO_SIZE = 320;           // 사진 최대 가로·세로(px)
const PHOTO_QUALITY = 0.82;
const PR_PROMPTED_KEY = 'tm_pr_prompted';
const PF_TABS = [
  { key: 'profile', label: '프로필' },
  { key: 'certs', label: '자격증' },
  { key: 'pr', label: 'PR 기록' },
  { key: 'body', label: '신체 기록' },
  { key: 'promo', label: '홍보 프로필' },
  { key: 'data', label: '데이터 관리' }
];
const BODY_METRICS = [
  { key: 'weight', label: '체중', unit: 'kg' },
  { key: 'bodyFatPercent', label: '체지방률', unit: '%' },
  { key: 'skeletalMuscle', label: '골격근량', unit: 'kg' }
];

const pfData = { profile: null, certs: [], prs: [], prsLoaded: false, certsLoaded: false };
const pfUI = { tab: 'profile', bodyMetric: 'weight' };
let certToastShown = false;

const pfOnChange = () => { if (activeMenu === 'profile') renderProfileMenu(); emitDataChanged(); };
const pfBody = createRangedCollection({ collection: COLLECTIONS.bodyRecords, onChange: pfOnChange });

// ---------- 도우미 ----------
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function fmtDate(ds) { return ds ? ds.replace(/-/g, '.') : '-'; }
function fmtKg(v) { const n = num(v); return `${Number.isInteger(n) ? n : n.toFixed(1).replace(/\.0$/, '')}kg`; }
function daysUntil(ds) { return Math.round((parseDateStr(ds) - parseDateStr(todayStr())) / 86400000); }
function normName(s) { return String(s || '').replace(/[\s&·・]/g, '').replace(/앤/g, '').toLowerCase(); }
function linkify(text) {
  return escapeHtml(text || '').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">영상·링크 열기</a>');
}

function currentProfile() {
  return pfData.profile || wpData.profile || normalizeRecord(COLLECTIONS.profile, {}, 'main');
}

// 프로필 문서 일부만 바꿔 저장 (customTaskTypes 등 다른 값은 최신 문서 그대로 유지)
// onError(선택): 저장 실패를 화면에 따로 알리고 싶을 때
async function saveProfilePatch(patch, onError = null) {
  let latest = wpData.profile || pfData.profile;
  try {
    const fresh = await db.load(COLLECTIONS.profile, 'main');
    if (fresh) latest = fresh;
  } catch (err) {
    console.error('[profile load]', err);
  }
  const base = latest || normalizeRecord(COLLECTIONS.profile, {}, 'main');
  const next = { ...base, ...patch, customTaskTypes: base.customTaskTypes || [], id: 'main' };
  pfData.profile = next;
  wpData.profile = next;   // 근무지 메뉴가 들고 있는 값도 최신으로 (덮어쓰기 방지)
  db.save(COLLECTIONS.profile, next, 'main').catch((err) => { if (onError) onError(err); });
  return next;
}

// 포스터 내역(경력·수상·자격증)을 코드 원문에서 profile/main.posterCredentials로 처음 한 번 옮김
// 서버에서 최신 문서를 읽어 이미 있으면 아무것도 안 함 (다른 기기에서 고친 내용 덮어쓰기 방지)
let credMigrateTried = false;
async function migratePosterCredentials() {
  if (credMigrateTried || !pfData.profile || pfData.profile.posterCredentials !== undefined) return;
  credMigrateTried = true;
  try {
    const fresh = await db.load(COLLECTIONS.profile, 'main');
    if (!fresh || fresh.posterCredentials !== undefined) return;
    saveProfilePatch({ posterCredentials: JSON.parse(JSON.stringify(DEFAULT_CREDENTIALS)) });
  } catch (err) {
    credMigrateTried = false;
    console.error('[posterCredentials migrate]', err);
  }
}

function prExercises() {
  const p = currentProfile();
  return Array.isArray(p.prExercises) && p.prExercises.length ? p.prExercises : DEFAULT_PR_EXERCISES;
}

// ---------- 데이터 구독 ----------
let hooksAdded = false;
function subscribeProfileData() {
  if (!hooksAdded) {
    addWorkoutSaveListener(() => schedulePrCheck());
    hooksAdded = true;
  }
  db.subscribe(COLLECTIONS.profile, data => { pfData.profile = data; setPromoLoadError(''); pfOnChange(); }, 'main',
    () => { setPromoLoadError('내 정보를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 새로고침해 주세요.'); pfOnChange(); });
  db.subscribe(COLLECTIONS.certificates, (list, meta) => {
    pfData.certs = list;
    if (!meta || !meta.fromCache) { pfData.certsLoaded = true; maybeCertToast(); }
    pfOnChange();
  });
  db.subscribe(COLLECTIONS.prRecords, (list, meta) => {
    pfData.prs = list;
    if (!meta || !meta.fromCache) {
      const first = !pfData.prsLoaded;
      pfData.prsLoaded = true;
      if (first) schedulePrCheck();
    }
    pfOnChange();
  });
  pfBody.start();
}

function resetProfileData() {
  pfData.profile = null;
  pfData.certs = [];
  pfData.prs = [];
  pfData.prsLoaded = false;
  pfData.certsLoaded = false;
  certToastShown = false;
  pfBody.reset();
  resetPromoState();
  pfUI.tab = 'profile';
}

// ---------- 자격증 만료 ----------
function certStatus(c) {
  if (!c.expiryDate) return { key: 'none', label: '만료일 없음', badge: 'badge-muted' };
  const d = daysUntil(c.expiryDate);
  if (d < 0) return { key: 'expired', label: `만료됨 (${-d}일 지남)`, badge: 'badge-danger', days: d };
  if (d <= CERT_WARN_DAYS) return { key: 'soon', label: d === 0 ? '오늘 만료' : `만료 D-${d}`, badge: 'badge-warning', days: d };
  return { key: 'valid', label: '유효', badge: 'badge-success', days: d };
}

function alertCerts() {
  return pfData.certs.filter(c => ['soon', 'expired'].includes(certStatus(c).key));
}

function maybeCertToast() {
  if (certToastShown) return;
  const soon = pfData.certs.filter(c => certStatus(c).key === 'soon');
  if (!soon.length) return;
  certToastShown = true;
  setTimeout(() => showToast(`자격증 ${soon.length}개가 ${CERT_WARN_DAYS}일 안에 만료돼요. 내 정보 → 자격증에서 확인하세요.`), 4000);
}

// ---------- PR 계산 ----------
function recordsOf(name) {
  const key = normName(name);
  return pfData.prs.filter(r => normName(r.name) === key)
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));
}

// 현재 PR: 가장 무거운 기록 (같으면 최근). 카드에 몇 RM인지 함께 표시
function currentPr(name) {
  const recs = recordsOf(name);
  if (!recs.length) return null;
  return recs.reduce((b, r) => (num(r.weight) > num(b.weight) || (num(r.weight) === num(b.weight) && (r.date || '') >= (b.date || '')) ? r : b), recs[0]);
}

// 토탈 계산용: 1RM 기록 중 가장 무거운 것 (1RM 기록이 없으면 현재 PR)
function best1Rm(name) {
  const ones = recordsOf(name).filter(r => num(r.reps) <= 1);
  if (!ones.length) return currentPr(name);
  return ones.reduce((b, r) => (num(r.weight) >= num(b.weight) ? r : b), ones[0]);
}

function maxWeight(name) {
  return recordsOf(name).reduce((m, r) => Math.max(m, num(r.weight)), 0);
}

// 시간순으로 PR이 갱신된 기록만 (같은 RM끼리 비교)
function prProgression(name, reps = null) {
  const recs = recordsOf(name).filter(r => reps === null || num(r.reps) === reps);
  const out = [];
  let best = 0;
  recs.forEach(r => {
    if (num(r.weight) > best) { out.push(r); best = num(r.weight); }
  });
  return out;
}

// 이전 PR 대비 증가량: 현재 PR보다 가벼운 기록 중 가장 무거운 것과 비교
function prIncrease(name) {
  const cur = currentPr(name);
  if (!cur) return null;
  const below = recordsOf(name).map(r => num(r.weight)).filter(w => w < num(cur.weight));
  return below.length ? num(cur.weight) - Math.max(...below) : null;
}

function totalInfo() {
  const parts = TOTAL_LIFTS.map(n => ({ name: n, pr: best1Rm(n) }));
  const ready = parts.every(p => p.pr);
  return { parts, total: ready ? parts.reduce((s, p) => s + num(p.pr.weight), 0) : null };
}

// ---------- 운동 메뉴 → PR 갱신 제안 ----------
let prCheckTimer = null;
function schedulePrCheck() {
  clearTimeout(prCheckTimer);
  prCheckTimer = setTimeout(checkWorkoutPrs, 1200);
}

function promptedSet() {
  try { return new Set(JSON.parse(localStorage.getItem(PR_PROMPTED_KEY) || '[]')); } catch (e) { return new Set(); }
}
function savePrompted(set) {
  try { localStorage.setItem(PR_PROMPTED_KEY, JSON.stringify([...set].slice(-300))); } catch (e) { /* 저장 공간 없음 */ }
}

function workoutTemplateById(id) {
  const t = (workoutState && workoutState.templates) || {};
  for (const k of Object.keys(t)) {
    const hit = (Array.isArray(t[k]) ? t[k] : []).find(e => e && e.id === id);
    if (hit) return hit;
  }
  return null;
}

function findPrCandidates() {
  if (!workoutState || !workoutState.logs) return [];
  const today = todayStr();
  const from = new Date(parseDateStr(today)); from.setDate(from.getDate() - 14);
  const fromStr = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, '0')}-${String(from.getDate()).padStart(2, '0')}`;
  const names = prExercises();
  const best = new Map();
  Object.entries(workoutState.logs).forEach(([date, log]) => {
    if (date < fromStr || date > today || !log || !log.exercises) return;
    Object.entries(log.exercises).forEach(([exId, entry]) => {
      if (!entry || !(Array.isArray(entry.setsChecked) && entry.setsChecked.some(Boolean))) return;
      const ex = workoutTemplateById(exId);
      if (!ex) return;
      const prName = names.find(n => normName(n) === normName(ex.name));
      if (!prName) return;
      const w = num(entry.weight);
      const cur = maxWeight(prName);
      if (!cur || w <= cur) return;   // 기존 PR이 있고 그보다 무거울 때만
      const m = String(ex.reps || '').match(/^\s*(\d+)\s*회?\s*$/);
      const reps = m ? Number(m[1]) : 1;
      const prev = best.get(prName);
      if (!prev || w > prev.weight) best.set(prName, { name: prName, weight: w, reps, date, current: cur });
    });
  });
  return [...best.values()];
}

function checkWorkoutPrs() {
  if (!db.uid || !pfData.prsLoaded) return;
  const prompted = promptedSet();
  const cands = findPrCandidates().filter(c => !prompted.has(`${c.date}|${c.name}|${c.weight}`));
  if (!cands.length) return;
  cands.forEach(c => prompted.add(`${c.date}|${c.name}|${c.weight}`));
  savePrompted(prompted);
  const lines = cands.map(c => `· ${c.name} ${fmtKg(c.weight)} (${c.reps}RM, ${fmtDate(c.date)}) — 현재 PR ${fmtKg(c.current)}보다 +${fmtKg(c.weight - c.current)}`).join('\n');
  openConfirmModal(
    'PR 갱신할까요? 🎉',
    `운동 메뉴에 기록한 무게가 현재 PR보다 높아요.\n${lines}\n\n확인을 누르면 내 정보 → PR 기록에 자동으로 등록됩니다.`,
    'PR 등록',
    'btn-primary',
    () => {
      const ops = cands.map(c => {
        const id = generateId(COLLECTIONS.prRecords);
        return { type: 'set', collection: COLLECTIONS.prRecords, id, data: { id, name: c.name, weight: c.weight, reps: c.reps, unit: 'kg', date: c.date, memo: '운동 메뉴 기록에서 등록', source: 'workout' } };
      });
      db.batchWrite(ops).catch(() => {});
      showToast(`PR ${cands.length}건을 등록했어요!`);
    },
    '나중에'
  );
}

// ---------- 프로필 수정 ----------
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('image'));
      img.onload = () => {
        // 가운데를 정사각형으로 잘라 최대 320px로 줄임
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        const size = Math.min(PHOTO_SIZE, side);
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', PHOTO_QUALITY));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function careerRowHtml(c = {}) {
  return `
    <div class="pf-career-row" data-career-row>
      <input type="month" class="input tabular" data-cr="from" value="${escapeHtml(c.from || '')}" aria-label="시작">
      <input type="month" class="input tabular" data-cr="to" value="${escapeHtml(c.to || '')}" aria-label="종료 (비우면 현재)">
      <input type="text" class="input" data-cr="workplace" maxlength="40" value="${escapeHtml(c.workplace || '')}" placeholder="근무지">
      <input type="text" class="input" data-cr="content" maxlength="80" value="${escapeHtml(c.content || '')}" placeholder="내용 (예: PT 담당, 역도 코치)">
      <button type="button" class="btn btn-ghost btn-sm" data-cr-remove aria-label="경력 삭제">✕</button>
    </div>`;
}

function photoHtml(src, name, size = 96) {
  return src
    ? `<img class="pf-photo" src="${escapeHtml(src)}" alt="프로필 사진" style="width:${size}px;height:${size}px;">`
    : `<div class="pf-photo pf-photo-empty" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;">${escapeHtml((name || '나').slice(0, 1))}</div>`;
}

function openProfileForm() {
  const p = currentProfile();
  let photo = p.photo || '';
  const careers = Array.isArray(p.careers) && p.careers.length ? p.careers : [{}];
  const bodyHtml = `
    <div class="pf-photo-edit">
      <div id="pfPhotoPreview">${photoHtml(photo, p.displayName)}</div>
      <div class="pf-photo-btns">
        <label class="btn btn-secondary btn-sm" for="pfPhotoInput">사진 고르기</label>
        <input type="file" id="pfPhotoInput" accept="image/*" hidden>
        <button type="button" class="btn btn-ghost btn-sm" id="pfPhotoRemove">사진 지우기</button>
        <div class="wp-hint" style="margin:0;">사진은 ${PHOTO_SIZE}px로 작게 줄여서 저장해요.</div>
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="pfName">이름 *</label>
        <input type="text" id="pfName" class="input" maxlength="30" value="${escapeHtml(p.displayName || '')}">
      </div>
      <div>
        <label class="field-label" for="pfRole">직함</label>
        <input type="text" id="pfRole" class="input" maxlength="30" value="${escapeHtml(p.roleTitle || '')}" placeholder="예: 프리랜서 트레이너">
      </div>
    </div>
    <div class="form-grid-2 form-section">
      <div>
        <label class="field-label" for="pfPhone">연락처</label>
        <input type="tel" id="pfPhone" class="input tabular" maxlength="20" value="${escapeHtml(p.phone || '')}" placeholder="010-0000-0000">
      </div>
      <div>
        <label class="field-label" for="pfEmail">이메일</label>
        <input type="email" id="pfEmail" class="input" maxlength="60" value="${escapeHtml(p.email || '')}">
      </div>
    </div>
    <div class="form-section">
      <label class="field-label" for="pfSpecialties">전문 분야 (쉼표로 구분)</label>
      <input type="text" id="pfSpecialties" class="input" maxlength="120" value="${escapeHtml(p.specialties || '')}" placeholder="예: 역도, 체형 교정, 다이어트">
    </div>
    <div class="form-section">
      <label class="field-label" for="pfBio">소개글</label>
      <textarea id="pfBio" class="textarea" maxlength="600" placeholder="회원에게 보여줄 짧은 소개">${escapeHtml(p.bio || '')}</textarea>
    </div>
    <div class="form-section">
      <label class="field-label">경력 (기간 · 근무지 · 내용)</label>
      <div id="pfCareers">${careers.map(careerRowHtml).join('')}</div>
      <button type="button" class="btn btn-secondary btn-sm" id="pfAddCareer" style="margin-top:8px;">+ 경력 추가</button>
      <div class="wp-hint">종료를 비워두면 "현재"로 표시돼요.</div>
    </div>`;

  openFormModal({
    title: '프로필 수정',
    bodyHtml,
    actions: [
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      {
        label: '저장', className: 'btn-primary',
        onClick: async (btn) => {
          const name = document.getElementById('pfName').value.trim();
          if (!name) { showToast('이름을 입력해 주세요.'); return; }
          const rows = [...document.querySelectorAll('#pfCareers [data-career-row]')].map(r => {
            const g = (k) => r.querySelector(`[data-cr="${k}"]`).value.trim();
            return { from: g('from'), to: g('to'), workplace: g('workplace'), content: g('content') };
          }).filter(c => c.from || c.to || c.workplace || c.content);
          if (rows.some(c => c.from && c.to && c.to < c.from)) { showToast('경력의 종료가 시작보다 빠른 줄이 있어요.'); return; }
          if (btn) btn.disabled = true;
          rows.sort((a, b) => (b.from || '').localeCompare(a.from || ''));
          await saveProfilePatch({
            displayName: name,
            roleTitle: document.getElementById('pfRole').value.trim(),
            phone: document.getElementById('pfPhone').value.trim(),
            email: document.getElementById('pfEmail').value.trim(),
            specialties: document.getElementById('pfSpecialties').value.trim(),
            bio: document.getElementById('pfBio').value.trim(),
            careers: rows,
            photo
          });
          closeFormModal();
          showToast('프로필을 저장했습니다.');
          renderProfileMenu();
        }
      }
    ],
    onMount: (body) => {
      body.querySelector('#pfPhotoInput').addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        if (!file.type.startsWith('image/')) { showToast('사진 파일을 골라 주세요.'); return; }
        try {
          photo = await resizeImage(file);
          body.querySelector('#pfPhotoPreview').innerHTML = photoHtml(photo, body.querySelector('#pfName').value);
        } catch (err) {
          showToast('사진을 읽지 못했어요. 다른 사진을 골라 주세요.');
        }
      });
      body.querySelector('#pfPhotoRemove').addEventListener('click', () => {
        photo = '';
        body.querySelector('#pfPhotoPreview').innerHTML = photoHtml('', body.querySelector('#pfName').value);
      });
      body.querySelector('#pfAddCareer').addEventListener('click', () => body.querySelector('#pfCareers').insertAdjacentHTML('beforeend', careerRowHtml({})));
      body.querySelector('#pfCareers').addEventListener('click', (e) => {
        const rm = e.target.closest('[data-cr-remove]');
        if (!rm) return;
        const rows = body.querySelectorAll('#pfCareers [data-career-row]');
        if (rows.length <= 1) { rows[0].querySelectorAll('input').forEach(i => { i.value = ''; }); return; }
        rm.closest('[data-career-row]').remove();
      });
    }
  });
}

// ---------- 자격증 ----------
function openCertForm(id = null) {
  const c = id ? pfData.certs.find(x => x.id === id) : null;
  const v = c || { name: '', issuer: '', acquiredDate: '', expiryDate: '', memo: '' };
  openFormModal({
    title: c ? '자격증 수정' : '자격증 추가',
    bodyHtml: `
      <div class="form-grid-2 form-section">
        <div>
          <label class="field-label" for="ctName">자격증명 *</label>
          <input type="text" id="ctName" class="input" maxlength="50" value="${escapeHtml(v.name)}" placeholder="예: 생활스포츠지도사 2급">
        </div>
        <div>
          <label class="field-label" for="ctIssuer">발급기관</label>
          <input type="text" id="ctIssuer" class="input" maxlength="50" value="${escapeHtml(v.issuer)}" placeholder="예: 국민체육진흥공단">
        </div>
      </div>
      <div class="form-grid-2 form-section">
        <div>
          <label class="field-label" for="ctAcq">취득일</label>
          <input type="date" id="ctAcq" class="input tabular" value="${escapeHtml(v.acquiredDate)}">
        </div>
        <div>
          <label class="field-label" for="ctExp">만료일 (있으면)</label>
          <input type="date" id="ctExp" class="input tabular" value="${escapeHtml(v.expiryDate)}">
        </div>
      </div>
      <div class="form-section">
        <label class="field-label" for="ctMemo">메모</label>
        <input type="text" id="ctMemo" class="input" maxlength="100" value="${escapeHtml(v.memo)}" placeholder="예: 보수교육 필요">
      </div>
      <div class="wp-hint">만료일이 있으면 ${CERT_WARN_DAYS}일 전부터 알려드려요.</div>`,
    actions: [
      ...(c ? [{
        label: '삭제', className: 'btn-danger', alignLeft: true,
        onClick: () => openConfirmModal('자격증을 삭제할까요?', `"${c.name}"을(를) 삭제합니다. 되돌릴 수 없습니다.`, '삭제', 'btn-danger', () => {
          db.remove(COLLECTIONS.certificates, c.id).catch(() => {});
          closeFormModal();
          showToast('자격증을 삭제했습니다.');
        })
      }] : []),
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      {
        label: c ? '수정 저장' : '추가', className: 'btn-primary',
        onClick: () => {
          const name = document.getElementById('ctName').value.trim();
          const acq = document.getElementById('ctAcq').value;
          const exp = document.getElementById('ctExp').value;
          if (!name) { showToast('자격증명을 입력해 주세요.'); return; }
          if (acq && exp && exp < acq) { showToast('만료일이 취득일보다 빠릅니다.'); return; }
          const cid = c ? c.id : generateId(COLLECTIONS.certificates);
          db.save(COLLECTIONS.certificates, { ...(c || {}), id: cid, name, issuer: document.getElementById('ctIssuer').value.trim(), acquiredDate: acq, expiryDate: exp, memo: document.getElementById('ctMemo').value.trim() }, cid).catch(() => {});
          closeFormModal();
          showToast(c ? '자격증을 수정했습니다.' : '자격증을 추가했습니다.');
        }
      }
    ]
  });
}

// ---------- PR 기록 입력 ----------
function openPrForm({ id = null, name = '' } = {}) {
  const r = id ? pfData.prs.find(x => x.id === id) : null;
  const v = r || { name: name || prExercises()[0], weight: '', reps: 1, date: todayStr(), memo: '' };
  const names = [...new Set([...prExercises(), ...(r ? [r.name] : [])])];
  const repsList = [1, 2, 3, 5];
  const repsVal = num(v.reps) || 1;
  openFormModal({
    title: r ? 'PR 기록 수정' : 'PR 기록 추가',
    bodyHtml: `
      <div class="form-grid-2 form-section">
        <div>
          <label class="field-label" for="prName">종목 *</label>
          <select id="prName" class="select">${names.map(n => `<option ${n === v.name ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>
        </div>
        <div>
          <label class="field-label" for="prDate">날짜 *</label>
          <input type="date" id="prDate" class="input tabular" value="${escapeHtml(v.date)}">
        </div>
      </div>
      <div class="form-grid-2 form-section">
        <div>
          <label class="field-label" for="prWeight">무게 (kg) *</label>
          <input type="number" id="prWeight" class="input tabular" min="0" step="0.5" value="${escapeHtml(String(v.weight))}" placeholder="예: 100">
        </div>
        <div>
          <label class="field-label" for="prReps">횟수 (RM)</label>
          <select id="prReps" class="select">
            ${repsList.map(n => `<option value="${n}" ${n === repsVal ? 'selected' : ''}>${n}RM</option>`).join('')}
            <option value="other" ${repsList.includes(repsVal) ? '' : 'selected'}>직접 입력</option>
          </select>
          <input type="number" id="prRepsOther" class="input tabular" min="1" max="30" step="1" value="${repsList.includes(repsVal) ? '' : repsVal}" placeholder="몇 RM" style="margin-top:6px;" ${repsList.includes(repsVal) ? 'hidden' : ''}>
        </div>
      </div>
      <div class="form-section">
        <label class="field-label" for="prMemo">메모 (영상 링크 가능)</label>
        <input type="text" id="prMemo" class="input" maxlength="200" value="${escapeHtml(v.memo || '')}" placeholder="예: 대회 기록 https://youtu.be/...">
      </div>`,
    actions: [
      ...(r ? [{
        label: '삭제', className: 'btn-danger', alignLeft: true,
        onClick: () => openConfirmModal('PR 기록을 삭제할까요?', `${r.name} ${fmtKg(r.weight)} (${fmtDate(r.date)}) 기록을 삭제합니다. 되돌릴 수 없습니다.`, '삭제', 'btn-danger', () => {
          db.remove(COLLECTIONS.prRecords, r.id).catch(() => {});
          closeFormModal();
          showToast('PR 기록을 삭제했습니다.');
        })
      }] : []),
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      {
        label: r ? '수정 저장' : '기록', className: 'btn-primary',
        onClick: () => {
          const pname = document.getElementById('prName').value;
          const date = document.getElementById('prDate').value;
          const weight = Number(document.getElementById('prWeight').value);
          const sel = document.getElementById('prReps').value;
          const reps = sel === 'other' ? Number(document.getElementById('prRepsOther').value) : Number(sel);
          if (!date) { showToast('날짜를 입력해 주세요.'); return; }
          if (!Number.isFinite(weight) || weight <= 0) { showToast('무게는 0보다 큰 숫자로 입력해 주세요.'); return; }
          if (!Number.isInteger(reps) || reps < 1) { showToast('횟수(RM)를 확인해 주세요.'); return; }
          const prevBest = maxWeight(pname);
          const pid = r ? r.id : generateId(COLLECTIONS.prRecords);
          db.save(COLLECTIONS.prRecords, { ...(r || { source: 'manual' }), id: pid, name: pname, weight, reps, unit: 'kg', date, memo: document.getElementById('prMemo').value.trim() }, pid).catch(() => {});
          closeFormModal();
          showToast(!r && weight > prevBest ? `🎉 ${pname} 새 PR ${fmtKg(weight)}!` : 'PR 기록을 저장했습니다.');
        }
      }
    ],
    onMount: (body) => {
      const sel = body.querySelector('#prReps');
      sel.addEventListener('change', () => { body.querySelector('#prRepsOther').hidden = sel.value !== 'other'; });
    }
  });
}

function openPrDetail(name) {
  const recs = recordsOf(name).slice().reverse();
  const cur = currentPr(name);
  const prog = prProgression(name, null);
  const prIds = new Set(prog.map(r => r.id));
  const chart = lineChartHtml(prog.map(r => ({ date: r.date, value: num(r.weight) })), 'kg');
  const rows = recs.map(r => `
    <tr class="mb-row" data-pr-edit="${escapeHtml(r.id)}">
      <td class="tabular">${fmtDate(r.date)}</td>
      <td class="tabular"><b>${fmtKg(r.weight)}</b></td>
      <td><span class="badge badge-muted">${num(r.reps)}RM</span>${prIds.has(r.id) ? ' <span class="badge badge-success">PR 갱신</span>' : ''}</td>
      <td class="pf-memo-cell">${linkify(r.memo)}${r.source === 'workout' ? ' <span class="badge badge-muted">운동 메뉴</span>' : ''}</td>
    </tr>`).join('');
  openFormModal({
    title: `${name} PR 기록`,
    bodyHtml: `
      <div class="wp-kpi-row">
        <div class="wp-kpi"><div class="wp-metric-label">현재 PR</div><div class="wp-kpi-val tabular">${cur ? fmtKg(cur.weight) : '-'}</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">달성일</div><div class="wp-kpi-val tabular" style="font-size:16px;">${cur ? fmtDate(cur.date) : '-'}</div></div>
        <div class="wp-kpi"><div class="wp-metric-label">기록 수</div><div class="wp-kpi-val tabular">${recs.length}개</div></div>
      </div>
      <div class="mb-chart-head"><strong>PR 변화</strong><span class="text-muted">더 무거운 기록이 나올 때마다 이어서 그려요</span></div>
      ${chart}
      ${recs.length ? `<div class="table-wrap" style="margin-top:12px;"><table class="table"><thead><tr><th>날짜</th><th>무게</th><th>횟수</th><th>메모</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div class="wp-empty-inline">아직 기록이 없습니다.</div>'}
      <div class="wp-hint">기록을 누르면 수정·삭제할 수 있어요.</div>`,
    actions: [
      { label: '닫기', className: 'btn-secondary', onClick: closeFormModal },
      { label: '+ 기록 추가', className: 'btn-lime', onClick: () => openPrForm({ name }) }
    ],
    onMount: (body) => body.querySelectorAll('[data-pr-edit]').forEach(tr => tr.addEventListener('click', () => openPrForm({ id: tr.dataset.prEdit })))
  });
}

function openPrExerciseManager() {
  const list = prExercises();
  openFormModal({
    title: 'PR 종목 관리',
    bodyHtml: `
      <div class="lg-cat-list">
        ${list.map((n, i) => `
          <div class="lg-cat-row">
            <div class="pf-ex-name">${escapeHtml(n)}${TOTAL_LIFTS.includes(n) ? ' <span class="badge badge-muted">토탈</span>' : ''} <span class="text-muted tabular">${recordsOf(n).length}개 기록</span></div>
            ${TOTAL_LIFTS.includes(n) ? '<span class="lg-lock" title="토탈 계산에 쓰여서 뺄 수 없어요">🔒</span>' : `<button type="button" class="btn btn-ghost btn-sm" data-ex-del="${i}" aria-label="삭제">✕</button>`}
          </div>`).join('')}
      </div>
      <div class="lg-cat-row" style="margin-top:10px;">
        <input type="text" class="input" id="prExNew" maxlength="20" placeholder="새 종목 (예: 파워 스내치)">
        <button type="button" class="btn btn-secondary btn-sm" id="prExAdd">추가</button>
      </div>
      <div class="wp-hint">종목을 빼도 그 종목의 기록은 지워지지 않아요. 다시 추가하면 기록이 그대로 보여요.</div>`,
    actions: [{ label: '닫기', className: 'btn-secondary', onClick: closeFormModal }],
    onMount: (body) => {
      body.querySelector('#prExAdd').addEventListener('click', async () => {
        const n = body.querySelector('#prExNew').value.trim();
        if (!n) return;
        if (list.some(x => normName(x) === normName(n))) { showToast('이미 있는 종목입니다.'); return; }
        await saveProfilePatch({ prExercises: [...list, n] });
        showToast(`'${n}' 종목을 추가했습니다.`);
        openPrExerciseManager();
      });
      body.querySelectorAll('[data-ex-del]').forEach(b => b.addEventListener('click', () => {
        const n = list[Number(b.dataset.exDel)];
        openConfirmModal('종목을 뺄까요?', `'${n}'을(를) PR 종목 목록에서 뺍니다. 기록은 지워지지 않아요.`, '빼기', 'btn-danger', async () => {
          await saveProfilePatch({ prExercises: list.filter(x => x !== n) });
          showToast(`'${n}' 종목을 뺐습니다.`);
          openPrExerciseManager();
        });
      }));
    }
  });
}

// ---------- 신체 기록 ----------
function openBodyForm(id = null) {
  const r = id ? pfBody.list.find(x => x.id === id) : null;
  const val = (k) => (r && num(r[k]) ? String(r[k]) : '');
  openFormModal({
    title: r ? '신체 기록 수정' : '신체 기록 추가',
    bodyHtml: `
      <div class="form-section">
        <label class="field-label" for="bdDate">날짜 *</label>
        <input type="date" id="bdDate" class="input tabular" value="${escapeHtml(r ? r.date : todayStr())}" style="max-width:220px;">
      </div>
      <div class="form-grid-2 form-section">
        <div><label class="field-label" for="bdWeight">체중 (kg)</label><input type="number" id="bdWeight" class="input tabular" min="0" step="0.1" value="${val('weight')}"></div>
        <div><label class="field-label" for="bdFat">체지방률 (%)</label><input type="number" id="bdFat" class="input tabular" min="0" max="100" step="0.1" value="${val('bodyFatPercent')}"></div>
      </div>
      <div class="form-grid-2 form-section">
        <div><label class="field-label" for="bdMuscle">골격근량 (kg)</label><input type="number" id="bdMuscle" class="input tabular" min="0" step="0.1" value="${val('skeletalMuscle')}"></div>
        <div><label class="field-label" for="bdMemo">메모</label><input type="text" id="bdMemo" class="input" maxlength="100" value="${escapeHtml(r ? r.memo : '')}"></div>
      </div>`,
    actions: [
      ...(r ? [{
        label: '삭제', className: 'btn-danger', alignLeft: true,
        onClick: () => openConfirmModal('신체 기록을 삭제할까요?', `${fmtDate(r.date)} 기록을 삭제합니다. 되돌릴 수 없습니다.`, '삭제', 'btn-danger', () => {
          db.remove(COLLECTIONS.bodyRecords, r.id).catch(() => {});
          closeFormModal();
          showToast('신체 기록을 삭제했습니다.');
        })
      }] : []),
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      {
        label: r ? '수정 저장' : '저장', className: 'btn-primary',
        onClick: () => {
          const date = document.getElementById('bdDate').value;
          if (!date) { showToast('날짜를 입력해 주세요.'); return; }
          const vals = {};
          for (const [k, idv] of [['weight', 'bdWeight'], ['bodyFatPercent', 'bdFat'], ['skeletalMuscle', 'bdMuscle']]) {
            const s = document.getElementById(idv).value;
            const n = s === '' ? 0 : Number(s);
            if (!Number.isFinite(n) || n < 0) { showToast('값은 0 이상의 숫자로 입력해 주세요.'); return; }
            vals[k] = n;
          }
          if (vals.bodyFatPercent > 100) { showToast('체지방률은 100% 이하로 입력해 주세요.'); return; }
          if (!vals.weight && !vals.bodyFatPercent && !vals.skeletalMuscle) { showToast('값을 하나 이상 입력해 주세요.'); return; }
          const bid = r ? r.id : generateId(COLLECTIONS.bodyRecords);
          db.save(COLLECTIONS.bodyRecords, { ...(r || {}), ...vals, id: bid, date, memo: document.getElementById('bdMemo').value.trim() }, bid).catch(() => {});
          closeFormModal();
          showToast(r ? '신체 기록을 수정했습니다.' : '신체 기록을 저장했습니다.');
        }
      }
    ]
  });
}

// ---------- 화면 ----------
function certAlertBanner() {
  const list = alertCerts();
  if (!list.length) return '';
  return `<div class="wp-alert pf-alert"><strong>📜 자격증 만료 알림</strong>${list.map(c => `${escapeHtml(c.name)} — ${escapeHtml(certStatus(c).label)} (${fmtDate(c.expiryDate)})`).join('<br>')}</div>`;
}

function tabProfileHtml() {
  const p = currentProfile();
  const specs = String(p.specialties || '').split(',').map(s => s.trim()).filter(Boolean);
  const careers = Array.isArray(p.careers) ? p.careers : [];
  const ym = (s) => (s ? s.replace('-', '.') : '');
  return `
    <div class="card">
      <div class="pf-hero">
        ${photoHtml(p.photo, p.displayName, 104)}
        <div class="pf-hero-main">
          <h2 class="pf-name">${escapeHtml(p.displayName || '이름 없음')}</h2>
          <div class="text-secondary">${escapeHtml(p.roleTitle || '')}</div>
          <div class="pf-contact">${p.phone ? `<span class="tabular">📞 ${escapeHtml(p.phone)}</span>` : ''}${p.email ? `<span>✉️ ${escapeHtml(p.email)}</span>` : ''}</div>
          ${specs.length ? `<div class="pf-specs">${specs.map(s => `<span class="badge badge-primary">${escapeHtml(s)}</span>`).join('')}</div>` : ''}
        </div>
        <button type="button" class="btn btn-secondary btn-sm pf-edit-btn" data-pf-action="edit-profile">프로필 수정</button>
      </div>
      ${p.bio ? `<div class="wp-memo">${escapeHtml(p.bio)}</div>` : '<div class="wp-hint">소개글과 전문 분야, 경력을 "프로필 수정"에서 입력해 보세요.</div>'}
    </div>
    <div class="card">
      <div class="card-header"><h2 class="card-title"><span class="card-icon-chip">🗂️</span>경력</h2></div>
      ${careers.length ? `<div class="pf-careers">${careers.map(c => `
        <div class="pf-career">
          <div class="pf-career-period tabular">${escapeHtml(ym(c.from) || '?')} ~ ${escapeHtml(ym(c.to) || '현재')}</div>
          <div><b>${escapeHtml(c.workplace || '')}</b>${c.content ? `<div class="text-secondary">${escapeHtml(c.content)}</div>` : ''}</div>
        </div>`).join('')}</div>` : '<div class="wp-empty-inline">등록된 경력이 없습니다.</div>'}
    </div>`;
}

function tabCertsHtml() {
  const list = [...pfData.certs].sort((a, b) => {
    const ka = a.expiryDate || '9999'; const kb = b.expiryDate || '9999';
    return ka.localeCompare(kb) || (a.name || '').localeCompare(b.name || '', 'ko');
  });
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">📜</span>자격증 <span class="badge badge-muted">${list.length}개</span></h2>
        <button type="button" class="btn btn-lime btn-sm" data-pf-action="new-cert">+ 자격증</button>
      </div>
      ${list.length ? `<div class="pf-cert-list">${list.map(c => {
        const s = certStatus(c);
        return `
          <button type="button" class="pf-cert ${s.key}" data-pf-cert="${escapeHtml(c.id)}">
            <div class="pf-cert-top"><b>${escapeHtml(c.name)}</b><span class="badge ${s.badge}">${escapeHtml(s.label)}</span></div>
            <div class="pf-cert-meta">${escapeHtml(c.issuer || '')}${c.issuer ? ' · ' : ''}취득 <span class="tabular">${fmtDate(c.acquiredDate)}</span>${c.expiryDate ? ` · 만료 <span class="tabular">${fmtDate(c.expiryDate)}</span>` : ''}</div>
            ${c.memo ? `<div class="pf-cert-meta">${escapeHtml(c.memo)}</div>` : ''}
          </button>`;
      }).join('')}</div>` : '<div class="wp-empty-inline">등록된 자격증이 없습니다.<br>만료일을 넣으면 30일 전부터 알려드려요.</div>'}
    </div>`;
}

function tabPrHtml() {
  const t = totalInfo();
  const cards = prExercises().map(n => {
    const cur = currentPr(n);
    const inc = prIncrease(n);
    return `
      <button type="button" class="pf-pr-card" data-pf-pr="${escapeHtml(n)}">
        <div class="pf-pr-name">${escapeHtml(n)}</div>
        <div class="pf-pr-val tabular">${cur ? fmtKg(cur.weight) : '-'}</div>
        <div class="pf-pr-meta">${cur ? `<span class="badge badge-muted">${num(cur.reps)}RM</span> <span class="tabular">${fmtDate(cur.date)}</span>` : '<span class="text-muted">기록 없음</span>'}</div>
        ${inc ? `<div class="pf-pr-inc mb-up tabular">▲ ${fmtKg(inc)} (이전 PR 대비)</div>` : ''}
      </button>`;
  }).join('');
  return `
    <div class="pf-total">
      <div>
        <div class="wp-metric-label">역도 토탈 (스내치 + 클린앤저크 · 1RM 기준)</div>
        <div class="pf-total-val tabular">${t.total !== null ? fmtKg(t.total) : '-'}</div>
        <div class="pf-total-parts tabular">${t.parts.map(p => `${p.name} ${p.pr ? fmtKg(p.pr.weight) : '-'}`).join(' + ')}</div>
      </div>
      ${t.total === null ? '<div class="pf-total-hint">두 종목 PR을 모두 기록하면 자동으로 계산돼요</div>' : ''}
    </div>
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">🏆</span>종목별 PR</h2>
        <div class="wp-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-pf-action="pr-exercises">종목 관리</button>
          <button type="button" class="btn btn-lime btn-sm" data-pf-action="new-pr">+ PR 기록</button>
        </div>
      </div>
      <div class="pf-pr-grid">${cards}</div>
      <div class="wp-hint" style="margin-top:10px;">카드를 누르면 PR 갱신 이력과 그래프를 볼 수 있어요. 운동 메뉴에 기록한 무게가 현재 PR보다 높으면 "PR 갱신할까요?" 알림이 떠요.</div>
    </div>`;
}

function tabBodyHtml() {
  const list = [...pfBody.list].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const metric = BODY_METRICS.find(m => m.key === pfUI.bodyMetric) || BODY_METRICS[0];
  const pts = [...list].reverse().filter(r => num(r[metric.key]) > 0).map(r => ({ date: r.date, value: num(r[metric.key]) }));
  const latest = list[0];
  const diff = pts.length > 1 ? pts[pts.length - 1].value - pts[0].value : null;
  const rows = list.map(r => `
    <tr class="mb-row" data-pf-body="${escapeHtml(r.id)}">
      <td class="tabular">${fmtDate(r.date)}</td>
      <td class="tabular">${num(r.weight) ? fmtKg(r.weight) : '-'}</td>
      <td class="tabular">${num(r.bodyFatPercent) ? `${num(r.bodyFatPercent)}%` : '-'}</td>
      <td class="tabular">${num(r.skeletalMuscle) ? fmtKg(r.skeletalMuscle) : '-'}</td>
      <td class="text-secondary">${escapeHtml(r.memo || '')}</td>
    </tr>`).join('');
  return `
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">⚖️</span>신체 기록</h2>
        <button type="button" class="btn btn-lime btn-sm" data-pf-action="new-body">+ 신체 기록</button>
      </div>
      ${list.length ? `
        <div class="wp-kpi-row">
          ${BODY_METRICS.map(m => `<div class="wp-kpi"><div class="wp-metric-label">최근 ${m.label}</div><div class="wp-kpi-val tabular">${latest && num(latest[m.key]) ? `${num(latest[m.key])}${m.unit}` : '-'}</div></div>`).join('')}
        </div>
        <div class="mb-chart-head">
          <div class="tabs" style="margin:0;">${BODY_METRICS.map(m => `<button type="button" class="tab-btn ${m.key === metric.key ? 'active' : ''}" data-pf-metric="${m.key}">${m.label}</button>`).join('')}</div>
          ${diff !== null ? `<span class="text-secondary tabular">불러온 기간 처음 대비 <b>${diff > 0 ? '+' : ''}${Math.round(diff * 10) / 10}${metric.unit}</b></span>` : ''}
        </div>
        ${lineChartHtml(pts, metric.unit)}
        <div class="table-wrap" style="margin-top:12px;"><table class="table"><thead><tr><th>날짜</th><th>체중</th><th>체지방률</th><th>골격근량</th><th>메모</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : '<div class="wp-empty-inline">불러온 기간에 신체 기록이 없습니다.<br><b>+ 신체 기록</b>으로 체중·체지방률·골격근량을 남겨 보세요.</div>'}
      ${pfBody.fromMonth ? `
        <div class="range-bar">
          <span>📂 <b>${escapeHtml(pfBody.fromLabel)}</b>부터의 신체 기록을 불러왔어요${pfBody.isLoadingEarlier ? ' · 불러오는 중…' : ''}</span>
          <button type="button" class="btn btn-secondary btn-sm" data-pf-action="body-earlier" ${pfBody.isLoadingEarlier ? 'disabled' : ''}>이전 데이터 불러오기 (3개월)</button>
        </div>` : ''}
    </div>`;
}

// 운동 데이터 문서(workoutData/main) 크기 — Firestore 문서 한도 1MB(1,048,576바이트)에 얼마나 찼는지
const FIRESTORE_DOC_LIMIT = 1048576;
function workoutDataSize() {
  if (!workoutState) return null;
  let bytes = 0;
  try { bytes = new TextEncoder().encode(JSON.stringify(workoutState)).length; } catch (e) { return null; }
  const logDates = Object.keys(workoutState.logs || {}).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const pct = (bytes / FIRESTORE_DOC_LIMIT) * 100;
  // 하루 기록당 평균 크기로 한도까지 남은 기간 추정
  let yearsLeft = null;
  if (logDates.length >= 7) {
    const perDay = bytes / logDates.length;
    const daysSpan = Math.max(1, (parseDateStr(logDates[logDates.length - 1]) - parseDateStr(logDates[0])) / 86400000);
    const logsPerYear = (logDates.length / daysSpan) * 365;
    yearsLeft = ((FIRESTORE_DOC_LIMIT * 0.9 - bytes) / (perDay * logsPerYear));
  }
  return { bytes, pct, days: logDates.length, first: logDates[0] || '', yearsLeft, level: pct >= 70 ? 'danger' : pct >= 50 ? 'warn' : 'ok' };
}

function workoutSizeHtml() {
  const s = workoutDataSize();
  if (!s) return '';
  const kb = (s.bytes / 1024).toFixed(s.bytes < 10240 ? 1 : 0);
  return `
    <div class="pf-size ${s.level}">
      <div class="pf-size-top"><b>운동 데이터 크기</b><span class="tabular">${kb}KB / 1,024KB (${s.pct.toFixed(1)}%)</span></div>
      <div class="pf-size-bar"><span style="width:${Math.min(100, Math.max(1, s.pct))}%;"></span></div>
      <div class="pf-size-text">운동 메뉴의 모든 기록(${s.days}일치${s.first ? `, ${fmtDate(s.first)}부터` : ''})이 문서 하나에 저장돼요. Firestore 문서 하나는 최대 1MB까지예요.
        ${s.level === 'ok' ? `지금 속도라면 ${s.yearsLeft !== null ? `약 ${Math.max(0, Math.floor(s.yearsLeft))}년 이상` : '한참 동안'} 여유가 있어요.` : s.level === 'warn' ? '절반을 넘었어요. 운동 기록을 월별로 나눠 저장하는 작업을 미리 해 두는 게 좋아요.' : '70%를 넘었어요. 저장이 실패하기 전에 운동 기록을 월별로 나누는 작업이 필요해요. Claude에게 "운동 기록 월별 분리"를 요청해 주세요.'}
      </div>
    </div>`;
}

function tabDataHtml() {
  return `
    <div class="card">
      <div class="card-header"><h2 class="card-title"><span class="card-icon-chip">💾</span>데이터 관리</h2></div>
      <div class="pf-data-row">
        <div>
          <b>전체 데이터 백업·복원</b>
          <div class="text-secondary" id="pfBackupLast">${escapeHtml(lastBackupText())}</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-pf-action="backup">백업·복원 열기</button>
      </div>
      <div class="field-label" style="margin-top:14px;">백업에 들어가는 항목</div>
      <div class="pf-specs">${backupCollectionLabels().map(l => `<span class="badge badge-muted">${escapeHtml(l)}</span>`).join('')}</div>
      <div class="wp-hint" style="margin-top:10px;">사이드바 아래 "데이터 백업" 버튼과 같은 기능이에요. 7일에 한 번은 백업 파일을 받아 두세요. 운동 메뉴의 "운동 데이터 전용 백업"은 따로 그대로 있어요.</div>
      ${workoutSizeHtml()}
    </div>`;
}

function renderProfileMenu() {
  const root = document.getElementById('pfRoot');
  if (!root) return;
  const tabs = {
    profile: tabProfileHtml,
    certs: tabCertsHtml,
    pr: tabPrHtml,
    body: tabBodyHtml,
    promo: () => tabPromoHtml(currentProfile()),
    data: tabDataHtml
  };
  const alertCount = alertCerts().length;
  root.innerHTML = `
    ${certAlertBanner()}
    <div class="mb-tabs-wrap">
      <div class="tabs mb-tabs" role="tablist">
        ${PF_TABS.map(t => `<button type="button" class="tab-btn ${t.key === pfUI.tab ? 'active' : ''}" data-pf-tab="${t.key}">${t.label}${t.key === 'certs' && alertCount ? ` <span class="pf-dot"></span>` : ''}</button>`).join('')}
      </div>
    </div>
    ${(tabs[pfUI.tab] || tabProfileHtml)()}`;
  if (pfUI.tab === 'promo') {
    drawPromoPoster(currentProfile(), (photo, onError) => saveProfilePatch({ posterPhoto: photo }, onError));
    migratePosterCredentials();
  }
}

// ---------- 이벤트 ----------
document.getElementById('view-profile').addEventListener('click', (e) => {
  const tab = e.target.closest('[data-pf-tab]');
  if (tab) { pfUI.tab = tab.dataset.pfTab; renderProfileMenu(); return; }
  const cert = e.target.closest('[data-pf-cert]');
  if (cert) { openCertForm(cert.dataset.pfCert); return; }
  const pr = e.target.closest('[data-pf-pr]');
  if (pr) { openPrDetail(pr.dataset.pfPr); return; }
  const body = e.target.closest('[data-pf-body]');
  if (body) { openBodyForm(body.dataset.pfBody); return; }
  const metric = e.target.closest('[data-pf-metric]');
  if (metric) { pfUI.bodyMetric = metric.dataset.pfMetric; renderProfileMenu(); return; }
  const a = e.target.closest('[data-pf-action]');
  if (!a) return;
  if (handlePromoAction(a.dataset.pfAction, currentProfile(), async (patch, onError) => { await saveProfilePatch(patch, onError); renderProfileMenu(); })) return;
  switch (a.dataset.pfAction) {
    case 'edit-profile': openProfileForm(); break;
    case 'new-cert': openCertForm(); break;
    case 'new-pr': openPrForm(); break;
    case 'pr-exercises': openPrExerciseManager(); break;
    case 'new-body': openBodyForm(); break;
    case 'body-earlier': pfBody.loadEarlier(); break;
    case 'backup': openBackupModal(); break;
    default: break;
  }
});

// 대시보드용: 최근에 갱신한 PR (그 시점에 그 종목 최고 무게였던 기록) n개
function recentPrs(n = 3) {
  const byName = new Map();
  pfData.prs.forEach(r => { const k = normName(r.name); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(r); });
  const out = [];
  byName.forEach(list => {
    list.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));
    let best = 0;
    list.forEach(r => {
      if (num(r.weight) > best) { out.push({ ...r, increase: best ? num(r.weight) - best : null }); best = num(r.weight); }
    });
  });
  return out.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0)).slice(0, n);
}

function setProfileTab(tab) { pfUI.tab = tab; }

export { workoutDataSize, certStatus, pfData, recentPrs, renderProfileMenu, resetProfileData, setProfileTab, subscribeProfileData };
