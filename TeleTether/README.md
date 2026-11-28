# TeleTether

Telegram Web K 左側聊天清單優化原型。

## 目前版本：0.1.3

0.1.1 診斷顯示：清單移動時，Telegram 會經由 `AutonomousDialogListBase.updateDialog()` → `addOrDeleteDialogIfNeeded()` → `deleteDialog()` 移除聊天項目，之後又經由 `SortedDialogList.add()` 重新加入。每次刪除的 `removePinnedItem()` 與 `removeItem()` 是 `SortedDialogList.delete()` 同時檢查置頂／一般集合的正常行為。

0.1.2 增加針對這條流程的診斷，記錄：

- 每個清單的 `listId` 與 `filterId`。
- `updateDialog()`、`addOrDeleteDialogIfNeeded()`、`canUpdateDialog()` 的呼叫。
- `canUpdateDialog()` 判斷時的 dialogIndex、目前已載入清單的 bottomIndex、loadedItemCount、hasReachedTheEnd 及判斷結果。
- `SortedDialogList.add()` / `delete()` 的呼叫端堆疊。
- `getIndexForKey()` 最終取得的排序索引。

本次 0.1.2 診斷確認：同一清單內有一個聊天室先以小於目前載入清單尾端的索引被移除，隨後又以更新後的索引重新加入。這是「載入範圍判斷」觸發的移除，不是一般的 `sortedList.update()` 排序更新。

0.1.3 在排序凍結期間增加一個窄範圍保護：若聊天室原本已存在於該清單、尚未遷移，且仍符合目前資料夾／未讀篩選，即使它暫時落到已載入範圍之外，也不讓 `canUpdateDialog()` 把它移除。真正不符合篩選或已遷移的聊天室仍照 Telegram 原生邏輯移除。診斷事件會附上 `originalResult` 與 `freezeAction: "kept-existing-item"`，用來確認保護是否真的命中。

0.1.3 不直接攔截 `SortedDialogList.add()`／`delete()`，也不改寫虛擬清單資料；只在上述條件全部成立時，調整 `canUpdateDialog()` 的回傳值。診斷紀錄本身不會阻止其他操作。

## 安裝／更新

使用 Tampermonkey 或 Violentmonkey，開啟 [TeleTether.user.js](https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether.user.js) 安裝或更新，然後重新載入 Telegram Web K。

## 操作

使用者腳本管理器選單提供：

- **切換排序凍結**：開啟／關閉原型功能。
- **查看狀態**：顯示連線、接管清單數及攔截次數。
- **開始更新路徑診斷**：開始記錄凍結期間的內部清單操作。
- **輸出診斷報告**：停止收集並在主控台輸出方法、清單識別、索引判斷值與呼叫堆疊。
- **撤銷攔截**：還原本次注入的函式包裝。

也可以在 Telegram 頁面的開發者主控台使用：

```js
TeleTether.freeze();
TeleTether.unfreeze();
TeleTether.status();
TeleTether.diagnostics(true);
TeleTether.diagnostics(false);
TeleTether.report();
TeleTether.restore();
```

## 測試方式

1. 更新腳本並重新載入 Telegram Web K。
2. 啟用「排序凍結」。
3. 在主控台執行 `TeleTether.diagnostics(true)`。
4. 讓原本會造成聊天項目移動的情況再發生。
5. 執行 `TeleTether.diagnostics(false)`，查看報告。

優先觀察：

- 同一個 `peerId` 是否在同一個 `listId/filterId` 被移除後重新加入。
- `canUpdateDialog()` 的 `dialogIndex` 是否小於 `bottomIndex`，以及當時的 `hasReachedTheEnd`。
- `SortedDialogList.add()` 的呼叫端堆疊，確認重新加入來自哪個更新事件。
- 凍結期間是否出現 `freezeAction: "kept-existing-item"`，以及原生判斷值 `originalResult` 是否為 `false`。
- 凍結期間是否不再對既有聊天室呼叫 `sortedList.delete()`，但訊息預覽與未讀數仍正常更新。
- 切換資料夾、未讀篩選，以及聊天室遷移時，原生篩選與移除是否仍正常。

目前尚未在使用者的 Telegram 帳號上實測 0.1.3。診斷資料最多保留 200 筆，且只在排序凍結與診斷同時啟用時收集。

## Telegram Web K 原始碼參考

- [AutonomousDialogListBase](https://github.com/morethanwords/tweb/blob/master/src/components/autonomousDialogList/base.ts)
- [AutonomousDialogList](https://github.com/morethanwords/tweb/blob/master/src/components/autonomousDialogList/dialogs.ts)
- [SortedDialogList](https://github.com/morethanwords/tweb/blob/master/src/components/sortedDialogList.ts)
- [DeferredSortedVirtualList](https://github.com/morethanwords/tweb/blob/master/src/components/deferredSortedVirtualList.tsx)
- [AppDialogsManager](https://github.com/morethanwords/tweb/blob/master/src/lib/appDialogsManager.ts)
