// In-memory fake of the Firestore v10 modular API (only what the app uses). Test use only.
const KEY = '__fakefs';
let store = {};
try { store = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { store = {}; }
const persist = () => localStorage.setItem(KEY, JSON.stringify(store));
const listeners = new Set();
window.__fakeReads = { total: 0, byCol: {}, log: [] };
window.__fakeStore = () => store;
const countRead = (col, n, how) => {
  window.__fakeReads.total += n;
  window.__fakeReads.byCol[col] = (window.__fakeReads.byCol[col] || 0) + n;
  window.__fakeReads.log.push(`${how} ${col} ${n}`);
};

export function initializeFirestore() { return { fake: true }; }
export function getFirestore() { return { fake: true }; }
export function persistentLocalCache() { return {}; }
export function persistentMultipleTabManager() { return {}; }
export function doc(fs, ...segs) { return { kind: 'doc', path: segs.join('/'), id: segs[segs.length - 1], col: segs[segs.length - 2] }; }
export function collection(fs, ...segs) { return { kind: 'col', path: segs.join('/'), col: segs[segs.length - 1], filters: [] }; }
export function where(field, op, value) { return { field, op, value }; }
export function query(ref, ...filters) { return { ...ref, filters: [...ref.filters, ...filters] }; }

const clone = (x) => JSON.parse(JSON.stringify(x));
function match(data, f) {
  const v = data[f.field];
  if (v === undefined) return false;
  switch (f.op) {
    case '==': return v === f.value;
    case '>=': return v >= f.value;
    case '<': return v < f.value;
    case '<=': return v <= f.value;
    case '>': return v > f.value;
    default: throw new Error('op ' + f.op);
  }
}
function colDocs(ref) {
  const prefix = ref.path + '/';
  return Object.keys(store)
    .filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
    .filter(p => ref.filters.every(f => match(store[p], f)))
    .sort()
    .map(p => ({ id: p.slice(prefix.length), _d: store[p], data() { return clone(this._d); } }));
}
const meta = { hasPendingWrites: false, fromCache: false };
function docSnap(ref) {
  const d = store[ref.path];
  return { id: ref.id, exists: () => d !== undefined, data: () => (d === undefined ? undefined : clone(d)), metadata: meta };
}
export async function getDoc(ref) { countRead(ref.col, 1, 'getDoc'); return docSnap(ref); }
export async function getDocs(ref) { const docs = colDocs(ref); countRead(ref.col, Math.max(1, docs.length), 'getDocs'); return { docs, metadata: meta }; }

function fire(l, initial) {
  if (l.ref.kind === 'doc') {
    if (!initial && l.last === JSON.stringify(store[l.ref.path])) return;
    l.last = JSON.stringify(store[l.ref.path]);
    countRead(l.ref.col, 1, initial ? 'listen' : 'change');
    l.cb(docSnap(l.ref));
  } else {
    const docs = colDocs(l.ref);
    const sig = JSON.stringify(docs.map(d => [d.id, d._d]));
    if (!initial && l.last === sig) return;
    const prev = l.lastIds || new Map();
    const changed = initial ? Math.max(1, docs.length) : docs.filter(d => JSON.stringify(d._d) !== prev.get(d.id)).length + [...prev.keys()].filter(id => !docs.some(d => d.id === id)).length;
    l.last = sig;
    l.lastIds = new Map(docs.map(d => [d.id, JSON.stringify(d._d)]));
    countRead(l.ref.col, changed, initial ? 'listen' : 'change');
    l.cb({ docs, metadata: meta });
  }
}
function notify() { setTimeout(() => listeners.forEach(l => { if (l.started) fire(l, false); }), 0); }
// 실패 흉내: localStorage.__fakeFailCol = '컬렉션 이름' → 그 컬렉션 구독·저장 실패
const failCol = () => localStorage.getItem('__fakeFailCol') || '';
export function onSnapshot(ref, cb, errCb) {
  if (failCol() && ref.col === failCol()) {
    setTimeout(() => errCb && errCb(new Error('permission-denied (fake)')), 5);
    return () => {};
  }
  const l = { ref, cb, errCb };
  listeners.add(l);
  // 새 기기 흉내: 처음엔 빈 캐시에서 "문서 없음"(fromCache) → 잠시 뒤 서버 응답
  if (ref.kind === 'doc' && localStorage.getItem('__fakeCacheFirst') === '1') {
    setTimeout(() => {
      if (!listeners.has(l)) return;
      cb({ id: ref.id, exists: () => false, data: () => undefined, metadata: { hasPendingWrites: false, fromCache: true } });
      setTimeout(() => { if (listeners.has(l)) { l.started = true; fire(l, true); } }, 400);
    }, 5);
    return () => listeners.delete(l);
  }
  setTimeout(() => { if (listeners.has(l)) { l.started = true; fire(l, true); } }, 5);
  return () => listeners.delete(l);
}

// 다른 기기 흉내: 같은 브라우저의 다른 탭(페이지)이 저장하면 이 탭에도 반영
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  try { store = JSON.parse(e.newValue || '{}'); } catch (err) { return; }
  notify();
});
export async function setDoc(ref, data) {
  if (failCol() && ref.col === failCol()) throw new Error('unavailable (fake)'); store[ref.path] = clone(data); persist(); notify(); }
export async function deleteDoc(ref) { delete store[ref.path]; persist(); notify(); }
export function writeBatch() {
  const ops = [];
  return {
    set(ref, data) { ops.push(() => { store[ref.path] = clone(data); }); },
    delete(ref) { ops.push(() => { delete store[ref.path]; }); },
    async commit() { ops.forEach(f => f()); persist(); notify(); }
  };
}
