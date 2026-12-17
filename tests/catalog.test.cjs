const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { Catalog, CatalogError } = require('../src/catalog.js');

const item = (id, parentId = null, name = id) => ({ id, parentId, name, description: '' });
const ids = nodes => nodes.map(node => node.id);
const fields = () => ({
  kind: 'function', symbol: 'count', header: 'Count.h', source: 'lib/Count.h',
  signatures: [{
    line: 12, condition: 'DEBUG', declaration: 'int count(int limit = 0);',
    parameters: [{
      name: 'limit', type: 'int', direction: 'in', required: false, defaultValue: '0',
      nullable: false, unit: 'items', description: '上限',
      constraints: [{ operator: 'gte', value: '0', description: '下限' }],
    }],
    returns: [{ name: '', type: 'int', description: '数量' }],
  }, {
    line: null, condition: '', declaration: 'void count();', parameters: [],
    returns: [{ name: '', type: 'void', description: '' }],
  }],
  members: [{ name: 'limit', type: 'int', value: '0', description: '上限' }],
  errors: [{ when: '越界', effect: '返回零' }],
  threading: '主线程', lifetime: '调用期间', usage: '', example: '',
});
const leaf = (id, parentId, language = 'C++') => ({ ...item(id, parentId), api: { [language]: fields() } });

test('初始空库，项目和任意深度的子集可以直接包含同名接口', () => {
  const catalog = new Catalog();
  assert.deepEqual(catalog.all(), []);
  assert.equal(catalog.get('unknown'), null);
  assert.deepEqual(catalog.path('unknown'), []);
  const add = (parentId, name) => catalog.create({ parentId, name }).id;
  const root = add(null, 'GameSprout');
  const foundation = add(root, 'Foundation');
  const timer = add(foundation, 'TimerApi');
  const net = add(foundation, 'NetApi');
  const editor = add(root, 'Editor');
  const moduleId = add(editor, 'Module');
  const viewId = add(editor, 'View');
  const feature = add(moduleId, '示例模块');
  const panel = add(viewId, '示例面板');
  const leaves = [root, timer, net, feature, panel].map(parentId =>
    catalog.create({ parentId, name: '测试条目', api: { Go: fields() } }).id);
  assert.equal(new Set(leaves).size, leaves.length);
  assert.deepEqual(ids(catalog.children(null)), [root]);
  assert.deepEqual(ids(catalog.children(root)), [foundation, editor, leaves[0]]);
  assert.deepEqual(ids(catalog.children(foundation)), [timer, net]);
  assert.deepEqual(ids(catalog.children(timer)), [leaves[1]]);
  assert.deepEqual(ids(catalog.path(leaves[2])), [root, foundation, net, leaves[2]]);
  assert.deepEqual(ids(catalog.children(editor)), [moduleId, viewId]);
  assert.deepEqual(ids(catalog.path(leaves[3])), [root, editor, moduleId, feature, leaves[3]]);
  assert.deepEqual(ids(catalog.path(leaves[4])), [root, editor, viewId, panel, leaves[4]]);
  assert.deepEqual(new Catalog(JSON.parse(JSON.stringify(catalog.all()))).all(), catalog.all());
});

test('接口可编辑语言集合，单独移动或改名保留未修改的内容', () => {
  const catalog = new Catalog([item('r'), item('a', 'r'), leaf('x', 'a', 'SQL')]);
  assert.deepEqual(catalog.get('x').api, { SQL: fields() });
  const entry = { ...fields(), usage: '调用说明', example: '样例' };
  const api = { 'C++': fields(), Go: entry, SQL: fields() };
  assert.deepEqual(catalog.update('x', { api }).api, api);
  const moved = catalog.update('x', { parentId: 'r', name: '改名' });
  assert.deepEqual(moved, { ...item('x', 'r', '改名'), api });
  assert.deepEqual(catalog.children('x'), []);
  assert.deepEqual(catalog.update('x', { api: { Go: entry } }).api, { Go: entry });
  catalog.remove('a');
  assert.throws(() => catalog.remove('r'), CatalogError);
  catalog.remove('x');
  assert.deepEqual(catalog.all(), [item('r')]);
});

