// 앱 시작점: 사이드바·메뉴 이동, 로그인, 시작 처리

import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import { COLLECTIONS, MENUS, SIDEBAR_COLLAPSE_KEY } from './constants.js';
import {
  copyToClipboard,
  escapeHtml,
  openConfirmModal,
  renderTopbarDate,
  setSaveStatus,
  showToast
} from './ui.js';
import { auth, db, initFirebaseServices } from './firebase.js';
import {
  applyRemoteWorkoutState,
  getLegacyLocalWorkoutData,
  promptLegacyMigration,
  rerenderWorkoutSubtab,
  resetWorkoutInitialized,
  state,
  updateTimerPillVisibility,
  updateTimerUI,
  updateWorkoutPeriodLabel
} from './workout.js';
import { renderWorkplacesMenu, resetWorkplaceData, subscribeWorkplaceData } from './workplaces.js';
import { openBackupModal, resetBackupState, subscribeBackupMeta } from './backup.js';
import { renderMembersMenu, resetMembersData, subscribeMembersData } from './members.js';
import { renderScheduleMenu, resetScheduleData, subscribeScheduleData } from './schedule.js';
import { renderLedgerMenu, resetLedgerData, subscribeLedgerData } from './ledger.js';
import { renderProfileMenu, resetProfileData, subscribeProfileData } from './profile.js';
import { renderDashboard } from './dashboard.js';
import { renderTodoMenu, resetTodoData, subscribeTodoData } from './todo.js';

// =========================================================================
// 4. SIDEBAR & MAIN MENU NAVIGATION STATE
// =========================================================================
let currentUser = null;
let activeMenu = 'dashboard';
let sidebarCollapsed = localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1';

function applySidebarCollapseUI() {
  const sb = document.getElementById('appSidebar');
  const icon = document.getElementById('collapseIconSvg');
  if (!sb || !icon) return;
  sb.classList.toggle('collapsed', sidebarCollapsed);
  icon.innerHTML = sidebarCollapsed
    ? '<path d="m9 18 6-6-6-6"/>'
    : '<path d="m15 18-6-6 6-6"/>';
}

function closeMobileSidebar() {
  document.getElementById('appSidebar')?.classList.remove('mobile-open');
  document.getElementById('sidebarBackdrop')?.classList.remove('open');
}

function openMobileSidebar() {
  document.getElementById('appSidebar')?.classList.add('mobile-open');
  document.getElementById('sidebarBackdrop')?.classList.add('open');
}

function switchMainMenu(menuKey) {
  if (!MENUS[menuKey]) return;
  activeMenu = menuKey;
  document.querySelectorAll('.menu-view').forEach(v => v.classList.remove('active'));
  const target = document.getElementById('view-' + menuKey);
  if (target) target.classList.add('active');

  document.querySelectorAll('.side-nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.menu === menuKey);
  });

  document.getElementById('topbarTitle').textContent = MENUS[menuKey].title;

  updateTimerPillVisibility();
  closeMobileSidebar();
  if (menuKey === 'workout') {
    rerenderWorkoutSubtab();
  }
  if (menuKey === 'workplaces') {
    renderWorkplacesMenu();
  }
  if (menuKey === 'members') {
    renderMembersMenu();
  }
  if (menuKey === 'schedule') {
    renderScheduleMenu();
  }
  if (menuKey === 'finance') {
    renderLedgerMenu();
  }
  if (menuKey === 'profile') {
    renderProfileMenu();
  }
  if (menuKey === 'dashboard') {
    renderDashboard();
  }
  if (menuKey === 'todo') {
    renderTodoMenu();
  }
  document.getElementById('mainScroll')?.scrollTo({ top: 0, behavior: 'smooth' });
}

document.getElementById('sidebarCollapseBtn').addEventListener('click', () => {
  sidebarCollapsed = !sidebarCollapsed;
  localStorage.setItem(SIDEBAR_COLLAPSE_KEY, sidebarCollapsed ? '1' : '0');
  applySidebarCollapseUI();
});

