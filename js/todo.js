// 할 일 메모 메뉴 — 생각날 때 한 줄로 적어두는 가벼운 메모
// 기능: 추가(엔터 또는 추가 버튼), 완료 체크, 삭제만. (수정·카테고리·마감일·알림 없음)
// 저장: users/{uid}/todos/{id} — 기존 보안 규칙(users/{userId}/{document=**}, 본인만)이 그대로 적용됨
// 메모는 개수가 적어 전체 구독

import { COLLECTIONS, generateId } from './constants.js';
import { emitDataChanged, escapeHtml, openConfirmModal, showToast } from './ui.js';
import { db } from './firebase.js';
import { activeMenu } from './app.js';

const TODO_MAX_LEN = 200;
const tdData = { list: [], loaded: false, error: '' };

function tdOnChange() {
  if (activeMenu === 'todo') renderTodoMenu();
  emitDataChanged();
}

function showTodoError(msg) {
  tdData.error = msg;
  if (activeMenu === 'todo') renderTodoMenu();
}

// ---------- 데이터 ----------
function subscribeTodoData() {
  db.subscribe(COLLECTIONS.todos, (list) => {
    tdData.list = list;
    tdData.loaded = true;
    tdData.error = '';
    tdOnChange();
  }, null, () => showTodoError('메모를 불러오지 못했어요. 인터넷 연결을 확인한 뒤 새로고침해 주세요.'));
}

function resetTodoData() {
  tdData.list = [];
  tdData.loaded = false;
  tdData.error = '';
}

function addTodo(text) {
  const t = text.trim();
  if (!t) return false;
  const id = generateId(COLLECTIONS.todos);
  db.save(COLLECTIONS.todos, { id, text: t.slice(0, TODO_MAX_LEN), done: false, doneAt: 0 }, id)
    .catch(() => showTodoError('메모를 저장하지 못했어요. 인터넷 연결을 확인해 주세요.'));
  return true;
}

function toggleTodo(id) {
  const item = tdData.list.find(x => x.id === id);
  if (!item) return;
  const done = !item.done;
  db.save(COLLECTIONS.todos, { ...item, done, doneAt: done ? Date.now() : 0 }, id)
    .catch(() => showTodoError('변경 내용을 저장하지 못했어요. 인터넷 연결을 확인해 주세요.'));
}

function deleteTodo(id) {
  const item = tdData.list.find(x => x.id === id);
  if (!item) return;
  openConfirmModal('메모를 삭제할까요?', `"${item.text}"\n삭제하면 되돌릴 수 없습니다.`, '삭제', 'btn-danger', () => {
    db.remove(COLLECTIONS.todos, id).catch(() => showTodoError('메모를 삭제하지 못했어요. 인터넷 연결을 확인해 주세요.'));
  });
}

// ---------- 화면 ----------
function sortedTodos() {
  // 안 한 일 먼저(최근 추가 순), 완료한 일은 아래(최근 완료 순)
  const open = tdData.list.filter(x => !x.done).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const done = tdData.list.filter(x => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  return [...open, ...done];
}

function listHtml() {
  if (!tdData.loaded) return tdData.error ? '' : '<div class="td-empty">메모를 불러오는 중…</div>';
  const items = sortedTodos();
  if (!items.length) return '<div class="td-empty">아직 메모가 없어요. 할 일이 생각나면 위에 적어 보세요.</div>';
  return `<ul class="td-list">${items.map(x => `
    <li class="td-item ${x.done ? 'done' : ''}">
      <label class="td-check">
        <input type="checkbox" data-td-toggle="${escapeHtml(x.id)}" ${x.done ? 'checked' : ''} aria-label="완료 체크">
        <span class="td-text">${escapeHtml(x.text)}</span>
      </label>
      <button type="button" class="btn btn-ghost btn-sm td-del" data-td-delete="${escapeHtml(x.id)}" aria-label="메모 삭제">✕</button>
    </li>`).join('')}</ul>`;
}

function renderTodoMenu() {
  const root = document.getElementById('tdRoot');
  if (!root) return;
  const input = document.getElementById('tdInput');
  const keepValue = input ? input.value : '';
  const hadFocus = input && document.activeElement === input;
  root.innerHTML = `
    <div class="card td-card">
      <form class="td-form" id="tdForm" autocomplete="off">
        <input type="text" id="tdInput" class="input" maxlength="${TODO_MAX_LEN}" placeholder="할 일을 한 줄로 적고 엔터" aria-label="할 일 입력">
        <button type="submit" class="btn btn-primary">추가</button>
      </form>
      ${tdData.error ? `<div class="td-error" role="alert">${escapeHtml(tdData.error)}</div>` : ''}
      ${listHtml()}
    </div>`;
  const newInput = document.getElementById('tdInput');
  newInput.value = keepValue;
  if (hadFocus) newInput.focus();
}

// ---------- 이벤트 ----------
const view = document.getElementById('view-todo');
view.addEventListener('submit', (e) => {
  if (e.target.id !== 'tdForm') return;
  e.preventDefault();
  const input = document.getElementById('tdInput');
  if (!addTodo(input.value)) { showToast('할 일을 입력해 주세요.'); input.focus(); return; }
  input.value = '';
  input.focus();
});
view.addEventListener('change', (e) => {
  const cb = e.target.closest('[data-td-toggle]');
  if (cb) toggleTodo(cb.dataset.tdToggle);
});
view.addEventListener('click', (e) => {
  const del = e.target.closest('[data-td-delete]');
  if (del) deleteTodo(del.dataset.tdDelete);
});

export { renderTodoMenu, resetTodoData, subscribeTodoData };
