const DEFAULT_SETTINGS = {
  enabled: true,
  autoSubmit: false,
  bastions: []
};

let state = cloneSettings(DEFAULT_SETTINGS);

const $ = (selector) => document.querySelector(selector);
const bastionsEl = $('#bastions');

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (items) => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve(items);
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve();
    });
  });
}

function storageRemove(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.remove(keys, () => {
      const error = chrome.runtime.lastError;
      error ? reject(new Error(error.message)) : resolve();
    });
  });
}

function uid() {
  return window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random());
}

function cloneSettings(settings) {
  return JSON.parse(JSON.stringify(settings));
}

async function load() {
  const saved = await storageGet(Object.assign({}, DEFAULT_SETTINGS, { servers: [] }));
  state = migrateSettings(saved);
  render();
}

function migrateSettings(settings) {
  const bastions = Array.isArray(settings.bastions) ? settings.bastions : [];
  const legacyServers = Array.isArray(settings.servers) ? settings.servers : [];

  // 兼容上一版：如果曾经存在全局 servers，则迁移到第一个堡垒机下。
  if (legacyServers.length) {
    if (!bastions.length) {
      bastions.push({ id: uid(), name: '默认堡垒机', urlPattern: '', users: [], servers: legacyServers });
    } else if (!bastions.some((item) => Array.isArray(item.servers) && item.servers.length)) {
      bastions[0].servers = legacyServers;
    }
  }

  return {
    enabled: settings.enabled == null ? DEFAULT_SETTINGS.enabled : settings.enabled,
    autoSubmit: settings.autoSubmit == null ? DEFAULT_SETTINGS.autoSubmit : settings.autoSubmit,
    bastions: bastions.map((bastion) => Object.assign({}, bastion, {
      id: bastion.id || uid(),
      users: Array.isArray(bastion.users) ? bastion.users : [],
      servers: Array.isArray(bastion.servers) ? bastion.servers : []
    }))
  };
}

async function save() {
  readForm();
  await storageSet(state);
  await storageRemove('servers');
  const btn = $('#save');
  const old = btn.textContent;
  btn.textContent = '已保存';
  setTimeout(() => (btn.textContent = old), 1000);
}

function render() {
  $('#enabled').checked = state.enabled;
  $('#autoSubmit').checked = state.autoSubmit;
  renderBastions();
}

function readForm() {
  state.enabled = $('#enabled').checked;
  state.autoSubmit = $('#autoSubmit').checked;

  state.bastions = [...bastionsEl.querySelectorAll('.bastion-card')].map((card) => {
    const users = [...card.querySelectorAll('.user-row')].map((row) => ({
      id: row.dataset.id,
      username: row.querySelector('[data-field="username"]').value,
      password: row.querySelector('[data-field="password"]').value
    })).filter((user) => user.username || user.password);

    const servers = [...card.querySelectorAll('.server-row')].map((row) => ({
      id: row.dataset.id,
      name: row.querySelector('[data-field="serverName"]').value.trim(),
      hostPattern: row.querySelector('[data-field="hostPattern"]').value.trim(),
      username: row.querySelector('[data-field="serverUsername"]').value,
      password: row.querySelector('[data-field="serverPassword"]').value
    })).filter((server) => server.hostPattern || server.name || server.username || server.password);

    return {
      id: card.dataset.id,
      name: card.querySelector('[data-field="name"]').value.trim(),
      urlPattern: card.querySelector('[data-field="urlPattern"]').value.trim(),
      users,
      servers
    };
  }).filter((item) => item.urlPattern || item.name || item.users.length || item.servers.length);
}

