/* ===================================================================
 *  KakuDraft - app-storage.js
 *  IndexedDB（添付ファイル用） + サーバーAPI（状態保存）
 * =================================================================== */

const DB_NAME = 'kakudraft-db';
const DB_VERSION = 3;
const AI_CHAT_KEY = 'ai-chat';
const LOCAL_BACKUP_KEY = 'local-backup';
const MAX_LOCAL_BACKUPS = 20;

// === IndexedDB Operations (添付ファイルのみ) ===
function openDb() {
    if (openDb._db) return Promise.resolve(openDb._db);
    if (openDb._opening) return openDb._opening;

    openDb._opening = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains('attachments')) db.createObjectStore('attachments', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('backups')) db.createObjectStore('backups', { keyPath: 'id' });
        };
        request.onsuccess = () => {
            openDb._db = request.result;
            openDb._db.onclose = () => { openDb._db = null; };
            openDb._db.onversionchange = () => { try { openDb._db.close(); } catch {} openDb._db = null; };
            resolve(openDb._db);
        };
        request.onerror = () => reject(request.error);
    }).finally(() => { openDb._opening = null; });

    return openDb._opening;
}

async function dbPut(storeName, value, key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const request = key === undefined ? store.put(value) : store.put(value, key);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    });
}

async function dbGet(storeName, key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const request = tx.objectStore(storeName).get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

// === AI チャット (state に含めてサーバー保存) ===
async function persistAIChatNow() {
    // aiChat は state の一部として /api/state に保存されるため、ここでは何もしない
    // 互換のため関数は残す
}

async function loadPersistedAIChat() {
    // aiChat は loadPersistedState() で state ごと復元される
    if (!Array.isArray(aiChatState)) aiChatState = [];
    aiChatState = aiChatState.slice(-100);
}

// === State Persistence (サーバーAPI) ===
// persistNow / loadPersistedState は app-core.js で定義済み（saveServerState / loadServerState を使用）

// === ローカルバックアップ (IndexedDB) - サーバー保存の保険 ===
async function localBackupSave(stateObj) {
    const db = await openDb();
    const backup = {
        id: `lb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        label: new Date().toLocaleString('ja-JP'),
        state: JSON.stringify(stateObj)
    };
    return new Promise((resolve, reject) => {
        const tx = db.transaction('backups', 'readwrite');
        const store = tx.objectStore('backups');
        const request = store.put(backup);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    });
}

async function localBackupLoad() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('backups', 'readonly');
        const store = tx.objectStore('backups');
        const request = store.getAll();
        request.onsuccess = () => {
            const backups = request.result || [];
            if (!backups.length) return resolve(null);
            // 最新のものを返す
            backups.sort((a, b) => b.timestamp - a.timestamp);
            resolve(backups[0]);
        };
        request.onerror = () => reject(request.error);
    });
}

async function localBackupList() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction('backups', 'readonly');
        const store = tx.objectStore('backups');
        const request = store.getAll();
        request.onsuccess = () => {
            const backups = request.result || [];
            backups.sort((a, b) => b.timestamp - a.timestamp);
            resolve(backups.map(b => ({ id: b.id, timestamp: b.timestamp, label: b.label })));
        };
        request.onerror = () => reject(request.error);
    });
}

async function localBackupPrune() {
    const db = await openDb();
    const backups = await localBackupList();
    if (backups.length <= MAX_LOCAL_BACKUPS) return;
    const toDelete = backups.slice(MAX_LOCAL_BACKUPS);
    return new Promise((resolve, reject) => {
        const tx = db.transaction('backups', 'readwrite');
        const store = tx.objectStore('backups');
        let pending = toDelete.length;
        toDelete.forEach(b => {
            const req = store.delete(b.id);
            req.onsuccess = () => { if (--pending === 0) resolve(); };
            req.onerror = () => { if (--pending === 0) reject(new Error('prune failed')); };
        });
    });
}

// === 添付ファイルのガベージコレクション (無駄なデータ防止) ===
async function gcAttachments() {
    // state から参照されている添付IDを収集
    const referenced = new Set();
    const collect = (attachments = []) => {
        attachments.forEach(a => { if (a.id) referenced.add(a.id); });
    };
    (state.chapters || []).forEach(ch => {
        (ch.memos || []).forEach(m => collect(m.attachments));
        collect(ch.attachments);
    });
    (state.globalMemos || []).forEach(m => collect(m.attachments));
    Object.values(state.folderMemos || {}).forEach(bundle => {
        (bundle.memos || []).forEach(m => collect(m.attachments));
    });

    const db = await openDb();
    const all = await new Promise((resolve, reject) => {
        const tx = db.transaction('attachments', 'readonly');
        const store = tx.objectStore('attachments');
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });
    const toDelete = all.filter(a => !referenced.has(a.id));
    if (!toDelete.length) return 0;
    return new Promise((resolve, reject) => {
        const tx = db.transaction('attachments', 'readwrite');
        const store = tx.objectStore('attachments');
        let pending = toDelete.length;
        toDelete.forEach(a => {
            const req = store.delete(a.id);
            req.onsuccess = () => { if (--pending === 0) resolve(toDelete.length); };
            req.onerror = () => { if (--pending === 0) reject(new Error('gc failed')); };
        });
    });
}

// === Attachment Storage ===
async function storeAttachmentBlob(file, data) {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const attachment = { id, name: file.name, type: file.type, size: file.size, createdAt: Date.now(), data };
    await dbPut('attachments', attachment);
    return id;
}

async function getAttachmentData(ref) {
    if (typeof ref === 'object' && ref.data) return ref.data;
    if (typeof ref === 'string') {
        try { return await dbGet('attachments', ref); } catch { return null; }
    }
    return null;
}

// === Text Backup Files (エクスポート用) ===
function buildTextBackupFiles() {
    const files = {};
    (state.chapters || []).forEach((ch, idx) => {
        const chapterId = ch.id || `chapter_${idx + 1}`;
        files[`話/${chapterId}/body.txt`] = ch.body || '';
        (ch.memos || []).forEach((memo, memoIdx) => {
            files[`話/${chapterId}/memo_${memoIdx + 1}.txt`] = memo.content || '';
        });
    });

    (state.globalMemos || []).forEach((memo, idx) => {
        files[`メモ/global_${idx + 1}.txt`] = memo.content || '';
    });

    Object.entries(state.folderMemos || {}).forEach(([folderId, bundle]) => {
        (bundle?.memos || []).forEach((memo, idx) => {
            files[`メモ/folder_${folderId}_${idx + 1}.txt`] = memo.content || '';
        });
    });

    const aiChatText = (aiChatState || []).map(item => {
        const role = item?.role || 'assistant';
        const content = item?.content || '';
        return `[${role}]\n${content}`;
    }).join('\n\n');
    files['話/ai_chat.txt'] = aiChatText;

    return files;
}

// === Attachment Index ===
function buildAttachmentIndex() {
    const items = [];
    const processAttachments = (attachments = []) => {
        attachments.forEach(att => {
            items.push({ id: att.id, name: att.name, size: att.size, type: att.type });
        });
    };
    state.chapters.forEach(ch => {
        ch.memos?.forEach(m => processAttachments(m.attachments));
    });
    state.globalMemos?.forEach(m => processAttachments(m.attachments));
    Object.values(state.folderMemos || {}).forEach(bundle => {
        bundle.memos?.forEach(m => processAttachments(m.attachments));
    });
    return { items };
}

// === Snapshots (Local, IndexedDB) ===
let snapshotsDb = null;
async function openSnapshotsDb() {
    if (snapshotsDb) return snapshotsDb;
    snapshotsDb = await new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME + '-snapshots', 1);
        req.onupgradeneeded = (e) => { e.target.result.createObjectStore('snapshots', { keyPath: 'id' }); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return snapshotsDb;
}

async function addLocalSnapshot(label, data) {
    const db = await openSnapshotsDb();
    const snapshot = { id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, date: new Date().toISOString(), label, data };
    return new Promise((resolve, reject) => {
        const tx = db.transaction('snapshots', 'readwrite');
        const req = tx.objectStore('snapshots').add(snapshot);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}

function takeBodySnapshot(customName) {
    save();
    const chapter = state.chapters[state.currentIdx];
    const label = customName || new Date().toLocaleString('ja-JP');
    chapter.snapshots = chapter.snapshots || [];
    chapter.snapshots.unshift({ label, body: editor.value, timestamp: Date.now() });
    chapter.snapshots = chapter.snapshots.slice(0, 30);
    save();
    showToast('スナップショットを保存しました', 'success');
}

function renderSnapshots() {
    const ch = state.chapters[state.currentIdx];
    const snapshots = ch.snapshots || [];
    const container = document.getElementById('snapshot-list');
    if (!container) return;
    container.innerHTML = snapshots.map((s, i) => `
        <div class="config-item" style="align-items:center;">
            <span style="flex:1; font-size:12px;">${escapeHtml(s.label)} (${s.body?.length || 0}字)</span>
            <button onclick="restoreBody(${i})" style="font-size:14px; padding:4px 8px;">復元</button>
            <button onclick="deleteBodySnapshot(${i})" style="font-size:14px; padding:4px 8px;">削除</button>
        </div>
    `).join('') || '<div class="config-item">スナップショットなし</div>';
}

function restoreBody(i) {
    const ch = state.chapters[state.currentIdx];
    const snapshots = ch.snapshots || [];
    if (!confirm(`「${escapeHtml(snapshots[i].label)}」に戻しますか？`)) return;
    editor.value = snapshots[i].body || '';
    save(); updateStats(); renderMemos(); updateHighlight();
    showToast('スナップショットから復元しました', 'success');
}

function deleteBodySnapshot(i) {
    const ch = state.chapters[state.currentIdx];
    if (!ch.snapshots) return;
    ch.snapshots.splice(i, 1);
    renderSnapshots(); save();
    showToast('スナップショットを削除しました', 'success');
}

// === Font Caching (only used fonts) ===
async function cacheFontAssets(fontValue) {
    const fontConfig = GOOGLE_FONTS_MAP[fontValue];
    if (!fontConfig || !('caches' in window)) return;
    try {
        const cache = await caches.open('kakudraft-font-cache-v5');
        const cssUrl = fontConfig.url;
        const cssRes = await fetch(cssUrl);
        await cache.put(cssUrl, cssRes.clone());
        const cssText = await cssRes.text();
        const fontUrls = [...cssText.matchAll(/url\((https:[^)]+)\)/g)].map(m => m[1]);
        for (const url of fontUrls) {
            try { const res = await fetch(url, { mode: 'cors' }); await cache.put(url, res); } catch {}
        }
    } catch { }
}

function updateOnlineFontUI() {
    const sel = document.getElementById('font-family');
    const label = document.getElementById('font-online-label');
    if (!sel || !label) return;
    const on = navigator.onLine;
    sel.disabled = !on;
    label.textContent = on ? 'フォント（オンライン時のみ）' : 'フォント（オフライン中: 変更不可）';
}

// === Auto-save on browser close ===
function setupAutoSave() {
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState === 'hidden') {
            try {
                await save(true);
            } catch (e) {
                console.error('Auto-save (visibilitychange) error:', e);
                // persistNow 内でローカルバックアップは保存済み。トーストは表示できない場合があるのでコンソールのみ。
            }
        }
    });
    window.addEventListener('pagehide', async () => {
        try {
            await save(true);
        } catch (e) {
            console.error('Auto-save (pagehide) error:', e);
        }
    });
    window.addEventListener('beforeunload', () => {
        try {
            // beforeunload では非同期完了を待てないため、同期的に状態をエディタに反映しておく
            syncEditorToCurrentChapter();
            syncMemoInputToState();
        } catch (e) {
            console.error('beforeunload sync error:', e);
        }
    });
}

function autoSaveSync() {
    try { save(true); } catch (e) { console.error('Auto-save sync failed:', e); }
}

async function autoSaveAsync() {
    // サーバー保存は persistNow (queuePersist) で十分なため、ここでは何もしない
}

window.localBackupSave = localBackupSave;
window.localBackupLoad = localBackupLoad;
window.localBackupList = localBackupList;
window.localBackupPrune = localBackupPrune;
window.gcAttachments = gcAttachments;
