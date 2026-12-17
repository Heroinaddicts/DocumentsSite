'use strict';

// Hosting uses a JSON payload addressed by service and method. Keep this format
// independent of language signatures, while sharing the editor and table controls.
window.createRpcView = function ({
  append, button, field, defaultField, collection, table, codeText, sourceBlock, unitName, rpcKinds,
}) {
  const audiences = { SDK: 'SDK', Internal: '内部调用' };
  const routes = { gateway: 'HostingManagement 网关', service: '按服务轮询', instance: '指定实例', both: '按服务或指定实例' };
  const notes = { usage: '调用说明', idempotency: '幂等规则', retry: '重试策略', cancel: '取消语义' };
  const samples = { request: 'exampleRequest', response: 'exampleResponse', event: 'exampleEvent' };
  const scopeDrafts = new WeakMap();

  function access(audience) {
    return { audience, routing: audience === 'SDK' ? 'gateway' : 'service', permission: '', example: '' };
  }

  function empty() {
    return {
      kind: 'request', service: '', method: '', source: '', access: [access('Internal')], timeoutMs: null,
      request: [], response: [], event: [], errors: [], idempotency: '', retry: '', cancel: '', usage: '',
      exampleRequest: '', exampleResponse: '', exampleEvent: '',
    };
  }

  function sections(kind) {
    return kind === 'subscribe'
      ? { request: '订阅参数', response: '订阅确认', event: '事件数据' }
      : { request: '请求参数', response: '响应数据' };
  }

  function keywords(doc) {
    const tokens = [doc.service + '.' + doc.method, ...Object.values(sections(doc.kind))];
    for (const entry of doc.access) tokens.push(audiences[entry.audience], routes[entry.routing]);
    for (const key of Object.keys(sections(doc.kind))) {
      for (const prop of doc[key]) tokens.push(prop.required ? '必填' : '可选', unitName(prop.unit));
    }
    return tokens;
  }

  function displayAccess(parent, entries) {
    const header = append(parent, 'h3', '', '调用入口');
    const tabs = append(header, 'span', 'segmented');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', '调用入口');
    const details = append(parent, 'div', 'rpc-access');
    function activate(entry) {
      for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.audience === entry.audience));
      details.replaceChildren();
      const line = append(details, 'div', 'rpc-route');
      append(line, 'strong', '', routes[entry.routing]);
      if (entry.permission) append(line, 'span', '', entry.permission);
      if (entry.example) sourceBlock(details, entry.example, 'example');
    }
    for (const entry of entries) {
      button(tabs, audiences[entry.audience], () => activate(entry)).dataset.audience = entry.audience;
    }
    activate(entries[0]);
  }

  function drawField([name, type, required, fallback, unit, description], prop) {
    codeText(name, prop.name);
    codeText(type, prop.type);
    required.textContent = prop.required ? '必填' : '可选';
    codeText(fallback, prop.defaultValue === '' ? '""' : prop.defaultValue);
    unit.textContent = unitName(prop.unit) || '—';
    if (prop.description) append(description, 'div', '', prop.description);
    const constraints = [];
    if (prop.min) constraints.push('≥ ' + prop.min);
    if (prop.max) constraints.push('≤ ' + prop.max);
    if (prop.enum.length) constraints.push(...prop.enum);
    if (constraints.length) {
      const row = append(description, 'div', 'constraint rpc-values');
      for (const value of constraints) append(row, 'code', '', value);
    }
    if (!description.childElementCount) description.textContent = '—';
  }

  function display(parent, doc) {
    const info = append(parent, 'div', 'api-meta');
    append(info, 'code', 'symbol-name', doc.service + '.' + doc.method);
    if (doc.timeoutMs !== null) append(info, 'span', '', '示例超时 ' + doc.timeoutMs + ' ms');
    if (doc.source) append(info, 'code', 'source-location', doc.source);
    displayAccess(parent, doc.access);
    for (const [key, title] of Object.entries(sections(doc.kind))) {
      const section = append(parent, 'section', 'rpc-payload');
      section.dataset.payload = key;
      const payload = doc[samples[key]];
      table(section, 'rpc', title, ['字段路径', '类型', '必填', '默认值', '单位', '说明与约束'], doc[key], drawField);
      if (!doc[key].length) {
        append(section, 'h3', '', title);
        if (!payload) append(section, 'p', 'note', '未声明字段');
      }
      if (payload) sourceBlock(section, payload, samples[key]);
    }
    table(parent, 'error', '错误处理', ['错误码', '说明与处理'], doc.errors, ([code, desc], error) => {
      codeText(code, error.code);
      desc.textContent = error.description || '—';
    });
    if (Object.keys(notes).some(key => doc[key])) {
      const list = append(parent, 'dl', 'api-notes');
      for (const [key, label] of Object.entries(notes)) {
        if (!doc[key]) continue;
        append(list, 'dt', '', label);
        append(list, 'dd', '', doc[key]);
      }
    }
  }

  function editAccess(parent, doc) {
    const section = append(parent, 'section', 'edit-collection rpc-scopes');
    const bar = append(section, 'div', 'row');
    append(bar, 'h3', '', '开放范围 *');
    const options = append(bar, 'div', 'row');
    append(section, 'p', 'note', '按实际开放范围选择。所有已录入的内容都会写入同一份公开文档。');
    // Keep local edits when a scope is disabled and re-enabled before saving.
    if (!scopeDrafts.has(doc)) scopeDrafts.set(doc, new Map(doc.access.map(entry => [entry.audience, entry])));
    const drafts = scopeDrafts.get(doc);
    for (const [key, text] of Object.entries(audiences)) {
      if (!drafts.has(key)) drafts.set(key, access(key));
      const entry = drafts.get(key);
      const label = append(options, 'label', 'rpc-scope');
      const enabled = append(label, 'input');
      enabled.type = 'checkbox';
      enabled.checked = doc.access.includes(entry);
      enabled.dataset.audience = key;
      append(label, 'span', '', text);
      const grid = append(section, 'div', 'edit-grid edit-item');
      grid.hidden = !enabled.checked;
      grid.dataset.audience = key;
      enabled.onchange = () => {
        if (enabled.checked) doc.access.push(entry);
        else doc.access.splice(doc.access.indexOf(entry), 1);
        grid.hidden = !enabled.checked;
      };
      const { gateway, ...internal } = routes;
      const routing = field(grid, entry, 'routing', text + '路由', {
        choices: key === 'SDK' ? { gateway } : internal, width: 2,
      });
      routing.disabled = key === 'SDK';
      field(grid, entry, 'permission', '身份与权限', { width: 4, hint: '允许的调用方及前置条件' });
      field(grid, entry, 'example', text + '示例', {
        width: 6, rows: 3, code: true, hint: '填写调用代码或完整请求示例',
      });
    }
  }

  function newField() {
    return { name: '', type: '', required: true, defaultValue: null, unit: '', min: '', max: '', enum: [], description: '' };
  }

  function editField(parent, prop) {
    const grid = append(parent, 'div', 'edit-grid');
    field(grid, prop, 'name', '字段路径', { width: 3, mandatory: true, hint: '如 profiles[].maxPlayers', code: true });
    field(grid, prop, 'type', '类型', { width: 2, mandatory: true, hint: '如 int、string、array', code: true });
    field(grid, prop, 'required', '必填', { choices: { true: '是', false: '否' } });
    defaultField(grid, prop);
    field(grid, prop, 'unit', '单位', { hint: '如 ms' });
    field(grid, prop, 'min', '最小值', { code: true });
    field(grid, prop, 'max', '最大值', { width: 2, code: true });
    const values = field(grid, prop, 'enum', '枚举值', { width: 2, rows: 2, hint: '每行一个', code: true });
    values.value = prop.enum.join('\n');
    values.oninput = values.onchange = () => {
      prop.enum = values.value.split('\n').map(value => value.trim()).filter(Boolean);
    };
    field(grid, prop, 'description', '字段说明', { width: 4, rows: 2 });
  }

  function editPayloads(parent, doc) {
    parent.replaceChildren();
    if (doc.kind === 'request' && (doc.event.length || doc.exampleEvent)) {
      append(parent, 'p', 'error', '保存为请求回复会移除事件数据。切回事件订阅可继续编辑。');
    }
    for (const [key, title] of Object.entries(sections(doc.kind))) {
      const section = append(parent, 'section', 'rpc-editor-payload');
      collection(section, key, doc[key], { group: ['字段', newField], heading: title, draw: editField });
      const request = key === 'request';
      field(section, doc, samples[key], title + '示例 · JSON', {
        rows: 2, code: true, hint: request ? '只填 JSON 对象，如 {}' : '填写 JSON 值，可留空',
      });
    }
  }

  function edit(parent, doc) {
    const grid = append(parent, 'div', 'edit-grid');
    const kind = field(grid, doc, 'kind', '调用类型', {
      width: 2, choices: rpcKinds,
    });
    field(grid, doc, 'service', '目标服务', { mandatory: true, code: true, width: 2, hint: '如 HostingCenter' });
    const method = field(grid, doc, 'method', '方法或事件名', { mandatory: true, code: true, width: 2, hint: '实际注册名' });
    field(grid, doc, 'timeoutMs', '示例超时（ms）', { width: 2, hint: '1 – 60000，可留空' });
    field(grid, doc, 'source', '注册位置', { width: 4, code: true, hint: '源码路径或文档位置' });
    editAccess(parent, doc);
    const payloads = append(parent, 'div', 'rpc-editor-payloads');
    function updateKind() {
      method.previousElementSibling.textContent = doc.kind === 'request' ? '方法名 *' : '事件名 *';
      editPayloads(payloads, doc);
    }
    kind.addEventListener('change', updateKind);
    updateKind();
    collection(parent, 'errors', doc.errors, {
      group: ['错误码', () => ({ code: '', description: '' })], heading: '错误处理',
      draw(item, error) {
        const row = append(item, 'div', 'edit-grid');
        field(row, error, 'code', '错误码', { mandatory: true, width: 2, code: true, hint: '如 Conflict' });
        field(row, error, 'description', '说明与处理', { width: 4, rows: 2 });
      },
    });
    const rules = append(parent, 'div', 'edit-grid');
    for (const [key, label] of Object.entries(notes)) field(rules, doc, key, label, { width: 3, rows: 3 });
  }

  function read(doc) {
    const active = doc.kind === 'request' ? { ...doc, event: [], exampleEvent: '' } : doc;
    return window.DocumentsCatalog.Catalog.validateRPC(active);
  }

  return { empty, edit, display, keywords, read };
};
