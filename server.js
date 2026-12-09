/* ===================================================================
 *  KakuDraft - Node.js サーバー (Express + sql.js / SQLite)
 *  - OAuth 2.0 認可コードフロー (.env でプロバイダ設定)
 *  - ユーザーごとの執筆状態を SQLite に保存 (GitHub 連携を廃止)
 *  - /admin 管理パネル (ADMIN_USERNAME で指定したユーザーのみ)
 *  - セルフホスト対応
 * =================================================================== */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');
const SQL = require('sql.js');

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const NODE_ENV = process.env.NODE_ENV || 'development';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const DATABASE_FILE = process.env.DATABASE_FILE || './data/kakudraft.sqlite';
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;

// ---- OAuth 2.0 設定 (.env) ----
const OAUTH_ENABLED = process.env.OAUTH_ENABLED === 'true';
const OAUTH_PROVIDER = process.env.OAUTH_PROVIDER || 'generic';
const OAUTH_CLIENT_ID = process.env.OAUTH_CLIENT_ID || '';
const OAUTH_CLIENT_SECRET = process.env.OAUTH_CLIENT_SECRET || '';
const OAUTH_SCOPE = process.env.OAUTH_SCOPE || 'openid profile email';
const OAUTH_AUTHORIZATION_URL = process.env.OAUTH_AUTHORIZATION_URL || '';
const OAUTH_TOKEN_URL = process.env.OAUTH_TOKEN_URL || '';
const OAUTH_USERINFO_URL = process.env.OAUTH_USERINFO_URL || '';
const OAUTH_CALLBACK_PATH = process.env.OAUTH_CALLBACK_PATH || '/auth/oauth/callback';

// データディレクトリ作成
const dataDir = path.dirname(DATABASE_FILE);
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

// ---- sql.js / SQLite ----
let db;
async function initDb() {
    const SQLModule = await SQL();
    let buf = null;
    if (fs.existsSync(DATABASE_FILE)) buf = fs.readFileSync(DATABASE_FILE);
    db = new SQLModule.Database(buf);
    db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            provider TEXT,
            provider_id TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS user_state (
            user_id INTEGER PRIMARY KEY,
            state_json TEXT NOT NULL DEFAULT '{}',
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
}

// sql.js ヘルパー（stmt.get() は値配列を返すため、列名は呼び出し側で明示）
function queryRow(sql, params, columns) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    let row = null;
    if (stmt.step()) {
        const v = stmt.get();
        row = {};
        columns.forEach((c, i) => { row[c] = v[i]; });
    }
    stmt.free();
    return row;
}
function queryRows(sql, params, columns) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const out = [];
    while (stmt.step()) {
        const v = stmt.get();
        const row = {};
        columns.forEach((c, i) => { row[c] = v[i]; });
        out.push(row);
    }
    stmt.free();
    return out;
}
function run(sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    stmt.step();
    stmt.free();
}

const insertUser = (username, provider, providerId) => {
    run('INSERT INTO users (username, provider, provider_id) VALUES (?, ?, ?)', [username, provider || null, providerId || null]);
    return findUserByUsername(username);
};
const findUserByUsername = (username) => queryRow(
    'SELECT id, username, provider, provider_id FROM users WHERE username = ?',
    [username], ['id', 'username', 'provider', 'provider_id']
);
const findUserById = (id) => queryRow(
    'SELECT id, username, provider, provider_id FROM users WHERE id = ?',
    [id], ['id', 'username', 'provider', 'provider_id']
);
const findUserByProvider = (provider, providerId) => queryRow(
    'SELECT id, username, provider, provider_id FROM users WHERE provider = ? AND provider_id = ?',
    [provider, providerId], ['id', 'username', 'provider', 'provider_id']
);
const updateUserProvider = (id, provider, providerId) =>
    run('UPDATE users SET provider = ?, provider_id = ? WHERE id = ?', [provider, providerId, id]);
