# TeleTether

Telegram Web K 左側聊天清單優化原型。

## 基礎版：0.1.5（凍結）

`TeleTether-v0.1.5.user.js` 是目前的基礎版。此版本的功能程式碼不再修改；後續開發與試驗一律另開新版本檔案（例如 `TeleTether-v0.1.6.user.js`），不覆寫本檔。本版的 `@updateURL` 固定指向自身，不會自動追隨後續試驗版本。

0.1.1 診斷顯示：清單移動時，Telegram 會經由 `AutonomousDialogListBase.updateDialog()` → `addOrDeleteDialogIfNeeded()` → `deleteDialog()` 移除聊天項目，之後又經由 `SortedDialogList.add()` 重新加入。每次刪除的 `removePinnedItem()` 與 `removeItem()` 是 `SortedDialogList.delete()` 同時檢查置頂／一般集合的正常行為。

0.1.2 增加針對這條流程的診斷，記錄：

- 每個清單的 `listId` 與 `filterId`。
- `updateDialog()`、`addOrDeleteDialogIfNeeded()`、`canUpdateDialog()` 的呼叫。
- `canUpdateDialog()` 判斷時的 dialogIndex、目前已載入清單的 bottomIndex、loadedItemCount、hasReachedTheEnd 及判斷結果。
- `SortedDialogList.add()` / `delete()` 的呼叫端堆疊。
- `getIndexForKey()` 最終取得的排序索引。

本次 0.1.2 診斷確認：同一清單內有一個聊天室先以小於目前載入清單尾端的索引被移除，隨後又以更新後的索引重新加入。這是「載入範圍判斷」觸發的移除，不是一般的 `sortedList.update()` 排序更新。

0.1.3 在排序凍結期間增加一個窄範圍保護：若聊天室原本已存在於該清單、尚未遷移，且仍符合目前資料夾／未讀篩選，即使它暫時落到已載入範圍之外，也不讓 `canUpdateDialog()` 把它移除。真正不符合篩選或已遷移的聊天室仍照 Telegram 原生邏輯移除。診斷事件會附上 `originalResult` 與 `freezeAction: "kept-existing-item"`，用來確認保護是否真的命中。



0.1.4 改善診斷輸出與多聊天室追蹤：

- 診斷事件保留上限由 200 提高至 1000 筆，超過時會在報告中標記丟棄筆數。
- 新增 `peerActivity`，依 `listId/filterId/peerId` 彙整各聊天室觸發過的判斷、新增、刪除、索引更新與虛擬清單操作；每個聊天室另保留最近 8 筆事件摘要。
- 擴充觀察 `SortedDialogList.addDeferredItems()`、`reorderItems()`、置頂操作與清單清除，避免只檢查單筆新增／刪除路徑。
- 新增「複製完整診斷 JSON」使用者腳本選單，以及主控台 API `TeleTether.copyReport()`。複製時會自動結束目前診斷，完整 JSON 直接進入剪貼簿，不需要手動選取 Console。
- 輸出診斷摘要時不再逐筆展開所有堆疊，避免 Console 被大量內容淹沒。

報告中的 `summary.operations` 是整段收集期間的完整計數；`events` 則保留最近最多 1000 筆；`peerActivity` 用來查看收集期間曾經涉及哪些聊天室。這三者用途不同，不能只靠單一事件判定所有視覺移動的原因。

0.1.3 不直接攔截 `SortedDialogList.add()`／`delete()`，也不改寫虛擬清單資料；只在上述條件全部成立時，調整 `canUpdateDialog()` 的回傳值。診斷紀錄本身不會阻止其他操作。

0.1.5 針對診斷中仍出現的新增路徑補上凍結：

- 當 Telegram 的 `addOrDeleteDialogIfNeeded()` 正在處理某個聊天室，並因此呼叫 `SortedDialogList.add()` 時，若排序凍結中，TeleTether 會暫緩這次新增，不立刻改變目前清單項目集合。
- 待新增的聊天室以 peerId 為鍵暫存，同一聊天室重複更新只保留最新的 dialog 參照。
- 解除排序凍結時，逐一重新呼叫對應清單的原生 `updateDialog()`，由 Telegram 重新檢查資料夾／未讀篩選及排序資格，再補入仍應顯示的項目。
- 清單執行 `clear()` 或 `destroy()` 時會清掉該清單的待新增項目，避免資料夾切換或清單重建後補回過期項目。
- `TeleTether.status()` 增加 `pendingAdditions`，可查看目前累積多少待新增聊天室。

