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

## 試驗版：0.1.6（新增來源辨識）

`TeleTether-v0.1.6.user.js` 是建立在凍結基礎版 0.1.5 上的下一階段試驗版；0.1.5 本身不會被覆寫。

### 新增來源分類

0.1.6 不再把每一次 `SortedDialogList.add()` 都視為相同情況，而是在原生新增流程抵達 `SortedDialogList.add()` 時，依據頁面端已觀察到的來源證據分類：

| 分類 | 判斷依據 | 凍結期間行為 |
|---|---|---|
| `CONFIRMED_NEW` | 已確認的加入群組／頻道事件、自己被加入基本群組、自己的頻道參與狀態從非成員變成成員 | 立即走 Telegram 原生新增 |
| `FIRST_SEEN` | 收到新私人對話訊息，且該 peer 尚未在本次工作階段的任何已接管清單中出現 | 立即走 Telegram 原生新增 |
| `KNOWN_EXISTING` | 該 peer 已在本次工作階段的清單快照中出現，或收到已知 peer 的訊息活動 | 暫緩新增 |
| `UNKNOWN` | 缺乏足夠來源證據 | 暫緩新增，可手動放行 |

來源訊號由頁面端攔截，不再嘗試包裝 worker 內部私有方法：

- `rootScope.dispatchEventSingle('history_multiappend', message)`：接收 worker 傳回的訊息事件；辨識首次出現的私人對話訊息，以及自己加入群組的服務訊息。
- `chat_participation`：參與狀態改為已加入。
- `chat_participant`：檢查頻道成員變動是否為目前帳號本人加入。
- `dialogs_multiupdate`：搭配正在進行的邀請連結加入流程，辨識新出現的群組／頻道 Dialog。
- `rootScope.managers.appChatsManager.joinChannel()`：使用者主動加入頻道／超級群組的 API 入口。
- `rootScope.managers.appChatsManager.addChatUser()`：只有加入對象包含目前帳號本人時才標記。
- `rootScope.managers.appChatInvitesManager.importChatInvite()`：邀請連結加入流程。

已知 peer 會從每份清單的初始項目、原生批次載入項目，以及成功新增項目建立工作階段快照；最多保留 5000 個 peer ID。來源證據保存 120 秒、最多 500 個 peer ID，不記錄訊息本文。

**判斷限制：** `FIRST_SEEN` 的意思是「本次工作階段尚未在已接管清單看過」，不等於 DialogStorage 能證明它是全新對話。若某個舊聊天室在本次工作階段從未載入清單，收到新訊息時也可能成為 `FIRST_SEEN`。沒有足夠證據的群組／頻道則會保持 `UNKNOWN`，不擅自放行。

### 局部放行

新增主控台 API：

```js
TeleTether.pending();
TeleTether.releasePending(peerId);
```

- `pending()`：列出目前各清單的延後項目、分類、原因、來源事件與等待時間。
- `releasePending(peerId)`：只放行指定 peerId 在各清單中的待新增項目，不解除整體凍結。
- 局部放行仍會呼叫 Telegram 原生 `updateDialog()`；Telegram 自己的資料夾篩選、排序資格與載入範圍規則仍然有效。

使用者腳本選單也新增「查看待新增項目」。

### 0.1.6 診斷新增內容

診斷 JSON 的 `schemaVersion` 為 2，新增：

- `domainHookStatus`：頁面端事件入口，以及加入 API 包裝器是否成功安裝；其中 `rootScopeDispatchSingle` 是 worker 事件回到頁面的主要入口。
- `activeSourceHints`：目前仍有效的加入／新訊息／既有活動來源證據。
- `knownPeerCount`、`knownPeerSample`：目前已知 peer 的數量與最近樣本。
- `pendingInviteImports`：仍在等待處理的邀請連結加入流程。
- `sortedList.add:classified`：每次新增的分類、決策、理由、來源事件及 `existedBefore`（此欄位表示本次工作階段是否已在清單看過）。
- `sortedList.add:allowed`：有來源證據而立即走原生新增。
- `sortedList.add:deferred`：既有項目或未知來源而暫緩。
- `pending.manual-release`：人工局部放行紀錄。

