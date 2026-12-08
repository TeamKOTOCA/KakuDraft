/* ===================================================================
 *  KakuDraft - app-sync (旧 app-github.js)
 *  GitHub連携を廃止。状態の保存・読込は /api/state (SQLite) を使用。
 * =================================================================== */

/** 後方互換のため、存在しない関数を呼んでもエラーにならないようスタブを置く */
window.githubSync = async function () {
    showToast('GitHub同期は廃止されました。サーバー保存をご利用ください。', 'info');
};
window.fetchGithubSnapshots = function () {
    showToast('GitHubスナップショットは廃止されました。', 'info');
};
window.syncAttachmentsToGithub = async function () { return; };