const findState = (userId) => queryRow(
    'SELECT state_json FROM user_state WHERE user_id = ?', [userId], ['state_json']
);
const upsertState = (userId, stateJson) => {
    run(`INSERT INTO user_state (user_id, state_json, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id) DO UPDATE SET state_json = excluded.state_json, updated_at = CURRENT_TIMESTAMP`, [userId, stateJson]);
};
const deleteUser = (id) => run('DELETE FROM users WHERE id = ?', [id]);
const deleteState = (userId) => run('DELETE FROM user_state WHERE user_id = ?', [userId]);
const countUsers = () => queryRow('SELECT COUNT(*) AS c FROM users', [], ['c']);
const listUsers = () => queryRows(
    'SELECT id, username, provider, provider_id, created_at FROM users ORDER BY created_at DESC',
    [], ['id', 'username', 'provider', 'provider_id', 'created_at']
);
const getUserStateUpdatedAt = (userId) => queryRow(
    'SELECT updated_at FROM user_state WHERE user_id = ?', [userId], ['updated_at']
);

// 自動保存 (5秒ごと + プロセス終了時)
function persistDb() {
    try { fs.writeFileSync(DATABASE_FILE, db.export()); } catch (e) { console.error('DB persist error:', e); }
}
setInterval(persistDb, 5000);
process.on('beforeExit', persistDb);
process.on('exit', persistDb);

/** ユーザー取得または作成 */
function getOrCreateUser(username, { provider, providerId } = {}) {
    let user = findUserByUsername(username);
    if (!user) {
        user = insertUser(username, provider || null, providerId || null);
    } else if (provider) {
        updateUserProvider(user.id, provider, providerId);
        user = { ...user, provider, provider_id: providerId };
    }
    return user;
}

/** ユーザー状態を取得 */
function getUserState(userId) {
    const row = findState(userId);
    if (!row) return null;
    try { return JSON.parse(row.state_json); } catch { return null; }
}

/** ユーザー状態を保存 */
function saveUserState(userId, stateJson) {
    upsertState(userId, stateJson);
}

/* ============================ ミドルウェア ============================ */
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true }));
app.set('trust proxy', NODE_ENV === 'production');

app.use(session({
    name: 'kakudraft.sid',
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: NODE_ENV === 'production',
        maxAge: 1000 * 60 * 60 * 24 * 14
    }
}));

/** 認証必須 */
function requireAuth(req, res, next) {
    if (!req.session.userId) {
        if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'not authenticated' });
        return res.redirect('/login');
    }
    next();
}

function currentUser(req) {
    if (!req.session.userId) return null;
    const u = findUserByUsername(req.session.username);
    return u || { id: req.session.userId, username: req.session.username };
}

function isAdmin(username) {
    return username === ADMIN_USERNAME;
}