test('接口不作为项目或上级，不允许转换类型、重名或跨项目移动', () => {
  const original = [item('p'), item('q'), item('a', 'p'), leaf('x', 'p'), leaf('y', 'a')];
  const catalog = new Catalog(original);
  const api = { Go: fields() };
  for (const input of [
    { parentId: null, name: 'z', api }, { parentId: 'x', name: 'z' },
    { parentId: 'x', name: 'z', api }, { parentId: 'p', name: ' X ' },
    { parentId: 'p', name: 'A', api }, { parentId: 'p', name: ' ', api }
  ]) assert.throws(() => catalog.create(input), CatalogError);
  for (const [id, changes] of [
    ['a', { api }], ['x', { api: null }], ['x', { api: undefined }], ['x', { parentId: null }],
    ['x', { parentId: 'q' }], ['x', { parentId: 'y' }], ['a', { parentId: 'x' }],
    ['x', { parentId: 'a', name: 'Y' }], ['x', { name: 'A' }]
  ]) assert.throws(() => catalog.update(id, changes), CatalogError);
  assert.deepEqual(catalog.all(), original);
});

test('快照、创建和编辑拒绝空集合、未知语言及字段不全的接口', () => {
  const root = item('r');
  const valid = leaf('x', 'r');
  const catalog = new Catalog([root, valid]);
  for (const api of [
    null, undefined, false, [], {}, { Rust: fields() }, { Go: null },
    { 'C++': fields(), SQL: {} }, { SQL: { ...fields(), example: 0 } },
    { Go: { ...fields(), unknown: '' } }, { Go: { kind: 'function', signatures: [] } }
  ]) {
    const invalid = { ...item('z', 'r'), api };
    assert.throws(() => new Catalog([root, invalid]), CatalogError);
    assert.throws(() => catalog.create(invalid), CatalogError);
    assert.throws(() => catalog.update('x', { api }), CatalogError);
  }
  assert.deepEqual(catalog.all(), [root, valid]);
  assert.throws(() => new Catalog([leaf('x', null)]), CatalogError);
  assert.throws(() => new Catalog([item('a', 'x'), valid, root]), CatalogError);
  assert.throws(() => new Catalog([root, valid, leaf('y', 'x')]), CatalogError);
  assert.deepEqual(new Catalog([valid, root]).get('x'), valid);
});

test('各层级字段必填，仅允许指定的可空字段、枚举和数据类型', () => {
  const root = item('r');
  const version = fields();
  const signature = version.signatures[0];
  const parameter = signature.parameters[0];
  const constraint = parameter.constraints[0];
  const result = signature.returns[0];
  const api = { Go: version };
  const catalog = new Catalog([root, leaf('x', 'r')]);
  function reject() {
    assert.throws(() => new Catalog([root, { ...item('z', 'r'), api }]), CatalogError);
    assert.throws(() => catalog.create({ name: 'z', parentId: 'r', api }), CatalogError);
    assert.throws(() => catalog.update('x', { api }), CatalogError);
  }
  for (const object of [version, signature, parameter, constraint, result, version.members[0], version.errors[0]]) {
    object.unknown = '';
    reject();
    delete object.unknown;
    for (const [key, value] of Object.entries(object)) {
      delete object[key];
      reject();
      if (!['line', 'defaultValue', 'nullable'].includes(key)) {
        object[key] = null;
        reject();
      }
      object[key] = value;
    }
  }
  for (const [object, key, invalid] of [
    [version, 'kind', 'object'], [version, 'signatures', []], [version, 'members', ''],
    [signature, 'line', 0], [signature, 'line', -1], [signature, 'line', 1.25],
    [signature, 'line', 2 ** 53], [signature, 'line', '12'], [signature, 'parameters', [null]],
    [result, 'type', ' '], [parameter, 'type', ''], [parameter, 'direction', 'output'],
    [parameter, 'required', 0], [parameter, 'nullable', 'false'], [parameter, 'defaultValue', 0],
    [constraint, 'operator', 'min'], [constraint, 'value', true],
  ]) {
    const value = object[key];
    object[key] = invalid;
    reject();
    object[key] = value;
  }
  assert.deepEqual(catalog.all(), [root, leaf('x', 'r')]);
});