document.getElementById('mobileMenuBtn').addEventListener('click', openMobileSidebar);
document.getElementById('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

document.querySelectorAll('.side-nav-btn').forEach(btn => {
  btn.addEventListener('click', () => switchMainMenu(btn.dataset.menu));
});

document.querySelectorAll('[data-jump-menu]').forEach(btn => {
  btn.addEventListener('click', () => switchMainMenu(btn.dataset.jumpMenu));
});

// =========================================================================
// 5. AUTHENTICATION FLOW (이메일 / 비밀번호 전용 로그인 + 비밀번호 재설정)
// =========================================================================
let isSignUpMode = false;

function showAuthError(msg) {
  const box = document.getElementById('authErrorBox');
  if (!box) return;
  if (!msg) {
    box.classList.remove('show');
    box.innerHTML = '';
    return;
  }
  const host = window.location.hostname || window.location.origin || '(로컬 파일)';
  box.innerHTML = `
    <div>${escapeHtml(msg)}</div>
    <div style="margin-top:8px; padding-top:8px; border-top:1px solid var(--color-danger-border); display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <span>현재 도메인: <code style="font-weight:800; user-select:all;">${escapeHtml(host)}</code></span>
      <button type="button" class="btn btn-secondary btn-sm" id="copyErrorHostBtn" style="min-height:28px; padding:0 8px;">도메인 복사</button>
    </div>
  `;
  box.classList.add('show');
  const copyBtn = document.getElementById('copyErrorHostBtn');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      copyToClipboard(host, `도메인(${host})을 복사했습니다!`);
    });
  }
}

function translateAuthError(err) {
  const code = err?.code || '';
  if (code === 'auth/operation-not-allowed') {
    return "이메일/비밀번호 로그인이 꺼져 있습니다. Firebase 콘솔(jjuny-3acdf) → Authentication → Sign-in method에서 '이메일/비밀번호'를 사용 설정해 주세요.";
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return '이메일 또는 비밀번호가 올바르지 않습니다.';
  }
  if (code === 'auth/email-already-in-use') return '이미 가입된 이메일입니다. 로그인 모드로 전환해 주세요.';
  if (code === 'auth/weak-password') return '비밀번호는 6자 이상으로 입력해 주세요.';
  if (code === 'auth/invalid-email') return '올바른 이메일 형식이 아닙니다.';
  if (code === 'auth/unauthorized-domain') return '승인되지 않은 도메인입니다. Firebase Authentication → 설정 → 승인된 도메인에 아래 현재 도메인을 추가해 주세요.';
  return '로그인 중 오류가 발생했습니다: ' + (err?.message || code);
}

document.getElementById('toggleAuthModeBtn').addEventListener('click', () => {
  isSignUpMode = !isSignUpMode;
  showAuthError('');
  document.getElementById('emailSubmitBtn').textContent = isSignUpMode ? '이메일로 회원가입' : '이메일로 로그인';
  document.getElementById('toggleAuthModeBtn').textContent = isSignUpMode
    ? '이미 계정이 있나요? 로그인으로 돌아가기'
    : '처음 오셨나요? 이메일로 새 계정 만들기';
});

document.getElementById('resetPasswordBtn').addEventListener('click', async () => {
  showAuthError('');
  const email = document.getElementById('authEmailInput').value.trim();
  if (!email) {
    showAuthError('비밀번호 재설정 메일을 받을 이메일 주소를 먼저 입력해 주세요.');
    document.getElementById('authEmailInput').focus();
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    showToast(`${email}로 비밀번호 재설정 메일을 보냈습니다.`);
  } catch (err) {
    showAuthError(translateAuthError(err));
  }
});

document.getElementById('emailAuthForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  showAuthError('');
  const email = document.getElementById('authEmailInput').value.trim();
  const pw = document.getElementById('authPasswordInput').value;
  const submitBtn = document.getElementById('emailSubmitBtn');
  submitBtn.disabled = true;
  try {
    if (isSignUpMode) {
      await createUserWithEmailAndPassword(auth, email, pw);
      showToast('회원가입 및 로그인 완료!');
    } else {
      await signInWithEmailAndPassword(auth, email, pw);
    }
  } catch (err) {
    showAuthError(translateAuthError(err));
  } finally {
    submitBtn.disabled = false;
  }
});

document.getElementById('backupBtn').addEventListener('click', () => {
  closeMobileSidebar();
  openBackupModal();
});

