// Fake Firebase Auth. Starts logged in unless localStorage.__fakeLoggedOut === '1'.
const USER = { uid: 'testuid', email: 'trainer@test.com', displayName: null, photoURL: null };
const cbs = [];
const state = { user: localStorage.getItem('__fakeLoggedOut') === '1' ? null : USER };
const emit = () => setTimeout(() => cbs.forEach(cb => cb(state.user)), 0);
export function getAuth() { return { get currentUser() { return state.user; } }; }
export const browserLocalPersistence = {};
export async function setPersistence() {}
export function onAuthStateChanged(auth, cb) { cbs.push(cb); setTimeout(() => cb(state.user), 10); return () => {}; }
export async function signInWithEmailAndPassword() { state.user = USER; localStorage.removeItem('__fakeLoggedOut'); emit(); return { user: USER }; }
export async function createUserWithEmailAndPassword() { return signInWithEmailAndPassword(); }
export async function signOut() { state.user = null; localStorage.setItem('__fakeLoggedOut', '1'); emit(); }
export async function sendPasswordResetEmail() {}