此處只攔截由 `addOrDeleteDialogIfNeeded()` 同步引發的單筆新增；初始載入的 `addDeferredItems()`、其他來源的置頂與重排不會被這條規則攔截。凍結期間新進入目前載入範圍的聊天室會延後顯示，解除凍結後才依 Telegram 原生順序出現。

## 安裝／更新

使用 Tampermonkey 或 Violentmonkey，開啟 [TeleTether-v0.1.5.user.js](https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.5.user.js) 安裝或更新，然後重新載入 Telegram Web K。

## 操作

使用者腳本管理器選單提供：

- **切換排序凍結**：開啟／關閉原型功能。
- **查看狀態**：顯示連線、接管清單數、攔截次數及待新增聊天室數。
- **開始更新路徑診斷**：開始記錄凍結期間的內部清單操作。
- **查看診斷摘要**：停止收集並在主控台顯示操作計數與聊天室摘要。
- **複製完整診斷 JSON**：完整報告直接複製到剪貼簿，可直接貼到 `tmp_log.txt`。
- **撤銷攔截**：還原本次注入的函式包裝。

也可以在 Telegram 頁面的開發者主控台使用：

```js
TeleTether.freeze();
TeleTether.unfreeze();
TeleTether.status();
TeleTether.diagnostics(true);
TeleTether.diagnostics(false);
TeleTether.report();
TeleTether.copyReport();
TeleTether.restore();
```

## 測試方式

1. 更新腳本並重新載入 Telegram Web K。
2. 啟用「排序凍結」。
3. 在主控台執行 `TeleTether.diagnostics(true)`。
4. 讓原本會造成聊天項目移動的情況再發生。
5. 使用腳本管理器選單「複製完整診斷 JSON」，或執行 `TeleTether.copyReport()`。
6. 將剪貼簿內容整份貼入 `tmp_log.txt`。複製動作會自動停止診斷收集。

優先觀察：

- 同一個 `peerId` 是否在同一個 `listId/filterId` 被移除後重新加入。
- `canUpdateDialog()` 的 `dialogIndex` 是否小於 `bottomIndex`，以及當時的 `hasReachedTheEnd`。
- `peerActivity` 中所有聊天室 ID 與其操作計數，避免只看單一聊天室。
- `SortedDialogList.add()` 的呼叫端堆疊，確認重新加入來自哪個更新事件。
- `virtualList.updateItem()`、批次新增、置頂、清單重建等其他改變位置的操作。
- 凍結期間是否出現 `freezeAction: "kept-existing-item"`，以及原生判斷值 `originalResult` 是否為 `false`。
- 凍結期間是否不再對既有聊天室呼叫 `sortedList.delete()`，但訊息預覽與未讀數仍正常更新。
- 凍結期間是否出現 `sortedList.add:deferred`，解除凍結後是否以原生順序補入，且 `pendingAdditions` 歸零。
- 切換資料夾、未讀篩選，以及聊天室遷移時，原生篩選與移除是否仍正常。

截至 2026-11-28，經過一段時間的實際使用觀察，尚未再次遇到原本的聊天清單跳動；但凍結期間新私訊／新群組是否會立即加入，仍待實際情境驗證。診斷資料最多保留 1000 筆事件，並彙整聊天室操作；只在排序凍結與診斷同時啟用時收集。

## Telegram Web K 原始碼參考

- [AutonomousDialogListBase](https://github.com/morethanwords/tweb/blob/master/src/components/autonomousDialogList/base.ts)
- [AutonomousDialogList](https://github.com/morethanwords/tweb/blob/master/src/components/autonomousDialogList/dialogs.ts)
- [SortedDialogList](https://github.com/morethanwords/tweb/blob/master/src/components/sortedDialogList.ts)
- [DeferredSortedVirtualList](https://github.com/morethanwords/tweb/blob/master/src/components/deferredSortedVirtualList.tsx)
- [AppDialogsManager](https://github.com/morethanwords/tweb/blob/master/src/lib/appDialogsManager.ts)
