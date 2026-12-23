const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const DocumentsCatalog = require('../src/catalog.js');
const script = fs.readFileSync(require.resolve('../src/storage.js'), 'utf8');

const project = { id: 'project', name: 'GameSprout', description: '', parentId: null };
const group = { id: 'group', name: 'Foundation', description: '公共服务', parentId: project.id };
const api = { 'C++': {
  kind: 'method', symbol: 'Tick', header: 'Frame.h', source: 'src/Frame.h',
  signatures: [{
    line: 9, condition: '', declaration: 'void Tick(int delta);',
    parameters: [{
      name: 'delta', type: 'int', direction: 'in', required: true, defaultValue: null, nullable: false,
      unit: 'ms', description: '间隔', constraints: [{ operator: 'gte', value: '0', description: '' }],
    }],
    returns: [{ name: '', type: 'void', description: '' }],
  }],
  members: [], errors: [], threading: '', lifetime: '', usage: '更新', example: 'Tick(16);',
} };
const entry = { id: 'entry', name: 'Tick', description: '定时', parentId: group.id, api };
const snapshot = { revision: 'v1', nodes: [project, group, entry], cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} };
const response = (value, ok = true) => ({ ok, json: async () => value });

function fixture({ mode = 'editor', initial = snapshot, send } = {}) {
  const requests = [];
  const window = {
    DocumentsCatalog,
    DocumentsTypes: require('../src/relations.js'),
    DocumentsSnapshot: initial,
    document: { documentElement: { dataset: { mode } } },
    fetch(url, options) {
      requests.push({ url, method: options.method, type: options.headers['Content-Type'],
        body: JSON.parse(options.body) });
      return send(requests.at(-1).body);
    },
  };
  vm.runInNewContext(script, { window });
  return { store: new window.DocumentsStore(), requests };
}

test('静态站直接显示内置文档，所有写操作均在发请求前被拒绝', async () => {
  for (const mode of ['static', '', 'unknown']) {
    const { store, requests } = fixture({ mode });
    assert.equal(store.editable, false);
    assert.deepEqual(store.catalog.path(entry.id), snapshot.nodes);
    for (const action of ['create', 'update', 'remove']) {
      await assert.rejects(store.change(action, entry), /只读/);
    }
    assert.equal(requests.length, 0);
    assert.equal(store.revision, 'v1');
  }
});

test('损坏或缺失快照时停止编辑，合法空站允许创建首个项目', async () => {
  for (const initial of [null, {}, { revision: ' ', nodes: [] },
    { revision: 'v1', nodes: [entry] }, { revision: 'v1', nodes: [null] }]) {
    const { store, requests } = fixture({ initial });
    assert.ok(store.error);
    assert.equal(store.editable, false);
    await assert.rejects(store.change('create', project), /只读/);
    assert.equal(requests.length, 0);
  }
  const { store } = fixture({ initial: { revision: 'empty', nodes: [], cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} },
    send: ({ node }) => response({ revision: 'saved', nodes: [node], cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} }) });
  const saved = await store.change('create', { parentId: null, name: '项目' });
  assert.deepEqual(store.catalog.children(null), [saved]);
});

test('创建、修改、移动和删除均携带完整节点及最新版本，更新采用服务端快照', async () => {
  let nodes = snapshot.nodes;
  let revision = 1;
  const { store, requests } = fixture({ send({ action, node }) {
    nodes = nodes.filter(item => item.id !== node.id);
    if (action !== 'remove') nodes.push({ ...node, description: node.description + '。' });
    return response({ revision: 'v' + ++revision, nodes, cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} });
  } });
  const sub = await store.change('create', { parentId: group.id, name: ' 计时 ', description: '定时器' });
  assert.ok(sub.id);
  assert.equal(sub.description, '定时器。');
  assert.deepEqual(requests[0], { url: './api/change', method: 'POST', type: 'application/json',
    body: { revision: 'v1', action: 'create',
      node: { id: sub.id, parentId: group.id, name: '计时', description: '定时器' } } });

  const moved = await store.change('update', { id: entry.id, parentId: sub.id });
  assert.deepEqual(requests[1].body, { revision: 'v2', action: 'update',
    node: { ...entry, parentId: sub.id } });
  assert.deepEqual(store.catalog.path(entry.id), [project, group, sub, moved]);
  await store.change('remove', { id: entry.id, name: '忽略未保存的修改' });
  assert.deepEqual(requests[2].body, { revision: 'v3', action: 'remove', node: moved });
  assert.equal(store.catalog.get(entry.id), null);
  await store.change('remove', sub);
  assert.equal(store.revision, 'v5');
  assert.deepEqual(store.catalog.all(), [project, group]);
});

test('接口的多个语言版本与空白字段完整提交，修改后仍可读回', async () => {
  const { store, requests } = fixture({ send: ({ node }) =>
    response({ revision: 'v2', nodes: [...snapshot.nodes, node], cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} }) });
  const versions = { ...api, Go: {
    kind: 'function', symbol: '', header: '', source: '',
    signatures: [{ line: null, condition: '', declaration: '', parameters: [], returns: [] }],
    members: [], errors: [], threading: '', lifetime: '', usage: '多行\n文本', example: '',
  } };
  const saved = await store.change('create', { name: '新接口', parentId: group.id, api: versions });
  assert.deepEqual(requests[0].body.node, saved);
  assert.equal(saved.description, '');
  assert.deepEqual(store.catalog.get(saved.id).api, versions);
});

