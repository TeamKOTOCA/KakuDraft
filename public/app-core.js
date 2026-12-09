/* ===================================================================
 *  KakuDraft - app-core.js
 *  グローバル状態、DOM参照、ユーティリティ、サーバー保存
 *  (GitHub連携を廃止。状態は /api/state で SQLite に保存)
 * =================================================================== */

// === DOM References & Constants ===
const editor = document.getElementById('editor');
const memoArea = document.getElementById('memo-area');
const hl = document.getElementById('line-highlight');
const toastEl = document.getElementById('toast');

const AI_CHAT_KEY = 'ai-chat';

// === Global State ===
let state = {
    chapters: [{ title: "第一話", body: "", memos: [{name: "メモ", content: "", attachments: []}], currentMemoIdx: 0, snapshots: [], tags: ['root'] }],
    currentIdx: 0,
    globalMemos: [{name: "共通設定", content: "", attachments: []}],
    currentGlobalMemoIdx: 0,
    memoScope: 'local',
    replaceRules: [{from: "!!", to: "！！"}],
    insertButtons: [{label: "ルビ", value: "|《》"}, {label: "強調", value: "《》"}, {label: "「", value: "「"}],
    fontSize: 18, theme: "light",
    deviceName: "",
    menuTab: 'favorites',
    favoriteActionKeys: ['save','take-snapshot','toggle-theme'],
    fontFamily: "'Sawarabi Mincho', serif",
    writingSessions: [],
    folders: [{id:'root',name:'既定タグ'}],
    currentFolderId: 'all',
    folderMemos: {root:{memos:[{name:'タグメモ',content:'',attachments:[]}], currentMemoIdx:0}},
    favoriteEditMode: false,
    keepScreenOn: false,
    aiProvider: 'openrouter', aiKeys: {}, aiModel: '', aiTab: 'chat', aiFreeOnly: false, aiUsage: {},
    assetsIndex: {items:[]}
};

let aiChatState = [];
let aiBusy = false;
let aiThinkingDots = 1;
let aiThinkingTimer = null;
let wakeLockHandle = null;
let deferredInstallPrompt = null;

// Timers
let toastTimer, persistTimer;

// === Google Fonts Config (only cache used fonts) ===
const GOOGLE_FONTS_MAP = {
    "'Noto Serif JP', serif": { url: 'https://fonts.googleapis.com/css2?family=Noto+Serif+JP:wght@400;700&display=swap', name: 'Noto Serif JP' },
    "'Noto Sans JP', sans-serif": { url: 'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700&display=swap', name: 'Noto Sans JP' },
    "'M PLUS 1p', sans-serif": { url: 'https://fonts.googleapis.com/css2?family=M PLUS 1p:wght@400;700&display=swap', name: 'M PLUS 1p' },
    "'Sawarabi Mincho', serif": { url: 'https://fonts.googleapis.com/css2?family=Sawarabi+Mincho&display=swap', name: 'Sawarabi Mincho' },
    "'Haptic', serif": { url: 'https://fonts.googleapis.com/css2?family=Haptic:wght@400;700&display=swap', name: 'Haptic' },
    "'Kaisei Opti', serif": { url: 'https://fonts.googleapis.com/css2?family=Kaisei Opti:wght@400;700&display=swap', name: 'Kaisei Opti' },
    "'Kokoro', serif": { url: 'https://fonts.googleapis.com/css2?family=Kokoro:wght@400;700&display=swap', name: 'Kokoro' },
    "'Shippori Mincho', serif": { url: 'https://fonts.googleapis.com/css2?family=Shippori+Mincho:wght@400;700&display=swap', name: 'Shippori Mincho' },
    "'Zen Maru Gothic', sans-serif": { url: 'https://fonts.googleapis.com/css2?family=Zen Maru Gothic:wght@400;700&display=swap', name: 'Zen Maru Gothic' }
};

