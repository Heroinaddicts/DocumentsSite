(function () {
  'use strict';

  const languages = ['C++', 'Go', 'SQL', 'RPC'];
  const kinds = {
    method: '方法', function: '函数', callback: '回调', macro: '宏', type: '类型',
    enum: '枚举', constant: '常量', alias: '别名', procedure: '存储过程', query: '查询',
  };
  const rpcKinds = { request: '请求回复', subscribe: '事件订阅' };
  const kindLabel = kind => kinds[kind] || rpcKinds[kind];
  const directions = { in: '输入', out: '输出', inout: '输入输出', unknown: '未注明' };
  const operators = {
    eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤',
    special: '特殊值', lengthFrom: '长度取自', note: '说明',
  };
  const headerLabel = language => ({ 'C++': '头文件', Go: '包路径', SQL: '数据库方言' })[language];
  const units = { ms: '毫秒', s: '秒', us: '微秒', ns: '纳秒', bytes: '字节' };
  const unitName = unit => Object.hasOwn(units, unit) ? units[unit] + ' (' + unit + ')' : unit;
  const input = id => document.getElementById(id);

  function append(parent, tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  }

  function button(parent, text, click) {
    const control = append(parent, 'button', '', text);
    control.type = 'button';
    control.onclick = click;
    return control;
  }

  function searchText(version) {
    const tokens = [kindLabel(version.kind)];
    function collect(value) {
      if (typeof value === 'string' || typeof value === 'number') tokens.push(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    }
    collect(version);
    if (version.kind === 'request' || version.kind === 'subscribe') {
      return tokens.concat(rpc.keywords(version)).join('\n');
    }
    for (const sig of version.signatures) {
      for (const param of sig.parameters) {
        tokens.push(directions[param.direction], param.required ? '必填' : '可选', unitName(param.unit));
        if (param.nullable !== null) tokens.push(param.nullable ? '允许为空' : '不能为空');
        for (const rule of param.constraints) tokens.push(operators[rule.operator] + ' ' + rule.value);
      }
    }
    return tokens.join('\n');
  }

  // The published map decides which tokens are links. Preserve the exact source
  // text when selecting, copying, or reading a signature without styling.
  function typeText(parent, text, context, source = context?.id, linkedOnly = false) {
    const parts = window.DocumentsTypes.parts(text, context?.references.lookup(source), context?.language);
    if (linkedOnly && !parts.some(part => part.id)) return false;
    for (const part of parts) {
      if (typeof part === 'string') parent.append(part);
      else {
        const a = append(parent, 'a', 'type-link', part.text);
        a.href = context.route(part.id);
        a.title = '查看定义 · ' + part.text;
      }
    }
    return true;
  }

  function sourceBlock(parent, value, key, context) {
    const block = append(parent, 'pre', 'source');
    const code = append(block, 'code', value.trim() ? '' : 'missing');
    typeText(code, value.trim() ? value : '尚未填写', context);
    code.dataset.field = key;
  }

  function table(parent, key, title, columns, records, format) {
    if (!records.length) return;
    const heading = append(parent, 'h3', '', title);
    if (key !== 'return' || records.length !== 1 || records[0].type !== 'void') {
      append(heading, 'span', 'count', records.length);
    }
    const element = append(parent, 'table', 'api-table ' + key + '-table');
    element.setAttribute('aria-label', title);
    const header = append(append(element, 'thead'), 'tr');
    for (const name of columns) append(header, 'th', '', name).scope = 'col';
    const body = append(element, 'tbody');
    records.forEach((record, index) => {
      const row = append(body, 'tr');
      const cells = columns.map(name => {
        const cell = append(row, 'td');
        cell.dataset.label = name;
        return cell;
      });
      format(cells, record, index);
    });
  }

  function codeText(cell, value, context) {
    if (value === null || value === '') append(cell, 'span', 'missing', '—');
    else typeText(append(cell, 'code'), value, context);
  }

  function drawParameter([name, type, direction, required, fallback, unit, detail], param, index, context) {
    codeText(name, param.name || '参数 ' + (index + 1));
    codeText(type, param.type, context);
    append(direction, 'span', 'direction ' + param.direction, directions[param.direction]).title = param.direction;
    required.textContent = param.required ? '必填' : '可选';
    codeText(fallback, param.defaultValue === '' ? '""' : param.defaultValue);
    unit.textContent = unitName(param.unit) || '—';
    if (param.description) append(detail, 'div', '', param.description);
    if (param.nullable !== null) append(detail, 'span', 'nullability', param.nullable ? '允许为空' : '不能为空');
    for (const constraint of param.constraints) {
      const line = append(detail, 'div', 'constraint');
      const operator = operators[constraint.operator];
      if (constraint.operator !== 'note' || constraint.value) {
        append(line, 'code', '', (operator + ' ' + constraint.value).trim());
      }
      if (constraint.description) append(line, 'span', '', constraint.description);
    }
    if (!detail.childElementCount) detail.textContent = '—';
  }

  // Use the indexed JSON documents for navigation, never infer symbols from prose.
  function typeDirectory(parent, version, relations) {
    const { members, route } = relations;
    const entries = members.map(item => {
      const entryVersion = item.api[relations.language];
      const name = relations.language === 'Go' ? entryVersion.symbol.split('.').at(-1) :
        entryVersion.symbol.slice(version.symbol.length + 2);
      const tokens = [name, entryVersion.symbol, item.name, item.description, kindLabel(entryVersion.kind)];
      for (const signature of entryVersion.signatures) {
        tokens.push(signature.condition);
        for (const param of [...signature.parameters, ...signature.returns]) tokens.push(param.name, param.type);
      }
      return { item, entryVersion, name, text: tokens.join('\n').toLowerCase() };
    });
    const section = append(parent, 'section', 'type-directory');
    section.setAttribute('aria-label', '类型成员');
    const bar = append(section, 'div', 'row member-toolbar');
    const tabs = append(bar, 'div', 'member-tabs');
    const filter = append(bar, 'label', 'search member-search');
    filter.append(window.siteIcon('search'));
    const query = append(filter, 'input');
    query.type = 'search';
    query.placeholder = '筛选成员、参数或返回类型';
    query.setAttribute('aria-label', '筛选类型成员');
    const list = append(section, 'div', 'member-links');
    const header = append(list, 'div', 'member-row member-columns');
    for (const title of ['成员与参数', '返回类型', '功能说明']) append(header, 'span', '', title);
    const empty = append(section, 'p', 'note', '没有匹配的成员');
    const groups = new Set(entries.map(entry => entry.entryVersion.kind));
    let active = '';
    const controls = new Map();
    for (const group of ['', ...groups]) {
      if (groups.size === 1 && !group) continue;
      const tab = groups.size === 1
        ? append(tabs, 'h3', '', group === 'method' ? '公开方法' : kindLabel(group))
        : button(tabs, group ? kindLabel(group) : '全部成员', () => {
          active = group;
          refresh();
        });
      const count = append(tab, 'span', 'count');
      controls.set(group, { tab, count });
    }
    for (const entry of entries) {
      const { item, entryVersion, name } = entry;
      const row = append(list, 'div', 'member-row');
      entry.link = row;
      const label = append(row, 'div', 'member-name');
      const callable = ['method', 'function', 'callback'].includes(entryVersion.kind);
      const [sig] = entryVersion.signatures;
      const signature = append(label, 'code');
      const method = append(signature, 'a', 'member-link');
      method.href = route(item.id);
      method.title = entryVersion.symbol;
      append(method, 'strong', '', name);
      if (entryVersion.signatures.length > 1) {
        append(label, 'span', 'count', entryVersion.signatures.length + (relations.language === 'Go' ? ' 个签名' : ' 个重载'));
      } else if (callable) {
        const params = append(signature, 'span', '', '(');
        sig.parameters.forEach((param, i) => {
          if (i) params.append(', ');
          if (relations.language === 'Go') {
            if (param.name) params.append(param.name + ' ');
            typeText(params, param.type, relations, item.id);
            return;
          }
          const shown = typeText(params, param.type, relations, item.id, Boolean(param.name));
          if (shown && param.name) params.append(' ');
          params.append(param.name);
        });
        params.append(')');
      }
      if (entryVersion.kind !== 'method') append(label, 'span', 'tag', kindLabel(entryVersion.kind));
      const returns = new Set(entryVersion.signatures.map(s => s.returns.map(r => r.type).join(', ')).filter(Boolean));
      const result = append(row, 'code', 'member-return');
      typeText(result, [...returns].join(' / ') || '—', relations, item.id);
      append(row, 'span', 'member-description', item.description || '—');
      row.append(window.siteIcon('right'));
    }
    function refresh() {
      const terms = query.value.trim().toLowerCase().split(/\s+/);
      const counts = new Map();
      let visible = 0;
      for (const { link, entryVersion, text } of entries) {
        const matches = terms.every(term => text.includes(term));
        link.hidden = !matches || Boolean(active && active !== entryVersion.kind);
        if (!link.hidden) visible++;
        if (matches) {
          for (const key of ['', entryVersion.kind]) counts.set(key, (counts.get(key) || 0) + 1);
        }
      }
      for (const [key, { tab, count }] of controls) {
        if (groups.size > 1) tab.setAttribute('aria-pressed', String(active === key));
        count.textContent = counts.get(key) || 0;
      }
      empty.hidden = visible !== 0;
      list.hidden = !visible;
    }
    query.oninput = refresh;
    query.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) list.querySelector('.member-row:not([hidden]) .member-link')?.click();
    };
    refresh();
    return section;
  }

  const groupTitles = { local: '自定义数据结构', related: '相关接口与回调', shared: '公共类型', usedBy: '引用此类型' };

  function definitionList(parent, key, entries, route) {
    const section = append(parent, 'section', 'definitions ' + key);
    const heading = append(section, 'h3', '', groupTitles[key]);
    append(heading, 'span', 'count', entries.length);
    const list = append(section, 'div', 'definition-list');
    const short = key === 'usedBy' && entries.length > 6;
    for (const [i, item] of entries.entries()) {
      const entry = append(list, 'a', 'definition-link');
      entry.href = route(item.id);
      entry.title = [item.symbol, item.source].join(' · ');
      entry.hidden = short && i >= 6;
      const name = append(entry, 'div', 'definition-name');
      append(name, 'code', '', item.symbol);
      append(name, 'span', 'tag', item.kind === 'struct' ? '结构体' : kindLabel(item.kind));
      const info = append(entry, 'div', 'definition-info');
      if (key === 'shared' || key === 'usedBy') append(info, 'small', '', item.path || item.source);
      else if (item.fields) append(info, 'small', '', item.fields + (item.kind === 'enum' ? ' 个枚举值' : ' 个字段'));
      else if (item.children) append(info, 'small', '', item.children + ' 个成员');
      if (item.via) append(info, 'small', '', '经 ' + item.via.symbol + ' 引用');
      append(entry, 'span', 'definition-description', item.description || '—');
      entry.append(window.siteIcon('right'));
    }
    if (short) {
      const more = button(section, '展开全部引用', () => {
        const expanded = more.getAttribute('aria-expanded') === 'true';
        for (const child of [...list.children].slice(6)) child.hidden = expanded;
        more.setAttribute('aria-expanded', String(!expanded));
        more.textContent = expanded ? '展开全部引用' : '收起引用';
      });
      more.className = 'more-uses';
      more.setAttribute('aria-expanded', 'false');
    }
    return section;
  }

  function jumpBar(before, sections) {
    if (sections.length < 2 || sections[0].count < 8) return;
    const nav = document.createElement('nav');
    nav.className = 'section-jumps';
    nav.setAttribute('aria-label', '本页导航');
    before.before(nav);
    for (const { section, name, count } of sections) {
      const jump = button(nav, name, () => {
        section.tabIndex = -1;
        section.focus({ preventScroll: true });
        section.scrollIntoView({ block: 'start' });
      });
      append(jump, 'span', 'count', count);
    }
  }

  function displayVersion(parent, language, version, relations) {
    parent.replaceChildren();
    if (language === 'RPC') return rpc.display(parent, version);
    const context = relations.references ? relations : null;
    const references = context?.references;
    const directory = references && ['type', 'enum', 'alias'].includes(version.kind);
    const sections = [];
    const info = append(parent, 'div', 'api-meta');
    if (version.symbol) append(info, 'code', 'symbol-name', version.symbol);
    if (relations.owner) {
      const owner = append(info, 'a', 'owner-link', '所属类型 ' + relations.owner.api[language].symbol);
      owner.href = relations.route(relations.owner.id);
    }
    if (version.header) {
      const header = append(info, 'span', '', headerLabel(language) + ' ');
      append(header, 'code', '', version.header);
    }
    if (references?.bases.length) {
      const baseList = append(info, 'span', 'base-list', '继承自 ');
      for (const [i, base] of references.bases.entries()) {
        if (i) baseList.append('、');
        const a = append(baseList, 'a', 'type-link');
        a.href = relations.route(base.id);
        append(a, 'code', '', base.symbol);
      }
    }
    let declarations = parent;
    if (directory && (relations.members.length || version.members.length || references.bases.length)) {
      const [sig] = version.signatures;
      const location = version.source + (sig.line === null ? '' : ':' + sig.line);
      declarations = append(parent, 'details', 'type-source');
      const summary = append(declarations, 'summary', '', '类型声明');
      if (location) append(summary, 'code', 'source-location', location);
    }
    if (directory && relations.members.length) {
      const section = typeDirectory(parent, version, relations);
      sections.push({ section, name: '接口成员', count: relations.members.length });
    }
    for (const [i, sig] of version.signatures.entries()) {
      const section = append(declarations, 'section', 'signature');
      const row = append(section, 'div', 'row');
      if (declarations !== parent && version.signatures.length === 1) row.hidden = true;
      const variants = language === 'Go' && version.signatures.length > 1;
      const label = version.signatures.length > 1
        ? (variants ? '签名 ' : '重载 ') + (i + 1) + ' / ' + version.signatures.length : '声明';
      append(row, 'h3', '', label);
      // Go build variants can live in different files. Keep each line number
      // next to its build condition instead of attributing all to the first file.
      const source = variants && sig.condition ? '' : version.source;
      if (source || sig.line !== null) {
        const line = sig.line === null ? '' : source ? ':' + sig.line : '第 ' + sig.line + ' 行';
        append(row, 'code', 'source-location', source + line);
      }
      if (sig.condition) append(section, 'p', 'condition', '适用条件　' + sig.condition);
      sourceBlock(section, sig.declaration, 'declaration', context);
      table(section, 'parameter', '参数', ['参数名', '类型', '方向', '传参', '默认值', '单位', '说明与约束'],
        sig.parameters, (cells, param, index) => drawParameter(cells, param, index, context));
      if (!sig.parameters.length && ['method', 'function', 'callback', 'procedure', 'query'].includes(version.kind)) {
        append(section, 'p', 'note empty-parameters', '无参数');
      }
      table(section, 'return', '返回值', ['名称', '类型', '说明'], sig.returns, ([name, type, detail], result) => {
        codeText(name, result.name);
        codeText(type, result.type, context);
        detail.textContent = result.description || (result.type === 'void' ? '无返回值' : '—');
      });
    }
    const fieldTitle = version.kind === 'enum' ? '枚举值' : version.kind === 'type' ? '数据字段' : '成员';
    table(parent, 'member', fieldTitle, ['名称', '类型', '值', '说明'], version.members, ([name, type, value, note], member) => {
      codeText(name, member.name);
      codeText(type, member.type, context);
      codeText(value, member.value);
      note.textContent = member.description || '—';
    });
    if (directory) {
      for (const key of ['local', 'related', 'shared']) {
        if (!references[key].length) continue;
        const section = definitionList(parent, key, references[key], relations.route);
        sections.push({ section, name: groupTitles[key], count: references[key].length });
      }
      if (sections.length) jumpBar(sections[0].section, sections);
    }
    if (version.usage) {
      append(parent, 'h3', '', '调用说明');
      append(parent, 'p', '', version.usage).dataset.field = 'usage';
    }
    if (version.threading || version.lifetime) {
      const notes = append(parent, 'dl', 'api-notes');
      for (const [label, text] of [['调用线程', version.threading], ['生命周期', version.lifetime]]) {
        if (!text) continue;
        append(notes, 'dt', '', label);
        append(notes, 'dd', '', text);
      }
    }
    table(parent, 'error', '错误处理', ['触发条件', '影响与处理'], version.errors, ([when, effect], error) => {
      when.textContent = error.when || '—';
      effect.textContent = error.effect || '—';
    });
    if (version.example) {
      append(parent, 'h3', '', '调用示例');
      sourceBlock(parent, version.example, 'example');
    }
    if (references?.usedBy.length) definitionList(parent, 'usedBy', references.usedBy, relations.route);
  }

  function bindJson(panel, item) {
    const toggle = panel.querySelector('#json-toggle');
    const code = panel.querySelector('#api-json');
    const status = panel.querySelector('#json-status');
    const { id, name, description, order, api } = item;
    const json = JSON.stringify({ id, name, description, order, api }, null, 2);
    function reveal(show) {
      code.textContent = show ? json : '';
      code.hidden = !show;
      toggle.textContent = show ? '收起 JSON' : '查看 JSON';
      toggle.setAttribute('aria-expanded', String(show));
      status.hidden = true;
    }
    toggle.onclick = () => reveal(code.hidden);
    panel.querySelector('#copy-json').onclick = async () => {
      try {
        await navigator.clipboard.writeText(json);
        status.textContent = '已复制完整接口及所有格式。';
      } catch {
        if (!panel.isConnected) return;
        reveal(true);
        code.focus();
        window.getSelection()?.selectAllChildren(code);
        status.textContent = '无法自动复制，已选中 JSON，请手动复制。';
      }
      status.hidden = false;
    };
  }

  function show(container, item, displayLanguage, activateVersion) {
    const fragment = input('api-detail').content.cloneNode(true);
    const panel = fragment.querySelector('article');
    const tabs = panel.querySelector('.segmented');
    const api = item.api;
    function activate(language) {
      for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.textContent === language));
      panel.querySelector('.api-kind').textContent = kindLabel(api[language].kind);
      const relations = activateVersion(language);
      const overview = Boolean(relations.references) && ['type', 'enum', 'alias'].includes(api[language].kind);
      panel.querySelector('h2').textContent = overview ? '类型概览' : '接口详情';
      panel.querySelector('.api-kind').hidden = overview && api[language].kind === 'type';
      displayVersion(panel.querySelector('.version-body'), language, api[language], relations);
    }
    for (const name of Object.keys(api)) {
      button(tabs, name, () => {
        activate(name);
      });
    }
    bindJson(panel, item);
    activate(Object.hasOwn(api, displayLanguage) ? displayLanguage : Object.keys(api)[0]);
    container.append(fragment);
  }

  const picker = input('languages');
  const drop = input('drop-language');
  const versionForm = input('api-version');
  let versions;
  let memberOwner;
  let included;
  let selected;
  let initialFormat;
  const rpc = window.createRpcView({
    append, button, field, defaultField, collection, table, codeText, sourceBlock, unitName, rpcKinds,
  });

  const groups = {
    signatures: ['重载', () => ({ line: null, condition: '', declaration: '', parameters: [], returns: [] })],
    parameters: ['参数', () => ({
      name: '', type: '', direction: 'unknown', required: true, defaultValue: null,
      nullable: null, unit: '', description: '', constraints: [],
    })],
    returns: ['返回值', () => ({ name: '', type: '', description: '' })],
    constraints: ['约束', () => ({ operator: 'note', value: '', description: '' })],
    members: ['成员', () => ({ name: '', type: '', value: '', description: '' })],
    errors: ['错误', () => ({ when: '', effect: '' })],
  };

  function emptyVersion(language) {
    if (language === 'RPC') return rpc.empty();
    return {
      kind: { 'C++': 'method', Go: 'function', SQL: 'query' }[language],
      symbol: '', header: '', source: '', signatures: [groups.signatures[1]()],
      members: [], errors: [], threading: '', lifetime: '', usage: '', example: '',
    };
  }

  // Each field edits only the open dialog's detached draft. Reordering moves complete
  // records, including nested constraints, without reparsing signature text.
  function field(parent, model, key, label, settings = {}) {
    const { choices, rows, width, id, code, hint, mandatory } = settings;
    const wrapper = append(parent, 'label', width ? 'span-' + width : '');
    append(wrapper, 'span', '', label + (mandatory ? ' *' : ''));
    const control = append(wrapper, choices ? 'select' : rows ? 'textarea' : 'input', code ? 'source' : '');
    control.dataset.field = key;
    if (id) control.id = id;
    if (hint) control.placeholder = hint;
    if (rows) control.rows = rows;
    if (code) control.spellcheck = false;
    if (mandatory) {
      control.required = true;
      control.pattern = '.*\\S.*';
    }
    if (key === 'line' || key === 'timeoutMs') {
      control.type = 'number';
      control.min = '1';
      control.max = key === 'timeoutMs' ? '60000' : String(Number.MAX_SAFE_INTEGER);
      control.step = '1';
    }
    if (choices) {
      for (const [value, text] of Object.entries(choices)) control.add(new Option(text, value));
    }
    control.value = choices ? String(model[key]) : model[key] ?? '';
    control.oninput = control.onchange = () => {
      if (key === 'line' || key === 'timeoutMs') model[key] = control.value === '' ? null : control.valueAsNumber;
      else if (key === 'required' || key === 'nullable') {
        model[key] = control.value === 'null' ? null : control.value === 'true';
      } else model[key] = control.value;
    };
    return control;
  }

  function defaultField(parent, param) {
    const group = append(parent, 'div', 'default-field span-2');
    const control = field(group, param, 'defaultValue', '默认值', { hint: '无默认值', code: true });
    const label = append(group, 'label', 'empty-default');
    const empty = append(label, 'input');
    empty.type = 'checkbox';
    empty.checked = param.defaultValue === '';
    append(label, 'span', '', '空字符串');
    empty.onchange = () => {
      if (empty.checked) control.value = '';
      param.defaultValue = empty.checked ? '' : control.value || null;
    };
    control.oninput = control.onchange = () => {
      if (control.value) empty.checked = false;
      param.defaultValue = control.value || (empty.checked ? '' : null);
    };
  }

  function recordFields(parent, key, record, index) {
    const grid = append(parent, 'div', 'edit-grid');
    switch (key) {
    case 'signatures':
      field(grid, record, 'condition', '适用条件', { width: 4, hint: '平台、编译条件或适用版本' });
      field(grid, record, 'line', '源码行号', { width: 2, hint: '可选' });
      field(grid, record, 'declaration', '声明', {
        width: 6, id: index === 0 ? 'declaration' : '', rows: 3, code: true, hint: '完整声明或语句',
      });
      collection(parent, 'parameters', record.parameters);
      collection(parent, 'returns', record.returns);
      break;
    case 'parameters':
      field(grid, record, 'name', '参数名', { width: 2, hint: '未命名可留空', code: true });
      field(grid, record, 'type', '类型', { width: 2, mandatory: true, code: true });
      field(grid, record, 'direction', '方向', { choices: directions });
      field(grid, record, 'required', '传参', { choices: { true: '必填', false: '可选' } });
      field(grid, record, 'nullable', '可空性', { choices: { null: '未注明', true: '可空', false: '非空' } });
      field(grid, record, 'unit', '单位', { hint: '如 ms' });
      defaultField(grid, record);
      field(grid, record, 'description', '参数说明', { width: 2, rows: 2 });
      collection(parent, 'constraints', record.constraints);
      break;
    case 'constraints':
      field(grid, record, 'operator', '关系', { choices: operators, width: 2 });
      field(grid, record, 'value', '约束值', { code: true });
      field(grid, record, 'description', '约束说明', { width: 3, rows: 2 });
      break;
    case 'returns':
      field(grid, record, 'name', '返回名称', { width: 2, code: true });
      field(grid, record, 'type', '返回类型', { mandatory: true, code: true, hint: '如 void' });
      field(grid, record, 'description', '返回说明', { width: 3, rows: 2 });
      break;
    case 'members':
      field(grid, record, 'name', '成员名', { width: 2, code: true });
      field(grid, record, 'type', '类型', { code: true });
      field(grid, record, 'value', '成员值', { code: true });
      field(grid, record, 'description', '成员说明', { width: 2, rows: 2 });
      break;
    case 'errors':
      field(grid, record, 'when', '触发条件', { width: 3, rows: 2 });
      field(grid, record, 'effect', '影响与处理', { width: 3, rows: 2 });
    }
  }

  function collection(parent, key, records, config = {}) {
    const [title, make] = config.group || groups[key];
    const group = append(parent, 'section', 'edit-collection');
    group.dataset.collection = key;
    const row = append(group, 'div', 'row collection-head');
    const heading = append(row, 'h3');
    const add = button(row, '+ 添加' + title, () => {
      records.push(make());
      render();
      list.lastElementChild.querySelector('input, select, textarea').focus();
    });
    add.dataset.action = 'add';
    const list = append(group, 'div', 'edit-list');

    function render() {
      heading.textContent = (config.heading || (key === 'signatures' ? '签名与重载' : title)) + ' · ' + records.length;
      list.replaceChildren();
      records.forEach((record, index) => {
        const item = append(list, 'div', 'edit-item');
        item.dataset.item = String(index);
        const bar = append(item, 'div', 'row record-head');
        const label = title + ' ' + (index + 1);
        append(bar, 'strong', '', label);
        const actions = append(bar, 'div', 'record-actions');

        function action(name, text, hint, disabled, change) {
          const control = button(actions, text, () => {
            const position = change();
            render();
            const next = list.children[position];
            if (next) next.querySelector('input, select, textarea').focus();
            else add.focus();
          });
          control.dataset.action = name;
          control.disabled = disabled;
          control.title = hint + label;
          control.setAttribute('aria-label', control.title);
        }
        function move(to) {
          records.splice(to, 0, records.splice(index, 1)[0]);
          return to;
        }
        action('up', '↑', '上移', index === 0, () => move(index - 1));
        action('down', '↓', '下移', index === records.length - 1, () => move(index + 1));
        action('remove', '移除', '移除', key === 'signatures' && records.length === 1, () => {
          records.splice(index, 1);
          return Math.min(index, records.length - 1);
        });
        if (config.draw) config.draw(item, record);
        else recordFields(item, key, record, index);
      });
    }
    render();
  }

  function editVersion(version) {
    versionForm.replaceChildren();
    if (selected === 'RPC') return rpc.edit(versionForm, version);
    const grid = append(versionForm, 'div', 'edit-grid');
    const kind = field(grid, version, 'kind', '接口类别', { id: 'kind', choices: kinds, width: 2 });
    const symbol = field(grid, version, 'symbol', '完整符号名', { id: 'symbol', width: 4, code: true });
    field(grid, version, 'header', headerLabel(selected), { id: 'header', width: 3, code: true });
    const source = field(grid, version, 'source', '源码路径', { id: 'source', width: 3, code: true });
    if (selected === 'C++' || selected === 'Go') {
      if (memberOwner?.language === selected) {
        symbol.readOnly = true;
        if (selected === 'Go') input('header').readOnly = true;
        else source.readOnly = true;
      }
      const hint = append(grid, 'p', 'note span-6 type-hint', selected === 'Go'
        ? '接口和结构体使用 包名.类型名，包路径填实际导入路径。公开字段填入成员表，方法请在类型页点「新建成员」单独录入。'
        : '有方法的类型只填类型头，保留模板、类名和继承关系。字段填入成员表，方法和回调请在类型页点「新建成员」单独录入。');
      const sync = () => { hint.hidden = kind.value !== 'type'; };
      kind.addEventListener('change', sync);
      sync();
    }
    collection(versionForm, 'signatures', version.signatures, selected === 'Go'
      ? { heading: '签名与适用条件', group: ['签名', groups.signatures[1]] } : {});
    collection(versionForm, 'members', version.members);
    collection(versionForm, 'errors', version.errors);
    const notes = append(versionForm, 'div', 'edit-grid');
    field(notes, version, 'threading', '调用线程', { id: 'threading', width: 3, rows: 2 });
    field(notes, version, 'lifetime', '生命周期', { id: 'lifetime', width: 3, rows: 2 });
    field(notes, version, 'usage', '调用说明', { id: 'usage', width: 6, rows: 3 });
    field(notes, version, 'example', '调用示例', { id: 'example', width: 6, rows: 5, code: true });
  }

  function switchTo(language) {
    selected = language;
    included.add(language);
    for (const tab of picker.children) {
      const name = tab.dataset.language;
      const exists = included.has(name);
      tab.textContent = (exists ? '' : '+ ') + name;
      tab.setAttribute('aria-label', (exists ? '' : '添加 ') + name);
      tab.setAttribute('aria-pressed', String(name === selected));
    }
    drop.hidden = included.size === 1 || memberOwner?.language === language;
    drop.textContent = '移除 ' + language;
    editVersion(versions[selected]);
  }

  function editor(api, displayLanguage, owner) {
    versions = {};
    memberOwner = owner;
    initialFormat = !api && !owner;
    included = new Set(Object.keys(api || {}));
    for (const name of languages) {
      versions[name] = api?.[name] ? structuredClone(api[name]) : emptyVersion(name);
    }
    if (owner) {
      const { language, version } = owner;
      Object.assign(versions[language], { kind: 'method', source: version.source, header: version.header,
        symbol: version.symbol + (language === 'Go' ? '.' : '::') });
      included.add(language);
    }
    switchTo(included.has(displayLanguage) ? displayLanguage : [...included][0] || languages[0]);
  }

  function setMemberName(name) {
    const { language, version } = memberOwner;
    const value = version.symbol + (language === 'Go' ? '.' : '::') + name;
    versions[language].symbol = value;
    if (selected === language) input('symbol').value = value;
  }

  for (const name of languages) {
    const tab = button(picker, name, () => {
      // A new document starts with an untouched C++ placeholder. The first
      // explicit format selection replaces it without adding a blank version.
      if (initialFormat && JSON.stringify(versions['C++']) === JSON.stringify(emptyVersion('C++'))) {
        included.clear();
      }
      initialFormat = false;
      if (name === 'RPC' && !included.has(name) && !versions.RPC.method) {
        versions.RPC.method = input('name').value.trim();
      }
      switchTo(name);
    });
    tab.dataset.language = name;
  }
  drop.onclick = () => {
    if (included.size < 2) return;
    included.delete(selected);
    switchTo(included.values().next().value);
    picker.querySelector('[aria-pressed=true]').focus();
  };

  function read() {
    // A previously edited language may have an unfinished field outside the active form.
    const result = {};
    for (const name of included) {
      if (name === 'RPC') {
        try {
          result.RPC = rpc.read(versions.RPC);
        } catch (error) {
          if (selected !== name) switchTo(name);
          throw error;
        }
        continue;
      }
      const invalid = versions[name].signatures.some(sig =>
        (sig.line !== null && (!Number.isSafeInteger(sig.line) || sig.line < 1)) ||
        sig.parameters.some(p => !p.type.trim()) || sig.returns.some(r => !r.type.trim()));
      if (invalid) {
        switchTo(name);
        versionForm.querySelector(':invalid')?.reportValidity();
        return null;
      }
      result[name] = versions[name];
    }
    return structuredClone(result);
  }

  window.InterfaceView = { editor, setMemberName, read, show, searchText, get language() { return selected; } };
})();