### 0.1.6 建議測試

1. **先停用 0.1.5，再安裝 0.1.6。** 兩版不可同時啟用，因為都會包裝相同的 Telegram 清單方法。
2. 重新載入 Telegram Web K，執行 `TeleTether.status()`，確認 `hookedDomains` 至少包含 `rootScopeDispatch` 與 `rootScopeDispatchSingle`。
3. 執行 `TeleTether.freeze()` 與 `TeleTether.diagnostics(true)`。
4. 讓一個本次工作階段尚未出現在清單中的私人對話傳送訊息，預期為 `FIRST_SEEN`／`allowed`。
5. 加入一個原本不在清單中的群組或頻道，預期為 `CONFIRMED_NEW`／`allowed`，且不再只留下空白 Skeleton。
6. 讓已出現在清單中的聊天室收到新訊息，預期為 `KNOWN_EXISTING` 並暫緩新增。
7. 檢查 `TeleTether.pending()`；來源不明項目應標示 `UNKNOWN`。可用 `TeleTether.releasePending(peerId)` 單獨放行。
8. 使用「複製完整診斷 JSON」取得報告，重點檢查 `domainHookStatus`、`activeSourceHints`、`knownPeerSample`、`sortedList.add:classified`、`sortedList.add:allowed` 與 `sortedList.add:deferred`。

0.1.6 已完成靜態語法檢查與來源攔截結構核對，尚未在使用者的 Telegram 工作階段驗證真實加入路徑。新加入群組／頻道是否完整填入原本的虛擬清單預留列，仍以實際測試為準。


## 試驗版：0.1.7（底部訂閱狀態同步）

`TeleTether-v0.1.7.user.js` 保留 0.1.6 的清單凍結與新增來源辨識，另修正 Telegram Web K 底部聊天控制區在加入廣播頻道後沒有切換按鈕狀態的問題。

- 收到 `chat_participation` 後，延後到目前事件處理完成，再確認目前開啟的聊天室是否就是事件對應的頻道。
- 僅處理廣播頻道（`channel.pFlags.broadcast`）；依參與狀態與 `chat.canSend('send_messages')`，同步切換底部「訂閱」按鈕與「靜音／取消靜音」按鈕。
- 顯示通知控制按鈕時，呼叫 Telegram 原本的 `updateChannelMuteButton()` 重新讀取本地通知狀態。
- 不攔截或重送加入 API，不修改右側群組詳細 UI，也不改變清單凍結、排序或新增來源分類。
- 診斷新增 `ui.bottomSubscription.refreshed` 與 `ui.bottomSubscription.skipped`，可確認同步有沒有命中，以及未執行的原因。

**建議測試：** 使用尚未訂閱的公開頻道，在排序凍結開啟時從聊天畫面下方按「訂閱」。成功後預期底部按鈕即切換成靜音／取消靜音；再從右側群組資訊加入另一個頻道，確認原本正常的路徑沒有改變。若要收集診斷，請在操作前執行 `TeleTether.diagnostics(true)`，結束後使用 `TeleTether.copyReport()`，檢查 `ui.bottomSubscription.refreshed`。

0.1.7 已完成靜態語法檢查；底部按鈕即時切換仍需在使用者的 Telegram 工作階段實測。

## 試驗版：0.1.8（滑鼠停留自動凍結與選單精簡）

`TeleTether-v0.1.8.user.js` 延續 0.1.7 的清單凍結、來源辨識與底部訂閱狀態同步，新增滑鼠停留自動凍結：