function escapeHtml(t) { return (t || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* ============================ 認証ルート ============================ */

app.get('/login', (req, res) => {
    if (req.session.userId) return res.redirect('/');
    const base = PUBLIC_BASE_URL.replace(/\/$/, '');
    const callbackUrl = new URL(OAUTH_CALLBACK_PATH, base).toString();

    if (OAUTH_ENABLED && OAUTH_AUTHORIZATION_URL && OAUTH_CLIENT_ID) {
        const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
        req.session.oauthState = state;
        const params = new URLSearchParams({
            client_id: OAUTH_CLIENT_ID,
            redirect_uri: callbackUrl,
            response_type: 'code',
            scope: OAUTH_SCOPE,
            state
        });
        return res.redirect(`${OAUTH_AUTHORIZATION_URL}?${params}`);
    }

    res.send(`<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>KakuDraft ログイン</title>
<link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet">
<style>
:root{--bg:#fcfaf2;--text:#333;--border:#000;--panel:#fff;--input-bg:#fff;--ui-font:system-ui,-apple-system,'Segoe UI',sans-serif}
body{margin:0;font-family:var(--ui-font);background:var(--bg);color:var(--text);display:flex;flex-direction:column;align-items:center;justify-content:center;height:100dvh}
.login-card{width:min(90vw,360px);border:1px solid var(--border);padding:24px;box-sizing:border-box}
.login-card h1{margin:0 0 20px 0;font-size:20px;display:flex;align-items:center;gap:10px}
.login-card .material-icons{font-size:24px}
.login-form{display:flex;flex-direction:column;gap:10px}
.login-form label{display:flex;flex-direction:column;gap:4px;font-size:12px}
.login-form input{padding:8px 10px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);font-size:12px;border-radius:0}
.login-form button{min-height:36px;border:1px solid var(--border);background:var(--input-bg);color:var(--text);cursor:pointer;font-size:12px;border-radius:0;padding:0 12px}
.login-form button:hover{background:#e0e0e0}
.hint{font-size:11px;color:#666;margin-top:16px;line-height:1.5}
.hint b{color:var(--text)}
</style></head>
<body>
<div class="login-card">
  <h1><span class="material-icons">edit</span>KakuDraft</h1>
  <form class="login-form" method="post" action="/login/simple">
    <label>ユーザー名<input name="username" value="${escapeHtml(ADMIN_USERNAME)}" required></label>
    <button type="submit">ログイン</button>
  </form>
  <p class="hint">管理者ユーザー: <b>${escapeHtml(ADMIN_USERNAME)}</b>（.env の ADMIN_USERNAME で変更可）<br>OAuth を使うには .env で設定してください。</p>
</div>
</body></html>`);
});

app.post('/login/simple', (req, res) => {
    const username = (req.body.username || '').trim();
    if (!username) return res.redirect('/login');
    const user = getOrCreateUser(username);
    req.session.userId = user.id;
    req.session.username = user.username;
    req.session.isAdmin = isAdmin(user.username);
    res.redirect('/');
});

app.get(OAUTH_CALLBACK_PATH, async (req, res) => {
    if (!OAUTH_ENABLED) return res.redirect('/login');
    const { code, state, error } = req.query;
    if (error) return res.send(`<html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>KakuDraft エラー</title><link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet"><style>:root{--bg:#fcfaf2;--text:#333;--border:#000;--panel:#fff;--input-bg:#fff;--ui-font:system-ui,-apple-system,'Segoe UI',sans-serif}body{margin:0;font-family:var(--ui-font);background:var(--bg);color:var(--text);display:flex;flex-direction:column;align-items:center;justify-content:center;height:100dvh}.card{width:min(90vw,420px);border:1px solid var(--border);padding:24px;box-sizing:border-box}.card h2{margin:0 0 16px 0;font-size:16px;display:flex;align-items:center;gap:8px}.card .material-icons{font-size:24px;color:#c62828}.err{font-size:12px;color:#666;margin-bottom:16px;word-break:break-all}</style></head><body><div class="card"><h2><span class="material-icons">error</span>OAuth エラー</h2><div class="err">${escapeHtml(error)}</div><button onclick="location.href='/login'">ログイン画面へ戻る</button></div></body></html>`);
    if (!code || !state || state !== req.session.oauthState) {
        return res.status(400).send(`<html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>KakuDraft エラー</title><link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet"><style>:root{--bg:#fcfaf2;--text:#333;--border:#000;--panel:#fff;--input-bg:#fff;--ui-font:system-ui,-apple-system,'Segoe UI',sans-serif}body{margin:0;font-family:var(--ui-font);background:var(--bg);color:var(--text);display:flex;flex-direction:column;align-items:center;justify-content:center;height:100dvh}.card{width:min(90vw,420px);border:1px solid var(--border);padding:24px;box-sizing:border-box}.card h2{margin:0 0 16px 0;font-size:16px;display:flex;align-items:center;gap:8px}.card .material-icons{font-size:24px;color:#c62828}.err{font-size:12px;color:#666;margin-bottom:16px;word-break:break-all}</style></head><body><div class="card"><h2><span class="material-icons">error</span>不正なリクエストです</h2><div class="err">認可コードまたは state が不正です。</div><button onclick="location.href='/login'">ログイン画面へ戻る</button></div></body></html>`);
    }

    try {
        const tokenRes = await fetch(OAUTH_TOKEN_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: new URLSearchParams({
                grant_type: 'authorization_code',
                code,
                redirect_uri: new URL(OAUTH_CALLBACK_PATH, PUBLIC_BASE_URL.replace(/\/$/, '')).toString(),
                client_id: OAUTH_CLIENT_ID,
                client_secret: OAUTH_CLIENT_SECRET
            })
        });
        if (!tokenRes.ok) throw new Error('トークン取得に失敗しました');
        const tokenData = await tokenRes.json();
        const accessToken = tokenData.access_token;
        if (!accessToken) throw new Error('アクセストークンが取得できませんでした');

        let username = '', userInfo = {};
        if (OAUTH_USERINFO_URL) {
            const userRes = await fetch(OAUTH_USERINFO_URL, {
                headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
            });
            if (!userRes.ok) throw new Error('ユーザ情報の取得に失敗しました');
            userInfo = await userRes.json();
        }
        username = userInfo.login || userInfo.username || userInfo.email || userInfo.name || userInfo.sub || '';
        if (!username) throw new Error('ユーザー名を特定できませんでした');

        const user = getOrCreateUser(username, { provider: OAUTH_PROVIDER, providerId: userInfo.sub || userInfo.id || username });
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.isAdmin = isAdmin(user.username);
        req.session.oauthToken = accessToken;
        delete req.session.oauthState;
        res.redirect('/');
    } catch (err) {
        console.error('OAuth callback error:', err);
        res.status(500).send(`<html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>KakuDraft エラー</title><link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet"><style>:root{--bg:#fcfaf2;--text:#333;--border:#000;--panel:#fff;--input-bg:#fff;--ui-font:system-ui,-apple-system,'Segoe UI',sans-serif}body{margin:0;font-family:var(--ui-font);background:var(--bg);color:var(--text);display:flex;flex-direction:column;align-items:center;justify-content:center;height:100dvh}.card{width:min(90vw,420px);border:1px solid var(--border);padding:24px;box-sizing:border-box}.card h2{margin:0 0 16px 0;font-size:16px;display:flex;align-items:center;gap:8px}.card .material-icons{font-size:24px;color:#c62828}.err{font-size:12px;color:#666;margin-bottom:16px;word-break:break-all}</style></head><body><div class="card"><h2><span class="material-icons">error</span>ログインに失敗しました</h2><div class="err">${escapeHtml(err.message)}</div><button onclick="location.href='/login'">ログイン画面へ戻る</button></div></body></html>`);
    }
});

app.post('/auth/logout', (req, res) => {
    req.session.destroy(() => {
        res.clearCookie('kakudraft.sid');
        res.json({ ok: true });
    });
});

app.get('/auth/logout', (req, res) => {
    req.session.destroy(() => {
        res.clearCookie('kakudraft.sid');
        res.redirect('/login');
    });
});

/* ============================ API: 認証状態 ============================ */
app.get('/api/me', (req, res) => {
    if (!req.session.userId) return res.json({ authenticated: false });
    const u = currentUser(req);
    res.json({ authenticated: true, user: { id: u.id, username: u.username, isAdmin: isAdmin(u.username) } });
});

/* ============================ API: 執筆状態 ============================ */
app.get('/api/state', requireAuth, (req, res) => {
    const u = currentUser(req);
    const state = getUserState(u.id);
    res.json({ ok: true, state: state || null });
});

app.put('/api/state', requireAuth, (req, res) => {
    const u = currentUser(req);
    const { state: s } = req.body || {};
    if (s === undefined) return res.status(400).json({ error: 'state required' });
    try {
        saveUserState(u.id, JSON.stringify(s));
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/* ============================ API: 管理者 ============================ */
function requireAdmin(req, res, next) {
    if (!req.session.userId) return res.status(401).json({ error: 'not authenticated' });
    const u = currentUser(req);
    if (!isAdmin(u.username)) return res.status(403).json({ error: 'admin only' });
    next();
}

app.get('/api/admin/users', requireAdmin, (req, res) => {
    const users = listUsers().map(u => {
        const st = getUserState(u.id);
        let chars = 0, chapters = 0;
        if (st && st.chapters) {
            chapters = st.chapters.length;
            chars = st.chapters.reduce((sum, c) => sum + ((c.body || '').length), 0);
        }
        return { ...u, chapters, chars, updatedAt: getUserStateUpdatedAt(u.id)?.updated_at };
    });
    res.json({ ok: true, users, total: countUsers().c });
});

app.get('/api/admin/users/:userId/state', requireAdmin, (req, res) => {
    const userId = parseInt(req.params.userId, 10);
    const state = getUserState(userId);
    const user = findUserById(userId);
    if (!user) return res.status(404).json({ error: 'user not found' });
    res.json({ ok: true, user: { id: user.id, username: user.username }, state: state || null });
});

app.put('/api/admin/users/:userId/state', requireAdmin, (req, res) => {
    const userId = parseInt(req.params.userId, 10);
    const { state: s } = req.body || {};
    if (s === undefined) return res.status(400).json({ error: 'state required' });
    const user = findUserById(userId);
    if (!user) return res.status(404).json({ error: 'user not found' });
    saveUserState(userId, JSON.stringify(s));
    res.json({ ok: true });
});

app.delete('/api/admin/users/:userId', requireAdmin, (req, res) => {
    const userId = parseInt(req.params.userId, 10);
    const user = findUserById(userId);
    if (!user) return res.status(404).json({ error: 'user not found' });
    if (user.username === ADMIN_USERNAME) return res.status(400).json({ error: 'cannot delete admin' });
    deleteState(userId);
    deleteUser(userId);
    res.json({ ok: true });
});

app.get('/api/admin/stats', requireAdmin, (req, res) => {
    const totalUsers = countUsers().c;
    let totalChars = 0, totalChapters = 0;
    for (const u of listUsers()) {
        const st = getUserState(u.id);
        if (st && st.chapters) {
            totalChapters += st.chapters.length;
            totalChars += st.chapters.reduce((sum, c) => sum + ((c.body || '').length), 0);
        }
    }
    res.json({ ok: true, totalUsers, totalChapters, totalChars });
});

/* ============================ 管理パネル (HTML) ============================ */
app.get('/admin', requireAuth, (req, res) => {
    const u = currentUser(req);
    if (!isAdmin(u.username)) return res.status(403).send(`<html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>KakuDraft 権限エラー</title><link href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet"><style>:root{--bg:#fcfaf2;--text:#333;--border:#000;--panel:#fff;--input-bg:#fff;--ui-font:system-ui,-apple-system,'Segoe UI',sans-serif}body{margin:0;font-family:var(--ui-font);background:var(--bg);color:var(--text);display:flex;flex-direction:column;align-items:center;justify-content:center;height:100dvh}.card{width:min(90vw,420px);border:1px solid var(--border);padding:24px;box-sizing:border-box}.card h2{margin:0 0 16px 0;font-size:16px;display:flex;align-items:center;gap:8px}.card .material-icons{font-size:24px;color:#c62828}.err{font-size:12px;color:#666;margin-bottom:16px}</style></head><body><div class="card"><h2><span class="material-icons">lock</span>管理者のみアクセスできます</h2><div class="err">管理者ユーザー: ${escapeHtml(ADMIN_USERNAME)}</div><button onclick="location.href='/'">本体へ戻る</button></div></body></html>`);
    res.sendFile(path.join(__dirname, 'views', 'admin.html'));
});

/* ============================ フォールバック ============================ */
app.get('/', requireAuth, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

app.get('/editor/:storyId', requireAuth, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 静的アセット（ルート定義の後なので / 等は最優先でルートが処理）
app.use(express.static(path.join(__dirname, 'public')));

initDb().then(() => {
    app.listen(PORT, () => {
        console.log(`KakuDraft server listening on http://localhost:${PORT}`);
        console.log(`Admin username: ${ADMIN_USERNAME}`);
        console.log(`OAuth: ${OAUTH_ENABLED ? 'enabled (' + OAUTH_PROVIDER + ')' : 'disabled (simple login)'}`);
    });
}).catch((err) => {
    console.error('Failed to init database:', err);
    process.exit(1);
});