// === Service Worker registration ===
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js', { scope: './' }).then((registration) => {
            if (registration.waiting) showToast('アプリ更新があります。設定から「PWA更新適用」を実行してください。', 'success');
            registration.addEventListener('updatefound', () => {
                const worker = registration.installing;
                if (!worker) return;
                worker.addEventListener('statechange', () => {
                    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                        showToast('新しいバージョンを取得しました。設定から「PWA更新適用」を実行できます。', 'success');
                    }
                });
            });
        }).catch(() => {
            showToast('Service Worker 登録に失敗しました。', 'error');
        });
    });
}

window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    showToast('インストール可能です。お気に入りから「PWAをインストール」を選択してください。', 'success');
});

window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    showToast('アプリをインストールしました。', 'success');
});

async function promptPWAInstall() {
    if (!deferredInstallPrompt) {
        showToast('この環境ではインストールプロンプトを表示できません。', 'error');
        return;
    }
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    if (choice?.outcome === 'accepted') showToast('インストールを開始しました。', 'success');
    else showToast('インストールをキャンセルしました。', 'error');
}

async function applyPWAUpdate() {
    if (!('serviceWorker' in navigator)) {
        showToast('このブラウザはPWA更新に未対応です。', 'error');
        return;
    }
    const registration = await navigator.serviceWorker.getRegistration('./');
    if (!registration) {
        showToast('Service Worker が未登録です。', 'error');
        return;
    }
    await registration.update();
    if (registration.waiting) {
        registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        showToast('更新を適用して再読み込みします。', 'success');
        setTimeout(() => location.reload(), 300);
        return;
    }
    showToast('更新はありません。', 'success');
}

// === State normalization ===
function normalizeAttachment(a) {
    return {
        id: a.id || '', name: a.name || 'file', type: a.type || 'application/octet-stream',
        size: a.size || 0, createdAt: a.createdAt || Date.now(),
        storage: a.storage || 'inline', data: typeof a.data === 'string' ? a.data : undefined
    };
}

function normalizeMemo(m, fallbackName) {
    return {
        name: m.name || fallbackName || 'メモ',
        content: m.content || '',
        attachments: (m.attachments || []).map(normalizeAttachment)
    };
}

