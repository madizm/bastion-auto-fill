(() => {
  const DEFAULT_SETTINGS = {
    enabled: true,
    autoSubmit: false,
    bastions: []
  };

  const USER_FIELD_HINTS = [
    'user', 'username', 'login', 'account', 'email', 'name',
    '用户', '账号', '帐号', '账户', '登录名'
  ];
  const PASS_FIELD_HINTS = ['pass', 'password', 'pwd', '密码'];
  const SELECTED_SERVER_TTL = 5 * 60 * 1000;
  const CHOOSER_SUPPRESS_TTL = 30 * 1000;

  let selectedServer = null;
  let lastNotice = { key: '', at: 0 };
  let suppressedChooser = { key: '', at: 0 };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function storageGet(keys) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.get(keys, (items) => {
        const error = chrome.runtime.lastError;
        error ? reject(new Error(error.message)) : resolve(items);
      });
    });
  }

  function toRegex(pattern) {
    if (!pattern) return null;
    try {
      if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
        const lastSlash = pattern.lastIndexOf('/');
        return new RegExp(pattern.slice(1, lastSlash), pattern.slice(lastSlash + 1));
      }
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\\\*/g, '.*');
      return new RegExp(escaped, 'i');
    } catch (err) {
      console.warn('[Bastion Auto Fill] invalid pattern:', pattern, err);
      return null;
    }
  }

  function matchesPattern(pattern, value) {
    const regex = toRegex(pattern);
    return regex ? regex.test(value) : false;
  }

  function textOf(el) {
    if (!el) return '';
    return [
      el.name,
      el.id,
      el.type,
      el.placeholder,
      el.autocomplete,
      el.getAttribute('aria-label'),
      el.getAttribute('data-testid'),
      el.getAttribute('data-test'),
      labelText(el)
    ].filter(Boolean).join(' ').toLowerCase();
  }

  function labelText(el) {
    const texts = [];
    if (el.id) {
      const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (label) texts.push(label.innerText);
    }
    const parentLabel = el.closest('label');
    if (parentLabel) texts.push(parentLabel.innerText);
    const wrapper = el.closest('.form-item,.form-group,.ant-form-item,.el-form-item,.layui-form-item,div');
    if (wrapper) texts.push(wrapper.innerText.slice(0, 100));
    return texts.join(' ');
  }

  function visible(el) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && !el.disabled && !el.readOnly;
  }

  function findInputs() {
    return [...document.querySelectorAll('input, textarea')].filter(visible);
  }

  function scoreByHints(el, hints) {
    const haystack = textOf(el);
    return hints.reduce((score, hint) => score + (haystack.includes(hint.toLowerCase()) ? 1 : 0), 0);
  }

  function findPasswordInput(inputs) {
    const passwordInput = inputs.find((el) => el.tagName === 'INPUT' && el.type === 'password');
    if (passwordInput) return passwordInput;
    const hinted = inputs
      .filter((el) => el.tagName === 'INPUT')
      .map((el) => ({ el, score: scoreByHints(el, PASS_FIELD_HINTS) }))
      .sort((a, b) => b.score - a.score)[0];
    return hinted && hinted.score > 0 ? hinted.el : null;
  }

  function findUsernameInput(inputs, passwordInput) {
    const beforePassword = passwordInput ? inputs.slice(0, Math.max(0, inputs.indexOf(passwordInput))) : inputs;
    const candidates = beforePassword.filter((el) => el !== passwordInput && ['text', 'email', 'search', 'tel', ''].includes((el.type || '').toLowerCase()));
    return candidates.sort((a, b) => scoreByHints(b, USER_FIELD_HINTS) - scoreByHints(a, USER_FIELD_HINTS))[0]
      || inputs.find((el) => el !== passwordInput && el.tagName === 'INPUT');
  }

  function setValue(el, value) {
    if (!el || value == null) return;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    const setter = descriptor && descriptor.set;
    setter ? setter.call(el, value) : (el.value = value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function getCredentialFields() {
    const inputs = findInputs();
    if (!inputs.length) return null;
    const passwordInput = findPasswordInput(inputs);
    if (!passwordInput) return null;
    const usernameInput = findUsernameInput(inputs, passwordInput);
    return { inputs, usernameInput, passwordInput };
  }

  function hasCredentialForm() {
    return Boolean(getCredentialFields());
  }

  function fillCredential(credential, options = {}) {
    const fields = getCredentialFields();
    if (!fields) return false;
    const { usernameInput, passwordInput } = fields;

    if (credential.username && usernameInput) setValue(usernameInput, credential.username);
    if (credential.password && passwordInput) setValue(passwordInput, credential.password);

    showFillNotice({
      assetType: options.assetType,
      assetName: options.assetName,
      username: credential.username,
      autoSubmit: options.autoSubmit
    });

    if (options.autoSubmit) {
      const form = (passwordInput && passwordInput.form) || (usernameInput && usernameInput.form);
      const button = (form && form.querySelector('button[type="submit"],input[type="submit"]'))
        || [...document.querySelectorAll('button,input[type="button"],input[type="submit"]')].find((btn) => /登录|登陆|login|sign in|connect|连接/i.test(btn.innerText || btn.value || ''));
      if (button) setTimeout(() => button.click(), 200);
    }
    return true;
  }

  function showFillNotice({ assetType = '资产', assetName = '', username = '', autoSubmit = false } = {}) {
    const key = `${assetType}|${assetName}|${username}|${autoSubmit}`;
    if (lastNotice.key === key && Date.now() - lastNotice.at < 3000) return;
    lastNotice = { key, at: Date.now() };

    const oldNotice = document.getElementById('baf-fill-notice');
    if (oldNotice) oldNotice.remove();
    const notice = document.createElement('div');
    notice.id = 'baf-fill-notice';
    notice.innerHTML = `
      <style>
        #baf-fill-notice{position:fixed;z-index:2147483647;right:24px;bottom:24px;width:340px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#172033}
        #baf-fill-notice .baf-notice-card{background:#fff;border:1px solid #bfdbfe;border-left:4px solid #2563eb;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.16);padding:12px 14px}
        #baf-fill-notice .baf-notice-title{font-weight:700;font-size:14px;margin-bottom:6px}
        #baf-fill-notice .baf-notice-line{font-size:13px;color:#334155;line-height:1.5;word-break:break-all}
        #baf-fill-notice .baf-notice-muted{font-size:12px;color:#64748b;margin-top:6px}
        #baf-fill-notice .baf-notice-close{position:absolute;top:8px;right:8px;border:0;background:transparent;color:#64748b;font-size:18px;line-height:1;cursor:pointer}
      </style>
      <div class="baf-notice-card">
        <button class="baf-notice-close" type="button" title="关闭">×</button>
        <div class="baf-notice-title">Bastion Auto Fill 已自动填写</div>
        <div class="baf-notice-line">类型：${escapeHtml(assetType)}</div>
        <div class="baf-notice-line">资产：${escapeHtml(assetName || location.host)}</div>
        <div class="baf-notice-line">用户：${escapeHtml(username || '(未配置用户名)')}</div>
        <div class="baf-notice-muted">${autoSubmit ? '已启用自动点击登录按钮。' : '请确认无误后手动登录。'}</div>
      </div>`;
    notice.querySelector('.baf-notice-close').addEventListener('click', () => notice.remove());
    document.documentElement.appendChild(notice);
    setTimeout(() => notice.remove(), 6000);
  }

  function removeChooser() {
    const oldChooser = document.getElementById('baf-chooser');
    if (oldChooser) oldChooser.remove();
  }

  function chooserKey(bastion) {
    return `${bastion.id || bastion.urlPattern || location.host}|${location.href}`;
  }

  function suppressChooser(bastion) {
    suppressedChooser = { key: chooserKey(bastion), at: Date.now() };
  }

  function isChooserSuppressed(bastion) {
    return suppressedChooser.key === chooserKey(bastion) && Date.now() - suppressedChooser.at < CHOOSER_SUPPRESS_TTL;
  }

  function showUserChooser(bastion, users, settings) {
    removeChooser();
    const box = document.createElement('div');
    box.id = 'baf-chooser';
    box.innerHTML = `
      <div class="baf-card">
        <div class="baf-title">选择堡垒机用户</div>
        <div class="baf-subtitle">${escapeHtml(bastion.name || bastion.urlPattern || location.host)}</div>
        <div class="baf-users"></div>
        <button class="baf-close" type="button">关闭</button>
      </div>`;
    const style = document.createElement('style');
    style.textContent = `
      #baf-chooser{position:fixed;z-index:2147483647;top:24px;right:24px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#172033}
      #baf-chooser .baf-card{width:260px;background:#fff;border:1px solid #d7dce5;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.16);padding:14px}
      #baf-chooser .baf-title{font-weight:700;font-size:15px;margin-bottom:4px}
      #baf-chooser .baf-subtitle{font-size:12px;color:#687083;margin-bottom:10px;word-break:break-all}
      #baf-chooser button{cursor:pointer;border-radius:8px;border:1px solid #cfd6e4;background:#f8fafc;padding:8px 10px;margin-top:8px;width:100%;font-size:13px}
      #baf-chooser .baf-user{background:#2563eb;color:white;border-color:#2563eb}
      #baf-chooser .baf-close{background:#fff;color:#475569}`;
    box.appendChild(style);
    const list = box.querySelector('.baf-users');
    users.forEach((user) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'baf-user';
      btn.textContent = user.username || '(未命名用户)';
      btn.addEventListener('click', () => {
        suppressChooser(bastion);
        fillCredential(user, {
          autoSubmit: settings.autoSubmit,
          assetType: '堡垒机',
          assetName: bastion.name || bastion.urlPattern || location.host
        });
        removeChooser();
      });
      list.appendChild(btn);
    });
    box.querySelector('.baf-close').addEventListener('click', () => {
      suppressChooser(bastion);
      removeChooser();
    });
    document.documentElement.appendChild(box);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  }

  function pageHaystack() {
    const bodyText = document.body && document.body.innerText ? document.body.innerText.slice(0, 5000) : '';
    return `${location.href}\n${document.title}\n${bodyText}`;
  }

  function serverKey(server) {
    return server.id || `${server.hostPattern || ''}|${server.username || ''}|${server.name || ''}`;
  }

  function findMatchingServers(servers, text) {
    return (servers || []).filter((server) => matchesPattern(server.hostPattern, text));
  }

  function elementContextText(el) {
    if (!el) return '';
    const values = [...el.querySelectorAll('input,select,textarea')]
      .map((field) => {
        if (field.tagName === 'SELECT') {
          const selected = field.options[field.selectedIndex];
          return [field.name, field.id, field.value, selected && selected.text].filter(Boolean).join(' ');
        }
        return [field.name, field.id, field.value, field.placeholder].filter(Boolean).join(' ');
      })
      .filter(Boolean)
      .join('\n');
    return [el.innerText, values].filter(Boolean).join('\n');
  }

  function getActiveServerContext() {
    const activeEl = document.querySelector([
      'tr .current[mark="device_name"]',
      'tr .current[mark="device_ip"]',
      'tr .current[mark="device_service"]',
      'tr button.btn-primary[device_id]',
      'tr button.btn-success[device_id]',
      'tr [aria-selected="true"]',
      'tr.selected',
      'tr.active'
    ].join(','));
    const row = activeEl && activeEl.closest('tr');
    return row ? elementContextText(row) : '';
  }

  function hasServerLoginForm() {
    return Boolean(document.querySelector([
      '#login input[name="custom_account"]',
      '#login input[name="custom_password"]',
      '#login select[name="device_account"]',
      '#login button[mark="login"]',
      'input[name="custom_account"]',
      'input[name="custom_password"]'
    ].join(',')));
  }

  function getClickContext(target) {
    const el = target instanceof Element ? target : target && target.parentElement;
    if (!el) return '';

    const row = el.closest([
      'tr', 'li', '[role="row"]', '[data-row-key]', '[data-testid*="row" i]',
      '.ant-table-row', '.el-table__row', '.vxe-body--row', '.ivu-table-row',
      '.server-row', '.asset-row', '.host-row', '.machine-row'
    ].join(','));
    if (row && row.innerText) return elementContextText(row);

    const action = el.closest('a,button,[role="button"]');
    const container = (action && action.parentElement) || el.parentElement;
    return (container && elementContextText(container)) || elementContextText(el) || '';
  }

  async function rememberClickedServer(event) {
    const settings = await storageGet(DEFAULT_SETTINGS);
    if (!settings.enabled) return;

    const bastion = (settings.bastions || []).find((item) => matchesPattern(item.urlPattern, location.href));
    if (!bastion) return;

    const context = getClickContext(event.target);
    if (!context) return;

    const matches = findMatchingServers(bastion.servers, context);
    if (matches.length === 1) {
      selectedServer = {
        bastionId: bastion.id || bastion.urlPattern,
        serverKey: serverKey(matches[0]),
        at: Date.now()
      };
      scheduleRun();
    }
  }

  function getSelectedServer(bastion) {
    if (!selectedServer || Date.now() - selectedServer.at > SELECTED_SERVER_TTL) return null;
    if (selectedServer.bastionId !== (bastion.id || bastion.urlPattern)) return null;
    return (bastion.servers || []).find((server) => serverKey(server) === selectedServer.serverKey) || null;
  }

  async function run() {
    const settings = await storageGet(DEFAULT_SETTINGS);
    if (!settings.enabled) return;

    const url = location.href;
    const bastion = (settings.bastions || []).find((item) => matchesPattern(item.urlPattern, url));
    if (!bastion) return;

    // 服务器配置归属于堡垒机：只有先匹配到当前堡垒机 URL，才会在该堡垒机内部匹配服务器。
    // 服务器列表页可能同时展示很多服务器，不能简单用整页文本取第一个匹配项。
    // 因此优先使用用户最近点击的那一行服务器；没有点击上下文时，只在整页唯一匹配时自动填充。
    const selected = getSelectedServer(bastion);
    if (selected && fillCredential(selected, {
      autoSubmit: settings.autoSubmit,
      assetType: '服务器资产',
      assetName: selected.name || selected.hostPattern
    })) return;

    const activeMatches = findMatchingServers(bastion.servers, getActiveServerContext());
    if (activeMatches.length === 1 && fillCredential(activeMatches[0], {
      autoSubmit: settings.autoSubmit,
      assetType: '服务器资产',
      assetName: activeMatches[0].name || activeMatches[0].hostPattern
    })) return;

    const pageMatches = findMatchingServers(bastion.servers, pageHaystack());
    if (pageMatches.length === 1 && fillCredential(pageMatches[0], {
      autoSubmit: settings.autoSubmit,
      assetType: '服务器资产',
      assetName: pageMatches[0].name || pageMatches[0].hostPattern
    })) return;

    if (hasServerLoginForm()) return;

    const users = (bastion.users || []).filter((user) => user.username || user.password);
    if (users.length === 1) fillCredential(users[0], {
      autoSubmit: settings.autoSubmit,
      assetType: '堡垒机',
      assetName: bastion.name || bastion.urlPattern || location.host
    });
    if (users.length > 1 && hasCredentialForm() && !isChooserSuppressed(bastion)) {
      showUserChooser(bastion, users, settings);
    }
  }

  let timer;
  function scheduleRun() {
    clearTimeout(timer);
    timer = setTimeout(run, 350);
  }

  document.addEventListener('click', rememberClickedServer, true);
  sleep(300).then(run);
  new MutationObserver(scheduleRun).observe(document.documentElement, { childList: true, subtree: true });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some((key) => key in DEFAULT_SETTINGS)) scheduleRun();
  });
})();
