(function () {
  'use strict';

  const store = new window.DocumentsStore();
  const icon = window.siteIcon;
  const $ = selector => document.querySelector(selector);
  const content = $('#content');
  const tree = $('#tree');
  const query = $('#query');
  const collapsed = new Set();
  const initialized = new Set();
  const byParent = new Map();
  const byType = new Map();
  const navigation = new Map();
  const treeOwners = new Map();
  const apiCounts = new Map();
  const media = matchMedia('(max-width: 760px)');
  let current = null;
  let reading = false;
  let indexedCatalog;
  let searchIndex;
  let home = null;
  let layout = null;
  let graphObserver;
  let toastTimeout;

  const children = id => byParent.get(id) || [];
  const branches = id => navigation.get(id) || [];
  // Small project roots can show both levels without expanding individual APIs.
  function projectGroups(project) {
    if (!project || project.parentId !== null) return false;
    const items = children(project.id);
    if (!items.length || items.length > 4) return false;
    const second = items.flatMap(node => children(node.id));
    return items.every(node => !node.api) && second.length > 0 && second.length <= 18 &&
      second.every(node => !node.api);
  }
  const typeLanguages = ['C++', 'Go'];
  const delimiter = language => language === 'Go' ? '.' : '::';
  function shortName(node) {
    const edge = treeOwners.get(node.id);
    return edge ? edge.name : node.name;
  }
  function trail(id) {
    const path = store.catalog.path(id);
    if (!treeOwners.has(id)) return path;
    const tail = [path.pop()];
    while (treeOwners.has(id)) {
      const { owner } = treeOwners.get(id);
      tail.push(owner);
      id = owner.id;
    }
    return path.concat(tail.reverse());
  }
  function addTo(index, id, item) {
    if (!index.has(id)) index.set(id, []);
    index.get(id).push(item);
  }
  const typeName = item => item.api ? '接口' : item.parentId ? '子集' : '项目';
  const glyphFor = (item, open = false) =>
    byType.has(item.id) ? 'type' : item.api ? 'code' : !item.parentId ? 'box' : open ? 'open' : 'folder';
  function summary(items) {
    const leaves = items.filter(item => item.api).length;
    const groups = items.length - leaves;
    return [groups && groups + ' 个子集', leaves && leaves + ' 个接口'].filter(Boolean).join(' · ') || '暂无内容';
  }
  const pathName = id => store.catalog.path(id).map(node => node.name).join(' / ');
  const route = (id, preview = reading) =>
    '#/' + (preview ? 'read' : 'manage') + (id === null ? '' : '/' + encodeURIComponent(id));

  function indexCatalog() {
    if (indexedCatalog === store.catalog) return;
    indexedCatalog = store.catalog;
    byParent.clear();
    byType.clear();
    treeOwners.clear();
    navigation.clear();
    apiCounts.clear();
    searchIndex = [];
    const nodes = indexedCatalog.all();
    const byId = new Map(nodes.map(item => [item.id, item]));
    for (const item of nodes) {
      addTo(byParent, item.parentId, item);
      // A qualified member can sit under its type in navigation. Always keep
      // the actual directory for edits and for already short API names.
      for (const language of typeLanguages) {
        if (!item.api?.[language]) continue;
        const owner = byId.get(store.ownerOf(item.id, language));
        if (!owner) continue;
        if (!byType.has(owner.id)) byType.set(owner.id, new Set());
        byType.get(owner.id).add(item.id);
        const separator = delimiter(language);
        const name = item.api[language].symbol.split(separator).at(-1);
        if (owner.parentId === item.parentId && item.name.endsWith(separator + name) &&
            !treeOwners.has(item.id) && !(language === 'Go' && (item.api['C++'] || owner.api['C++']))) {
          treeOwners.set(item.id, { owner, name });
        }
      }
      addTo(navigation, treeOwners.get(item.id)?.owner.id ?? item.parentId, item);
      const fields = [];
      const names = [];
      for (const [language, version] of Object.entries(item.api || {})) {
        fields.push(language, window.InterfaceView.searchText(version));
        if (language === 'RPC') {
          names.push(version.method.toLowerCase(), (version.service + '.' + version.method).toLowerCase());
          for (const field of [...version.request, ...version.response, ...version.event]) names.push(field.name.toLowerCase());
          continue;
        }
        for (const signature of version.signatures) {
          for (const parameter of signature.parameters) if (parameter.name) names.push(parameter.name.toLowerCase());
        }
      }
      searchIndex.push({ item, name: item.name.toLowerCase(), short: shortName(item).toLowerCase(), names,
        text: [item.name, item.description, ...fields].join('\n').toLowerCase() });
    }
    // Accumulate descendants bottom-up, independent of file order and nesting depth.
    const order = [...children(null)];
    for (const node of order) {
      for (const child of children(node.id)) order.push(child);
    }
    for (const node of order.reverse()) {
      const count = node.api ? 1 : apiCounts.get(node.id) || 0;
      apiCounts.set(node.parentId, (apiCounts.get(node.parentId) || 0) + count);
    }
    const project = children(null).find(item => item.name === 'GameSprout');
    const foundation = project && children(project.id).find(item => !item.api && item.name === 'Foundation');
    home = foundation?.id ?? project?.id ?? null;
    for (const id of navigation.keys()) {
      if (id === null || initialized.has(id)) continue;
      if (!projectGroups(byId.get(byId.get(id)?.parentId))) collapsed.add(id);
      initialized.add(id);
    }
  }

  function readLocation() {
    const match = /^#\/(manage|read|reference)(?:\/([^/]+))?$/.exec(location.hash);
    const mode = match?.[1];
    reading = !store.editable || mode === 'read' || mode === 'reference';
    let id = !match || mode === 'reference' ? home : null;
    if (match?.[2]) {
      try {
        id = store.catalog.get(decodeURIComponent(match[2]))?.id ?? home;
      } catch {
        id = home;
      }
    }
    const url = route(id);
    if (location.hash !== url) history.replaceState(null, '', url);
    return id;
  }

  function el(parent, tag, style, text) {
    const element = document.createElement(tag);
    if (style) element.className = style;
    if (text !== undefined) element.textContent = text;
    parent.append(element);
    return element;
  }

  function link(parent, id, style, glyph, text) {
    const a = el(parent, 'a', style);
    a.href = route(id);
    if (glyph) a.append(icon(glyph));
    if (text) el(a, 'span', '', text);
    return a;
  }

  function button(parent, style, glyph, text, action) {
    const b = el(parent, 'button', style);
    b.type = 'button';
    if (glyph) b.append(icon(glyph));
    if (text) el(b, 'span', '', text);
    b.addEventListener('click', action);
    return b;
  }

  function label(element, text) {
    element.setAttribute('aria-label', text);
    element.title = text;
  }

  function toast(message) {
    clearTimeout(toastTimeout);
    $('#toast').textContent = message;
    $('#toast').hidden = false;
    toastTimeout = setTimeout(() => { $('#toast').hidden = true; }, 2500);
  }

  function setDrawer(open) {
    const visible = open && media.matches && !$('#sidebar').hidden;
    document.body.classList.toggle('drawer-open', visible);
    $('#drawer').setAttribute('aria-expanded', String(visible));
    $('#shade').hidden = !visible;
    $('#main').inert = visible;
    if (visible) query.focus();
  }

  function renderTree() {
    tree.replaceChildren();
    const term = query.value.trim().toLowerCase();
    $('#tree-title').textContent = term ? '搜索结果' : '项目目录';
    $('#fold').hidden = !!term;
    $('#add-project').hidden = reading;
    if (term) {
      const terms = term.split(/\s+/);
      const matches = [[], [], [], []];
      for (const { item, name, short, names, text } of searchIndex) {
        if (name === term || short === term) matches[0].push(item);
        else if (name.includes(term)) matches[1].push(item);
        else if (names.includes(term)) matches[2].push(item);
        else if (terms.every(word => text.includes(word))) matches[3].push(item);
      }
      const found = matches.flat();
      $('#tree-title').textContent = '搜索结果 · ' + found.length;
      let shown = 0;
      function showMore() {
        const end = Math.min(shown + 60, found.length);
        for (; shown < end; shown++) {
          const item = found[shown];
          const result = link(tree, item.id, 'result', glyphFor(item), item.name);
          if (current === item.id) result.setAttribute('aria-current', 'page');
          el(result, 'small', '', pathName(item.id));
        }
        if (shown < found.length) {
          const more = button(tree, 'more', '', '继续显示 · 剩余 ' + (found.length - shown), () => {
            const before = tree.lastElementChild.previousElementSibling;
            more.remove();
            showMore();
            before.nextElementSibling.focus({ preventScroll: true });
          });
        }
      }
      showMore();
      if (!tree.childElementCount) el(tree, 'p', 'note', '没有匹配的目录或接口');
      return;
    }

    const stack = children(null).map(item => [item, 0]).reverse();
    let anyOpen = false;
    while (stack.length) {
      const [item, depth] = stack.pop();
      const nested = branches(item.id);
      const open = nested.length > 0 && !collapsed.has(item.id);
      const row = el(tree, 'div', 'tree-row');
      row.style.setProperty('--depth', Math.min(5, depth));
      if (depth > 5) {
        row.classList.add('deep');
        el(row, 'small', '', depth + ' 层');
      }
      if (nested.length) {
        const disclosure = button(row, 'icon twist', open ? 'down' : 'right', '', () => {
          if (open) collapsed.add(item.id);
          else collapsed.delete(item.id);
          if (item.id !== current) history.pushState(null, '', route(item.id));
          render({ reveal: false, keepDrawer: true });
          document.getElementById('toggle-' + item.id)?.focus({ preventScroll: true });
        });
        disclosure.id = 'toggle-' + item.id;
        label(disclosure, (open ? '收起 ' : '展开 ') + item.name);
        disclosure.setAttribute('aria-expanded', String(open));
      } else {
        el(row, 'span', 'twist elbow');
      }
      const a = link(row, item.id, 'tree-link', glyphFor(item, open), shortName(item));
      if (treeOwners.has(item.id)) {
        row.classList.add('type-child');
        const label = a.querySelector('span');
        const words = label.textContent.split(/(?<=[a-z0-9])(?=[A-Z])/);
        label.replaceChildren(words[0]);
        for (const word of words.slice(1)) label.append(document.createElement('wbr'), word);
      }
      if (byType.has(item.id)) el(a, 'small', 'member-count', byType.get(item.id).size);
      a.title = typeName(item) + ' · ' + item.name;
      if (current === item.id) {
        a.setAttribute('aria-current', 'page');
        row.classList.add('selected');
      }
      if (!reading && !item.api) {
        const add = button(row, 'icon quick', 'plus', '', () => openEditor(null, item.id));
        label(add, '在 ' + item.name + ' 下新建子集');
      }
      if (open) {
        anyOpen = true;
        for (let i = nested.length - 1; i >= 0; i--) stack.push([nested[i], depth + 1]);
      }
    }
    const fold = $('#fold');
    fold.disabled = navigation.size < 2;
    label(fold, anyOpen ? '折叠全部' : '展开全部');
    fold.replaceChildren(icon(anyOpen ? 'fold' : 'expand'));
    fold.onclick = () => {
      collapsed.clear();
      if (anyOpen) for (const id of navigation.keys()) if (id !== null) collapsed.add(id);
      renderTree();
    };
  }

  function renderLibrary() {
    const projects = children(null);
    if (!projects.length) {
      content.append($('#welcome').content.cloneNode(true));
      const create = $('.welcome button');
      create.hidden = reading;
      create.onclick = () => openEditor(null, null);
      if (reading) {
        $('.welcome h1').textContent = store.error ? '无法读取文档' : '暂无项目';
        $('.welcome p').textContent = store.error
          ? '请按上方提示检查文档和静态索引，修复后刷新页面。'
          : store.editable ? '切换到目录管理后，可以创建第一个项目。'
            : '双击站点根目录的 start.cmd，使用本地编辑服务创建项目。';
      }
      return;
    }
    const head = el(content, 'div', 'page-head');
    el(head, 'h1', '', '全部项目');
    if (!reading) button(head, 'primary', 'plus', '新建项目', () => openEditor(null, null));
    const grid = el(content, 'div', 'projects');
    for (const node of projects) {
      const project = link(grid, node.id, 'project');
      el(project, 'div', 'symbol').append(icon('box'));
      el(project, 'h2', '', node.name);
      if (node.description) el(project, 'p', 'description', node.description);
      const end = el(project, 'div', 'row note');
      el(end, 'span', '', summary(children(node.id)));
      end.append(icon('right'));
    }
  }

  function section(text, count) {
    const row = el(content, 'div', 'section-head row');
    const title = el(row, 'h2', '', text);
    el(title, 'span', 'count', count);
    return row;
  }

  function empty(glyph, text) {
    const line = el(content, 'div', 'empty-line');
    line.append(icon(glyph));
    el(line, 'span', '', text);
  }

  // Draw only the readable portion of the tree. Each node opens its own complete branch.
  function drawGraph(item) {
    const box = el(content, 'div', 'graph');
    box.setAttribute('aria-label', '目录架构图');
    let last = 0;
    function draw() {
      const width = box.clientWidth;
      const columns = width >= 660 ? 4 : width >= 490 ? 3 : 2;
      if (columns === last) return;
      last = columns;
      let depthSeen = 1;
      box.replaceChildren();
      function branch(parent, node, depth) {
        depthSeen = Math.max(depthSeen, depth + 1);
        const wrapper = el(parent, 'div', 'branch');
        const cell = depth ? link(wrapper, node.id, 'graph-node') : el(wrapper, 'div', 'graph-node origin');
        cell.append(icon(glyphFor(node)));
        el(cell, 'span', '', shortName(node));
        cell.title = typeName(node) + ' · ' + node.name;
        const items = branches(node.id);
        if (!items.length) return;
        if (depth + 1 === columns || (depth && items.length > 5)) {
          el(cell, 'small', '', '+' + items.length);
          label(cell, node.name + '，下含 ' + summary(items));
          return;
        }
        const group = el(wrapper, 'div', 'branches');
        for (const child of items) branch(group, child, depth + 1);
      }
      branch(box, item, 0);
      box.style.setProperty('--cols', depthSeen);
    }
    draw();
    graphObserver = new ResizeObserver(draw);
    graphObserver.observe(box);
  }

  function drawList(items) {
    const group = el(content, 'div', 'list');
    for (const item of items) {
      const a = link(group, item.id, 'list-item', glyphFor(item));
      const body = el(a, 'div');
      el(body, 'strong', '', item.name);
      if (item.description) el(body, 'p', 'note', item.description);
      const details = byType.has(item.id) ? byType.get(item.id).size + ' 个成员' :
        item.api ? Object.keys(item.api).join(' · ') : summary(children(item.id));
      el(a, 'small', item.api ? 'api-languages' : '', details);
      a.append(icon('right'));
    }
  }

  function drawProjectGroups(items) {
    for (const item of items) {
      const section = el(content, 'section', 'project-group');
      const title = link(section, item.id, 'group-title', 'open', item.name);
      el(title, 'small', '', (apiCounts.get(item.id) || 0) + ' 个接口');
      title.append(icon('right'));
      if (item.description) el(section, 'p', 'note', item.description);
      const list = el(section, 'div', 'group-links');
      for (const folder of children(item.id)) {
        const a = link(list, folder.id, 'group-link', 'folder', folder.name);
        el(a, 'small', '', apiCounts.get(folder.id) || 0);
        a.title = folder.description || folder.name;
      }
    }
  }

  function drawChildren(item) {
    const items = branches(item.id);
    const onlyApis = items.length > 0 && items.every(child => child.api);
    const heading = onlyApis ? '接口' : items.some(child => child.api) || !items.length ? '直属内容' : '直属子集';
    const row = section(heading, items.length);
    if (!items.length) return empty('folder', '这里还没有子集或接口');
    const overview = projectGroups(item);
    const view = layout || (overview || onlyApis || items.length > 8 ? 'list' : 'graph');
    const views = el(row, 'div', 'segmented');
    for (const [key, glyph, name] of [['graph', 'tree', '架构图'], ['list', 'list', '列表']]) {
      const b = button(views, '', glyph, name, () => {
        layout = key;
        renderContent();
        $('.section-head [aria-pressed=true]')?.focus({ preventScroll: true });
      });
      b.setAttribute('aria-pressed', String(view === key));
    }
    if (view === 'graph') drawGraph(item);
    else if (overview) drawProjectGroups(items);
    else drawList(items);
  }

  function renderContent() {
    graphObserver?.disconnect();
    content.replaceChildren();
    const item = store.catalog.get(current);
    document.title = (item?.name || '全部项目') + ' · DocumentsSite';
    if (current === null) return renderLibrary();
    const crumbs = el(content, 'nav', 'crumbs');
    crumbs.setAttribute('aria-label', '当前位置');
    link(crumbs, null, '', 'grid', '全部项目');
    for (const node of trail(current)) {
      crumbs.append(icon('right'));
      if (node.id === current) el(crumbs, 'span', '', shortName(node)).setAttribute('aria-current', 'page');
      else link(crumbs, node.id, '', null, shortName(node));
    }
    const head = el(content, 'div', 'page-head');
    const title = el(head, 'div', 'page-title');
    el(title, 'div', 'symbol').append(icon(glyphFor(item, true)));
    const words = el(title, 'div');
    el(words, 'h1', '', shortName(item));
    const count = apiCounts.get(item.id);
    const subtitle = el(words, 'small', '', typeName(item) + (count ? ' · 共 ' + count + ' 个接口' : ''));
    let addMember;
    if (!reading) {
      const tools = el(head, 'div', 'actions');
      button(tools, '', 'pen', '编辑', () => openEditor(item, item.parentId));
      if (!item.api) {
        button(tools, 'primary', 'plus', '新建子集', () => openEditor(null, current));
        button(tools, 'new-api', 'code', '新建接口', () => openEditor(null, current, true));
      } else if (typeLanguages.some(key => item.api[key]?.kind === 'type')) {
        addMember = button(tools, 'primary', 'plus', '新建成员', () =>
          openEditor(null, item.parentId, true, { item, language: languageById.get(item.id) }));
      }
    }
    if (item.description) el(content, 'p', 'description', item.description);
    if (item.api) {
      window.InterfaceView.show(content, item, languageById.get(item.id), language => {
        const api = item.api[language];
        languageById.set(item.id, language);
        const owner = store.catalog.get(store.ownerOf(item.id, language));
        const members = store.membersOf(item.id, language).map(id => store.catalog.get(id));
        const references = store.referencesOf(item.id, language);
        if (addMember) addMember.hidden = !(references && api.kind === 'type' && api.symbol && api.source);
        subtitle.textContent = members.length ? language + ' 类型 · ' + members.length + ' 个成员' :
          owner ? owner.api[language].symbol : typeName(item);
        return { language, owner, members, route, id: item.id, references };
      });
    } else {
      drawChildren(item);
    }
  }

  function render({ reveal = true, keepDrawer = false } = {}) {
    indexCatalog();
    const previous = current;
    current = readLocation();
    if (current !== previous) layout = null;
    if (reveal) for (const node of trail(current)) collapsed.delete(node.id);
    if (!keepDrawer) setDrawer(false);
    query.value = '';
    const hasNodes = children(null).length > 0;
    document.body.classList.toggle('blank', !hasNodes && !current);
    $('#sidebar').hidden = $('#drawer').hidden = !hasNodes;
    $('#brand').href = route(home);
    $('#all').href = route(null);
    $('#all').setAttribute('aria-current', current === null ? 'page' : 'false');
    $('#modes').hidden = !store.editable;
    $('#readonly').hidden = store.editable;
    $('#open-editor').href = 'http://127.0.0.1:8765/' + route(current, false);
    $('#open-editor').title = '请先在本机运行 start.cmd';
    $('#notice').hidden = !store.error;
    $('#notice').textContent = store.error;
    $('#local').hidden = !!store.error;
    $('#local span').textContent = store.editable
      ? '本地编辑服务 · 修改直接写入 Documents'
      : '静态文档 · 双击根目录的 start.cmd 后，访问 http://127.0.0.1:8765/ 编辑';
    for (const preview of [false, true]) {
      const tab = $(preview ? '#read' : '#manage');
      tab.href = route(current, preview);
      tab.setAttribute('aria-current', preview === reading ? 'page' : 'false');
    }
    renderTree();
    renderContent();
    $('#main').scrollTop = 0;
    $('.tree-row.selected')?.scrollIntoView({ block: 'nearest' });
  }

  function go(id) {
    if (location.hash === route(id)) render();
    else location.hash = route(id);
  }

  const editor = $('#editor');
  const confirm = $('#confirmation');
  const languageById = new Map();
  let draft = null;

  function report(dialog, message) {
    const box = dialog.querySelector('.error');
    box.textContent = message || '';
    box.hidden = !message;
  }

  function showParentPath() {
    const select = $('#parent');
    const path = pathName(select.value);
    select.title = path;
    $('#parent-path').textContent = path;
    $('#parent-path').hidden = !select.hidden && path.length < (media.matches ? 26 : 52);
  }

  function openEditor(item, parentId, isApi = !!item?.api, owner = null) {
    if (reading || store.pending) return;
    const type = owner ? '成员' : isApi ? '接口' : parentId === null ? '项目' : '子集';
    draft = { item, parentId, type, isApi, owner };
    report(editor);
    editor.classList.toggle('editing-api', isApi);
    $('#api-fields').hidden = !isApi;
    if (isApi) window.InterfaceView.editor(item?.api, languageById.get(item?.id), owner && { language: owner.language, version: owner.item.api[owner.language] });
    else $('#api-version').replaceChildren();
    const title = owner ? '为 ' + owner.item.name + ' 新建成员' : (item ? '编辑' : '新建') + type;
    $('#editor-title').textContent = title;
    $('#save').textContent = item ? '保存修改' : '创建' + type;
    $('#name-label').textContent = type + '名称';
    $('#name').placeholder = owner ? '只填成员名，系统自动补全所属类型' : '输入' + type + '名称';
    $('#name').value = item?.name || '';
    $('#name').oninput = owner ? () => window.InterfaceView.setMemberName($('#name').value.trim()) : null;
    $('#summary-label').textContent = isApi ? '功能说明' : '描述';
    $('#description').placeholder = isApi ? '说明用途、适用条件和预期结果' : '说明职责范围和适用场景';
    $('#description').value = item?.description || '';
    $('#parent-field').hidden = parentId === null;
    const select = $('#parent');
    select.replaceChildren();
    if (parentId !== null) {
      // On creation the selected branch is unambiguous. Only edit allows a move.
      if (!item) {
        select.add(new Option(pathName(parentId), parentId));
      } else {
        const root = store.catalog.path(parentId)[0];
        const stack = [root];
        while (stack.length) {
          const node = stack.pop();
          if (node.id === item.id || node.api) continue;
          select.add(new Option(pathName(node.id), node.id));
          const below = children(node.id);
          for (let i = below.length - 1; i >= 0; i--) stack.push(below[i]);
        }
      }
      select.disabled = !item;
      select.hidden = !item;
      select.value = parentId;
      showParentPath();
    }
    $('#remove').hidden = !item || children(item.id).length > 0;
    editor.showModal();
    editor.querySelector('.fields').scrollTop = 0;
    $('#name').focus();
  }

  async function saveChange(action, node, dialog, submit) {
    report(dialog);
    const label = submit.textContent;
    submit.textContent = action === 'remove' ? '正在删除…' : '正在保存…';
    dialog.setAttribute('aria-busy', 'true');
    const controls = dialog.querySelectorAll('button:not(:disabled), input, textarea, select:not(:disabled)');
    for (const control of controls) control.disabled = true;
    try {
      return await store.change(action, node);
    } catch (error) {
      report(dialog, error.message);
      dialog.querySelector('.error').scrollIntoView({ block: 'nearest' });
      return undefined;
    } finally {
      dialog.removeAttribute('aria-busy');
      for (const control of controls) control.disabled = false;
      submit.textContent = label;
    }
  }

  for (const dialog of [editor, confirm]) {
    dialog.addEventListener('cancel', event => {
      if (store.pending) event.preventDefault();
    });
  }

  $('#node-form').onsubmit = async event => {
    event.preventDefault();
    if (reading || store.pending) return;
    const { item, type, parentId, isApi, owner } = draft;
    const data = {
      parentId: parentId === null ? null : $('#parent').value,
      name: $('#name').value,
      description: $('#description').value.trim(),
    };
    if (isApi) {
      try {
        if (owner) {
          const name = data.name.trim();
          if (!name || name.includes('::') || (owner.language === 'Go' && name.includes('.'))) {
            throw new Error('请只填成员名，无需填写所属类型。');
          }
          data.name = owner.item.name + delimiter(owner.language) + name;
          window.InterfaceView.setMemberName(name);
        }
        data.api = window.InterfaceView.read();
      } catch (error) {
        report(editor, error.message);
        editor.querySelector('.error').scrollIntoView({ block: 'nearest' });
        return;
      }
      if (!data.api) return;
    }
    if (item) data.id = item.id;
    const saved = await saveChange(item ? 'update' : 'create', data, editor, $('#save'));
    if (!saved) return;
    if (isApi) languageById.set(saved.id, window.InterfaceView.language);
    editor.close();
    toast(type + (item ? '已更新' : '已创建'));
    go(saved.id);
  };

  $('#remove').onclick = () => {
    report(confirm);
    $('#delete-title').textContent = draft.isApi ? '删除接口' : '删除空' + draft.type;
    $('#delete-prompt').textContent = '确认删除「' + draft.item.name + '」？删除后无法恢复。';
    confirm.showModal();
  };
  $('#confirm-delete').onclick = async () => {
    if (reading || store.pending) return;
    const removed = await saveChange('remove', draft.item, confirm, $('#confirm-delete'));
    if (removed === undefined) return;
    confirm.close();
    editor.close();
    collapsed.delete(draft.item.id);
    initialized.delete(draft.item.id);
    languageById.delete(draft.item.id);
    toast(draft.type + '已删除');
    go(draft.parentId);
  };

  function setTheme(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('#theme').replaceChildren(icon(dark ? 'sun' : 'moon'));
    label($('#theme'), dark ? '切换到浅色' : '切换到深色');
  }
  setTheme(matchMedia('(prefers-color-scheme: dark)').matches);
  $('#theme').onclick = () => setTheme(document.documentElement.dataset.theme !== 'dark');
  $('#help').onclick = () => $('#guide').showModal();
  $('#drawer').onclick = () => setDrawer(!document.body.classList.contains('drawer-open'));
  $('#shade').onclick = () => setDrawer(false);
  media.addEventListener('change', () => setDrawer(false));
  $('#add-project').onclick = () => openEditor(null, null);
  $('#parent').onchange = showParentPath;
  for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
  query.oninput = renderTree;
  query.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) tree.querySelector('.result')?.click();
  };
  document.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape' && !query.value) setDrawer(false);
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !document.activeElement?.matches('input, textarea, select') && !$('#sidebar').hidden) {
      event.preventDefault();
      setDrawer(true);
      query.focus();
    }
  });
  $('#sidebar').addEventListener('click', event => {
    const a = event.target.closest('a');
    if (!a) return;
    setDrawer(false);
    if (a.hash === location.hash) render();
  });
  window.addEventListener('hashchange', () => {
    if (store.pending) {
      history.replaceState(null, '', route(current));
      return;
    }
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    render();
  });
  render();
})();
