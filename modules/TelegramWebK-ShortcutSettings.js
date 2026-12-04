// Telegram Web K - Shortcut Settings Module
// Standalone module: can be stored or reused separately from the conversion script.
// API: TWKShortcutManager.create({ getValue, setValue, registerMenuCommand, unregisterMenuCommand, canTrigger, onTrigger, onDefaultChange })

(() => {
  'use strict';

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
      if (now - lastTriggerAt < cooldown) return;
      lastTriggerAt = now;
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
              <div class="hint">每次快捷鍵會優先轉換為此語系；若整段文字沒有任何變化，則自動嘗試另一種語系。</div>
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
      trigger();
    };

    let handleKeyup = event => {
      if (recording || !shortcut.modifierOnly || !runtimeChordArmed || !isModifierCode(event.code)) return;
      runtimeChordArmed = false;
      if (!runtimeChordCanTrigger) return;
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