function renderBastions() {
  bastionsEl.innerHTML = '';
  if (!state.bastions.length) {
    bastionsEl.innerHTML = '<div class="empty">还没有堡垒机配置。点击“新增堡垒机”开始。</div>';
    return;
  }

  state.bastions.forEach((bastion, index) => {
    const card = document.createElement('div');
    card.className = 'card bastion-card';
    card.dataset.id = bastion.id || uid();
    card.innerHTML = `
      <div class="card-head">
        <div class="card-title">堡垒机 #${index + 1}</div>
        <button class="danger" data-action="remove-bastion" type="button">删除堡垒机</button>
      </div>
      <div class="grid">
        <label class="field">名称<input data-field="name" type="text" placeholder="生产堡垒机" value="${esc(bastion.name)}" /></label>
        <label class="field">URL 匹配<input data-field="urlPattern" type="text" placeholder="https://bastion.example.com/*" value="${esc(bastion.urlPattern)}" /></label>
      </div>
      <div class="hint">支持通配符 * 或正则：/bastion\\.example\\.com/i。该堡垒机下的服务器只会在此 URL 匹配后生效。</div>

      <div class="subsection">
        <div class="subsection-head">
          <strong>堡垒机用户</strong>
          <button data-action="add-user" type="button">新增用户</button>
        </div>
        <div class="users"></div>
      </div>

      <div class="subsection">
        <div class="subsection-head">
          <strong>关联服务器</strong>
          <button data-action="add-server" type="button">新增服务器</button>
        </div>
        <div class="servers"></div>
        <div class="hint">服务器匹配会搜索当前页面 URL、标题、可见文本，例如 IP、主机名、资产名。</div>
      </div>
    `;

    const usersEl = card.querySelector('.users');
    (bastion.users || []).forEach((user) => usersEl.appendChild(userRow(user)));
    if (!(bastion.users || []).length) usersEl.appendChild(userRow({ id: uid(), username: '', password: '' }));

    const serversEl = card.querySelector('.servers');
    (bastion.servers || []).forEach((server) => serversEl.appendChild(serverRow(server)));

    bastionsEl.appendChild(card);
  });
}

function userRow(user) {
  const row = document.createElement('div');
  row.className = 'user-row';
  row.dataset.id = user.id || uid();
  row.innerHTML = `
    <label class="field">用户名<input data-field="username" type="text" value="${esc(user.username)}" /></label>
    <label class="field">密码<input data-field="password" type="password" value="${esc(user.password)}" /></label>
    <button class="danger" data-action="remove-user" type="button">删除</button>
  `;
  return row;
}

function serverRow(server) {
  const row = document.createElement('div');
  row.className = 'server-row';
  row.dataset.id = server.id || uid();
  row.innerHTML = `
    <label class="field">服务器名称<input data-field="serverName" type="text" placeholder="web-01" value="${esc(server.name)}" /></label>
    <label class="field">服务器匹配<input data-field="hostPattern" type="text" placeholder="10.0.1.23 或 web-01" value="${esc(server.hostPattern)}" /></label>
    <label class="field">登录账号<input data-field="serverUsername" type="text" placeholder="root" value="${esc(server.username)}" /></label>
    <label class="field">登录密码<input data-field="serverPassword" type="password" value="${esc(server.password)}" /></label>
    <button class="danger" data-action="remove-server" type="button">删除</button>
  `;
  return row;
}

function esc(value = '') {
  return String(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function addBastion() {
  readForm();
  state.bastions.push({ id: uid(), name: '', urlPattern: '', users: [{ id: uid(), username: '', password: '' }], servers: [] });
  render();
}

function exportConfig() {
  readForm();
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'bastion-auto-fill-config.json';
  a.click();
  URL.revokeObjectURL(url);
}

async function importConfig(file) {
  if (!file) return;
  const imported = JSON.parse(await file.text());
  state = migrateSettings(imported);
  render();
}

document.addEventListener('click', (event) => {
  const action = event.target && event.target.dataset && event.target.dataset.action;
  if (!action) return;
  if (action === 'remove-bastion') {
    event.target.closest('.bastion-card').remove();
  } else if (action === 'add-user') {
    event.target.closest('.bastion-card').querySelector('.users').appendChild(userRow({ id: uid(), username: '', password: '' }));
  } else if (action === 'remove-user') {
    event.target.closest('.user-row').remove();
  } else if (action === 'add-server') {
    event.target.closest('.bastion-card').querySelector('.servers').appendChild(serverRow({ id: uid(), name: '', hostPattern: '', username: '', password: '' }));
  } else if (action === 'remove-server') {
    event.target.closest('.server-row').remove();
  }
});

$('#addBastion').addEventListener('click', addBastion);
$('#save').addEventListener('click', save);
$('#exportConfig').addEventListener('click', exportConfig);
$('#importConfig').addEventListener('change', (event) => importConfig(event.target.files[0]).catch((err) => alert(`导入失败：${err.message}`)));

load().catch((err) => {
  console.error('[Bastion Auto Fill] load options failed:', err);
  alert(`加载配置失败：${err.message}`);
});
