// ==UserScript==
// @name         TeleTether
// @namespace    https://github.com/Mr-holysheep/storage
// @version      0.1.5
// @description  Telegram Web K 聊天清單排序凍結與新增項目延後
// @match        https://web.telegram.org/k/*
// @run-at       document-idle
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @downloadURL  https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.5.user.js
// @updateURL    https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.5.user.js
// ==/UserScript==

(function() {
  'use strict';

  let VERSION = '0.1.5';
  let page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  let freezeEnabled = false;
  let diagnosticsEnabled = false;
  let appManager = null;
  let suppressedSortUpdates = 0;
  let patchedListCount = 0;
  let patchedVirtualListCount = 0;
  let nextListId = 1;
  let patches = [];
  let diagnosticEvents = [];
  let diagnosticCounts = Object.create(null);
  let diagnosticPeerStats = new Map();
  let diagnosticSequence = 0;
  let diagnosticDroppedEvents = 0;
  let diagnosticStartedAt = null;
  let diagnosticEndedAt = null;
  let MAX_DIAGNOSTIC_EVENTS = 1000;
  let patchedManagers = new WeakSet();
  let listStates = new WeakMap();
  let activeListStates = new Set();

  function summarizeItems(items) {
    if (!Array.isArray(items)) {
      return String(items);
    }

    let result = items.slice(0, 12).map(function(item) {
      if (!item || typeof item !== 'object') {
        return String(item);
      }
      let id = item.id !== undefined ? String(item.id) : '?';
      let index = item.index !== undefined ? '@' + item.index : '';
      return id + index;
    });

    if (items.length > 12) {
      result.push('... +' + (items.length - 12));
    }
    return result.join(', ');
  }

  function extractPeerIds(operation, detail) {
    if (detail && typeof detail === 'object' && detail.peerId !== undefined) {
      return [String(detail.peerId)];
    }
    if (typeof detail !== 'string') {
      return [];
    }

    let values = [];
    if (operation === 'virtualList.addItems' || operation === 'virtualList.addPinnedItems' || operation === 'virtualList.ensurePinnedItems') {
      values = detail.split(', ');
    } else {
      values = [detail];
    }

    let peerIds = [];
    for (let i = 0; i < values.length; i++) {
      let value = values[i].trim().split(' -> ')[0].split('@')[0];
      if (/^-?\d+$/.test(value) && !peerIds.includes(value)) {
        peerIds.push(value);
      }
    }
    return peerIds;
  }

  function updatePeerActivity(event) {
    let peerIds = extractPeerIds(event.operation, event.detail);
    for (let i = 0; i < peerIds.length; i++) {
      let peerId = peerIds[i];
      let key = String(event.listId) + ':' + String(event.filterId) + ':' + peerId;
      let item = diagnosticPeerStats.get(key);
      if (!item) {
        item = {
          peerId: peerId,
          listId: event.listId,
          filterId: event.filterId,
          operationCounts: Object.create(null),
          lastDecision: null,
          recentEvents: []
        };
        diagnosticPeerStats.set(key, item);
      }

      item.operationCounts[event.operation] = (item.operationCounts[event.operation] || 0) + 1;
      if (event.operation === 'list.canUpdateDialog' && event.detail && typeof event.detail === 'object') {
        item.lastDecision = {
          time: event.time,
          originalResult: event.detail.originalResult,
          result: event.detail.result,
          freezeAction: event.detail.freezeAction,
          dialogIndex: event.detail.dialogIndex,
          bottomIndex: event.detail.bottomIndex,
          hasReachedTheEnd: event.detail.hasReachedTheEnd
        };
      }

      if (item.recentEvents.length < 8) {
        item.recentEvents.push({
          number: event.number,
          time: event.time,
          operation: event.operation,
          detail: event.detail
        });
      } else {
        item.recentEvents.shift();
        item.recentEvents.push({
          number: event.number,
          time: event.time,
          operation: event.operation,
          detail: event.detail
        });
      }
    }
  }

  function recordMutation(operation, detail, state, stackOffset) {
    if (!diagnosticsEnabled || !freezeEnabled) {
      return;
    }

    let stack = new Error().stack || '';
    let event = {
      number: ++diagnosticSequence,
      time: new Date().toLocaleTimeString(),
      listId: state ? state.listId : null,
      filterId: state ? state.filterId : null,
      operation: operation,
      detail: detail,
      stack: stack.split('\n').slice(stackOffset || 2, (stackOffset || 2) + 12).join('\n')
    };

    diagnosticEvents.push(event);
    if (diagnosticEvents.length > MAX_DIAGNOSTIC_EVENTS) {
      diagnosticEvents.shift();
      diagnosticDroppedEvents++;
    }

    diagnosticCounts[operation] = (diagnosticCounts[operation] || 0) + 1;
    updatePeerActivity(event);
  }

  function addPatch(target, key, original, wrapped) {
    target[key] = wrapped;
    patches.push({target: target, key: key, original: original, wrapped: wrapped});
  }

  function observeVirtualMethod(virtualList, key, operation, describe, state) {
    let original = virtualList[key];
    if (typeof original !== 'function' || original.__teleTetherObserved) {
      return;
    }

    let wrapped = function() {
      if (diagnosticsEnabled && freezeEnabled) {
        recordMutation(operation, describe(arguments), state, 3);
      }
      return original.apply(this, arguments);
    };

    wrapped.__teleTetherObserved = true;
    addPatch(virtualList, key, original, wrapped);
  }

  function getDialogSnapshot(dialog, xd, state) {
    if (!dialog || typeof dialog !== 'object') {
      return String(dialog);
    }

    let sortedItems = xd.sortedList.getSortedItems();
    let last = sortedItems[sortedItems.length - 1];
    let indexKey = xd.indexKey;
    return {
      peerId: dialog.peerId,
      indexKey: indexKey,
      dialogIndex: indexKey ? dialog[indexKey] : undefined,
      bottomIndex: last ? last.index : undefined,
      loadedItemCount: sortedItems.length,
      hasReachedTheEnd: xd.hasReachedTheEnd,
      filterId: state.filterId,
      listId: state.listId
    };
  }

  function shouldKeepExistingDialogDuringFreeze(xd, dialog) {
    if (!freezeEnabled || !dialog || typeof dialog !== 'object' || dialog.migratedTo !== undefined) {
      return false;
    }
    if (typeof xd.getDialogKey !== 'function' || typeof xd.testDialogForFilter !== 'function' || typeof xd.sortedList.has !== 'function') {
      return false;
    }

    try {
      let key = xd.getDialogKey(dialog);
      if (!xd.sortedList.has(key)) {
        return false;
      }
      return xd.testDialogForFilter(dialog) === true;
    } catch (error) {
      return false;
    }
  }

  function patchDialogListMethods(xd, state) {
    let methods = [
      {
        key: 'updateDialog',
        operation: 'list.updateDialog',
        before: function(args) { return getDialogSnapshot(args[0], xd, state); }
      },
      {
        key: 'addOrDeleteDialogIfNeeded',
        operation: 'list.addOrDeleteDialogIfNeeded',
        before: function(args) { return getDialogSnapshot(args[0], xd, state); }
      },
      {
        key: 'canUpdateDialog',
        operation: 'list.canUpdateDialog',
        before: function(args) { return getDialogSnapshot(args[0], xd, state); }
      }
    ];

    for (let i = 0; i < methods.length; i++) {
      let item = methods[i];
      let original = xd[item.key];
      if (typeof original !== 'function' || original.__teleTetherObserved) {
        continue;
      }

      let wrapped = function() {
        let detail = diagnosticsEnabled && freezeEnabled ? item.before(arguments) : null;
        let originalResult;
        let result;
        let freezeKeptExisting = false;
        let previousAddition = state.currentAddition;

        if (item.key === 'addOrDeleteDialogIfNeeded' && typeof xd.getDialogKey === 'function') {
          state.currentAddition = {
            key: xd.getDialogKey(arguments[0]),
            dialog: arguments[0]
          };
        }

        try {
          originalResult = original.apply(this, arguments);
        } finally {
          state.currentAddition = previousAddition;
        }

        result = originalResult;

        if (item.key === 'canUpdateDialog' && !result && shouldKeepExistingDialogDuringFreeze(xd, arguments[0])) {
          result = true;
          freezeKeptExisting = true;
        }

        if (diagnosticsEnabled && freezeEnabled) {
          if (item.key === 'canUpdateDialog') {
            detail.originalResult = originalResult;
            detail.result = result;
            if (freezeKeptExisting) {
              detail.freezeAction = 'kept-existing-item';
            }
          } else if (item.key === 'addOrDeleteDialogIfNeeded') {
            detail.result = result;
          }
          recordMutation(item.operation, detail, state, 3);
        }
        return result;
      };

      wrapped.__teleTetherObserved = true;
      addPatch(xd, item.key, original, wrapped);
    }
  }

  function patchSortedListMethods(sortedList, state) {
    let methods = [
      {key: 'add', describe: function(args) { return String(args[0]); }},
      {key: 'delete', describe: function(args) { return String(args[0]); }},
      {key: 'addDeferredItems', describe: function(args) { return summarizeItems(args[0]); }},
      {key: 'reorderItems', describe: function(args) { return summarizeItems(args[0]); }},
      {key: 'addPinned', describe: function(args) { return String(args[0]); }},
      {key: 'ensurePinned', describe: function(args) { return String(args[0]); }},
      {key: 'removePinned', describe: function(args) { return String(args[0]); }},
      {key: 'clear', describe: function() { return 'clear all items'; }},
      {key: 'destroy', describe: function() { return 'destroy list'; }}
    ];
    for (let i = 0; i < methods.length; i++) {
      let item = methods[i];
      let original = sortedList[item.key];
      if (typeof original !== 'function' || original.__teleTetherObserved) {
        continue;
      }

      let wrapped = function() {
        if (item.key === 'add' && freezeEnabled && state.currentAddition && state.currentAddition.key === arguments[0]) {
          state.pendingDialogs.set(arguments[0], state.currentAddition.dialog);
          recordMutation('sortedList.add:deferred', item.describe(arguments), state, 3);
          return Promise.resolve();
        }
        if (item.key === 'clear' || item.key === 'destroy') {
          state.pendingDialogs.clear();
          state.currentAddition = null;
        }
        if (diagnosticsEnabled && freezeEnabled) {
          recordMutation('sortedList.' + item.key, item.describe(arguments), state, 3);
        }
        return original.apply(this, arguments);
      };

      wrapped.__teleTetherObserved = true;
      addPatch(sortedList, item.key, original, wrapped);
    }

    let originalGetIndex = sortedList.getIndexForKey;
    if (typeof originalGetIndex === 'function' && !originalGetIndex.__teleTetherObserved) {
      let wrappedGetIndex = function() {
        let key = arguments[0];
        let result = originalGetIndex.apply(this, arguments);
        if (diagnosticsEnabled && freezeEnabled) {
          if (result && typeof result.then === 'function') {
            return result.then(function(index) {
              recordMutation('sortedList.getIndexForKey:resolved', String(key) + ' -> ' + String(index), state, 3);
              return index;
            });
          }
          recordMutation('sortedList.getIndexForKey', String(key) + ' -> ' + String(result), state, 3);
        }
        return result;
      };

      wrappedGetIndex.__teleTetherObserved = true;
      addPatch(sortedList, 'getIndexForKey', originalGetIndex, wrappedGetIndex);
    }
  }

  function patchVirtualList(xd, state) {
    let virtualList = xd.sortedList.virtualList;
    if (!virtualList || typeof virtualList.updateItem !== 'function') {
      return false;
    }

    observeVirtualMethod(virtualList, 'updateItem', 'virtualList.updateItem', function(args) {
      return String(args[0]) + ' -> index ' + String(args[1]);
    }, state);
    observeVirtualMethod(virtualList, 'addItems', 'virtualList.addItems', function(args) {
      return summarizeItems(args[0]);
    }, state);
    observeVirtualMethod(virtualList, 'addPinnedItems', 'virtualList.addPinnedItems', function(args) {
      return summarizeItems(args[0]);
    }, state);
    observeVirtualMethod(virtualList, 'ensurePinnedItems', 'virtualList.ensurePinnedItems', function(args) {
      return summarizeItems(args[0]);
    }, state);
    observeVirtualMethod(virtualList, 'removeItem', 'virtualList.removeItem', function(args) {
      return String(args[0]);
    }, state);
    observeVirtualMethod(virtualList, 'removePinnedItem', 'virtualList.removePinnedItem', function(args) {
      return String(args[0]);
    }, state);
    observeVirtualMethod(virtualList, 'clear', 'virtualList.clear', function() {
      return 'clear all items';
    }, state);

    patchedVirtualListCount++;
    return true;
  }

  function patchList(xd) {
    if (!xd || typeof xd.updateDialog !== 'function' || !xd.sortedList || typeof xd.sortedList.update !== 'function') {
      return false;
    }

    let existingState = listStates.get(xd);
    if (existingState) {
      return true;
    }

    let sortedList = xd.sortedList;
    let state = {
      listId: nextListId++,
      filterId: xd.filterId === undefined ? null : xd.filterId,
      insideUpdateDialog: 0,
      currentAddition: null,
      pendingDialogs: new Map(),
      xd: xd
    };

    patchDialogListMethods(xd, state);
    patchSortedListMethods(sortedList, state);
    patchVirtualList(xd, state);

    let originalSortedUpdate = sortedList.update;
    let wrappedSortedUpdate = function() {
      if (freezeEnabled && state.insideUpdateDialog > 0) {
        suppressedSortUpdates++;
        recordMutation('sortedList.update:suppressed', String(arguments[0]), state, 3);
        return Promise.resolve();
      }
      if (diagnosticsEnabled && freezeEnabled) {
        recordMutation('sortedList.update:allowed', String(arguments[0]), state, 3);
      }
      return originalSortedUpdate.apply(this, arguments);
    };

    addPatch(sortedList, 'update', originalSortedUpdate, wrappedSortedUpdate);

    let originalUpdateDialog = xd.updateDialog;
    let wrappedUpdateDialog = function() {
      state.insideUpdateDialog++;
      try {
        return originalUpdateDialog.apply(this, arguments);
      } finally {
        state.insideUpdateDialog--;
      }
    };

    addPatch(xd, 'updateDialog', originalUpdateDialog, wrappedUpdateDialog);
    listStates.set(xd, state);
    activeListStates.add(state);
    patchedListCount++;
    console.info('[TeleTether] 已接管清單', {listId: state.listId, filterId: state.filterId});
    return true;
  }

  function patchManager(manager) {
    if (!manager || patchedManagers.has(manager)) {
      return false;
    }

    if (typeof manager.l === 'function') {
      let originalFactory = manager.l;
      let wrappedFactory = function() {
        let result = originalFactory.apply(this, arguments);
        if (result && result.xd) {
          patchList(result.xd);
        }
        return result;
      };

      addPatch(manager, 'l', originalFactory, wrappedFactory);
    }

    if (manager.xds) {
      for (let key in manager.xds) {
        patchList(manager.xds[key]);
      }
    }
    patchList(manager.xd);

    patchedManagers.add(manager);
    appManager = manager;
    return true;
  }

  function findManager() {
    let manager = page.appDialogsManager;
    if (!manager || typeof manager.l !== 'function' || !manager.xds) {
      return false;
    }
    return patchManager(manager);
  }

  function flushPendingAdditions() {
    let replayed = 0;
    let discarded = 0;

    for (let state of activeListStates) {
      if (!state.pendingDialogs.size) {
        continue;
      }

      let entries = Array.from(state.pendingDialogs.values());
      state.pendingDialogs.clear();

      for (let i = 0; i < entries.length; i++) {
        let dialog = entries[i];
        if (!state.xd || typeof state.xd.updateDialog !== 'function') {
          discarded++;
          continue;
        }

        try {
          state.xd.updateDialog(dialog);
          replayed++;
        } catch (error) {
          console.warn('[TeleTether] 延後項目恢復失敗。', {
            listId: state.listId,
            filterId: state.filterId,
            peerId: dialog && dialog.peerId,
            error: error
          });
        }
      }
    }

    if (replayed || discarded) {
      console.info('[TeleTether] 已解除凍結並處理延後項目。', {replayed: replayed, discarded: discarded});
    }
    return {replayed: replayed, discarded: discarded};
  }

  function setFrozen(enabled) {
    let wasFrozen = freezeEnabled;
    freezeEnabled = Boolean(enabled);
    console.info('[TeleTether]', freezeEnabled ? '已啟用：聊天項目排序凍結' : '已停用：恢復 Telegram 原生排序');
    if (wasFrozen && !freezeEnabled) {
      flushPendingAdditions();
    }
    return getStatus();
  }

  function toggleFreeze() {
    return setFrozen(!freezeEnabled);
  }

  function resetDiagnosticData() {
    diagnosticEvents = [];
    diagnosticCounts = Object.create(null);
    diagnosticPeerStats = new Map();
    diagnosticSequence = 0;
    diagnosticDroppedEvents = 0;
    diagnosticStartedAt = new Date().toISOString();
    diagnosticEndedAt = null;
  }

  function startDiagnostics() {
    resetDiagnosticData();
    diagnosticsEnabled = true;
    console.info('[TeleTether] 診斷收集已開始。事件上限 1000 筆，會彙整所有記錄到的聊天室 ID。');
    return getStatus();
  }

  function buildDiagnosticsReport() {
    let operationSummary = Object.keys(diagnosticCounts).map(function(operation) {
      return {operation: operation, count: diagnosticCounts[operation]};
    });
    let peerActivity = Array.from(diagnosticPeerStats.values()).map(function(item) {
      return {
        peerId: item.peerId,
        listId: item.listId,
        filterId: item.filterId,
        operationCounts: item.operationCounts,
        lastDecision: item.lastDecision,
        recentEvents: item.recentEvents
      };
    });

    return {
      schemaVersion: 1,
      scriptVersion: VERSION,
      startedAt: diagnosticStartedAt,
      endedAt: diagnosticEndedAt,
      generatedAt: new Date().toISOString(),
      freezeEnabled: freezeEnabled,
      summary: {
        totalEvents: diagnosticSequence,
        retainedEvents: diagnosticEvents.length,
        droppedEvents: diagnosticDroppedEvents,
        maxRetainedEvents: MAX_DIAGNOSTIC_EVENTS,
        operations: operationSummary
      },
      peerActivity: peerActivity,
      events: diagnosticEvents.slice()
    };
  }

  function reportDiagnostics() {
    diagnosticsEnabled = false;
    diagnosticEndedAt = new Date().toISOString();
    let report = buildDiagnosticsReport();

    console.group('[TeleTether] 清單更新診斷摘要');
    console.table(report.summary.operations);
    console.table(report.peerActivity.map(function(item) {
      return {
        peerId: item.peerId,
        listId: item.listId,
        filterId: item.filterId,
        operationCounts: JSON.stringify(item.operationCounts),
        lastDecision: item.lastDecision ? JSON.stringify(item.lastDecision) : ''
      };
    }));
    console.info('[TeleTether] 完整資料已保留在報告物件；請使用 TeleTether.copyReport() 一鍵複製 JSON。', report.summary);
    console.groupEnd();

    return report;
  }

  function copyDiagnosticsReport() {
    let report = diagnosticsEnabled ? reportDiagnostics() : buildDiagnosticsReport();
    let payload = JSON.stringify(report, null, 2);

    if (typeof GM_setClipboard === 'function') {
      try {
        GM_setClipboard(payload, 'text');
        console.info('[TeleTether] 診斷 JSON 已送交剪貼簿。直接貼上即可。', {
          totalEvents: report.summary.totalEvents,
          retainedEvents: report.summary.retainedEvents,
          droppedEvents: report.summary.droppedEvents,
          trackedChats: report.peerActivity.length
        });
        return true;
      } catch (error) {
        console.error('[TeleTether] 剪貼簿複製失敗。', error);
      }
    }

    if (page.navigator && page.navigator.clipboard && typeof page.navigator.clipboard.writeText === 'function') {
      return page.navigator.clipboard.writeText(payload).then(function() {
        console.info('[TeleTether] 診斷 JSON 已複製到剪貼簿。');
        return true;
      });
    }

    console.error('[TeleTether] 此使用者腳本管理器未提供剪貼簿 API，請確認 GM_setClipboard 權限。');
    return false;
  }

  function clearDiagnostics() {
    resetDiagnosticData();
    console.info('[TeleTether] 診斷資料已清空。');
    return getStatus();
  }

  function getStatus() {
    return {
      version: VERSION,
      connected: !!appManager,
      freezeEnabled: freezeEnabled,
      diagnosticsEnabled: diagnosticsEnabled,
      patchedLists: patchedListCount,
      patchedVirtualLists: patchedVirtualListCount,
      suppressedSortUpdates: suppressedSortUpdates,
      diagnosticEvents: diagnosticEvents.length,
      droppedDiagnosticEvents: diagnosticDroppedEvents,
      pendingAdditions: Array.from(activeListStates).reduce(function(total, state) {
        return total + state.pendingDialogs.size;
      }, 0)
    };
  }

  function restore() {
    setFrozen(false);
    diagnosticsEnabled = false;
    for (let i = patches.length - 1; i >= 0; i--) {
      let patch = patches[i];
      if (patch.target[patch.key] === patch.wrapped) {
        patch.target[patch.key] = patch.original;
      }
    }
    patches.length = 0;
    activeListStates.clear();
    console.info('[TeleTether] 已撤銷本次注入的攔截與診斷；重新載入頁面可重新啟用。');
    return getStatus();
  }

  page.TeleTether = {
    version: VERSION,
    freeze: function() { return setFrozen(true); },
    unfreeze: function() { return setFrozen(false); },
    toggle: toggleFreeze,
    status: getStatus,
    diagnostics: function(enabled) {
      return enabled ? startDiagnostics() : reportDiagnostics();
    },
    report: reportDiagnostics,
    copyReport: copyDiagnosticsReport,
    clearDiagnostics: clearDiagnostics,
    restore: restore
  };

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('TeleTether：切換排序凍結', toggleFreeze);
    GM_registerMenuCommand('TeleTether：查看狀態', function() {
      console.table(getStatus());
    });
    GM_registerMenuCommand('TeleTether：開始更新路徑診斷', startDiagnostics);
    GM_registerMenuCommand('TeleTether：查看診斷摘要', reportDiagnostics);
    GM_registerMenuCommand('TeleTether：複製完整診斷 JSON', copyDiagnosticsReport);
    GM_registerMenuCommand('TeleTether：撤銷攔截', restore);
  }

  if (!findManager()) {
    let observer = new MutationObserver(function() {
      if (findManager()) {
        observer.disconnect();
        console.info('[TeleTether] 已連接 Telegram Web K。', getStatus());
      }
    });
    observer.observe(document.documentElement, {childList: true, subtree: true});
  } else {
    console.info('[TeleTether] 已連接 Telegram Web K。', getStatus());
  }
})();
