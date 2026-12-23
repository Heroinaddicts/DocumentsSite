const test = require('node:test');
const assert = require('node:assert/strict');
const cpp = require('../src/relations.js');
const fs = require('node:fs');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve('../data/catalog.js'), 'utf8'), { window });
const { nodes, cppMembers, cppReferences } = structuredClone(window.DocumentsSnapshot);
const records = new Map(nodes.map(node => [node.id, node]));
const describe = cpp.index(records, cppMembers, cppReferences);
const id = symbol => nodes.find(node => node.api?.['C++']?.symbol === symbol).id;
const names = entries => entries.map(e => e.symbol);

test('几何体接口只列真正引用的 Runtime 公共枚举，另有公开基类链接和反向引用', () => {
  const group = describe(id('IPrimitiveAuthoring'));
  assert.deepEqual(names(group.bases), ['GameSproutEditor::IGameSproutModule']);
  assert.deepEqual(names(group.local), []);
  assert.deepEqual(names(group.shared), ['GameSproutRuntime::PrimitiveType']);
  const create = id('IPrimitiveAuthoring::CreatePrimitive');
  const target = id('GameSproutRuntime::PrimitiveType');
  assert.equal(group.lookup(create).get('GameSproutRuntime::PrimitiveType'), target);
  assert.notEqual(target, id('GRHI::PrimitiveType'));
  const users = names(describe(target).usedBy);
  assert.ok(users.includes('IPrimitiveAuthoring::CreatePrimitive'));
  assert.ok(!users.includes('IPrimitiveAuthoring::CanCreate'));
});

test('结构体字段与直接方法分开标记，独立扩展接口不冒充成员', () => {
  const scene = describe(id('ISceneManager'));
  const direct = names(scene.local.filter(row => !row.via));
  assert.ok(direct.includes('SceneDocumentSessionRequest'));
  assert.ok(direct.includes('SceneDocumentBatchEdit'));
  assert.ok(!direct.includes('SceneSourceEdit'));
  assert.equal(scene.local.find(row => row.symbol === 'SceneSourceEdit').via.symbol, 'SceneDocumentBatchEdit');
  assert.ok(names(scene.related).includes('ISceneListener'));
  assert.ok(!names(scene.related).includes('IAsyncSceneSave'));
  assert.ok(names(scene.shared).includes('GameSproutRuntime::IScene'));
  assert.ok(!names(describe(id('GameSproutRuntime::IScene')).local).includes('GameSproutRuntime::CameraSettings'));
  assert.equal(scene.lookup(id('SceneDocumentBatchEdit')).get('SceneSourceEdit'), id('SceneSourceEdit'));
  const host = describe(id('IIDEWindow'));
  assert.ok(names(host.related).includes('IIDEMenuBar'));
  assert.ok(names(host.shared).includes('IIDEDocker')); // 同一头文件，独立的 Docking 目录
});

test('引用只命中完整标识，嵌套模板、命名空间、非目标类型和字面标点原样保留', () => {
  const text = 'std::vector<const ns::Item*> & Other::Item, Item2, Item, ns::Item::Value';
  const parts = cpp.parts(text, new Map([['ns::Item', 'a'], ['Item', 'b']]));
  assert.deepEqual(parts.filter(p => p.id), [{ id: 'a', text: 'ns::Item' }, { id: 'b', text: 'Item' }]);
  assert.equal(parts.map(p => p.text ?? p).join(''), text);
});

test('引用表拒绝无效条目，循环嵌套不会扩大到整份头文件', () => {
  const a = id('SceneDocumentBatchEdit'), b = id('SceneSourceEdit');
  const ref = target => ({ types: { token: target }, bases: [] });
  for (const invalid of [null, { missing: ref(a) }, { [a]: ref(a) }, { [a]: ref('bad') },
    { [a]: { types: {}, bases: [b] } }, { [a]: ref(id('IIDEWindow::GetMenuBar')) }]) {
    assert.throws(() => cpp.index(records, {}, invalid), /引用/);
  }
  const cycle = cpp.index(records, {}, { [a]: ref(b), [b]: ref(a) });
  assert.deepEqual(names(cycle(a).local), ['SceneSourceEdit']);
});

test('引用、基类和引用来源均可导航，解析每一页均不会重复列出同一类型', () => {
  for (const [source, refs] of Object.entries(cppReferences)) {
    const group = describe(source);
    const items = [...group.local, ...group.related, ...group.shared, ...group.bases];
    assert.equal(new Set(items.map(e => e.id)).size, items.length, source);
    for (const [key, target] of Object.entries(refs.types)) {
      assert.equal(group.lookup(source).get(key), target);
      assert.ok(records.get(target).api['C++'], target);
    }
  }
});
