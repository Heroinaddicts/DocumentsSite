const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const types = require('../src/relations.js');
const manifest = require('../data/index.json');

const window = {};
vm.runInNewContext(fs.readFileSync(require.resolve('../data/catalog.js'), 'utf8'), { window });
const { nodes, goMembers, goReferences } = structuredClone(window.DocumentsSnapshot);
const records = new Map(nodes.map(node => [node.id, node]));
const describe = types.index(records, goMembers, goReferences, 'Go');
const id = symbol => nodes.find(node => node.api?.Go?.symbol === symbol).id;

test('Go 插件生命周期与七个宿主服务入口可从发布清单和离线页逐级读取', () => {
  assert.deepEqual(manifest.goMembers, goMembers);
  assert.deepEqual(manifest.goReferences, goReferences);
  const host = id('GFoundationApi.GFoundationApi');
  assert.equal(describe.members(host).length, 10);
  assert.equal(describe.members(id('GFoundationApi.IModule')).length, 5);
  for (const service of ['DbProxy', 'Http', 'Net', 'Redis', 'Rpc', 'Task', 'Timer']) {
    const getter = id('GFoundationApi.GFoundationApi.Get' + service + 'Api');
    const type = 'I' + service + 'Api';
    const target = id('GFoundationApi.' + type);
    assert.equal(describe.owner(getter), host);
    assert.equal(describe(host).lookup(getter).get(type), target);
    assert.ok(describe(host).shared.some(item => item.id === target));
  }
  assert.equal(id('GFoundationApi.GFoundationApi.GetRpcApi'), 'goengine-rpcapi-getrpcapi');
});

test('Go 方法可跨文件归属，泛型形参不参与类型跳转', () => {
  const catalog = id('rpc.Catalog');
  const markdown = id('rpc.Catalog.Markdown');
  assert.notEqual(records.get(catalog).api.Go.source, records.get(markdown).api.Go.source);
  assert.equal(describe.owner(markdown), catalog);
  const success = id('rpc.Reply.Success');
  assert.equal(describe.owner(success), id('rpc.Reply'));
  assert.equal(describe(success).lookup(success)?.get('T'), undefined);
  const factory = id('client.Export');
  assert.equal(describe(factory).lookup(factory).get('api.GetModule'), id('GFoundationApi.GetModule'));
  const adapter = id('client.Adapter');
  assert.equal(describe(adapter).lookup(adapter).get('GFoundationApi.IModule'), id('GFoundationApi.IModule'));
  const platform = records.get(id('GFoundationUtils.GetThreadID')).api.Go;
  assert.equal(platform.signatures.length, 3);
});

test('Go 接口页列出相关回调、请求结构和跨包定义，支持反向查找', () => {
  const start = id('GFoundationApi.ITimerApi.StartTimer');
  const callback = id('GFoundationApi.TimerCallback');
  assert.equal(describe(start).lookup(start).get('TimerCallback'), callback);
  assert.ok(describe(callback).usedBy.some(item => item.id === start));
  const server = describe(id('GFoundationApi.IHttpServer'));
  const options = id('GFoundationApi.HttpServerOptions');
  assert.ok(server.local.some(item => item.id === options && item.kind === 'struct'));
  assert.equal(server.lookup(id('GFoundationApi.IHttpServer.Listen')).get('HttpServerOptions'), options);
  const call = id('rpc.Call');
  const node = id('GFoundationApi.IRpcNode');
  assert.deepEqual(types.parts('[]api.IRpcNode', describe(call).lookup(call), 'Go'),
    ['[]', { id: node, text: 'api.IRpcNode' }]);
  assert.ok(describe(call).shared.some(item => item.id === node));
  assert.ok(describe(node).usedBy.some(item => item.id === call));
});

test('Go 关系拒绝无效定义、错误接收者及跨项目链接', () => {
  const from = id('rpc.Call');
  const target = id('GFoundationApi.IRpcNode');
  const refs = { [from]: { types: { 'api.IRpcNode': target } } };
  const detached = new Map(records);
  detached.set('other-project', { id: 'other-project', parentId: null });
  detached.set(target, { ...records.get(target), parentId: 'other-project' });
  assert.throws(() => types.index(detached, {}, refs, 'Go'), /目标无效/);
  detached.delete(target);
  assert.throws(() => types.index(detached, {}, refs, 'Go'), /目标无效/);
  const groups = { [target]: [id('GFoundationApi.ITimerApi.StartTimer')] };
  assert.throws(() => types.index(records, groups, {}, 'Go'), /关系无效/);
});
