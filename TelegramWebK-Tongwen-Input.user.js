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
})();