document.getElementById('logoutBtn').addEventListener('click', () => {
  openConfirmModal(
    '로그아웃할까요?',
    '로그아웃해도 모든 데이터는 Firebase에 안전하게 보관됩니다.',
    '로그아웃',
    'btn-danger',
    async () => {
      db.clearListeners();
      if (auth) await signOut(auth);
      // 화면(숨겨진 메뉴 포함)과 메모리에 이전 데이터가 남지 않도록 페이지를 새로 불러온다
      try { sessionStorage.setItem('tm_logged_out', '1'); } catch (e) { /* 무시 */ }
      window.location.reload();
    }
  );
});

function updateAccountUI(user) {
  const name = user.displayName || (user.email ? user.email.split('@')[0] : '트레이너');
  const email = user.email || '';
  document.getElementById('accountName').textContent = name;
  document.getElementById('accountEmail').textContent = email;

  const avatar = document.getElementById('accountAvatar');
  if (user.photoURL) {
    avatar.innerHTML = `<img src="${escapeHtml(user.photoURL)}" alt="프로필">`;
  } else {
    avatar.textContent = name.slice(0, 1).toUpperCase();
  }
}

// =========================================================================
// 8. ONLINE / OFFLINE & BOOTSTRAP
// =========================================================================
window.addEventListener('online', () => setSaveStatus('saved', '다시 연결됨'));
window.addEventListener('offline', () => setSaveStatus('offline', '오프라인 모드'));

function startAuthenticatedSession(user) {
  currentUser = user;
  db.setUser(user.uid);
  updateAccountUI(user);
  setSaveStatus('saved');

  document.getElementById('authLoading').classList.add('hidden');
  document.getElementById('authScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');

  let firstLoadHandled = false;

  db.subscribe(COLLECTIONS.workoutData, async (remoteData, meta) => {
    const activeEl = document.activeElement;
    const isTypingMemo = activeEl && activeEl.id === 'dayMemoTextarea';

    applyRemoteWorkoutState(remoteData);

    if (!isTypingMemo) {
      rerenderWorkoutSubtab();
    } else {
      updateWorkoutPeriodLabel();
    }

    // 처음 여는 기기에서 서버 응답 전(빈 캐시)에 "데이터 없음"으로 판단해 기본값을 저장하면
    // 서버의 실제 운동 데이터를 덮어쓸 수 있으므로, 캐시에서 온 "없음"은 서버 응답을 기다린다
    if (!firstLoadHandled && !meta.exists && meta.fromCache) return;

    if (!firstLoadHandled) {
      firstLoadHandled = true;
      if (!meta.exists) {
        const legacy = getLegacyLocalWorkoutData();
        if (legacy) {
          promptLegacyMigration(user.uid, false);
        } else {
          await db.save(COLLECTIONS.workoutData, state, 'main');
        }
      } else {
        promptLegacyMigration(user.uid, false);
      }
    }
  }, 'main');

  subscribeWorkplaceData();
  subscribeBackupMeta();
  subscribeMembersData();
  subscribeScheduleData();
  subscribeLedgerData();
  subscribeProfileData();
  subscribeTodoData();
  if (activeMenu === 'dashboard') renderDashboard();
}

function showLoginScreen() {
  currentUser = null;
  resetWorkoutInitialized();
  db.setUser(null);
  resetWorkplaceData();
  resetBackupState();
  resetMembersData();
  resetScheduleData();
  resetLedgerData();
  resetProfileData();
  resetTodoData();
  document.getElementById('authLoading').classList.add('hidden');
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('authScreen').classList.remove('hidden');
  try {
    if (sessionStorage.getItem('tm_logged_out')) {
      sessionStorage.removeItem('tm_logged_out');
      showToast('로그아웃되었습니다.');
    }
  } catch (e) { /* 무시 */ }
}

try {
  renderTopbarDate();
  applySidebarCollapseUI();
  updateTimerUI();
  initFirebaseServices();

  onAuthStateChanged(auth, (user) => {
    if (user) {
      startAuthenticatedSession(user);
    } else {
      showLoginScreen();
    }
  });
} catch (err) {
  console.error('[App Init Error]', err);
  showLoginScreen();
  showAuthError('앱 초기화 중 오류가 발생했습니다: ' + (err?.message || String(err)));
}


export { activeMenu, currentUser, switchMainMenu };
