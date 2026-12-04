// ==UserScript==
// @name         Telegram Web K - 新同文堂輸入框繁簡轉換
// @namespace    https://github.com/Mr-holysheep
// @version      1.1.0
// @downloadURL  https://raw.githubusercontent.com/Mr-holysheep/storage/main/TelegramWebK-Tongwen-Input.user.js
// @updateURL    https://raw.githubusercontent.com/Mr-holysheep/storage/main/TelegramWebK-Tongwen-Input.user.js
// @description  在 Telegram Web K 訊息輸入框使用新同文堂官方字典進行繁簡轉換，保留編輯器格式與游標。
// @match        https://web.telegram.org/k/*
// @run-at       document-idle
// @require      https://raw.githubusercontent.com/Mr-holysheep/storage/main/modules/TelegramWebK-ShortcutSettings.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// ==/UserScript==

(() => {
  'use strict';

  let dictVersion = '1.0.2';
  let dictCache = null;
  let busy = false;
  let toastElement = null;
  let toastTimer = 0;

  let showToast = (message, isError = false, duration = 2200) => {
    if (!document.body) return;
    if (!toastElement) {
      toastElement = document.createElement('div');
      toastElement.id = 'twk-tongwen-toast';
      Object.assign(toastElement.style, {
        position: 'fixed',
        right: '22px',
        bottom: '22px',
        zIndex: '2147483647',
        maxWidth: 'min(420px, calc(100vw - 32px))',
        padding: '10px 14px',
        borderRadius: '9px',
        color: '#fff',
        background: 'rgba(28, 32, 38, .94)',
        boxShadow: '0 3px 18px rgba(0, 0, 0, .28)',
        font: '13px/1.5 system-ui, sans-serif',
        pointerEvents: 'none',
        opacity: '0',
        transition: 'opacity .15s ease'
      });
      document.body.append(toastElement);
    }
    toastElement.textContent = message;
    toastElement.style.background = isError ? 'rgba(145, 45, 45, .96)' : 'rgba(28, 32, 38, .94)';
    toastElement.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastElement) toastElement.style.opacity = '0';
    }, duration);
  };

  let fetchDictionary = async (filename) => {
    let urls = [
      `https://cdn.jsdelivr.net/npm/tongwen-dict@${dictVersion}/dist/${filename}.min.json`,
      `https://unpkg.com/tongwen-dict@${dictVersion}/dist/${filename}.min.json`
    ];
    let lastError;
    for (let url of urls) {
      try {
        let response = await fetch(url, { cache: 'force-cache', credentials: 'omit' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error(`無法載入字典：${filename}`);
  };

  let createDirectionPack = (charDict, phraseDict) => {
    let words = Object.assign({}, charDict, phraseDict);
    let single = new Map();
    let multi = new Map();
    for (let [word, converted] of Object.entries(words)) {
      if (word.length < 2) {
        single.set(word, converted);
        continue;
      }
      let index = word.substring(0, 2);
      let indexed = multi.get(index);
      if (!indexed) {
        indexed = { max: 0, words: new Map() };
        multi.set(index, indexed);
      }
      if (word.length > indexed.max) indexed.max = word.length;
      indexed.words.set(word, converted);
    }
    return { single, multi };
  };

  let convertText = (pack, text) => {
    if (!text) return text;
    let converted = '';
    for (let pointer = 0; pointer < text.length; pointer++) {
      let indexed = pack.multi.get(text.substring(pointer, pointer + 2));
      let found = false;
      if (indexed) {
        let size = Math.min(text.length - pointer, indexed.max);
        for (; size > 1; size--) {
          let phrase = text.substring(pointer, pointer + size);
          if (indexed.words.has(phrase)) {
            converted += indexed.words.get(phrase);
            pointer += size - 1;
            found = true;
            break;
          }
        }
      }
      if (!found) converted += pack.single.get(text[pointer]) || text[pointer];
    }
    return converted;
  };

  let getConverter = () => {
    if (!dictCache) {
      dictCache = Promise.all([
        fetchDictionary('s2t-char'),
        fetchDictionary('s2t-phrase'),
        fetchDictionary('t2s-char'),
        fetchDictionary('t2s-phrase')
      ]).then(([s2tChar, s2tPhrase, t2sChar, t2sPhrase]) => ({
        s2t: createDirectionPack(s2tChar, s2tPhrase),
        t2s: createDirectionPack(t2sChar, t2sPhrase)
      })).catch(error => {
        dictCache = null;
        throw error;
      });
    }
    return dictCache;
  };

  let getActiveEditor = () => {
    let active = document.activeElement;
    if (!(active instanceof Element)) return null;
    let editor = active.closest('.input-message-input[contenteditable="true"]');
    return editor instanceof HTMLElement && editor.isContentEditable ? editor : null;
  };

  let isEditableTextNode = (node, root) => {
    if (!node.nodeValue || !node.parentElement) return false;
    if (node.parentElement.closest('[contenteditable="false"], [data-opaque-rich-block]')) return false;
    return root.contains(node);
  };

  let getSelectionPoint = (selection, key, root, entries, pack) => {
    let node = selection[key + 'Node'];
    let offset = selection[key + 'Offset'];
    if (!node || !(node === root || root.contains(node))) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      let entry = entries.find(item => item.node === node);
      if (entry) offset = convertText(pack, entry.original.substring(0, offset)).length;
    }
    return { node, offset };
  };

  let convertEditor = async (direction) => {
    if (busy) return false;
    let root = getActiveEditor();
    if (!root) {
      showToast('請先點選 Telegram 訊息輸入框。', true);
      return false;
    }
    busy = true;
    try {
      showToast('正在載入新同文堂字典…', false, 10000);
      let converter = await getConverter();
      if (!root.isConnected || getActiveEditor() !== root) {
        showToast('輸入焦點已改變，這次沒有轉換。', true);
        return false;
      }
      let pack = converter[direction];
      let walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let entries = [];
      let changed = [];
      let node;
      while ((node = walker.nextNode())) {
        if (!isEditableTextNode(node, root)) continue;
        let original = node.nodeValue;
        let result = convertText(pack, original);
        entries.push({ node, original });
        if (result !== original) changed.push({ node, result });
      }
      if (!changed.length) {
        return 'unchanged';
      }
      let selection = window.getSelection();
      let anchor = selection && selection.anchorNode ? getSelectionPoint(selection, 'anchor', root, entries, pack) : null;
      let focus = selection && selection.focusNode ? getSelectionPoint(selection, 'focus', root, entries, pack) : null;
      for (let item of changed) item.node.nodeValue = item.result;
      if (selection && anchor && focus && selection.setBaseAndExtent) {
        try {
          selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
        } catch (error) {
          console.debug('[Telegram Tongwen] Selection restore skipped:', error);
        }
      }
      let InputEventConstructor = root.ownerDocument.defaultView.InputEvent;
      let inputEvent = InputEventConstructor ? new InputEventConstructor('input', {
        bubbles: true,
        cancelable: false,
        inputType: 'insertReplacementText',
        data: null
      }) : new Event('input', { bubbles: true });
      inputEvent.chatInputEditorUserInput = true;
      root.dispatchEvent(inputEvent);
      console.info(`[Telegram Tongwen] ${direction}: ${changed.length} text nodes converted.`);
      return 'converted';
    } catch (error) {
      console.error('[Telegram Tongwen] Conversion failed:', error);
      showToast('轉換失敗，請檢查字典載入或網路連線。', true, 4000);
      return false;
    } finally {
      busy = false;
    }
  };

  let nextTarget = 's';
  let shortcutManager = globalThis.TWKShortcutManager?.create({
    getValue: (key, fallback) => GM_getValue(key, fallback),
    setValue: (key, value) => GM_setValue(key, value),
    registerMenuCommand: (label, callback) => GM_registerMenuCommand(label, callback),
    unregisterMenuCommand: id => GM_unregisterMenuCommand(id),
    canTrigger: () => !!getActiveEditor(),
    onDefaultChange: target => {
      nextTarget = target;
      showToast('預設轉換語系已設為' + (target === 's' ? '簡體' : '繁體'));
    },
    onTrigger: async () => {
      let target = nextTarget;
      let direction = target === 's' ? 't2s' : 's2t';
      let result = await convertEditor(direction);
      if (!result) return;
      nextTarget = target === 's' ? 't' : 's';
      let currentLabel = target === 's' ? '簡體' : '繁體';
      let nextLabel = nextTarget === 's' ? '簡體' : '繁體';
      showToast((result === 'converted' ? '已轉換為' : '沒有需要轉換的文字，目標切換為') +
        currentLabel + '；下一次：' + nextLabel);
    }
  });
  if (shortcutManager) {
    nextTarget = shortcutManager.getDefaultTarget();
  } else {
    console.error('[Telegram Tongwen] Shortcut settings module failed to load.');
    showToast('快捷鍵模組載入失敗，請檢查 @require。', true, 5000);
  }
  console.info('[Telegram Tongwen] Loaded. Shortcut and default target can be configured from the Tampermonkey menu.');

  //=======================================================================================================================
  let DEFAULT_SHORTCUT = {
    code: '',
    key: '',
    ctrl: true,
    alt: true,
    shift: false,
    meta: false,
    modifierOnly: true
  };
  let DEFAULT_TARGET = 's';

  let create = (options = {}) => {
    let getValue = options.getValue;
    let setValue = options.setValue;
    let registerMenuCommand = options.registerMenuCommand;
    let unregisterMenuCommand = options.unregisterMenuCommand;
    let canTrigger = options.canTrigger || (() => true);
    let onTrigger = options.onTrigger || (() => {});
    let onDefaultChange = options.onDefaultChange || (() => {});
    let shortcut = { ...DEFAULT_SHORTCUT, ...(getValue('shortcut', DEFAULT_SHORTCUT) || {}) };
    let defaultTarget = getValue('defaultTarget', DEFAULT_TARGET) === 't' ? 't' : 's';
    let shortcutMenuId = null;
    let targetMenuId = null;
    let settingsHost = null;
    let recording = false;
    let recordCandidate = null;
    let pendingShortcut = null;
    let recordKeydown = event => {};
    let recordKeyup = event => {};
    let runtimeChordArmed = false;
    let runtimeChordCanTrigger = false;

    let isModifierCode = code => code === 'ControlLeft' || code === 'ControlRight' ||
      code === 'AltLeft' || code === 'AltRight' || code === 'ShiftLeft' ||
      code === 'ShiftRight' || code === 'MetaLeft' || code === 'MetaRight';

    let getModifiers = event => ({
      ctrl: !!event.ctrlKey,
      alt: !!event.altKey,
      shift: !!event.shiftKey,
      meta: !!event.metaKey
    });

    let modifierCount = modifiers => Number(modifiers.ctrl) + Number(modifiers.alt) +
      Number(modifiers.shift) + Number(modifiers.meta);

    let modifiersMatch = (event, config) => {
      return !!event.ctrlKey === !!config.ctrl &&
        !!event.altKey === !!config.alt &&
        !!event.shiftKey === !!config.shift &&
        !!event.metaKey === !!config.meta;
    };

    let formatShortcut = config => {
      let parts = [];
      if (config.ctrl) parts.push('Ctrl');
      if (config.alt) parts.push('Alt');
      if (config.shift) parts.push('Shift');
      if (config.meta) parts.push('Meta');
      if (!config.modifierOnly && config.key) parts.push(config.key);
      return parts.join(' + ') || '尚未設定';
    };

    let refreshMenus = () => {
      if (typeof unregisterMenuCommand === 'function') {
        if (shortcutMenuId !== null) unregisterMenuCommand(shortcutMenuId);
        if (targetMenuId !== null) unregisterMenuCommand(targetMenuId);
      }
      if (typeof registerMenuCommand !== 'function') return;
      shortcutMenuId = registerMenuCommand('設定繁簡轉換快捷鍵…', openSettings);
      targetMenuId = registerMenuCommand(
        '預設轉換語系：' + (defaultTarget === 's' ? '簡體' : '繁體') + '（點擊切換）',
        toggleDefaultTarget
      );
    };

    let saveValue = (key, value) => {
      if (typeof setValue === 'function') setValue(key, value);
    };

    let toggleDefaultTarget = () => {
      defaultTarget = defaultTarget === 's' ? 't' : 's';
      saveValue('defaultTarget', defaultTarget);
      onDefaultChange(defaultTarget);
      refreshMenus();
    };

    let closeSettings = () => {
      stopRecording();
      if (settingsHost) settingsHost.remove();
      settingsHost = null;
    };

    let stopRecording = () => {
      recording = false;
      window.removeEventListener('keydown', recordKeydown, true);
      window.removeEventListener('keyup', recordKeyup, true);
    };

    let openSettings = () => {
      if (settingsHost) closeSettings();
      settingsHost = document.createElement('div');
      settingsHost.id = 'twk-shortcut-settings';
      let shadow = settingsHost.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          :host { all: initial; }
          .backdrop { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; padding: 18px; background: rgba(0,0,0,.48); font: 14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif; color: #20242b; }
          .panel { width: min(440px,100%); box-sizing: border-box; padding: 22px; border-radius: 14px; background: #fff; box-shadow: 0 12px 48px rgba(0,0,0,.3); }
          h2 { margin: 0 0 16px; font-size: 18px; font-weight: 700; }
          .label { margin: 14px 0 6px; color: #626b76; font-size: 12px; }
          .value { min-height: 24px; padding: 10px 12px; border: 1px solid #d8dde4; border-radius: 8px; background: #f7f8fa; font-weight: 650; overflow-wrap: anywhere; }
          .hint { margin: 10px 0 16px; color: #626b76; font-size: 12px; }
          .buttons { display: flex; flex-wrap: wrap; gap: 9px; margin-top: 16px; }
          button { min-height: 38px; padding: 8px 13px; border: 1px solid #cbd1d9; border-radius: 8px; background: #fff; color: #20242b; font: inherit; cursor: pointer; }
          button.primary { border-color: #2563eb; background: #2563eb; color: white; }
          button:disabled { opacity: .4; cursor: default; }
          .target { margin-top: 16px; padding-top: 14px; border-top: 1px solid #e6e9ee; }
          .target strong { font-weight: 650; }
          .footer { margin-top: 12px; color: #7b8490; font-size: 11px; }
        </style>
        <div class="backdrop" id="backdrop">
          <section class="panel" role="dialog" aria-modal="true" aria-labelledby="title">
            <h2 id="title">繁簡轉換快捷鍵</h2>
            <div class="label">目前快捷鍵</div>
            <div class="value" id="current"></div>
            <div class="label">偵測結果</div>
            <div class="value" id="pending">尚未開始偵測</div>
            <div class="hint" id="hint">按「開始偵測」，再按下想使用的按鍵組合。支援 Ctrl + Alt 這類純修飾鍵組合，也支援 Ctrl + Alt + 字母等組合。偵測完成後，按「確認儲存」才會生效。</div>
            <div class="buttons">
              <button id="record">開始偵測</button>
              <button class="primary" id="save" disabled>確認儲存</button>
              <button id="cancel">取消</button>
            </div>
            <div class="target">
              預設轉換語系：<strong id="target"></strong>
              <div class="hint">每次快捷鍵轉換後，下一次目標會自動在簡體與繁體之間切換。</div>
              <button id="toggleTarget">切換預設語系</button>
            </div>
            <div class="footer">設定保存在 Tampermonkey 本機儲存區。</div>
          </section>
        </div>
      `;
      document.body.append(settingsHost);

      let current = shadow.getElementById('current');
      let pending = shadow.getElementById('pending');
      let hint = shadow.getElementById('hint');
      let recordButton = shadow.getElementById('record');
      let saveButton = shadow.getElementById('save');
      let target = shadow.getElementById('target');
      let toggleTargetButton = shadow.getElementById('toggleTarget');

      current.textContent = formatShortcut(shortcut);
      target.textContent = defaultTarget === 's' ? '簡體' : '繁體';

      let refreshPending = () => {
        pending.textContent = pendingShortcut ? formatShortcut(pendingShortcut) : '尚未開始偵測';
        saveButton.disabled = !pendingShortcut;
      };

      let startRecording = () => {
        stopRecording();
        recording = true;
        recordCandidate = null;
        pendingShortcut = null;
        refreshPending();
        recordButton.textContent = '正在偵測…';
        hint.textContent = '請按下按鍵組合。純 Ctrl + Alt 請同時按住兩鍵，再放開其中一鍵。按 Esc 可取消偵測。';
        window.addEventListener('keydown', recordKeydown, true);
        window.addEventListener('keyup', recordKeyup, true);
      };

      let finishRecording = config => {
        stopRecording();
        pendingShortcut = config;
        recordButton.textContent = '重新偵測';
        hint.textContent = '已偵測到組合。確認無誤後按「確認儲存」，否則可重新偵測。';
        refreshPending();
      };

      recordKeydown = event => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (event.code === 'Escape') {
          stopRecording();
          recordButton.textContent = '開始偵測';
          hint.textContent = '已取消偵測。';
          return;
        }
        if (isModifierCode(event.code)) {
          let modifiers = getModifiers(event);
          if (modifierCount(modifiers) >= 2) recordCandidate = modifiers;
          return;
        }
        if (!event.code || event.code === 'Unidentified') return;
        let modifiers = getModifiers(event);
        finishRecording({
          code: event.code,
          key: event.key.length === 1 ? event.key.toUpperCase() : event.key,
          ...modifiers,
          modifierOnly: false
        });
      };

      recordKeyup = event => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (!recordCandidate || !isModifierCode(event.code)) return;
        finishRecording({
          code: '',
          key: '',
          ...recordCandidate,
          modifierOnly: true
        });
        recordCandidate = null;
      };

      recordButton.addEventListener('click', startRecording);
      saveButton.addEventListener('click', () => {
        if (!pendingShortcut) return;
        shortcut = { ...pendingShortcut };
        saveValue('shortcut', shortcut);
        current.textContent = formatShortcut(shortcut);
        closeSettings();
        refreshMenus();
      });
      shadow.getElementById('cancel').addEventListener('click', closeSettings);
      toggleTargetButton.addEventListener('click', () => {
        toggleDefaultTarget();
        target.textContent = defaultTarget === 's' ? '簡體' : '繁體';
      });
      shadow.getElementById('backdrop').addEventListener('click', event => {
        if (event.target.id === 'backdrop') closeSettings();
      });
    };

    let handleKeydown = event => {
      if (recording || event.defaultPrevented || event.isComposing || event.repeat) return;
      if (shortcut.modifierOnly) {
        if (isModifierCode(event.code)) {
          if (modifiersMatch(event, shortcut) && !event.getModifierState?.('AltGraph')) {
            runtimeChordArmed = true;
            runtimeChordCanTrigger = !!canTrigger();
          } else if (runtimeChordArmed) {
            runtimeChordArmed = false;
          }
        } else if (runtimeChordArmed) {
          runtimeChordArmed = false;
        }
        return;
      }
      if (event.code !== shortcut.code || !modifiersMatch(event, shortcut)) return;
      if (!canTrigger()) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onTrigger();
    };

    let handleKeyup = event => {
      if (recording || !shortcut.modifierOnly || !runtimeChordArmed || !isModifierCode(event.code)) return;
      runtimeChordArmed = false;
      if (!runtimeChordCanTrigger) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onTrigger();
    };

    window.addEventListener('keydown', handleKeydown, true);
    window.addEventListener('keyup', handleKeyup, true);
    refreshMenus();

    return {
      getDefaultTarget: () => defaultTarget,
      getShortcut: () => ({ ...shortcut }),
      openSettings,
      destroy: () => {
        stopRecording();
        window.removeEventListener('keydown', handleKeydown, true);
        window.removeEventListener('keyup', handleKeyup, true);
        if (settingsHost) settingsHost.remove();
        if (typeof unregisterMenuCommand === 'function') {
          if (shortcutMenuId !== null) unregisterMenuCommand(shortcutMenuId);
          if (targetMenuId !== null) unregisterMenuCommand(targetMenuId);
        }
      }
    };
  };

  globalThis.TWKShortcutManager = { create };
})();
