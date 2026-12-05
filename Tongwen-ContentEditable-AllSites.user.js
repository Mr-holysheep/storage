// ==UserScript==
// @name         網頁通用 - 新同文堂 ContentEditable 繁簡轉換
// @namespace    https://github.com/Mr-holysheep
// @version      1.0.3
// @downloadURL  https://raw.githubusercontent.com/Mr-holysheep/storage/main/Tongwen-ContentEditable-AllSites.user.js
// @updateURL    https://raw.githubusercontent.com/Mr-holysheep/storage/main/Tongwen-ContentEditable-AllSites.user.js
// @description  在各網站的 ContentEditable 編輯區使用新同文堂官方字典進行繁簡轉換。
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @connect      cdn.jsdelivr.net
// @connect      unpkg.com
// ==/UserScript==

(() => {
  'use strict';

  let isTopFrame = window.top === window.self;
  let globalEnabled = GM_getValue('allSitesEnabled', false) === true;
  // [DIAGNOSTIC] BEGIN: remove this helper and all callsites marked [DIAGNOSTIC] to clean up.
  let diagnostic = (stage, details = {}) => console.info('[Web Tongwen][DIAGNOSTIC] ' + stage, details);
  // [DIAGNOSTIC] END helper.
  let globalToggleMenuId = null;
  let toggleGlobalEnabled = () => {
    globalEnabled = GM_getValue('allSitesEnabled', false) !== true;
    GM_setValue('allSitesEnabled', globalEnabled);
    diagnostic('global-toggle', { enabled: globalEnabled });
    refreshGlobalToggleMenu();
    console.info('[Web Tongwen] Universal conversion ' + (globalEnabled ? 'enabled.' : 'disabled.'));
  };
  let refreshGlobalToggleMenu = () => {
    if (!isTopFrame) return;
    if (globalToggleMenuId !== null) GM_unregisterMenuCommand(globalToggleMenuId);
    globalToggleMenuId = GM_registerMenuCommand(
      '全網站繁簡轉換：' + (globalEnabled ? '已啟用' : '已停用') + '（點擊切換）',
      toggleGlobalEnabled
    );
  };
  refreshGlobalToggleMenu();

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
    let cooldown = Number.isFinite(options.cooldown) ? Math.max(0, options.cooldown) : 75;
    let lastTriggerAt = -Infinity;

    let trigger = () => {
      let now = performance.now();
      // [DIAGNOSTIC]
      diagnostic('shortcut-trigger-attempt', { cooldownRemaining: Math.max(0, cooldown - (now - lastTriggerAt)) });
      if (now - lastTriggerAt < cooldown) return;
      lastTriggerAt = now;
      diagnostic('shortcut-trigger-fired');
      onTrigger();
    };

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
              <div class="hint">每次快捷鍵會優先轉換為此語系。</div>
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
      let isModifier = isModifierCode(event.code);
      let hasShortcutModifiers = event.ctrlKey || event.altKey || event.shiftKey || event.metaKey;
      if (recording || event.defaultPrevented || event.isComposing || event.repeat) {
        // [DIAGNOSTIC]
        if (isModifier || hasShortcutModifiers) diagnostic('keydown-ignored', {
          code: event.code,
          recording,
          defaultPrevented: event.defaultPrevented,
          isComposing: event.isComposing,
          repeat: event.repeat
        });
        return;
      }
      if (shortcut.modifierOnly) {
        if (isModifier) {
          let matches = modifiersMatch(event, shortcut);
          let altGraph = !!event.getModifierState?.('AltGraph');
          let allowed = matches && !altGraph ? !!canTrigger() : false;
          // [DIAGNOSTIC]
          diagnostic('modifier-keydown', {
            code: event.code,
            modifiers: getModifiers(event),
            matchesShortcut: matches,
            altGraph,
            globalEnabled: typeof GM_getValue === 'function' ? GM_getValue('allSitesEnabled', false) === true : null,
            triggerAllowed: allowed,
            chordWasArmed: runtimeChordArmed
          });
          if (matches && !altGraph) {
            runtimeChordArmed = true;
            runtimeChordCanTrigger = allowed;
          } else if (runtimeChordArmed) {
            runtimeChordArmed = false;
            runtimeChordCanTrigger = false;
          }
        } else if (runtimeChordArmed) {
          // [DIAGNOSTIC]
          diagnostic('modifier-chord-cancelled-by-key', { code: event.code });
          runtimeChordArmed = false;
          runtimeChordCanTrigger = false;
        }
        return;
      }
      let matchesKeyShortcut = event.code === shortcut.code && modifiersMatch(event, shortcut);
      if (matchesKeyShortcut) {
        let allowed = !!canTrigger();
        // [DIAGNOSTIC]
        diagnostic('key-shortcut-keydown', { code: event.code, triggerAllowed: allowed });
        if (!allowed) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        trigger();
      }
    };

    let handleKeyup = event => {
      if (recording || !shortcut.modifierOnly || !isModifierCode(event.code)) return;
      // [DIAGNOSTIC]
      diagnostic('modifier-keyup', {
        code: event.code,
        chordWasArmed: runtimeChordArmed,
        triggerWasAllowed: runtimeChordCanTrigger
      });
      if (!runtimeChordArmed) return;
      runtimeChordArmed = false;
      if (!runtimeChordCanTrigger) return;
      runtimeChordCanTrigger = false;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      trigger();
    };

    window.addEventListener('keydown', handleKeydown, true);
    window.addEventListener('keyup', handleKeyup, true);
    refreshMenus();

    return {
      getDefaultTarget: () => defaultTarget,
      getShortcut: () => ({ ...shortcut }),
      refreshSettings: () => {
        shortcut = { ...DEFAULT_SHORTCUT, ...(getValue('shortcut', DEFAULT_SHORTCUT) || {}) };
        defaultTarget = getValue('defaultTarget', DEFAULT_TARGET) === 't' ? 't' : 's';
        onDefaultChange(defaultTarget);
        refreshMenus();
      },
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



  let dictVersion = '1.0.2';
  let dictCache = null;
  let busy = false;
  let noticeElement = null;
  let noticeTimer = 0;

  let showNoChangeNotice = () => {
    if (!document.body) return;
    if (!noticeElement) {
      noticeElement = document.createElement('div');
      noticeElement.id = 'twk-tongwen-notice';
      Object.assign(noticeElement.style, {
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
      document.body.append(noticeElement);
    }
    noticeElement.textContent = '沒有找到可轉換的字元，可能為簡繁共用字。';
    noticeElement.style.opacity = '1';
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      if (noticeElement) noticeElement.style.opacity = '0';
    }, 2400);
  };

  let requestDictionary = url => new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      method: 'GET',
      url,
      anonymous: true,
      timeout: 20000,
      onload: response => {
        if (response.status < 200 || response.status >= 300) {
          reject(new Error(`HTTP ${response.status}: ${url}`));
          return;
        }
        try {
          resolve(JSON.parse(response.responseText));
        } catch (error) {
          reject(new Error(`字典 JSON 解析失敗：${url}，${error.message}`));
        }
      },
      onerror: () => reject(new Error(`字典請求失敗：${url}`)),
      ontimeout: () => reject(new Error(`字典請求逾時：${url}`)),
      onabort: () => reject(new Error(`字典請求遭到中止：${url}`))
    });
  });

  let fetchDictionary = async filename => {
    let urls = [
      `https://cdn.jsdelivr.net/npm/tongwen-dict@${dictVersion}/dist/${filename}.min.json`,
      `https://unpkg.com/tongwen-dict@${dictVersion}/dist/${filename}.min.json`
    ];
    let lastError;
    for (let url of urls) {
      try {
        return await requestDictionary(url);
      } catch (error) {
        lastError = error;
        console.warn('[Web Tongwen] Dictionary source failed:', error.message);
      }
    }
    throw lastError || new Error(`無法載入字典：${filename}`);
  };

  let createDirectionPack = charDict => new Map(Object.entries(charDict));

  let convertText = (pack, text) => {
    if (!text) return text;
    let converted = '';
    for (let pointer = 0; pointer < text.length; pointer++) {
      let char = text[pointer];
      converted += pack.get(char) || char;
    }
    return converted;
  };

  let getConverter = () => {
    if (!dictCache) {
      dictCache = Promise.all([
        fetchDictionary('s2t-char'),
        fetchDictionary('t2s-char')
      ]).then(([s2tChar, t2sChar]) => {
        return {
          s2t: createDirectionPack(s2tChar),
          t2s: createDirectionPack(t2sChar)
        };
      }).catch(error => {
        dictCache = null;
        throw error;
      });
    }
    return dictCache;
  };

  let activeEditor = null;
  // [DIAGNOSTIC] Summarizes DOM nodes without logging the user's typed text.
  let describeElement = element => element instanceof Element ? {
    tag: element.tagName,
    id: element.id || '',
    className: typeof element.className === 'string' ? element.className : '',
    contenteditable: element.getAttribute('contenteditable'),
    isContentEditable: element.isContentEditable
  } : null;

  let getEditingHost = target => {
    let element = target instanceof Element ? target : target?.parentElement;
    while (element) {
      if (element.hasAttribute('contenteditable')) {
        let value = (element.getAttribute('contenteditable') || '').toLowerCase();
        if (value === 'false') return null;
        if (value === '' || value === 'true' || value === 'plaintext-only') {
          return element instanceof HTMLElement && element.isContentEditable ? element : null;
        }
      }
      element = element.parentElement;
    }
    return null;
  };

  let updateActiveEditor = event => {
    let path = event.composedPath?.() || [];
    let target = path.find(item => item instanceof Element) || event.target;
    activeEditor = getEditingHost(target);
    // [DIAGNOSTIC]
    diagnostic('editor-detection-' + event.type, {
      target: describeElement(target),
      activeElement: describeElement(document.activeElement),
      detectedEditor: describeElement(activeEditor),
      path: path.filter(item => item instanceof Element).slice(0, 6).map(describeElement)
    });
  };

  document.addEventListener('pointerdown', updateActiveEditor, true);
  document.addEventListener('focusin', updateActiveEditor, true);
  activeEditor = getEditingHost(document.activeElement);

  let getActiveEditor = () => {
    if (!activeEditor?.isConnected || !activeEditor.isContentEditable) return null;
    return activeEditor;
  };

  let isEditableTextNode = (node, root) => {
    if (!node.nodeValue || !node.parentElement || !root.contains(node)) return false;
    let parent = node.parentElement;
    while (parent && parent !== root) {
      if (parent.hasAttribute('data-opaque-rich-block')) return false;
      if (parent.hasAttribute('contenteditable')) {
        let value = (parent.getAttribute('contenteditable') || '').toLowerCase();
        if (value === 'false' || value === '' || value === 'true' || value === 'plaintext-only') return false;
      }
      parent = parent.parentElement;
    }
    return true;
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

  let convertEditor = async (preferredDirection) => {
    if (busy) {
      // [DIAGNOSTIC]
      diagnostic('conversion-skipped-busy');
      return false;
    }
    let root = getActiveEditor();
    if (!root) {
      // [DIAGNOSTIC]
      diagnostic('conversion-stopped-no-active-editor', { activeElement: describeElement(document.activeElement) });
      return false;
    }
    busy = true;
    // [DIAGNOSTIC]
    diagnostic('conversion-start', { root: describeElement(root), preferredDirection });
    try {
      let walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let entries = [];
      let node;
      while ((node = walker.nextNode())) {
        if (!isEditableTextNode(node, root)) continue;
        entries.push({ node, original: node.nodeValue });
      }

      let originalText = entries.map(item => item.original).join('');
      let hasHan = /\p{Script=Han}/u.test(originalText);
      // [DIAGNOSTIC] Log lengths and flags only; never log actual message text.
      diagnostic('conversion-text-scan', { textNodeCount: entries.length, textLength: originalText.length, hasHan, rootStillConnected: root.isConnected });
      if (!originalText.trim()) {
        diagnostic('conversion-stopped-empty');
        return 'empty';
      }
      if (!hasHan) {
        diagnostic('conversion-stopped-no-han');
        return 'no-han';
      }

      let converter = await getConverter();
      // [DIAGNOSTIC]
      diagnostic('dictionary-ready', { loaded: !!converter });
      if (!root.isConnected || getActiveEditor() !== root) {
        diagnostic('conversion-stopped-editor-changed', { rootConnected: root.isConnected, currentEditor: describeElement(getActiveEditor()) });
        return false;
      }

      let direction = preferredDirection;
      let pack = converter[direction];
      let convertedText = convertText(pack, originalText);

      if (convertedText === originalText) {
        direction = direction === 't2s' ? 's2t' : 't2s';
        pack = converter[direction];
        convertedText = convertText(pack, originalText);
      }
      if (convertedText === originalText) {
        // [DIAGNOSTIC]
        diagnostic('conversion-stopped-no-difference', { firstDirection: preferredDirection, secondDirection: direction });
        showNoChangeNotice();
        return 'unchanged';
      }

      let changed = [];
      let reconstructedText = '';
      for (let item of entries) {
        let result = convertText(pack, item.original);
        reconstructedText += result;
        if (result !== item.original) changed.push({ node: item.node, result });
      }
      if (reconstructedText !== convertedText) {
        console.error('[Web Tongwen] Node reconstruction differs from full-text conversion.');
        return false;
      }

      let selection = window.getSelection();
      let anchor = selection && selection.anchorNode ? getSelectionPoint(selection, 'anchor', root, entries, pack) : null;
      let focus = selection && selection.focusNode ? getSelectionPoint(selection, 'focus', root, entries, pack) : null;

      // [DIAGNOSTIC]
      diagnostic('conversion-applying-dom-changes', { changedTextNodes: changed.length, direction });
      for (let item of changed) item.node.nodeValue = item.result;
      if (selection && anchor && focus && selection.setBaseAndExtent) {
        try {
          selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
        } catch (error) {
          console.debug('[Web Tongwen] Selection restore skipped:', error);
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
      console.info(`[Web Tongwen] ${direction}: ${changed.length} text nodes converted.`);
      // [DIAGNOSTIC]
      diagnostic('conversion-complete', { direction, changedTextNodes: changed.length });
      return 'converted';
    } catch (error) {
      console.error('[Web Tongwen] Conversion failed:', error);
      // [DIAGNOSTIC]
      diagnostic('conversion-error', { name: error.name, message: error.message, stack: error.stack });
      return false;
    } finally {
      busy = false;
    }
  };



  let defaultTarget = 's';
  let shortcutManager = globalThis.TWKShortcutManager?.create({
    getValue: (key, fallback) => GM_getValue(key, fallback),
    setValue: (key, value) => GM_setValue(key, value),
    registerMenuCommand: (label, callback) => isTopFrame ? GM_registerMenuCommand(label, callback) : null,
    unregisterMenuCommand: id => {
      if (isTopFrame && id !== null) GM_unregisterMenuCommand(id);
    },
    cooldown: 75,
    canTrigger: () => GM_getValue('allSitesEnabled', false) === true && !!getActiveEditor() && !busy,
    onDefaultChange: target => {
      defaultTarget = target;
    },
    onTrigger: async () => {
      let direction = defaultTarget === 's' ? 't2s' : 's2t';
      // [DIAGNOSTIC]
      diagnostic('conversion-triggered', { direction, defaultTarget });
      let result = await convertEditor(direction);
      // [DIAGNOSTIC]
      diagnostic('conversion-result', { result });
      if (result === 'unchanged') console.info('[Web Tongwen] No difference in either conversion direction.');
    }
  });
  if (shortcutManager) {
    defaultTarget = shortcutManager.getDefaultTarget();
  } else {
    console.error('[Web Tongwen] Shortcut settings module failed to initialize.');
  }

  GM_addValueChangeListener('allSitesEnabled', (key, oldValue, newValue) => {
    globalEnabled = newValue === true;
    refreshGlobalToggleMenu();
  });
  GM_addValueChangeListener('shortcut', () => shortcutManager?.refreshSettings());
  GM_addValueChangeListener('defaultTarget', () => shortcutManager?.refreshSettings());

  // [DIAGNOSTIC] Startup snapshot; excludes page text and other user content.
  diagnostic('startup', {
    url: location.href,
    isTopFrame,
    globalEnabled: GM_getValue('allSitesEnabled', false) === true,
    shortcut: shortcutManager?.getShortcut() || null,
    activeElement: describeElement(document.activeElement),
    detectedEditor: describeElement(getActiveEditor())
  });

  console.info('[Web Tongwen] Loaded. Global switch defaults to OFF; conversion is limited to the active ContentEditable host.');
})();
