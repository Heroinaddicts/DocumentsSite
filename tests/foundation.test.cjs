const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Catalog } = require('../src/catalog.js');

const documents = path.resolve(__dirname, '../Documents');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// Independently reconstruct the tree from disk, without using the snapshot's parent IDs.
function readDocuments(directory, parentId = null) {
  const records = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === '_meta.json' && parentId !== null) continue;
    const group = entry.isDirectory();
    if (!group && !entry.name.endsWith('.json')) continue;
    const location = path.join(directory, entry.name);
    const file = group ? path.join(location, '_meta.json') : location;
    const { order, ...fields } = readJson(file);
    records.push({ file, fields, group, order, node: { ...fields, parentId, order } });
    if (group) records.push(...readDocuments(location, fields.id));
  }
  return records;
}

const records = readDocuments(documents);
const catalog = new Catalog(records.map(record => record.node));

test('项目与子集由 _meta.json 定义，每个接口独占一个 JSON，标识唯一且字段完整', () => {
  for (const { file, fields, group, order, node } of records) {
    const required = ['description', 'id', 'name'];
    if (!group) required.unshift('api');
    assert.deepEqual(Object.keys(fields).sort(), required, file);
    assert.ok(Number.isSafeInteger(order) && order > 0, file);
    assert.deepEqual(catalog.get(node.id), node, file);
  }
});

