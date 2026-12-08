/* ===================================================================
 *  KakuDraft - app-sync.js
 *  オフラインファースト同期
 *  - オフライン時は IndexedDB に状態を溜め込む
 *  - オンライン復帰時に自動でサーバーへアップロード
 *  - サーバーとローカルが乖離していたらマージエディタでコンフリクト解消
 * =================================================================== */

const SYNC_DB_NAME = 'kakudraft-sync';
const SYNC_DB_VERSION = 1;
const OFFLINE_QUEUE_KEY = 'offline-queue';
const MAX_QUEUE = 50;

let syncDb = null;
let syncEnabled = true;
let isOnline = navigator.onLine;
let pendingSync = false;

/** IndexedDB: オフライン保存用ストア */
function openSyncDb() {
    if (syncDb) return Promise.resolve(syncDb);
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(SYNC_DB_NAME, SYNC_DB_VERSION);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('states')) db.createObjectStore('states', { keyPath: 'id' });
            if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
        };
        req.onsuccess = () => { syncDb = req.result; resolve(syncDb); };
        req.onerror = () => reject(req.error);
    });
}

async function syncDbPut(store, value) {
    const db = await openSyncDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        const r = tx.objectStore(store).put(value);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
    });
}

async function syncDbGet(store, key) {
    const db = await openSyncDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const r = tx.objectStore(store).get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });
}

async function syncDbGetAll(store) {
    const db = await openSyncDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const r = tx.objectStore(store).getAll();
        r.onsuccess = () => resolve(r.result || []);
        r.onerror = () => reject(r.error);
    });
}

async function syncDbDelete(store, key) {
    const db = await openSyncDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        const r = tx.objectStore(store).delete(key);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
    });
}

/** state の簡易ハッシュ（コンフリクト検出用） */
function stateHash(s) {
    try {
        const chunks = JSON.stringify({
            chapters: (s.chapters || []).map(c => ({ title: c.title, body: c.body, currentMemoIdx: c.currentMemoIdx })),
            currentIdx: s.currentIdx,
            globalMemos: s.globalMemos,
            folderMemos: s.folderMemos
        });
        let h = 0;
        for (let i = 0; i < chunks.length; i++) {
            h = ((h << 5) - h + chunks.charCodeAt(i)) | 0;
        }
        return h.toString(16);
    } catch { return 'empty'; }
}

/** オフライン用に state を IndexedDB に保存 */
async function saveOfflineState(s) {
    try {
        const entry = {
            id: 'current',
            timestamp: Date.now(),
            hash: stateHash(s),
            state: s
        };
        await syncDbPut('states', entry);
        return true;
    } catch (e) {
        console.error('saveOfflineState error:', e);
        return false;
    }
}

/** IndexedDB から最新のオフライン state を読み込む */
async function loadOfflineState() {
    try {
        const entry = await syncDbGet('states', 'current');
        return entry ? entry.state : null;
    } catch (e) {
        console.error('loadOfflineState error:', e);
        return null;
    }
}

/** サーバー保存をキューに入れる（オンライン復帰時に順次実行） */
async function enqueueServerSave(s) {
    if (!syncEnabled) return;
    try {
        const entry = {
            id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            timestamp: Date.now(),
            state: s,
            hash: stateHash(s)
        };
        await syncDbPut('queue', entry);
        const all = await syncDbGetAll('queue');
        if (all.length > MAX_QUEUE) {
            const sorted = all.sort((a, b) => a.timestamp - b.timestamp);
            for (const old of sorted.slice(0, all.length - MAX_QUEUE)) {
                await syncDbDelete('queue', old.id);
            }
        }
        if (isOnline && !pendingSync) {
            processSyncQueue();
        }
    } catch (e) {
        console.error('enqueueServerSave error:', e);
    }
}

/** キューに溜まった state をサーバーに順次アップロード */
async function processSyncQueue() {
    if (pendingSync || !isOnline) return;
    pendingSync = true;
    try {
        while (true) {
            const all = await syncDbGetAll('queue');
            if (!all.length) break;
            const sorted = all.sort((a, b) => a.timestamp - b.timestamp);
            const latest = sorted[sorted.length - 1];
            // 最新の1つだけをサーバーに送る（古いものは破棄）
            if (typeof window.updateSyncStatus === 'function') {
                window.updateSyncStatus(true, 'オンライン・アップロード中…');
            }
            await saveServerState(latest.state);
            await syncDbDelete('queue', latest.id);
            // 残りはすべて破棄（最新のみ保持）
            const all2 = await syncDbGetAll('queue');
            for (const old of all2) {
                await syncDbDelete('queue', old.id);
            }
            break;
        }
        if (typeof window.updateSyncStatus === 'function') {
            window.updateSyncStatus(true, 'オンライン・同期済み');
        }
    } catch (e) {
        console.error('processSyncQueue error:', e);
        // サーバー失敗：キューは残しておく（次回オンライン時にリトライ）
        if (typeof window.updateSyncStatus === 'function') {
            window.updateSyncStatus(true, 'アップロード失敗（リトライ中）');
        }
    } finally {
        pendingSync = false;
    }
}

