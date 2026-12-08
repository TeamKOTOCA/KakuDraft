/* ===================================================================
 *  KakuDraft - app-auth.js
 *  認証とサーバーAPI通信 (OAuth / 簡易ログイン / SQLite状態保存)
 * =================================================================== */

/** 現在のログインユーザー */
let currentUser = null; // { id, username, isAdmin }
let oauthToken = null;

/** fetch して JSON を返すヘルパー */
async function apiFetch(path, { method = 'GET', body, headers = {} } = {}) {
    const opts = {
        method,
        headers: { Accept: 'application/json', ...headers }
    };
    if (body !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    let data;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
        const err = new Error(data && data.error ? data.error : `HTTP ${res.status}`);
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data;
}

/** ログイン状態を確認し、currentUser を設定する */
async function loadSession() {
    try {
        const me = await apiFetch('/api/me');
        if (me.authenticated && me.user) {
            currentUser = me.user;
            return true;
        }
    } catch (e) {
        // 未ログイン等
    }
    currentUser = null;
    return false;
}

/** ログアウト */
async function logout() {
    try { await apiFetch('/auth/logout', { method: 'POST' }); } catch {}
    currentUser = null;
    oauthToken = null;
    location.href = '/login';
}

/** サーバーからユーザー状態を読み込む */
async function loadServerState() {
    const data = await apiFetch('/api/state');
    return data && data.state ? data.state : null;
}

/** サーバーにユーザー状態を保存する */
async function saveServerState(state) {
    await apiFetch('/api/state', { method: 'PUT', body: { state } });
}

window.currentUser = currentUser;
window.apiFetch = apiFetch;
window.loadSession = loadSession;
window.logout = logout;
window.loadServerState = loadServerState;
window.saveServerState = saveServerState;