test('参数编辑仅提交完整结构，服务端返回的错误字段不会覆盖已保存内容', async () => {
  const { store, requests } = fixture({ send: ({ node }) => {
    const saved = structuredClone(node);
    delete saved.api['C++'].signatures[0].parameters[0].required;
    return response({ revision: 'v2', nodes: [project, group, saved], cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} });
  } });
  const edited = store.catalog.get(entry.id);
  const parameter = edited.api['C++'].signatures[0].parameters[0];
  parameter.type = '';
  await assert.rejects(store.change('update', edited), /type/);
  assert.equal(requests.length, 0);
  parameter.type = 'unsigned';
  parameter.constraints[0].value = '2';
  await assert.rejects(store.change('update', edited), /required/);
  assert.deepEqual(requests[0].body.node, edited);
  assert.deepEqual(store.catalog.get(entry.id), entry);
  assert.equal(store.revision, 'v1');
  assert.equal(store.pending, false);
});

test('本地验证拒绝重名、移动到接口下、删除非空目录和未知动作', async () => {
  const { store, requests } = fixture();
  await assert.rejects(store.change('create', { parentId: group.id, name: 'tick' }), /同名/);
  await assert.rejects(store.change('create', { parentId: group.id, name: ' .. ' }), /名称/);
  await assert.rejects(store.change('update', { id: group.id, parentId: entry.id }), /接口/);
  await assert.rejects(store.change('remove', group), /请先移走/);
  await assert.rejects(store.change('unknown', project), /不支持/);
  assert.equal(requests.length, 0);
  assert.deepEqual(store.catalog.all(), snapshot.nodes);
});

test('等待服务响应时不提前应用目录变更，阻止重复提交', async () => {
  let finish;
  const { store, requests } = fixture({ send: () => new Promise(resolve => { finish = resolve; }) });
  const update = { ...group, name: '新名字' };
  const pending = store.change('update', update);
  assert.equal(store.pending, true);
  assert.equal(store.revision, 'v1');
  assert.deepEqual(store.catalog.get(group.id), group);
  await assert.rejects(store.change('update', update), /正在写入/);
  assert.equal(requests.length, 1);
  finish(response({ revision: 'v2', nodes: [project, update, entry], cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} }));
  await pending;
  assert.equal(store.pending, false);
  assert.equal(store.revision, 'v2');
  assert.deepEqual(store.catalog.get(group.id), update);
});

test('冲突、连接失败、损坏响应或删除未生效均保留原目录与版本，允许再次提交', async () => {
  for (const [failed, error] of [
    [() => response({ error: '文档已修改，请刷新。' }, false), /文档已修改/],
    [() => { throw new Error('offline'); }, /无法确认写入/],
    [() => ({ ok: true, json: async () => { throw new Error(); } }), /有效数据/],
    [() => response({ revision: 'v2', nodes: [entry] }), /不存在/],
    [() => response(snapshot), /不符/],
  ]) {
    let retry = false;
    const { store, requests } = fixture({ send: () => retry
      ? response({ revision: 'v2', nodes: [project, group], cppMembers: {}, cppReferences: {}, goMembers: {}, goReferences: {} }) : failed() });
    await assert.rejects(store.change('remove', entry), error);
    assert.equal(store.pending, false);
    assert.equal(store.revision, 'v1');
    assert.deepEqual(store.catalog.all(), snapshot.nodes);
    retry = true;
    await store.change('remove', entry);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(store.catalog.get(entry.id), null);
  }
});

test('成员索引由当前快照提供，修改后刷新，损坏的关联会阻止编辑', async () => {
  const owner = { ...entry, id: 't', name: 'Type', api: { 'C++': { ...api['C++'], kind: 'type', symbol: 'Type' } } };
  const member = { ...entry, api: { 'C++': { ...api['C++'], symbol: 'Type::Tick' } } };
  const initial = { ...snapshot, nodes: [project, group, owner, member], cppMembers: { t: ['entry'] } };
  const { store } = fixture({ initial, send: () => response({ ...snapshot, revision: 'v2' }) });
  assert.equal(store.ownerOf('entry'), 't');
  assert.equal(store.catalog.get('entry').parentId, group.id);
  await store.change('remove', owner);
  assert.equal(store.ownerOf('entry'), undefined);
  const nested = { ...member, api: { 'C++': { ...member.api['C++'], symbol: 'Type::Nested::Tick' } } };
  const wrong = fixture({ initial: { ...initial, nodes: [project, group, owner, nested] } }).store;
  assert.match(wrong.error, /类型成员索引/);
  for (const cppMembers of [null, { missing: ['entry'] }, { t: ['missing'] }, { t: ['t'] }, { t: ['entry', 'entry'] }]) {
    const bad = fixture({ initial: { ...initial, cppMembers } }).store;
    assert.equal(bad.editable, false);
    assert.match(bad.error, /类型成员索引/);
  }
});