test('签名保留多返回值、未命名参数、空默认值与约束顺序', () => {
  const version = fields();
  const signature = version.signatures[0];
  const parameter = signature.parameters[0];
  signature.parameters.push({ ...parameter, name: '', required: true, defaultValue: null, nullable: null,
    direction: 'unknown', constraints: [] });
  signature.returns.push({ name: 'err', type: 'error', description: '' });
  parameter.defaultValue = '';
  parameter.constraints = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'special', 'lengthFrom', 'note']
    .map(operator => ({ operator, value: '', description: '' }));
  const catalog = new Catalog([item('r')]);
  for (const kind of ['method', 'function', 'callback', 'macro', 'type', 'enum', 'constant', 'alias', 'procedure', 'query']) {
    const api = { Go: { ...version, kind } };
    const node = catalog.create({ parentId: 'r', name: kind, api });
    assert.deepEqual(catalog.get(node.id).api, api);
  }
});

test('语言版本和内容均深拷贝，读写接口不会泄漏内部引用', () => {
  const source = leaf('x', 'r', 'Go');
  const catalog = new Catalog([item('r'), source]);
  source.api.Go.usage = '修改快照';
  source.api.Go.signatures[0].parameters[0].constraints[0].value = '-1';
  assert.deepEqual(catalog.get('x').api, { Go: fields() });
  const input = { parentId: 'r', name: 'y', api: { Go: fields() } };
  const created = catalog.create(input);
  input.api.Go.usage = '修改输入';
  input.api.Go.signatures[0].returns.splice(0);
  created.api.Go.example = '修改返回值';
  created.api.Go.errors[0].effect = '修改返回值';
  assert.deepEqual(catalog.get(created.id).api, { Go: fields() });
  const shared = fields();
  const changes = { api: { SQL: shared, Go: shared } };
  const updated = catalog.update('x', changes);
  changes.api.SQL.example = '修改输入';
  changes.api.SQL.members.splice(0);
  for (const node of [updated, catalog.get('x'), catalog.children('r')[0], catalog.path('x')[1], catalog.all()[1]]) {
    node.api.SQL.signatures[0].parameters[0].constraints[0].value = '-1';
    node.api.SQL.signatures[1].returns[0].type = 'int';
    node.api.SQL.members[0].value = '1';
    node.api.SQL.errors.pop();
    node.api.SQL.signatures.reverse();
    assert.deepEqual(node.api.Go, fields());
  }
  assert.deepEqual(catalog.get('x').api, { SQL: fields(), Go: fields() });
});

test('移动、重命名和编辑说明保持子树标识，删除仅限空节点', () => {
  const catalog = new Catalog([item('r'), item('a', 'r'), item('b', 'r'), item('c', 'a')]);
  const moved = catalog.update('a', { parentId: 'b', name: '  新名字  ', description: '说明' });
  assert.deepEqual(moved, { id: 'a', parentId: 'b', name: '新名字', description: '说明' });
  assert.deepEqual(ids(catalog.path('c')), ['r', 'b', 'a', 'c']);
  assert.equal(catalog.update('a', { description: '改动' }).name, '新名字');
  assert.throws(() => catalog.remove('b'), CatalogError);
  for (const id of ['c', 'a', 'b', 'r']) catalog.remove(id);
  assert.deepEqual(catalog.all(), []);
  assert.throws(() => catalog.remove('r'), CatalogError);
});