/** サーバーとローカルの状態を比較し、コンフリクトがあればマージエディタを開く */
async function checkConflictAndMerge() {
    if (!isOnline) return;
    try {
        const serverRes = await fetch('/api/state', { credentials: 'include' });
        if (!serverRes.ok) return; // 認証エラーなどは無視
        const serverData = await serverRes.json();
        const serverState = serverData && serverData.state ? serverData.state : null;

        const localState = await loadOfflineState();
        if (!localState || !serverState) return;

        const localHash = stateHash(localState);
        const serverHash = stateHash(serverState);

        if (localHash === serverHash) return; // 一致 → コンフリクトなし

        // 乖離あり：マージエディタで解消させる
        const localText = (localState.chapters?.[localState.currentIdx]?.body || '');
        const serverText = (serverState.chapters?.[serverState.currentIdx]?.body || '');

        showToast('サーバーと内容が違います。マージエディタで解消してください。', 'warning');

        // マージエディタを開く（A=サーバー, B=ローカル、結果はローカル側からスタート）
        openMergeEditor(serverText, localText, 'サーバー', 'ローカル', null);

        // マージ結果保存時にサーバーにも反映するようラップ
        const origMergeSave = window.mergeSaveResult;
        window.mergeSaveResult = function () {
            const result = document.getElementById('merge-text-c').value;
            const idx = 0; // 現在の話を対象にする
            if (state.chapters?.[idx]) {
                state.chapters[idx].body = result;
                state.chapters[idx].title = state.chapters[idx].title + ' (マージ済)';
                refreshUI();
                loadChapter(idx);
                save();
            }
            closeMergeEditor();
            // サーバーにもアップロード
            enqueueServerSave(state);
            window.mergeSaveResult = origMergeSave;
            showToast('マージ結果をサーバーにアップロードキューに入れました', 'success');
        };
    } catch (e) {
        console.error('checkConflictAndMerge error:', e);
    }
}

/** オンライン復帰時の自動同期 */
async function onOnline() {
    isOnline = true;
    if (typeof window.updateSyncStatus === 'function') {
        window.updateSyncStatus(true, 'オンライン・同期中…');
    }
    if (pendingSync) return;
    // キューがあるなら処理
    const all = await syncDbGetAll('queue');
    if (all.length) {
        await processSyncQueue();
    }
    if (typeof window.updateSyncStatus === 'function') {
        window.updateSyncStatus(true, 'オンライン・同期済み');
    }
    // コンフリクトチェック
    await checkConflictAndMerge();
}

/** オフライン検出 */
function onOffline() {
    isOnline = false;
    if (typeof window.updateSyncStatus === 'function') {
        window.updateSyncStatus(false, 'オフライン・ローカル保存');
    }
}

/** 初期化：ページ読み込み時にオフライン state を復元し、オンラインなら同期 */
async function initSync() {
    isOnline = navigator.onLine;
    if (typeof window.updateSyncStatus === 'function') {
        window.updateSyncStatus(isOnline, isOnline ? 'オンライン・同期済み' : 'オフライン・ローカル保存');
    }

    // オフライン state があれば優先して復元（サーバー未達データを守る）
    const offline = await loadOfflineState();
    if (offline) {
        // state にマージ（chapters 等を上書き）
        state = normalizeStateShape({ ...state, ...offline, chapters: offline.chapters });
        refreshUI();
        loadChapter(state.currentIdx);
        showToast('オフライン保存データを復元しました', 'info');
    }

    if (isOnline) {
        await checkConflictAndMerge();
    }

    // イベントリスナ
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
}

/** 保存時にオフラインストアにも書き込む（app-core.js の persistNow から呼ばれる想定） */
async function persistOffline(s) {
    await saveOfflineState(s);
    await enqueueServerSave(s);
}

window.saveOfflineState = saveOfflineState;
window.loadOfflineState = loadOfflineState;
window.enqueueServerSave = enqueueServerSave;
window.processSyncQueue = processSyncQueue;
window.checkConflictAndMerge = checkConflictAndMerge;
window.onOnline = onOnline;
window.onOffline = onOffline;
window.initSync = initSync;
window.persistOffline = persistOffline;
window.stateHash = stateHash;