- 滑鼠移入左側真正的聊天清單（`#column-left #chatlist-container ul.chatlist`）時，自動啟用排序凍結。
- 滑鼠離開聊天清單時，自動解除由滑鼠模式啟用的凍結，並補回凍結期間延後的項目。
- 自動模式初次安裝時預設開啟；可從使用者腳本選單獨立切換，設定會保存於使用者腳本管理器，重新載入頁面後沿用。
- 手動凍結與滑鼠自動凍結是兩個獨立來源。滑鼠離開不會解除手動凍結；關閉自動模式也不會解除手動凍結。
- 只監聽滑鼠型 Pointer Event；搜尋結果、右側面板及其他設定頁面不會觸發自動凍結。
- 使用者腳本選單精簡為「手動切換排序凍結」與「切換滑鼠停留自動凍結」兩項。狀態、診斷、待新增項目及撤銷功能仍保留在 `TeleTether` 主控台 API，不再佔用主選單。

主控台可使用：

```js
TeleTether.status();
TeleTether.freeze();                 // 手動凍結
TeleTether.unfreeze();               // 解除手動凍結
TeleTether.autoFreezeOnHover(false); // 關閉滑鼠自動凍結
TeleTether.autoFreezeOnHover(true);  // 開啟滑鼠自動凍結
```

`TeleTether.status()` 會分別顯示 `manualFreezeEnabled`、`autoFreezeOnHoverEnabled`、`pointerInsideChatList` 與目前生效中的 `freezeEnabled`。

0.1.8 已完成靜態語法檢查與控制流程核對；滑鼠進出清單時的實際互動仍需在 Telegram Web K 工作階段確認。

## 試驗版：0.1.9（選單開關狀態顯示）

`TeleTether-v0.1.9.user.js` 延續 0.1.8 功能，讓使用者腳本管理器中的兩個開關直接顯示目前設定：

- `☑` 表示該開關已啟用，`☐` 表示已關閉。
- 「手動排序凍結」只反映手動凍結狀態。
- 「滑鼠停留自動凍結」反映自動模式是否啟用，不會因滑鼠暫時移出清單而取消勾選。
- 從選單切換、主控台 API 切換，或其他程式路徑改變設定時，都會同步更新選單文字。
- 使用原選單項目 ID 原位更新標籤，不需刪除重建，因此維持兩項選單的原有順序。

0.1.9 已完成靜態語法檢查與選單更新流程核對；圖示顯示效果以使用者腳本管理器實際介面為準。

## 安裝／更新

使用 Tampermonkey 或 Violentmonkey，開啟 [TeleTether-v0.1.9.user.js](https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.9.user.js) 安裝最新試驗版，然後重新載入 Telegram Web K。若要回到上一版，使用 [TeleTether-v0.1.7.user.js](https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.7.user.js)；若要回到來源辨識版，使用 [TeleTether-v0.1.6.user.js](https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.6.user.js)；若要回到穩定凍結基礎版，使用 [TeleTether-v0.1.5.user.js](https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.5.user.js)。請勿同時啟用多個版本。

## 操作

0.1.9 的使用者腳本管理器選單只保留兩項，並用核取方塊符號顯示各開關狀態：

- **☑／☐ 手動排序凍結**：手動固定開啟／關閉凍結。
- **☑／☐ 滑鼠停留自動凍結**：預設開啟；滑鼠進入左側聊天清單時凍結，離開時解除自動凍結。

核取方塊會在選單切換或主控台 API 改變設定時同步更新。狀態、診斷、待新增項目與撤銷功能仍可透過下方的 `TeleTether` 主控台 API 使用。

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
2. 確認滑鼠停留自動凍結已開啟，將滑鼠移入左側聊天清單，或從選單手動凍結。
3. 在主控台執行 `TeleTether.diagnostics(true)`。
4. 讓原本會造成聊天項目移動的情況再發生。
5. 執行 `TeleTether.copyReport()`，將完整診斷 JSON 複製到剪貼簿。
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
