/* ===================================================================
 *  KakuDraft - app-history.js
 *  履歴管理（undo/redo / スナップショット一覧 / 復元）
 *  state.history に変更履歴を保持し、サーバー保存時に一緒に保存される。
 * =================================================================== */

const MAX_HISTORY = 100;

/** 履歴エントリを作成（現在の state の深いコピー） */
function historyCreateEntry(label) {
    const clone = structuredClone(state);
    return {
        id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: Date.now(),
        label: label || new Date().toLocaleString('ja-JP'),
        data: {
            chapters: clone.chapters,
            currentIdx: clone.currentIdx,
            memoScope: clone.memoScope,
            currentFolderId: clone.currentFolderId,
            globalMemos: clone.globalMemos,
            folderMemos: clone.folderMemos
        }
    };
}

/** 現在の状態を履歴に保存（スナップショット） */
function historySaveSnapshot(label) {
    const entry = historyCreateEntry(label || 'スナップショット');
    // 同じ内容が直前にあれば重複保存しない
    if (state.history && state.history.length > 0) {
        const last = state.history[state.history.length - 1];
        try {
            if (JSON.stringify(last.data.chapters) === JSON.stringify(entry.data.chapters)) return;
        } catch {}
    }
    // future（redo）を破棄
    if (state.history && state.historyIdx !== undefined && state.historyIdx < state.history.length - 1) {
        state.history = state.history.slice(0, state.historyIdx + 1);
    }
    if (!state.history) state.history = [];
    state.history.push(entry);
    if (state.history.length > MAX_HISTORY) state.history = state.history.slice(-MAX_HISTORY);
    state.historyIdx = state.history.length - 1;
    queuePersist();
    historyRenderList();
    showToast('履歴に保存しました', 'success');
}

/** 自動保存用：直前と内容が異なる場合のみ履歴を追加 */
let _historyLastHash = null;
function historyAutoSave() {
    try {
        const hash = JSON.stringify(state.chapters.map(c => ({ title: c.title, body: c.body, currentMemoIdx: c.currentMemoIdx })));
        if (hash === _historyLastHash) return;
        _historyLastHash = hash;
        // future（redo）を破棄
        if (state.historyIdx !== undefined && state.historyIdx < state.history.length - 1) {
            state.history = state.history.slice(0, state.historyIdx + 1);
        }
        if (!state.history) state.history = [];
        state.history.push({
            id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            timestamp: Date.now(),
            label: new Date().toLocaleString('ja-JP'),
            data: {
                chapters: structuredClone(state.chapters),
                currentIdx: state.currentIdx,
                memoScope: state.memoScope,
                currentFolderId: state.currentFolderId,
                globalMemos: structuredClone(state.globalMemos),
                folderMemos: structuredClone(state.folderMemos)
            }
        });
        if (state.history.length > MAX_HISTORY) state.history = state.history.slice(-MAX_HISTORY);
        state.historyIdx = state.history.length - 1;
        // renderList は頻繁に呼ばれると重いため、500ms ごとに一度だけ描画
        clearTimeout(window._historyRenderTimer);
        window._historyRenderTimer = setTimeout(historyRenderList, 500);
    } catch {}
}

/** 1つ前に戻る (undo) */
function historyUndo() {
    if (!state.history || state.history.length === 0 || state.historyIdx === undefined || state.historyIdx <= 0) {
        showToast('これ以上戻れません', 'info');
        return;
    }
    state.historyIdx--;
    const entry = state.history[state.historyIdx];
    historyApplyEntry(entry);
    queuePersist();
    historyRenderList();
    showToast('1つ戻りました: ' + escapeHtml(entry.label), 'info');
}

/** 1つ進む (redo) */
function historyRedo() {
    if (!state.history || state.historyIdx === undefined || state.historyIdx >= state.history.length - 1) {
        showToast('これ以上進めません', 'info');
        return;
    }
    state.historyIdx++;
    const entry = state.history[state.historyIdx];
    historyApplyEntry(entry);
    queuePersist();
    historyRenderList();
    showToast('1つ進みました: ' + escapeHtml(entry.label), 'info');
}

