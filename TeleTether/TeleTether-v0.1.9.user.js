// ==UserScript==
// @name         TeleTether v0.1.9
// @namespace    https://github.com/Mr-holysheep/storage
// @version      0.1.9
// @description  Telegram Web K 聊天清單排序凍結與滑鼠停留自動凍結
// @match        https://web.telegram.org/k/*
// @run-at       document-idle
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @downloadURL  https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.9.user.js
// @updateURL    https://raw.githubusercontent.com/Mr-holysheep/storage/main/TeleTether/TeleTether-v0.1.9.user.js
// ==/UserScript==

(function() {
  'use strict';

  let VERSION = '0.1.9';
  let page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  let freezeEnabled = false;
  let manualFreezeEnabled = false;
  let autoFreezeOnHoverEnabled = readAutoFreezePreference();
  let pointerInsideChatList = false;
  let hoverFreezeListenersInstalled = false;
  let hoverFreezeHandlers = null;
  let menuCommandIds = {manual: null, auto: null};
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
  let sourceHints = new Map();
  let knownPeers = new Map();
  let pendingInviteImports = [];
  let domainHookStatus = {rootScopeDispatch: false, rootScopeDispatchSingle: false, joinChannel: false, addSelfToGroup: false, importChatInvite: false};
  let patchedRootScopes = new WeakSet();
  let patchedManagerHubs = new WeakSet();
  let MAX_KNOWN_PEERS = 5000;
  let SOURCE_EVIDENCE_TTL = 120000;
  let MAX_SOURCE_EVIDENCE = 500;

  function readAutoFreezePreference() {
    if (typeof GM_getValue !== 'function') {
      return true;
    }
    try {
      return GM_getValue('autoFreezeOnHover', true) !== false;
    } catch (error) {
      console.warn('[TeleTether] 無法讀取滑鼠自動凍結設定，改用預設開啟。', error);
      return true;
    }
  }

  function persistAutoFreezePreference() {
    if (typeof GM_setValue !== 'function') {
      return;
    }
    try {
      GM_setValue('autoFreezeOnHover', autoFreezeOnHoverEnabled);
    } catch (error) {
      console.warn('[TeleTether] 無法儲存滑鼠自動凍結設定。', error);
    }
  }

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
      if (event.operation === 'sortedList.add:classified' && event.detail && typeof event.detail === 'object') {
        item.lastDecision = {
          time: event.time,
          classification: event.detail.classification,
          action: event.detail.action,
          reason: event.detail.reason,
          sourceEvent: event.detail.sourceEvent,
          sourceCategory: event.detail.sourceCategory,
          existedBefore: event.detail.existedBefore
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

  function normalizePeerId(peerId) {
    if (peerId === undefined || peerId === null) {
      return null;
    }
    return String(peerId);
  }

  function pruneEvidenceMap(map) {
    let now = Date.now();
    for (let [key, value] of map) {
      if (!value || now - value.at > SOURCE_EVIDENCE_TTL) {
        map.delete(key);
      }
    }
    while (map.size > MAX_SOURCE_EVIDENCE) {
      map.delete(map.keys().next().value);
    }
  }

  function getEvidence(map, peerId) {
    let key = normalizePeerId(peerId);
    if (key === null) {
      return null;
    }
    let value = map.get(key);
    if (!value || Date.now() - value.at > SOURCE_EVIDENCE_TTL) {
      map.delete(key);
      return null;
    }
    return value;
  }

  function markSourceHint(peerId, category, sourceEvent, detail) {
    let key = normalizePeerId(peerId);
    if (key === null) {
      return null;
    }

    let priorities = {
      CONFIRMED_JOIN: 100,
      FIRST_SEEN_MESSAGE: 80,
      EXISTING_ACTIVITY: 50
    };
    let priority = priorities[category] || 0;
    let previous = getEvidence(sourceHints, key);
    if (previous && previous.priority > priority) {
      return previous;
    }

    let hint = {
      peerId: key,
      category: category,
      sourceEvent: sourceEvent,
      detail: detail || null,
      at: Date.now(),
      priority: priority
    };
    sourceHints.set(key, hint);
    pruneEvidenceMap(sourceHints);
    recordMutation('source.hint', {
      peerId: key,
      category: category,
      sourceEvent: sourceEvent,
      detail: detail || null
    }, null, 3);
    return hint;
  }

  function clearSourceHint(peerId, expectedHint) {
    let key = normalizePeerId(peerId);
    if (key !== null && sourceHints.get(key) === expectedHint) {
      sourceHints.delete(key);
    }
  }

  function rememberKnownPeer(peerId, source) {
    let key = normalizePeerId(peerId);
    if (key === null) {
      return;
    }
    knownPeers.delete(key);
    knownPeers.set(key, {at: Date.now(), source: source || 'list'});
    while (knownPeers.size > MAX_KNOWN_PEERS) {
      knownPeers.delete(knownPeers.keys().next().value);
    }
  }

  function hasKnownPeer(peerId) {
    let key = normalizePeerId(peerId);
    if (key === null) {
      return false;
    }
    let item = knownPeers.get(key);
    if (!item) {
      return false;
    }
    knownPeers.delete(key);
    knownPeers.set(key, item);
    return true;
  }

  function isOwnPeer(peerId) {
    let myId = page.rootScope && page.rootScope.myId;
    return myId !== undefined && myId !== null && String(peerId) === String(myId);
  }

  function toChatPeerId(chatId) {
    let id = Number(chatId);
    return Number.isFinite(id) && id !== 0 ? -Math.abs(id) : null;
  }

  function isInactiveParticipant(participant) {
    if (!participant || participant._ === 'channelParticipantLeft' || (participant.pFlags && participant.pFlags.left)) {
      return true;
    }
    return participant._ === 'channelParticipantBanned' &&
      !!(participant.banned_rights && participant.banned_rights.pFlags && participant.banned_rights.pFlags.view_messages);
  }

  function markMessageSource(message) {
    if (!message || message.peerId === undefined || message.peerId === null) {
      return;
    }
    let peerId = message.peerId;
    let action = message._ === 'messageService' && message.action ? message.action : null;
    let actionType = action && action._;
    let selfInUsers = action && Array.isArray(action.users) && action.users.some(function(userId) {
      return isOwnPeer(userId);
    });
    let selfJoinActions = [
      'messageActionChatJoined',
      'messageActionChatJoinedYou',
      'messageActionChatReturn',
      'messageActionChatReturnYou',
      'messageActionChatJoinedByLink',
      'messageActionChatJoinedByRequest',
      'messageActionChatJoinedViaCommunity'
    ];
    if (actionType === 'messageActionChatAddUser' || actionType === 'messageActionChatAddUsers' || selfInUsers) {
      if (selfInUsers) {
        markSourceHint(peerId, 'CONFIRMED_JOIN', 'RootScope.history_multiappend:service-add-self', {
          action: actionType
        });
        return;
      }
    }
    if (selfJoinActions.includes(actionType) && isOwnPeer(message.fromId)) {
      markSourceHint(peerId, 'CONFIRMED_JOIN', 'RootScope.history_multiappend:service-join-self', {
        action: actionType
      });
      return;
    }

    let numericPeerId = Number(peerId);
    if (Number.isFinite(numericPeerId) && numericPeerId > 0 && !isOwnPeer(peerId)) {
      if (!hasKnownPeer(peerId)) {
        markSourceHint(peerId, 'FIRST_SEEN_MESSAGE', 'RootScope.history_multiappend:new-user-peer', {
          messageId: message.id !== undefined ? message.id : message.mid,
          outgoing: !!(message.pFlags && message.pFlags.out)
        });
      } else {
        markSourceHint(peerId, 'EXISTING_ACTIVITY', 'RootScope.history_multiappend:known-user-peer', {
          messageId: message.id !== undefined ? message.id : message.mid
        });
      }
    } else if (hasKnownPeer(peerId)) {
      markSourceHint(peerId, 'EXISTING_ACTIVITY', 'RootScope.history_multiappend:known-chat-peer', {
        messageId: message.id !== undefined ? message.id : message.mid
      });
    }
  }

  function markChannelMembership(update) {
    if (!update || !isOwnPeer(update.user_id) || !update.new_participant || isInactiveParticipant(update.new_participant)) {
      return;
    }
    if (!isInactiveParticipant(update.prev_participant)) {
      return;
    }
    let peerId = toChatPeerId(update.channel_id);
    if (peerId !== null) {
      markSourceHint(peerId, 'CONFIRMED_JOIN', 'RootScope.chat_participant:self-joined', {
        previousParticipant: update.prev_participant && update.prev_participant._,
        newParticipant: update.new_participant._
      });
    }
  }

  function findNewInviteDialog(dialogMap) {
    if (!pendingInviteImports.length || !dialogMap || typeof dialogMap.forEach !== 'function' || typeof dialogMap.entries !== 'function') {
      return;
    }
    let intent = pendingInviteImports[pendingInviteImports.length - 1];
    if (Date.now() - intent.at > SOURCE_EVIDENCE_TTL) {
      pendingInviteImports = pendingInviteImports.filter(function(item) {
        return Date.now() - item.at <= SOURCE_EVIDENCE_TTL;
      });
      return;
    }
    for (let [peerId, value] of dialogMap) {
      let dialog = value && value.dialog;
      if (!dialog || dialog.peerId === undefined || Number(dialog.peerId) >= 0 || hasKnownPeer(dialog.peerId)) {
        continue;
      }
      markSourceHint(dialog.peerId, 'CONFIRMED_JOIN', 'RootScope.dialogs_multiupdate:invite-import', {
        dialogType: dialog._
      });
      intent.matched = true;
      intent.peerId = String(dialog.peerId);
      return;
    }
  }

  function classifyAddition(dialog) {
    let peerId = dialog && dialog.peerId;
    let hint = getEvidence(sourceHints, peerId);
    let known = hasKnownPeer(peerId);
    let result = {
      peerId: normalizePeerId(peerId),
      classification: 'UNKNOWN',
      action: 'defer',
      reason: 'no-reliable-source',
      sourceEvent: hint ? hint.sourceEvent : null,
      sourceCategory: hint ? hint.category : null,
      existedBefore: known,
      evidenceAgeMs: hint ? Date.now() - hint.at : null
    };

    if (hint && hint.category === 'CONFIRMED_JOIN') {
      result.classification = 'CONFIRMED_NEW';
      result.action = 'allow';
      result.reason = 'confirmed-membership-or-invite-event';
    } else if (known) {
      result.classification = 'KNOWN_EXISTING';
      result.reason = 'peer-was-already-present-in-a-chat-list';
    } else if (hint && hint.category === 'FIRST_SEEN_MESSAGE') {
      result.classification = 'FIRST_SEEN';
      result.action = 'allow';
      result.reason = 'first-seen-private-peer-message';
    } else if (hint && hint.category === 'EXISTING_ACTIVITY') {
      result.classification = 'KNOWN_EXISTING';
      result.reason = 'message-activity-on-known-peer';
    }

    return result;
  }

  function seedKnownPeers(sortedList, state) {
    if (!sortedList || typeof sortedList.getSortedItems !== 'function') {
      return;
    }
    try {
      let items = sortedList.getSortedItems();
      for (let i = 0; i < items.length; i++) {
        if (items[i] && items[i].id !== undefined) {
          rememberKnownPeer(items[i].id, 'initial-list:' + state.listId);
        }
      }
      recordMutation('knownPeers.seeded', {
        listId: state.listId,
        filterId: state.filterId,
        count: items.length
      }, state, 3);
    } catch (error) {
      console.warn('[TeleTether] 無法讀取初始清單項目作為已知聊天室快照。', {
        listId: state.listId,
        error: error
      });
    }
  }

  function refreshBottomSubscriptionUI(peerId, left, sourceEvent) {
    let target = normalizePeerId(peerId);
    if (target === null || typeof left !== 'boolean') {
      return;
    }

    page.setTimeout(function() {
      let appImManager = page.appImManager;
      let chat = appImManager && appImManager.chat;
      if (!chat || normalizePeerId(chat.peerId) !== target) {
        recordMutation('ui.bottomSubscription.skipped', {
          peerId: target,
          left: left,
          reason: 'current-chat-mismatch',
          sourceEvent: sourceEvent
        }, null, 3);
        return;
      }

      let input = chat.input;
      let peer = chat.peer;
      if (!input || !input.joinBtn || !input.channelMuteBtn) {
        recordMutation('ui.bottomSubscription.skipped', {
          peerId: target,
          left: left,
          reason: 'bottom-controls-unavailable',
          sourceEvent: sourceEvent
        }, null, 3);
        return;
      }
      if (!peer || peer._ !== 'channel' || !peer.pFlags || !peer.pFlags.broadcast) {
        recordMutation('ui.bottomSubscription.skipped', {
          peerId: target,
          left: left,
          reason: 'not-a-broadcast-channel',
          sourceEvent: sourceEvent
        }, null, 3);
        return;
      }

      let canSendPromise;
      try {
        canSendPromise = chat.canSend('send_messages');
      } catch (error) {
        recordMutation('ui.bottomSubscription.skipped', {
          peerId: target,
          left: left,
          reason: 'can-send-check-threw',
          error: error && error.message ? error.message : String(error),
          sourceEvent: sourceEvent
        }, null, 3);
        return;
      }

      Promise.resolve(canSendPromise).then(function(canSend) {
        if (appImManager.chat !== chat || normalizePeerId(chat.peerId) !== target) {
          return;
        }

        let showSubscription = left && !canSend;
        let showMute = !left && !canSend;
        input.joinBtn.classList.toggle('hide', !showSubscription);
        input.channelMuteBtn.classList.toggle('hide', !showMute);
        if (showMute && typeof input.updateChannelMuteButton === 'function') {
          input.updateChannelMuteButton();
        }

        recordMutation('ui.bottomSubscription.refreshed', {
          peerId: target,
          left: left,
          canSend: !!canSend,
          showSubscription: showSubscription,
          showMute: showMute,
          sourceEvent: sourceEvent
        }, null, 3);
      }).catch(function(error) {
        recordMutation('ui.bottomSubscription.skipped', {
          peerId: target,
          left: left,
          reason: 'can-send-check-rejected',
          error: error && error.message ? error.message : String(error),
          sourceEvent: sourceEvent
        }, null, 3);
      });
    }, 0);
  }

  function processPageEvent(eventName, payload) {
    if (eventName === 'history_multiappend') {
      markMessageSource(payload);
    } else if (eventName === 'chat_participation' && payload) {
      let peerId = toChatPeerId(payload.chatId);
      if (peerId !== null && payload.left === false) {
        markSourceHint(peerId, 'CONFIRMED_JOIN', 'RootScope.chat_participation:joined', {
          chatId: String(payload.chatId)
        });
      }
      if (peerId !== null && typeof payload.left === 'boolean') {
        refreshBottomSubscriptionUI(peerId, payload.left, 'RootScope.chat_participation');
      }
    } else if (eventName === 'chat_participant') {
      markChannelMembership(payload);
    } else if (eventName === 'dialogs_multiupdate') {
      findNewInviteDialog(payload);
    }
  }

  function patchPageEvents() {
    let rootScope = page.rootScope;
    if (!rootScope || patchedRootScopes.has(rootScope)) {
      return false;
    }
    let patched = false;
    let eventMethods = ['dispatchEvent', 'dispatchEventSingle'];
    for (let i = 0; i < eventMethods.length; i++) {
      let key = eventMethods[i];
      let original = rootScope[key];
      if (typeof original !== 'function' || original.__teleTetherObserved) {
        continue;
      }
      let wrapped = function() {
        processPageEvent(arguments[0], arguments[1]);
        return original.apply(this, arguments);
      };
      wrapped.__teleTetherObserved = true;
      addPatch(rootScope, key, original, wrapped);
      domainHookStatus[key === 'dispatchEventSingle' ? 'rootScopeDispatchSingle' : 'rootScopeDispatch'] = true;
      patched = true;
    }
    if (patched) {
      patchedRootScopes.add(rootScope);
    }
    return patched;
  }

  function patchPublicManagerMethod(hub, managerName, methodName, createWrapper, statusKey) {
    if (!hub) {
      return false;
    }
    let currentManager = hub[managerName];
    if (!currentManager) {
      return false;
    }
    let originalMethod;
    try {
      originalMethod = currentManager[methodName];
    } catch (error) {
      return false;
    }
    if (typeof originalMethod !== 'function') {
      return false;
    }
    let wrappedMethod = createWrapper(originalMethod);
    let wrappedManager = new Proxy(currentManager, {
      get: function(target, property, receiver) {
        if (property === methodName) {
          return wrappedMethod;
        }
        return Reflect.get(target, property, receiver);
      }
    });
    hub[managerName] = wrappedManager;
    patches.push({target: hub, key: managerName, original: currentManager, wrapped: wrappedManager});
    domainHookStatus[statusKey] = true;
    return true;
  }

  function patchPageManagers() {
    let hub = page.rootScope && page.rootScope.managers;
    if (!hub || patchedManagerHubs.has(hub)) {
      return false;
    }
    let patched = false;
    patched = patchPublicManagerMethod(hub, 'appChatsManager', 'joinChannel', function(original) {
      return function() {
        let peerId = toChatPeerId(arguments[0]);
        let hint = peerId !== null ?
          markSourceHint(peerId, 'CONFIRMED_JOIN', 'TabManagers.appChatsManager.joinChannel', {chatId: String(arguments[0])}) :
          null;
        let result;
        try {
          result = original.apply(this, arguments);
        } catch (error) {
          clearSourceHint(peerId, hint);
          throw error;
        }
        if (result && typeof result.then === 'function') {
          return result.then(function(value) {
            if (value && value._ === 'chatInviteJoinWebView') {
              clearSourceHint(peerId, hint);
            }
            return value;
          }, function(error) {
            clearSourceHint(peerId, hint);
            throw error;
          });
        }
        return result;
      };
    }, 'joinChannel') || patched;

    patched = patchPublicManagerMethod(hub, 'appChatsManager', 'addChatUser', function(original) {
      return function() {
        let chatId = arguments[0];
        let userIds = Array.isArray(arguments[1]) ? arguments[1] : [arguments[1]];
        let myId = page.rootScope && page.rootScope.myId;
        let isSelfJoin = myId !== undefined && myId !== null && userIds.some(function(userId) {
          return String(userId) === String(myId);
        });
        let peerId = isSelfJoin ? toChatPeerId(chatId) : null;
        let hint = peerId !== null ?
          markSourceHint(peerId, 'CONFIRMED_JOIN', 'TabManagers.appChatsManager.addChatUser:self', {chatId: String(chatId)}) :
          null;
        let result;
        try {
          result = original.apply(this, arguments);
        } catch (error) {
          clearSourceHint(peerId, hint);
          throw error;
        }
        if (hint && result && typeof result.then === 'function') {
          return result.then(function(value) {
            let missingSelf = Array.isArray(value) && value.some(function(item) {
              return item && String(item.user_id) === String(myId);
            });
            if (missingSelf) {
              clearSourceHint(peerId, hint);
            }
            return value;
          }, function(error) {
            clearSourceHint(peerId, hint);
            throw error;
          });
        }
        return result;
      };
    }, 'addSelfToGroup') || patched;

    patched = patchPublicManagerMethod(hub, 'appChatInvitesManager', 'importChatInvite', function(original) {
      return function() {
        let intent = {at: Date.now(), matched: false, peerId: null};
        pendingInviteImports.push(intent);
        pendingInviteImports = pendingInviteImports.slice(-10);
        let result;
        try {
          result = original.apply(this, arguments);
        } catch (error) {
          pendingInviteImports = pendingInviteImports.filter(function(item) { return item !== intent; });
          throw error;
        }
        if (result && typeof result.then === 'function') {
          return result.then(function(value) {
            if (typeof value === 'number' || typeof value === 'string') {
              let peerId = toChatPeerId(value);
              if (peerId !== null) {
                markSourceHint(peerId, 'CONFIRMED_JOIN', 'TabManagers.appChatInvitesManager.importChatInvite:success', {
                  chatId: String(value),
                  eventMatched: intent.matched
                });
              }
            }
            pendingInviteImports = pendingInviteImports.filter(function(item) { return item !== intent; });
            return value;
          }, function(error) {
            pendingInviteImports = pendingInviteImports.filter(function(item) { return item !== intent; });
            throw error;
          });
        }
        pendingInviteImports = pendingInviteImports.filter(function(item) { return item !== intent; });
        return result;
      };
    }, 'importChatInvite') || patched;

    patchedManagerHubs.add(hub);
    return patched;
  }

  function patchMethod(target, key, createWrapper) {
    if (!target) {
      return false;
    }
    let original = target[key];
    if (typeof original !== 'function' || original.__teleTetherObserved) {
      return false;
    }
    let wrapped = createWrapper(original);
    if (typeof wrapped !== 'function') {
      return false;
    }
    wrapped.__teleTetherObserved = true;
    addPatch(target, key, original, wrapped);
    return true;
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
        if (item.key === 'add' && state.currentAddition && state.currentAddition.key === arguments[0]) {
          let addition = state.currentAddition;
          let peerId = addition.dialog && addition.dialog.peerId;
          let classification = classifyAddition(addition.dialog);
          let manualRelease = state.releaseKeys.has(arguments[0]);

          if (freezeEnabled && manualRelease) {
            state.releaseKeys.delete(arguments[0]);
            state.pendingDialogs.delete(arguments[0]);
            recordMutation('sortedList.add:manual-release', {
              peerId: normalizePeerId(peerId),
              classification: classification.classification,
              reason: 'manual-release'
            }, state, 3);
          } else if (freezeEnabled && classification.action === 'defer') {
            let pending = {
              dialog: addition.dialog,
              classification: classification.classification,
              reason: classification.reason,
              sourceEvent: classification.sourceEvent,
              sourceCategory: classification.sourceCategory,
              existedBefore: classification.existedBefore,
              queuedAt: Date.now()
            };
            state.pendingDialogs.set(arguments[0], pending);
            recordMutation('sortedList.add:classified', {
              peerId: normalizePeerId(peerId),
              classification: classification.classification,
              action: 'defer',
              reason: classification.reason,
              sourceEvent: classification.sourceEvent,
              sourceCategory: classification.sourceCategory,
              existedBefore: classification.existedBefore
            }, state, 3);
            recordMutation('sortedList.add:deferred', {
              peerId: normalizePeerId(peerId),
              classification: classification.classification,
              reason: classification.reason
            }, state, 3);
            return Promise.resolve();
          } else {
            state.pendingDialogs.delete(arguments[0]);
            if (freezeEnabled) {
              recordMutation('sortedList.add:classified', {
                peerId: normalizePeerId(peerId),
                classification: classification.classification,
                action: 'allow',
                reason: classification.reason,
                sourceEvent: classification.sourceEvent,
                sourceCategory: classification.sourceCategory,
                existedBefore: classification.existedBefore
              }, state, 3);
              recordMutation('sortedList.add:allowed', {
                peerId: normalizePeerId(peerId),
                classification: classification.classification,
                reason: classification.reason
              }, state, 3);
            }
          }
        }
        if (item.key === 'addDeferredItems' && Array.isArray(arguments[0])) {
          for (let i = 0; i < arguments[0].length; i++) {
            if (arguments[0][i] && arguments[0][i].id !== undefined) {
              rememberKnownPeer(arguments[0][i].id, 'deferred-list:' + state.listId);
            }
          }
        } else if ((item.key === 'addPinned' || item.key === 'ensurePinned') && arguments[0] !== undefined) {
          rememberKnownPeer(arguments[0], 'pinned-list:' + state.listId);
        }
        if (item.key === 'clear' || item.key === 'destroy') {
          state.pendingDialogs.clear();
          state.releaseKeys.clear();
          state.currentAddition = null;
        }
        if (diagnosticsEnabled && freezeEnabled) {
          recordMutation('sortedList.' + item.key, item.describe(arguments), state, 3);
        }
        let nativeResult = original.apply(this, arguments);
        if (item.key === 'add' && state.currentAddition && state.currentAddition.key === arguments[0]) {
          let peerId = state.currentAddition.dialog && state.currentAddition.dialog.peerId;
          if (nativeResult && typeof nativeResult.then === 'function') {
            return nativeResult.then(function(value) {
              rememberKnownPeer(peerId, 'sortedList.add:' + state.listId);
              return value;
            });
          }
          rememberKnownPeer(peerId, 'sortedList.add:' + state.listId);
        }
        return nativeResult;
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
      releaseKeys: new Set(),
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
    seedKnownPeers(sortedList, state);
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
    let changed = patchManager(manager);
    patchPageEvents();
    patchPageManagers();
    return changed || !!appManager;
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
        let pending = entries[i];
        let dialog = pending && pending.dialog;
        if (!state.xd || typeof state.xd.updateDialog !== 'function' || !dialog) {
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
            classification: pending && pending.classification,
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

  function applyFreezeState(enabled) {
    let wasFrozen = freezeEnabled;
    freezeEnabled = Boolean(enabled);
    if (wasFrozen !== freezeEnabled) {
      console.info('[TeleTether]', freezeEnabled ? '已啟用：聊天項目排序凍結' : '已停用：恢復 Telegram 原生排序');
    }
    if (wasFrozen && !freezeEnabled) {
      flushPendingAdditions();
    }
    return getStatus();
  }

  function updateFreezeState() {
    return applyFreezeState(manualFreezeEnabled || (autoFreezeOnHoverEnabled && pointerInsideChatList));
  }

  function refreshMenuCommands() {
    if (typeof GM_registerMenuCommand !== 'function') {
      return;
    }

    let manualLabel = (manualFreezeEnabled ? '☑ ' : '☐ ') + '手動排序凍結';
    let autoLabel = (autoFreezeOnHoverEnabled ? '☑ ' : '☐ ') + '滑鼠停留自動凍結';
    let manualOptions = menuCommandIds.manual === null ? undefined : {id: menuCommandIds.manual};
    let autoOptions = menuCommandIds.auto === null ? undefined : {id: menuCommandIds.auto};
    let manualId = GM_registerMenuCommand(manualLabel, toggleFreeze, manualOptions);
    let autoId = GM_registerMenuCommand(autoLabel, toggleAutoFreezeOnHover, autoOptions);

    if (manualId !== undefined && manualId !== null) {
      menuCommandIds.manual = manualId;
    }
    if (autoId !== undefined && autoId !== null) {
      menuCommandIds.auto = autoId;
    }
  }

  function setManualFreeze(enabled) {
    manualFreezeEnabled = Boolean(enabled);
    console.info('[TeleTether] 手動排序凍結：' + (manualFreezeEnabled ? '開啟' : '關閉'));
    let status = updateFreezeState();
    refreshMenuCommands();
    return status;
  }

  function toggleFreeze() {
    return setManualFreeze(!manualFreezeEnabled);
  }

  function setAutoFreezeOnHover(enabled) {
    autoFreezeOnHoverEnabled = Boolean(enabled);
    persistAutoFreezePreference();
    console.info('[TeleTether] 滑鼠停留自動凍結：' + (autoFreezeOnHoverEnabled ? '開啟' : '關閉'));
    let status = updateFreezeState();
    refreshMenuCommands();
    return status;
  }

  function toggleAutoFreezeOnHover() {
    return setAutoFreezeOnHover(!autoFreezeOnHoverEnabled);
  }

  function getChatListFromTarget(target) {
    if (!target || target.nodeType !== 1 || typeof target.closest !== 'function') {
      return null;
    }
    return target.closest('#column-left #chatlist-container ul.chatlist');
  }

  function updatePointerChatListState(inside) {
    let nextState = Boolean(inside);
    if (pointerInsideChatList === nextState) {
      return;
    }
    pointerInsideChatList = nextState;
    if (autoFreezeOnHoverEnabled) {
      updateFreezeState();
    }
  }

  function handleHoverFreezePointerMove(event) {
    if (event.pointerType && event.pointerType !== 'mouse') {
      return;
    }
    updatePointerChatListState(!!getChatListFromTarget(event.target));
  }

  function handleHoverFreezePointerOut(event) {
    if (event.relatedTarget === null) {
      updatePointerChatListState(false);
    }
  }

  function handleHoverFreezeWindowBlur() {
    updatePointerChatListState(false);
  }

  function installHoverFreezeListeners() {
    if (hoverFreezeListenersInstalled || !page.document) {
      return;
    }
    hoverFreezeHandlers = {
      move: handleHoverFreezePointerMove,
      out: handleHoverFreezePointerOut,
      blur: handleHoverFreezeWindowBlur
    };
    page.document.addEventListener('pointermove', hoverFreezeHandlers.move, true);
    page.document.addEventListener('pointerout', hoverFreezeHandlers.out, true);
    page.addEventListener('blur', hoverFreezeHandlers.blur);
    hoverFreezeListenersInstalled = true;
  }

  function removeHoverFreezeListeners() {
    if (!hoverFreezeListenersInstalled || !hoverFreezeHandlers) {
      return;
    }
    page.document.removeEventListener('pointermove', hoverFreezeHandlers.move, true);
    page.document.removeEventListener('pointerout', hoverFreezeHandlers.out, true);
    page.removeEventListener('blur', hoverFreezeHandlers.blur);
    hoverFreezeHandlers = null;
    hoverFreezeListenersInstalled = false;
    pointerInsideChatList = false;
  }

  function listPendingAdditions() {
    let pending = [];
    for (let state of activeListStates) {
      for (let [key, item] of state.pendingDialogs) {
        pending.push({
          peerId: item.dialog && item.dialog.peerId !== undefined ? String(item.dialog.peerId) : String(key),
          listId: state.listId,
          filterId: state.filterId,
          classification: item.classification,
          reason: item.reason,
          sourceEvent: item.sourceEvent,
          sourceCategory: item.sourceCategory,
          existedBefore: item.existedBefore,
          ageMs: Date.now() - item.queuedAt
        });
      }
    }
    console.table(pending);
    return pending;
  }

  function releasePending(peerId) {
    let target = normalizePeerId(peerId);
    if (target === null) {
      return {peerId: peerId, released: 0, reason: 'peerId-required'};
    }
    let released = 0;
    for (let state of activeListStates) {
      for (let [key, item] of Array.from(state.pendingDialogs.entries())) {
        let itemPeerId = normalizePeerId(item.dialog && item.dialog.peerId);
        if (itemPeerId !== target && String(key) !== target) {
          continue;
        }
        state.pendingDialogs.delete(key);
        state.releaseKeys.add(key);
        try {
          state.xd.updateDialog(item.dialog);
          released++;
          recordMutation('pending.manual-release', {
            peerId: target,
            classification: item.classification,
            reason: item.reason
          }, state, 3);
        } catch (error) {
          state.releaseKeys.delete(key);
          state.pendingDialogs.set(key, item);
          console.warn('[TeleTether] 手動放行失敗。', {peerId: target, listId: state.listId, error: error});
        }
        state.releaseKeys.delete(key);
      }
    }
    let result = {peerId: target, released: released, pendingAdditions: getStatus().pendingAdditions};
    console.info('[TeleTether] 手動放行待新增項目。', result);
    return result;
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

    let activeSourceHints = Array.from(sourceHints.values()).map(function(item) {
      return {
        peerId: item.peerId,
        category: item.category,
        sourceEvent: item.sourceEvent,
        detail: item.detail,
        ageMs: Date.now() - item.at
      };
    });
    return {
      schemaVersion: 2,
      scriptVersion: VERSION,
      domainHookStatus: Object.assign({}, domainHookStatus),
      activeSourceHints: activeSourceHints,
      knownPeerCount: knownPeers.size,
      knownPeerSample: Array.from(knownPeers.keys()).slice(-100),
      pendingInviteImports: pendingInviteImports.map(function(item) { return {ageMs: Date.now() - item.at, matched: item.matched, peerId: item.peerId}; }),
      startedAt: diagnosticStartedAt,
      endedAt: diagnosticEndedAt,
      generatedAt: new Date().toISOString(),
      freezeEnabled: freezeEnabled,
      manualFreezeEnabled: manualFreezeEnabled,
      autoFreezeOnHoverEnabled: autoFreezeOnHoverEnabled,
      pointerInsideChatList: pointerInsideChatList,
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
      manualFreezeEnabled: manualFreezeEnabled,
      autoFreezeOnHoverEnabled: autoFreezeOnHoverEnabled,
      pointerInsideChatList: pointerInsideChatList,
      diagnosticsEnabled: diagnosticsEnabled,
      patchedLists: patchedListCount,
      patchedVirtualLists: patchedVirtualListCount,
      suppressedSortUpdates: suppressedSortUpdates,
      diagnosticEvents: diagnosticEvents.length,
      droppedDiagnosticEvents: diagnosticDroppedEvents,
      pendingAdditions: Array.from(activeListStates).reduce(function(total, state) {
        return total + state.pendingDialogs.size;
      }, 0),
      pendingUnknown: Array.from(activeListStates).reduce(function(total, state) {
        return total + Array.from(state.pendingDialogs.values()).filter(function(item) {
          return item.classification === 'UNKNOWN';
        }).length;
      }, 0),
      activeSourceHints: sourceHints.size,
      knownPeers: knownPeers.size,
      pendingInviteImports: pendingInviteImports.length,
      hookedDomains: Object.keys(domainHookStatus).filter(function(key) {
        return domainHookStatus[key];
      })
    };
  }

  function restore() {
    manualFreezeEnabled = false;
    autoFreezeOnHoverEnabled = false;
    removeHoverFreezeListeners();
    applyFreezeState(false);
    diagnosticsEnabled = false;
    for (let i = patches.length - 1; i >= 0; i--) {
      let patch = patches[i];
      if (patch.target[patch.key] === patch.wrapped) {
        patch.target[patch.key] = patch.original;
      }
    }
    patches.length = 0;
    activeListStates.clear();
    sourceHints.clear();
    knownPeers.clear();
    pendingInviteImports = [];
    console.info('[TeleTether] 已撤銷本次注入的攔截與診斷；重新載入頁面可重新啟用。');
    return getStatus();
  }

  page.TeleTether = {
    version: VERSION,
    freeze: function() { return setManualFreeze(true); },
    unfreeze: function() { return setManualFreeze(false); },
    toggle: toggleFreeze,
    autoFreezeOnHover: function(enabled) { return setAutoFreezeOnHover(enabled); },
    toggleAutoFreezeOnHover: toggleAutoFreezeOnHover,
    status: getStatus,
    diagnostics: function(enabled) {
      return enabled ? startDiagnostics() : reportDiagnostics();
    },
    report: reportDiagnostics,
    copyReport: copyDiagnosticsReport,
    clearDiagnostics: clearDiagnostics,
    pending: listPendingAdditions,
    releasePending: releasePending,
    restore: restore
  };

  refreshMenuCommands();

  installHoverFreezeListeners();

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