function normalizeStateShape(raw) {
    const next = Object.assign({}, state, raw || {});

    next.chapters = (next.chapters || []).map((ch, idx) => {
        let tags = ch.tags;
        if (!Array.isArray(tags)) {
            tags = ['root'];
        }
        if (!tags.length) tags = ['root'];
        const validTags = tags.filter(tagId => tagId === 'root' || (next.folders && next.folders.some(f => f.id === tagId)));
        if (!validTags.length) validTags.push('root');
        return {
            title: ch.title || `第${idx + 1}話`, body: ch.body || '',
            memos: (ch.memos?.length ? ch.memos : [{name:'メモ', content:''}]).map(m => normalizeMemo(m, 'メモ')),
            currentMemoIdx: Number.isInteger(ch.currentMemoIdx) ? ch.currentMemoIdx : 0,
            snapshots: ch.snapshots || [], tags: validTags
        };
    });
    if (!next.chapters.length) next.chapters = [{title:'第一話', body:'', memos:[{name:'メモ', content:''}], currentMemoIdx:0, snapshots:[], tags:['root']}];

    next.folders = next.folders?.length ? next.folders : [{id:'root',name:'既定タグ'}];
    if (!next.folders.some(f => f.id === 'root')) next.folders.unshift({id:'root',name:'既定タグ'});
    next.currentFolderId = next.currentFolderId || 'all';

    if (!['local', 'folder', 'global'].includes(next.memoScope)) next.memoScope = 'local';

    next.globalMemos = (next.globalMemos?.length ? next.globalMemos : [{name:'共通設定', content:'', attachments:[]}]).map(m => normalizeMemo(m, '共通設定'));
    next.folderMemos = (next.folderMemos && typeof next.folderMemos === 'object') ? next.folderMemos : {};
    (next.folders || []).forEach(folder => {
        if (!next.folderMemos[folder.id]) next.folderMemos[folder.id] = { memos:[{name:'タグメモ',content:'',attachments:[]}], currentMemoIdx:0 };
    });
    Object.keys(next.folderMemos).forEach(k => {
        const bundle = next.folderMemos[k] || { memos:[{name:'タグメモ',content:'',attachments:[]}], currentMemoIdx:0 };
        bundle.memos = (bundle.memos?.length ? bundle.memos : [{name:'タグメモ',content:'',attachments:[]}]).map(m => normalizeMemo(m, 'タグメモ'));
        bundle.currentMemoIdx = Math.min(Math.max(Number.isInteger(bundle.currentMemoIdx) ? bundle.currentMemoIdx : 0, 0), bundle.memos.length - 1);
        next.folderMemos[k] = bundle;
    });

    next.aiKeys = (next.aiKeys && typeof next.aiKeys === 'object') ? next.aiKeys : {};
    next.aiTab = next.aiTab === 'proofread' ? 'proofread' : 'chat';
    next.aiFreeOnly = !!next.aiFreeOnly;
    next.aiUsage = (next.aiUsage && typeof next.aiUsage === 'object') ? next.aiUsage : {};
    next.assetsIndex = (next.assetsIndex && Array.isArray(next.assetsIndex.items)) ? next.assetsIndex : {items:[]};
    next.sync = (next.sync && typeof next.sync === 'object') ? next.sync : {};
    next.sync.lastSyncedAt = next.sync.lastSyncedAt || 0;
    next.sync.localVersion = next.sync.localVersion || 0;
    next.sync.serverVersion = next.sync.serverVersion || 0;
    next.sync.pendingUpload = !!next.sync.pendingUpload;

    // 設定フィールドの明示的正規化（同期対象に含める）
    next.deviceName = next.deviceName || '';
    next.menuTab = next.menuTab || 'favorites';
    next.favoriteActionKeys = Array.isArray(next.favoriteActionKeys) ? next.favoriteActionKeys : [];

    next.currentIdx = Math.min(Math.max(Number.isInteger(next.currentIdx) ? next.currentIdx : 0, 0), next.chapters.length - 1);
    next.currentGlobalMemoIdx = Math.min(Math.max(Number.isInteger(next.currentGlobalMemoIdx) ? next.currentGlobalMemoIdx : 0, 0), next.globalMemos.length - 1);
    next.chapters = next.chapters.map(ch => ({
        ...ch,
        currentMemoIdx: Math.min(Math.max(Number.isInteger(ch.currentMemoIdx) ? ch.currentMemoIdx : 0, 0), Math.max((ch.memos?.length || 1) - 1, 0))
    }));
    return next;
}

// === UI Toast ===
function showToast(message, type = 'info') {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.className = `${type ? type + ' ' : ''}show`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.className = ''; }, 2800);
}

function showProgressToast(label, current, total) {
    if (!toastEl) return;
    const pct = total > 0 ? Math.round((current / total) * 100) : 0;
    toastEl.innerHTML = `<div>${escapeHtml(label)}</div>` +
        `<div class="toast-progress-wrap"><div class="toast-progress-bar"><div class="toast-progress-fill" style="width:${pct}%"></div></div>` +
        `<div class="toast-progress-label">${current} / ${total}</div></div>`;
    toastEl.className = 'progress show';
    clearTimeout(toastTimer);
}

function hideProgressToast() {
    if (!toastEl) return;
    toastEl.className = '';
    toastEl.innerHTML = '';
}

// === Utility functions ===
function closePanels() {
    document.querySelectorAll('.side-panel').forEach(el => el.classList.remove('open'));
}

