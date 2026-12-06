// Firebase 설정 + 공통 저장 모듈(db)
// ※ FIREBASE_CONFIG 값은 절대 바꾸지 말 것 (jjuny-3acdf 프로젝트 전용)

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import { browserLocalPersistence, getAuth, setPersistence } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  setDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";
import { COLLECTIONS, SCHEMA_VERSIONS, generateId, normalizeRecord } from './constants.js';
import { openConfirmModal, setSaveStatus, showToast } from './ui.js';

// =========================================================================
// ★ 조현준님의 Firebase 설정값 (항상 jjuny-3acdf 프로젝트만 사용) ★
// =========================================================================
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyA7mIEFsudHNhXvNBwtgfSnCjhE0J2QZ9o",
  authDomain: "jjuny-3acdf.firebaseapp.com",
  projectId: "jjuny-3acdf",
  storageBucket: "jjuny-3acdf.firebasestorage.app",
  messagingSenderId: "962700599944",
  appId: "1:962700599944:web:e6c7f0df0927f0bb53753d",
  measurementId: "G-5P1T4J67Q4"
};

// =========================================================================
// 3. FIREBASE INITIALIZATION & UNIFIED STORAGE MODULE (db)
// =========================================================================
let firebaseApp = null;
let auth = null;
let firestore = null;

function initFirebaseServices() {
  firebaseApp = initializeApp(FIREBASE_CONFIG);
  auth = getAuth(firebaseApp);
  setPersistence(auth, browserLocalPersistence).catch(() => {});
  try {
    firestore = initializeFirestore(firebaseApp, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    });
  } catch (e) {
    firestore = getFirestore(firebaseApp);
  }
}

const db = {
  uid: null,
  unsubscribers: [],
  pendingWrites: 0,

  setUser(uid) {
    this.clearListeners();
    this.uid = uid;
  },

  clearListeners() {
    this.unsubscribers.forEach(unsub => {
      try { unsub(); } catch (e) {}
    });
    this.unsubscribers = [];
  },

  _colRef(collectionName) {
    if (!firestore || !this.uid) throw new Error('로그인이 필요합니다.');
    return collection(firestore, 'users', this.uid, collectionName);
  },

  _docRef(collectionName, docId) {
    if (!firestore || !this.uid) throw new Error('로그인이 필요합니다.');
    return doc(firestore, 'users', this.uid, collectionName, docId);
  },

  _beginWrite() {
    this.pendingWrites++;
    setSaveStatus('saving');
  },

  _endWrite(ok) {
    this.pendingWrites = Math.max(0, this.pendingWrites - 1);
    if (!ok) {
      setSaveStatus('error');
      return;
    }
    if (this.pendingWrites === 0) {
      setSaveStatus('saved');
    }
  },

  async load(collectionName, docId = null) {
    if (docId) {
      const snap = await getDoc(this._docRef(collectionName, docId));
      if (!snap.exists()) return null;
      return normalizeRecord(collectionName, snap.data(), snap.id);
    }
    const snap = await getDocs(this._colRef(collectionName));
    return snap.docs.map(d => normalizeRecord(collectionName, d.data(), d.id));
  },

  async save(collectionName, data, docId = null) {
    const now = Date.now();
    const id = docId || data.id || generateId(collectionName);
    const normalized = normalizeRecord(collectionName, {
      ...data,
      id,
      createdAt: data.createdAt || now,
      updatedAt: now
    }, id);

    this._beginWrite();
    try {
      await setDoc(this._docRef(collectionName, id), normalized);
      this._endWrite(true);
      return normalized;
    } catch (err) {
      console.error('[db.save error]', collectionName, id, err);
      this._endWrite(false);
      showToast('저장에 실패했습니다. 네트워크나 권한을 확인해 주세요.');
      throw err;
    }
  },

  async remove(collectionName, docId) {
    this._beginWrite();
    try {
      await deleteDoc(this._docRef(collectionName, docId));
      this._endWrite(true);
    } catch (err) {
      console.error('[db.remove error]', collectionName, docId, err);
      this._endWrite(false);
      showToast('삭제에 실패했습니다.');
      throw err;
    }
  },

  async batchWrite(operations) {
    if (!firestore || !this.uid) throw new Error('로그인이 필요합니다.');
    const batch = writeBatch(firestore);
    const now = Date.now();
    operations.forEach(op => {
      const id = op.id || op.data?.id || generateId(op.collection);
      const ref = this._docRef(op.collection, id);
      if (op.type === 'remove') {
        batch.delete(ref);
      } else {
        const payload = normalizeRecord(op.collection, {
          ...op.data,
          id,
          createdAt: op.data?.createdAt || now,
          updatedAt: now
        }, id);
        batch.set(ref, payload);
      }
    });

    this._beginWrite();
    try {
      await batch.commit();
      this._endWrite(true);
    } catch (err) {
      console.error('[db.batchWrite error]', err);
      this._endWrite(false);
      showToast('일괄 저장에 실패했습니다.');
      throw err;
    }
  },

  // onError(선택): 불러오기에 실패했을 때 화면에 안내를 띄우고 싶을 때 사용
  subscribe(collectionName, callback, docId = null, onError = null) {
    const targetRef = docId ? this._docRef(collectionName, docId) : this._colRef(collectionName);
    const unsub = onSnapshot(
      targetRef,
      (snap) => {
        if (docId) {
          const data = snap.exists() ? normalizeRecord(collectionName, snap.data(), snap.id) : null;
          callback(data, { exists: snap.exists(), hasPendingWrites: snap.metadata.hasPendingWrites, fromCache: snap.metadata.fromCache });
        } else {
          const list = snap.docs.map(d => normalizeRecord(collectionName, d.data(), d.id));
          callback(list, { hasPendingWrites: snap.metadata.hasPendingWrites, fromCache: snap.metadata.fromCache });
        }
      },
      (err) => {
        console.error('[db.subscribe error]', collectionName, err);
        setSaveStatus('error', '동기화 오류');
        if (onError) onError(err);
      }
    );
    this.unsubscribers.push(unsub);
    return unsub;
  },

  // ---------- 조건으로 일부만 불러오기 (읽기 횟수 절약용) ----------
  // filters 예: [['date', '>=', '2026-10-01'], ['date', '<', '2026-11-01']]
  _queryRef(collectionName, filters) {
    return query(this._colRef(collectionName), ...filters.map(([field, op, value]) => where(field, op, value)));
  },

  async loadWhere(collectionName, filters) {
    const snap = await getDocs(this._queryRef(collectionName, filters));
    return snap.docs.map(d => normalizeRecord(collectionName, d.data(), d.id));
  },

  subscribeWhere(collectionName, filters, callback) {
    const unsub = onSnapshot(
      this._queryRef(collectionName, filters),
      (snap) => {
        const list = snap.docs.map(d => normalizeRecord(collectionName, d.data(), d.id));
        callback(list, { hasPendingWrites: snap.metadata.hasPendingWrites, fromCache: snap.metadata.fromCache });
      },
      (err) => {
        console.error('[db.subscribeWhere error]', collectionName, filters, err);
        setSaveStatus('error', '동기화 오류');
      }
    );
    this.unsubscribers.push(unsub);
    return unsub;
  }
};

window.TrainerApp = { db, COLLECTIONS, SCHEMA_VERSIONS, showToast, openConfirmModal };


export { auth, db, initFirebaseServices };
