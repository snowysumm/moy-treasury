'use strict';
// All-or-nothing replacement of several localStorage keys.
// localStorage has no transactions, so the original values are written to a
// journal key before anything else changes. The journal is removed only after
// every new value is written and read back. If writing fails, the originals are
// put back; if even that fails, the journal stays and the next page load puts
// them back before any other script reads storage, or stops the page.
(() => {
  const JOURNAL = 'moy-restore-journal-v1';
  const footprint = record => Math.ceil((JOURNAL.length + record.length) * 2 / 1024);
  const matches = (storage, values) => Object.entries(values).every(([k, v]) => storage.getItem(k) === v);
  function put(storage, values) {
    for (const k of Object.keys(values)) storage.removeItem(k);
    for (const [k, v] of Object.entries(values)) if (v !== null) storage.setItem(k, v);
    if (!matches(storage, values)) throw Error('寫入後核對不符');
  }
  function fail(message, state, cause) {
    const error = Error(message);
    error.state = state;
    error.cause = cause;
    return error;
  }
  const reason = error => error?.name === 'QuotaExceededError' || /quota/i.test(error?.message ?? '')
    ? '儲存空間不足' : error?.message || '寫入失敗';
  function parse(raw) {
    const record = JSON.parse(raw);
    const prev = record?.prev;
    if (record?.version !== 1 || !prev || typeof prev !== 'object' || Array.isArray(prev) ||
        Object.hasOwn(prev, JOURNAL) || !Object.values(prev).every(v => v === null || typeof v === 'string'))
      throw Error('還原保護記錄格式不符');
    return prev;
  }
  function replaceAll(storage, next) {
    if (storage.getItem(JOURNAL) !== null)
      throw fail('上次還原尚未完成復原，請重新整理頁面後再試；未變更任何資料', 'unchanged');
    if (Object.hasOwn(next, JOURNAL)) throw fail('還原內容不可包含保護記錄；未變更任何資料', 'unchanged');
    const keys = Object.keys(next).filter(k => storage.getItem(k) !== next[k]);
    if (!keys.length) return;
    const prev = Object.fromEntries(keys.map(k => [k, storage.getItem(k)]));
    const target = Object.fromEntries(keys.map(k => [k, next[k]]));
    const record = JSON.stringify({version: 1, prev});
    try {
      storage.setItem(JOURNAL, record);
      if (storage.getItem(JOURNAL) !== record) throw Error('還原保護記錄核對不符');
    } catch (error) {
      storage.removeItem(JOURNAL);
      throw fail(`${reason(error)}，無法先保存原始資料（保護記錄約需 ${footprint(record)} KB）；未變更任何資料`,
        'unchanged', error);
    }
    try {
      put(storage, target);
    } catch (error) {
      try {
        put(storage, prev);
      } catch (rollbackError) {
        throw fail('還原失敗，原始資料暫時無法放回，但已完整保存在還原保護記錄中。' +
          '重新整理頁面後，系統會在讀取任何資料前自動放回。', 'pending', rollbackError);
      }
      storage.removeItem(JOURNAL);
      throw fail(`還原失敗（${reason(error)}），原始資料已完整放回，未變更任何資料`, 'unchanged', error);
    }
    storage.removeItem(JOURNAL);
  }
  function recover(storage) {
    const raw = storage.getItem(JOURNAL);
    if (raw === null) return 'clean';
    try {
      put(storage, parse(raw));
    } catch {
      return 'failed';
    }
    storage.removeItem(JOURNAL);
    return 'recovered';
  }
  const api = {JOURNAL, replaceAll, recover, boot: 'clean'};
  globalThis.MoyStorageSafety = api;
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  let storage;
  try {
    storage = window.localStorage;
  } catch {
    api.boot = 'unavailable';
    return;
  }
  api.boot = recover(storage);
  if (api.boot !== 'failed') return;
  window.stop();
  document.documentElement.innerHTML = '<head><meta charset="utf-8"><meta name="viewport" ' +
    'content="width=device-width, initial-scale=1"><title>資料保護中｜Moy’s Treasury</title></head>' +
    '<body style="font:16px/1.7 sans-serif;max-width:640px;margin:40px auto;padding:0 16px">' +
    '<h1 style="font-size:22px">上次的完整備份還原沒有完成</h1>' +
    '<p id="storage-safety-lock">原始帳本、學習進度、觀察名單、模擬交易和決策日誌都完整保存在這個瀏覽器的還原保護記錄中，' +
    '但目前儲存空間不足，暫時無法放回。為避免在不完整的資料上操作，已暫停載入網站。</p>' +
    '<p>請先關閉同一網域下其他使用大量儲存空間的頁面，再重新載入。請勿清除此網站資料，否則保護記錄會一併刪除。</p>' +
    '<button type="button" onclick="location.reload()">重新載入</button></body>';
})();