/** 履歴エントリを state に適用 */
function historyApplyEntry(entry) {
    const d = entry.data;
    state.chapters = d.chapters || state.chapters;
    state.currentIdx = Number.isInteger(d.currentIdx) ? d.currentIdx : state.currentIdx;
    state.memoScope = d.memoScope || state.memoScope;
    state.currentFolderId = d.currentFolderId || state.currentFolderId;
    state.globalMemos = d.globalMemos || state.globalMemos;
    state.folderMemos = d.folderMemos || state.folderMemos;
    state = normalizeStateShape(state);
    refreshUI();
    loadChapter(state.currentIdx);
}

/** 指定インデックスの履歴に復元 */
function historyRestore(idx) {
    if (!state.history || idx < 0 || idx >= state.history.length) return;
    const entry = state.history[idx];
    if (!confirm(`「${escapeHtml(entry.label)}」に復元しますか？現在の編集内容は上書きされます。`)) return;
    state.historyIdx = idx;
    historyApplyEntry(entry);
    queuePersist();
    historyRenderList();
    showToast('復元しました: ' + escapeHtml(entry.label), 'success');
}

/** 履歴エントリを削除 */
function historyDelete(idx) {
    if (!state.history || idx < 0 || idx >= state.history.length) return;
    if (!confirm('この履歴を削除しますか？')) return;
    state.history.splice(idx, 1);
    if (state.historyIdx >= state.history.length) state.historyIdx = state.history.length - 1;
    if (state.historyIdx < 0) state.historyIdx = undefined;
    queuePersist();
    historyRenderList();
    showToast('履歴を削除しました', 'success');
}

/** 履歴一覧を描画 */
function historyRenderList() {
    const container = document.getElementById('history-list');
    if (!container) return;
    if (!state.history || state.history.length === 0) {
        container.innerHTML = '<div class="config-item" style="color:#888;">履歴はありません</div>';
        return;
    }
    const items = state.history.map((entry, i) => {
        const isCurrent = i === state.historyIdx;
        const date = new Date(entry.timestamp).toLocaleString('ja-JP');
        const chCount = (entry.data.chapters || []).length;
        const chars = (entry.data.chapters || []).reduce((sum, c) => sum + ((c.body || '').length), 0);
        const cls = isCurrent ? 'background:var(--primary);color:#fff;' : '';
        return `<div class="config-item" style="${cls} cursor:pointer; display:flex; align-items:center; gap:8px;" onclick="historyRestore(${i})">
            <span style="flex:1; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(entry.label)}</span>
            <span style="font-size:11px; opacity:0.8;">${date}</span>
            <span style="font-size:11px; opacity:0.7;">${chCount}話 / ${chars}字</span>
            ${isCurrent ? '<span style="font-size:10px; background:rgba(255,255,255,0.2); padding:1px 6px; border-radius:8px;">現在</span>' : ''}
            <button onclick="event.stopPropagation(); historyDelete(${i});" style="font-size:18px; padding:0 6px; opacity:0.6;">close</button>
        </div>`;
    }).join('');
    container.innerHTML = items;
}

/** 初期化時に履歴をセットアップ */
function historyInit() {
    if (!state.history) state.history = [];
    if (state.historyIdx === undefined) state.historyIdx = state.history.length - 1;
    _historyLastHash = JSON.stringify(state.chapters.map(c => ({ title: c.title, body: c.body, currentMemoIdx: c.currentMemoIdx })));
    // 初回スナップショット
    if (state.history.length === 0) {
        historySaveSnapshot('初期状態');
    }
    historyRenderList();
}

window.historySaveSnapshot = historySaveSnapshot;
window.historyUndo = historyUndo;
window.historyRedo = historyRedo;
window.historyRestore = historyRestore;
window.historyDelete = historyDelete;
window.historyRenderList = historyRenderList;
window.historyInit = historyInit;
window.historyAutoSave = historyAutoSave;