function sanitizeFileName(name) {
    return (name || 'untitled').replace(/[\\/:*?"<>|]/g, '_');
}

function escapeHtml(text) {
    return (text || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function createUtf8TextBlob(text) {
    return new Blob(['\uFEFF', text || ''], { type: 'text/plain;charset=utf-8' });
}

function createUtf8BytesWithBom(text) {
    const bom = new Uint8Array([0xEF, 0xBB, 0xBF]);
    const body = new TextEncoder().encode(text || '');
    const bytes = new Uint8Array(bom.length + body.length);
    bytes.set(bom, 0); bytes.set(body, bom.length);
    return bytes;
}

function triggerDownload(blob, filename) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
}

async function requestJson(url, options = {}) {
    const res = await fetch(url, options);
    let body;
    try { body = await res.json(); } catch { body = null; }
    return { res, body };
}

function setAIBusy(nextBusy) {
    aiBusy = nextBusy;
    aiThinkingDots = 1;
    clearInterval(aiThinkingTimer);
    if (aiBusy) {
        aiThinkingTimer = setInterval(() => { aiThinkingDots = (aiThinkingDots % 3) + 1; renderAIChatLog(); }, 300);
    }
    document.getElementById('ai-chat-area').classList.toggle('thinking', aiBusy);
}

/* ============================ サーバー保存 / 読込 ============================ */

/** サーバーへ現在の state を保存。失敗したらローカルIndexedDBにフォールバック保存 */
async function persistNow() {
    let serverOk = false;
    let serverErr = null;
    const statusEl = document.getElementById('sync-indicator');
    const textEl = document.getElementById('sync-text');
    try {
        await saveServerState(state);
        serverOk = true;
        // オンライン時：サーバーと同期済みとしてオフラインストアも更新
        try { await persistOffline(state); } catch (e) { console.error('persistOffline error:', e); }
        if (statusEl) statusEl.style.background = '#2e7d32';
        if (textEl) textEl.textContent = 'サーバー同期済み';
    } catch (e) {
        serverErr = e;
        console.error('persistNow server error:', e);
        if (statusEl) statusEl.style.background = '#f9a825';
        if (textEl) textEl.textContent = 'オフライン保存済み（再接続時に同期）';
    }

    // 成功時も失敗時もローカルIndexedDBにバックアップ（データ消失防止）
    try {
        await localBackupSave(state);
        await localBackupPrune();
    } catch (e) {
        console.error('persistNow local backup error:', e);
    }

    if (!serverOk) {
        // オフライン時：オフラインストアに保存し、オンライン復帰時にキューからアップロード
        try { await persistOffline(state); } catch (e) { console.error('persistOffline error:', e); }
        showToast('サーバー保存に失敗しました。ブラウザにローカル保存しました。再接続時にサーバーと同期されます。', 'error');
        throw serverErr || new Error('server save failed');
    }
}

/** サーバーから state を読み込む。サーバーにデータがなければローカルバックアップから復元 */
async function loadPersistedState() {
    let saved = null;
    try {
        saved = await loadServerState();
    } catch (e) {
        console.error('loadPersistedState server error:', e);
    }

    if (saved) {
        state = normalizeStateShape(saved);
        return true;
    }

    // サーバーにデータがない（またはエラー）場合はローカルバックアップから復元
    try {
        const backup = await localBackupLoad();
        if (backup && backup.state) {
            try {
                const parsed = JSON.parse(backup.state);
                state = normalizeStateShape(parsed);
                showToast('サーバーにデータがなかったため、ブラウザのローカルバックアップから復元しました。', 'info');
                return true;
            } catch (e) {
                console.error('local backup parse error:', e);
            }
        }
    } catch (e) {
        console.error('local backup load error:', e);
    }
    return false;
}

/** 明示的な「今すぐ保存」 (UIから呼ばれる) */
async function serverSaveNow() {
    const el = document.getElementById('server-sync-status');
    if (el) el.textContent = '保存中…';
    try {
        await save(true);
        if (el) el.textContent = 'サーバーに保存しました';
        setTimeout(() => { if (el) el.textContent = ''; }, 1500);
        showToast('サーバーに保存しました', 'success');
    } catch (e) {
        // persistNow 内でローカル保存済み・トースト表示済みの場合があるため、ここでは重複表示しない
        if (el) el.textContent = '保存失敗: ローカルに保存しました';
        console.error('serverSaveNow error:', e);
    }
}

/** サーバーから読み込み (UIから呼ばれる) */
async function serverLoadNow() {
    const el = document.getElementById('server-sync-status');
    if (el) el.textContent = '読み込み中…';
    try {
        const ok = await loadPersistedState();
        await loadPersistedAIChat();
        refreshUI();
        loadChapter(state.currentIdx);
        if (el) el.textContent = ok ? '読み込み完了' : '保存済みデータはありません';
        showToast(ok ? 'サーバー/ローカルから読み込みました' : '保存データはありません', ok ? 'success' : 'info');
    } catch (e) {
        if (el) el.textContent = '読込失敗: ' + e.message;
        showToast('読み込みに失敗しました: ' + e.message, 'error');
    }
}

/** アカウント表示エリアを更新 */
function updateAccountArea() {
    const el = document.getElementById('account-area');
    const badge = document.getElementById('account-badge');
    if (!el && !badge) return;
    const user = window.currentUser;
    const name = user ? user.username : '(未ログイン)';
    const admin = user && user.isAdmin ? ' (管理者)' : '';
    const html = `ログイン中: <strong>${escapeHtml(name)}${escapeHtml(admin)}</strong>`;
    if (el) el.innerHTML = html + ` <a href="/admin" style="color:#1a73e8;font-size:12px;margin-left:8px">${user && user.isAdmin ? '管理パネル' : ''}</a>`;
    if (badge) badge.textContent = `${name}${admin}`;
}

/** 同期ステータス表示を更新 */
window.updateSyncStatus = function (online, text) {
    const statusEl = document.getElementById('sync-indicator');
    const textEl = document.getElementById('sync-text');
    if (statusEl) statusEl.style.background = online ? '#2e7d32' : '#f9a825';
    if (textEl) textEl.textContent = text || (online ? 'オンライン・同期済み' : 'オフライン・ローカル保存');
};

/** ローカルバックアップから復元 (UIから呼ばれる) */
async function localBackupRestoreNow() {
    const el = document.getElementById('local-backup-info');
    if (el) el.textContent = '読み込み中…';
    try {
        const backup = await localBackupLoad();
        if (!backup || !backup.state) {
            if (el) el.textContent = 'ローカルバックアップはありません';
            showToast('ローカルバックアップはありません', 'info');
            return;
        }
        const parsed = JSON.parse(backup.state);
        const date = new Date(backup.timestamp).toLocaleString('ja-JP');
        if (!confirm(`ローカルバックアップ（${date}）から復元しますか？現在の編集内容は上書きされます。`)) {
            if (el) el.textContent = '';
            return;
        }
        state = normalizeStateShape(parsed);
        await loadPersistedAIChat();
        refreshUI();
        loadChapter(state.currentIdx);
        await save(true);
        if (el) el.textContent = 'ローカルバックアップから復元しました';
        showToast('ローカルバックアップから復元しました', 'success');
    } catch (e) {
        if (el) el.textContent = '復元失敗: ' + e.message;
        showToast('ローカルバックアップからの復元に失敗しました: ' + e.message, 'error');
    }
}

/** 添付ファイルクリーンアップ (UIから呼ばれる) */
async function gcAttachmentsNow() {
    const el = document.getElementById('local-backup-info');
    if (el) el.textContent = 'クリーンアップ中…';
    try {
        const deleted = await gcAttachments();
        await localBackupPrune();
        if (el) el.textContent = `未使用添付ファイルを${deleted}件削除しました`;
        showToast(`未使用添付ファイルを${deleted}件削除しました`, 'success');
    } catch (e) {
        if (el) el.textContent = 'クリーンアップ失敗: ' + e.message;
        showToast('クリーンアップに失敗しました: ' + e.message, 'error');
    }
}
