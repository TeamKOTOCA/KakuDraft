/* ===================================================================
 *  KakuDraft - app-merge.js
 *  差分マージエディタ（コンフリクト解消 / 2文書マージ）
 *  モーダルで 3 ペイン（A=ベース/自分の変更、B=相手の変更、C=マージ結果）を表示。
 *  結果を現在の話に反映できる。
 * =================================================================== */

let mergeTargetChapterIdx = null; // 保存先の話インデックス（null なら新規）

function escapeHtmlForMerge(text) {
    return (text || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

/** 行ベースの簡易差分検出。異なる行番号を返す。 */
function diffLines(a, b) {
    const linesA = (a || '').split('\n');
    const linesB = (b || '').split('\n');
    const max = Math.max(linesA.length, linesB.length);
    const diff = [];
    for (let i = 0; i < max; i++) {
        const la = i < linesA.length ? linesA[i] : null;
        const lb = i < linesB.length ? linesB[i] : null;
        if (la !== lb) diff.push({ index: i, a: la, b: lb });
    }
    return { linesA, linesB, diff };
}

/** マージエディタを開く */
function openMergeEditor(textA, textB, labelA = 'A', labelB = 'B', targetChapterIdx = null) {
    mergeTargetChapterIdx = targetChapterIdx;
    const el = document.getElementById('merge-editor-modal');
    if (!el) return showToast('マージエディタのモーダルが見つかりません', 'error');
    document.getElementById('merge-text-a').value = textA || '';
    document.getElementById('merge-text-b').value = textB || '';
    document.getElementById('merge-text-c').value = textA || '';
    document.getElementById('merge-mode-badge').textContent = `モード: 手動 (${labelA} / ${labelB})`;
    el.style.display = 'flex';
    mergeUpdateStatus();
}

/** マージエディタを閉じる */
function closeMergeEditor() {
    const el = document.getElementById('merge-editor-modal');
    if (el) el.style.display = 'none';
    mergeTargetChapterIdx = null;
}

/** 結果を左(A)にリセット */
function mergeResetResult() {
    document.getElementById('merge-text-c').value = document.getElementById('merge-text-a').value;
    mergeUpdateStatus();
}

/** 左(A)を採用して結果に反映 */
function mergeApplyLeft() {
    document.getElementById('merge-text-c').value = document.getElementById('merge-text-a').value;
    mergeUpdateStatus();
    showToast('左(A)を結果に反映しました', 'info');
}

/** 右(B)を採用して結果に反映 */
function mergeApplyRight() {
    document.getElementById('merge-text-c').value = document.getElementById('merge-text-b').value;
    mergeUpdateStatus();
    showToast('右(B)を結果に反映しました', 'info');
}

/** 両方を採用（A + 区切り + B） */
function mergeApplyBoth() {
    const a = document.getElementById('merge-text-a').value || '';
    const b = document.getElementById('merge-text-b').value || '';
    document.getElementById('merge-text-c').value = a + '\n\n--- マージ: 右(B)を追加 ---\n\n' + b;
    mergeUpdateStatus();
    showToast('両方を結果に反映しました', 'info');
}

/** 差分行数ステータスを更新 */
function mergeUpdateStatus() {
    const a = document.getElementById('merge-text-a').value || '';
    const b = document.getElementById('merge-text-b').value || '';
    const c = document.getElementById('merge-text-c').value || '';
    const d = diffLines(a, b);
    const el = document.getElementById('merge-status');
    if (el) el.textContent = `差分行数: ${d.diff.length} ｜ A:${a.length}字 / B:${b.length}字 / 結果:${c.length}字`;
}

/** マージ結果を保存（現在の話 or 新規話に反映） */
function mergeSaveResult() {
    const result = document.getElementById('merge-text-c').value;
    if (result === undefined) return showToast('結果が空です', 'error');
    closeMergeEditor();
    if (mergeTargetChapterIdx !== null && state.chapters?.[mergeTargetChapterIdx]) {
        state.chapters[mergeTargetChapterIdx].body = result;
        state.chapters[mergeTargetChapterIdx].title = state.chapters[mergeTargetChapterIdx].title + ' (マージ済)';
        refreshUI();
        loadChapter(mergeTargetChapterIdx);
        save();
        showToast('マージ結果を保存しました', 'success');
    } else {
        // 新規話として作成
        const title = 'マージ結果 ' + new Date().toLocaleString('ja-JP', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        state.chapters.push({ title, body: result, memos: [{ name: 'メモ', content: '', attachments: [] }], currentMemoIdx: 0, snapshots: [], tags: ['root'] });
        refreshUI();
        loadChapter(state.chapters.length - 1);
        save();
        showToast('新規話としてマージ結果を保存しました', 'success');
    }
    mergeTargetChapterIdx = null;
}

// テキスト変更時にステータス更新（イベントリスナはモーダル開設時に付与）
function mergeAttachInputListeners() {
    ['merge-text-a', 'merge-text-b', 'merge-text-c'].forEach(id => {
        const el = document.getElementById(id);
        if (el && !el._mergeListener) {
            el._mergeListener = true;
            el.addEventListener('input', mergeUpdateStatus);
        }
    });
}

window.openMergeEditor = openMergeEditor;
window.closeMergeEditor = closeMergeEditor;
window.mergeApplyLeft = mergeApplyLeft;
window.mergeApplyRight = mergeApplyRight;
window.mergeApplyBoth = mergeApplyBoth;
window.mergeResetResult = mergeResetResult;
window.mergeSaveResult = mergeSaveResult;
window.mergeAttachInputListeners = mergeAttachInputListeners;

// DOM 準備完了時にリスナを付与
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mergeAttachInputListeners);
} else {
    mergeAttachInputListeners();
}
