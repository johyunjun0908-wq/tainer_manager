// 공통 화면 도우미 (확인 창, 토스트, 저장 상태, 날짜, 복사)


// =========================================================================
// 2. COMMON UI HELPERS (Modal, Toast, Save Status, Date, Clipboard)
// =========================================================================
function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2500);
}

function openConfirmModal(title, desc, confirmLabel, confirmClass, onConfirm, cancelLabel = '취소', onCancel = null) {
  const backdrop = document.getElementById('modalBackdrop');
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalDesc').textContent = desc;
  const actions = document.getElementById('modalActions');
  actions.innerHTML = '';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-secondary btn-sm';
  cancelBtn.textContent = cancelLabel;
  cancelBtn.addEventListener('click', () => {
    closeModal();
    if (onCancel) onCancel();
  });

  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.className = `btn btn-sm ${confirmClass || 'btn-primary'}`;
  okBtn.textContent = confirmLabel || '확인';
  okBtn.addEventListener('click', () => {
    closeModal();
    if (onConfirm) onConfirm();
  });

  actions.appendChild(cancelBtn);
  actions.appendChild(okBtn);
  backdrop.classList.add('open');
}

function closeModal() {
  document.getElementById('modalBackdrop')?.classList.remove('open');
}

document.getElementById('modalBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modalBackdrop') closeModal();
});

function setSaveStatus(status, customText = '') {
  const pill = document.getElementById('saveStatusPill');
  const txt = document.getElementById('saveStatusText');
  if (!pill || !txt) return;
  pill.classList.remove('saving', 'saved', 'offline', 'error');

  if (!navigator.onLine && status !== 'error') {
    pill.classList.add('offline');
    txt.textContent = customText || '오프라인 저장됨';
    return;
  }
  if (status === 'saving') {
    pill.classList.add('saving');
    txt.textContent = customText || '저장 중...';
  } else if (status === 'error') {
    pill.classList.add('error');
    txt.textContent = customText || '저장 실패';
  } else {
    pill.classList.add('saved');
    txt.textContent = customText || '저장 완료';
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseDateStr(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function todayStr() { return formatDateStr(new Date()); }

function getKoreanDow(dateStr) {
  return ['일', '월', '화', '수', '목', '금', '토'][parseDateStr(dateStr).getDay()];
}

function daysBetween(d1Str, d2Str) {
  return Math.floor((parseDateStr(d2Str) - parseDateStr(d1Str)) / 86400000);
}

function copyToClipboard(text, successMsg) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) {
      showToast(successMsg);
      return;
    }
  } catch (e) {}
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => showToast(successMsg))
      .catch(() => showToast('복사에 실패했습니다. 직접 선택해 복사해 주세요.'));
  } else {
    showToast('복사에 실패했습니다. 직접 선택해 복사해 주세요.');
  }
}

function renderTopbarDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const dow = ['일', '월', '화', '수', '목', '금', '토'][now.getDay()];
  const el = document.getElementById('topbarDate');
  if (el) el.textContent = `${y}년 ${m}월 ${d}일 (${dow})`;
}


// ---------- 폼 모달 ----------
function openFormModal({ title, bodyHtml, actions, onMount }) {
  document.getElementById('formModalTitle').textContent = title;
  const body = document.getElementById('formModalBody');
  body.innerHTML = bodyHtml;
  const actEl = document.getElementById('formModalActions');
  actEl.innerHTML = '';
  (actions || []).forEach(a => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn btn-sm ${a.className || 'btn-secondary'}`;
    b.textContent = a.label;
    if (a.alignLeft) b.style.marginRight = 'auto';
    b.addEventListener('click', () => { if (a.onClick) a.onClick(b); });
    actEl.appendChild(b);
  });
  document.getElementById('formModalBackdrop').classList.add('open');
  body.parentElement.scrollTop = 0;
  if (onMount) onMount(body);
}

// ---------- 데이터 변경 알림 (대시보드가 다른 메뉴가 이미 불러온 데이터를 다시 그리는 데 사용) ----------
const dataChangeListeners = [];
let dataChangeTimer = null;
function onDataChanged(fn) { dataChangeListeners.push(fn); }
function emitDataChanged() {
  clearTimeout(dataChangeTimer);
  dataChangeTimer = setTimeout(() => dataChangeListeners.forEach(fn => { try { fn(); } catch (e) { console.error('[data listener]', e); } }), 120);
}

function closeFormModal() {
  document.getElementById('formModalBackdrop')?.classList.remove('open');
}

document.getElementById('formModalCloseBtn').addEventListener('click', closeFormModal);

export {
  closeFormModal,
  emitDataChanged,
  onDataChanged,
  openFormModal,
  copyToClipboard,
  daysBetween,
  escapeHtml,
  formatDateStr,
  getKoreanDow,
  openConfirmModal,
  parseDateStr,
  renderTopbarDate,
  setSaveStatus,
  showToast,
  todayStr
};