test('拒绝循环、跨项目、改换根类型、重名和未知父级，失败不产生部分修改', () => {
  const original = [item('p'), item('q'), item('a', 'p'), item('b', 'a'), item('c', 'p', 'B')];
  const catalog = new Catalog(original);
  for (const [id, parentId] of [
    ['a', 'a'], ['a', 'b'], ['a', 'q'], ['a', null], ['q', 'a'], ['b', 'p'], ['a', 'x']
  ]) {
    assert.throws(() => catalog.update(id, { parentId, description: '修改' }), CatalogError);
  }
  assert.throws(() => catalog.update('a', { name: ' b ' }), CatalogError);
  assert.throws(() => catalog.update('unknown', {}), CatalogError);
  assert.throws(() => catalog.create({ parentId: 'p', name: 'A' }), CatalogError);
  assert.throws(() => catalog.create({ parentId: null, name: 'P' }), CatalogError);
  assert.throws(() => catalog.create({ parentId: 'missing', name: 'x' }), CatalogError);
  assert.deepEqual(catalog.all(), original);
});

test('名称、说明与父级均须有效，等价 Unicode 名称不能重复', () => {
  const catalog = new Catalog();
  for (const name of [null, 2, '', '  ', 'a/b', 'a\\b', 'x\ny']) {
    assert.throws(() => catalog.create({ name, parentId: null }), CatalogError);
  }
  assert.throws(() => catalog.create({ name: 'x' }), CatalogError);
  assert.throws(() => catalog.create({ name: 'x', parentId: null, description: false }), CatalogError);
  catalog.create({ name: 'café', parentId: null });
  assert.throws(() => catalog.create({ name: 'Cafe\u0301', parentId: null }), CatalogError);
});

test('无效快照拒绝加载，含孤儿、重名、重复 ID 和循环', () => {
  const snapshots = [
    null, {}, [null], [item('')], [item('x', 1)], [{ ...item('x'), description: undefined }],
    [item('a', 'missing')], [item('a'), item('b', null, 'A')], [item('a'), item('a')],
    [item('a', 'a')], [item('c', 'a'), item('a', 'b'), item('b', 'a')]
  ];
  for (const snapshot of snapshots) assert.throws(() => new Catalog(snapshot), CatalogError);
});

test('快照及所有返回值都与目录内部状态隔离', () => {
  const source = item('p');
  const catalog = new Catalog([source]);
  source.name = 'mutated';
  const created = catalog.create({ parentId: 'p', name: 'child' });
  const { id } = created;
  created.name = 'mutated';
  const updated = catalog.update(id, { description: 'd' });
  for (const value of [updated, catalog.get(id), catalog.path(id)[1], catalog.all()[1], catalog.children('p')[0]]) {
    value.parentId = null;
    value.name = 'mutated';
  }
  assert.deepEqual(catalog.all(), [item('p'), { id, parentId: 'p', name: 'child', description: 'd' }]);
});

test('子节点先出现的两万层快照无需递归即可验证和定位', () => {
  const size = 20000;
  const nodes = Array.from({ length: size }, (_, i) => item(String(i), i ? String(i - 1) : null));
  const catalog = new Catalog(nodes.reverse());
  const path = catalog.path(String(size - 1));
  assert.equal(path.length, size);
  assert.equal(path[0].id, '0');
  assert.equal(path.at(-1).id, String(size - 1));
});

test('经典浏览器脚本没有模块加载器或 randomUUID 时仍可新建节点', () => {
  const script = fs.readFileSync(require.resolve('../src/catalog.js'), 'utf8');
  const window = { crypto: { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) } };
  window.window = window;
  vm.runInNewContext(script, window);
  assert.throws(() => window.DocumentsCatalog.Catalog.validateRPC({}), window.DocumentsCatalog.CatalogError);
  const catalog = new window.DocumentsCatalog.Catalog();
  const root = catalog.create({ parentId: null, name: 'p' });
  assert.match(root.id, /^[0-9a-f]{32}$/);
  assert.throws(() => catalog.remove('absent'), window.DocumentsCatalog.CatalogError);
});