test('静态快照逐项还原磁盘内容、上级目录和同级排列顺序', () => {
  const window = {};
  const file = require.resolve('../data/catalog.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window }, { filename: file });
  const { revision, nodes, cppMembers, cppReferences } = structuredClone(window.DocumentsSnapshot);
  assert.equal(typeof revision, 'string');
  assert.ok(revision.trim());
  const index = readJson(require.resolve('../data/index.json'));
  assert.equal(index.revision, revision);
  assert.deepEqual(index.cppMembers, cppMembers);
  assert.deepEqual(index.cppReferences, cppReferences);
  assert.ok(Array.isArray(nodes));
  const remaining = new Map(records.map(record => [record.node.id, record]));
  const lastOrder = new Map();
  for (const node of nodes) {
    const record = remaining.get(node.id);
    assert.ok(record, '快照中有重复或未知 ID ' + node.id);
    assert.deepEqual(node, record.node, record.file);
    assert.ok(record.order >= (lastOrder.get(node.parentId) ?? 0), record.file);
    lastOrder.set(node.parentId, record.order);
    remaining.delete(node.id);
  }
  assert.deepEqual([...remaining.keys()], [], '快照遗漏磁盘节点');
});

test('JSON 清单按完整目录和符号定位全部独立文件', () => {
  const index = readJson(require.resolve('../data/index.json'));
  const root = path.dirname(documents);
  assert.equal(index.schema, 'schema/api.schema.json');
  const remaining = new Map(records.filter(record => !record.group).map(record => [record.node.id, record]));
  for (const entry of index.entries) {
    const record = remaining.get(entry.id);
    assert.ok(record, '清单中有重复或未知 ID ' + entry.id);
    assert.equal(entry.file, path.relative(root, record.file).split(path.sep).join('/'));
    assert.equal(decodeURIComponent(entry.url), entry.file);
    assert.deepEqual(entry.path, catalog.path(entry.id).map(node => node.name));
    assert.deepEqual(entry.languages, Object.fromEntries(Object.entries(record.node.api)
      .map(([language, { kind, symbol, service, method }]) => [
        language, { kind, symbol: language === 'RPC' ? service + '.' + method : symbol }
      ])));
    remaining.delete(entry.id);
  }
  assert.deepEqual([...remaining.keys()], [], '清单遗漏接口');
});

test('C++ 成员只关联同目录同源码的直属类型，Editor 的方法和类内回调可独立访问', () => {
  const { entries, cppMembers } = readJson(require.resolve('../data/index.json'));
  const owners = new Map();
  for (const [id, children] of Object.entries(cppMembers)) {
    const parent = catalog.get(id);
    const type = parent.api['C++'];
    assert.equal(type.kind, 'type', id);
    assert.ok(children.length && type.source && type.symbol, id);
    for (const memberId of children) {
      const child = catalog.get(memberId);
      const member = child.api['C++'];
      assert.equal(child.parentId, parent.parentId, child.name);
      assert.equal(member.source, type.source, child.name);
      assert.equal(member.symbol.slice(0, member.symbol.lastIndexOf('::')), type.symbol, child.name);
      assert.ok(!owners.has(memberId), '重复的成员 ' + child.name);
      owners.set(memberId, id);
    }
  }
  const editor = entries.filter(row => row.path[0] === 'GameSprout' && row.path[1] === 'Editor');
  const checked = new Set();
  for (const row of editor) {
    const cpp = row.languages['C++'];
    if (cpp?.kind === 'type') {
      for (const sig of catalog.get(row.id).api['C++'].signatures) {
        assert.doesNotMatch(sig.declaration, /\{[\s\S]*\bvirtual\b/, row.file);
      }
    }
    if (cpp?.kind !== 'method' && !(cpp?.kind === 'callback' && cpp.symbol.includes('::'))) continue;
    const id = owners.get(row.id);
    assert.ok(id, '缺少所属类型 ' + row.file);
    if (checked.has(id)) continue;
    checked.add(id);
    const type = catalog.get(id).api['C++'];
    for (const sig of type.signatures) assert.doesNotMatch(sig.declaration, /\{/, type.symbol + ' 应只录入类型头');
  }
  const lookup = name => editor.find(row => row.languages['C++']?.symbol === name).id;
  const windowId = lookup('IIDEWindow');
  const resize = lookup('IIDEWindow::ResizeDockers');
  assert.equal(owners.get(resize), windowId);
  assert.equal(owners.get(lookup('IIDEWindow::fLoadingStateCallback')), windowId);
  assert.equal(owners.get(lookup('ISceneManager::GetActiveScene')), lookup('ISceneManager'));
  const [signature] = catalog.get(resize).api['C++'].signatures;
  assert.deepEqual(signature.parameters.map(p => p.name), ['dockers', 'sizes', 'orientation']);
  assert.deepEqual(signature.returns.map(p => p.type), ['bool']);
});

test('按签名直接读取调用顺序、必传性、单位、特殊值、返回类型和重载', () => {
  const load = name => readJson(path.join(documents, 'GameSprout', 'Foundation', name + '.json')).api['C++'];
  const [start] = load('TimerApi/StartTimer').signatures;
  assert.deepEqual(start.parameters.map(p => p.name),
    ['timer', 'id', 'delay', 'count', 'interval', 'context', 'file', 'line']);
  assert.ok(start.parameters.every(p => p.required && p.defaultValue === null));
  assert.equal(start.parameters[0].nullable, false);
  assert.equal(start.parameters[2].unit, 'ms');
  assert.equal(start.parameters[4].unit, 'ms');
  assert.ok(start.parameters[3].constraints.some(c => c.operator === 'special' && c.value === '-1'));
  assert.equal(start.returns[0].type, 'void');
  const context = load('TimerApi/PauseTimer').signatures[0].parameters.find(p => p.name === 'context');
  assert.equal(context.required, false);
  assert.equal(context.defaultValue, '0');
  const overloads = load('MysqlApi/ConnectMysql').signatures;
  assert.deepEqual(overloads.map(s => s.parameters.map(p => p.name)), [
    ['host', 'port', 'db', 'username', 'password', 'callback'],
    ['options', 'callback']
  ]);
});

test('Foundation 直接展开接口组，普通名称与转义文件名均可定位到详情', () => {
  const root = path.join(documents, 'GameSprout', 'Foundation');
  const foundation = readJson(path.join(root, '_meta.json'));
  for (const { group, node } of records) {
    if (group && catalog.path(node.id).some(parent => parent.id === foundation.id)) {
      assert.doesNotMatch(node.name, /^(api|interface)$/i);
    }
  }
  const examples = [
    ['TimerApi', 'StartTimer.json', 'StartTimer'],
    ['NetApi', 'LaunchTcpSession.json', 'LaunchTcpSession'],
    ['Utils/SafeString', 'StringToBool.json', 'StringToBool'],
    ['Utils/SafeBit', 'operator~3C~3C.json', 'operator<<'],
    ['Geometry', 'Vector2~3A~3ALength.json', 'Vector2::Length'],
    ['Geometry', 'Vector3~3A~3ALength.json', 'Vector3::Length'],
  ];
  for (const [group, filename, name] of examples) {
    const { id } = readJson(path.join(root, group, filename));
    assert.ok(catalog.get(id).api);
    assert.deepEqual(catalog.path(id).map(node => node.name),
      ['GameSprout', 'Foundation', ...group.split('/'), name]);
  }
});
