const test = require('node:test');
const assert = require('node:assert/strict');
const { Catalog, CatalogError } = require('../src/catalog.js');

test('Hosting 示例可独立加载，直接按路由与字段表匹配请求及响应', () => {
  const example = require('../docs/examples/RegisterBuild.json');
  const rpc = Catalog.validateRPC(example.api.RPC);
  assert.equal(rpc.service + '.' + rpc.method, 'HostingDeploy.RegisterBuild');
  assert.deepEqual(rpc.access.map(entry => entry.audience), ['SDK', 'Internal']);
  assert.deepEqual(rpc.request.map(field => field.name), ['manifest']);
  assert.deepEqual(rpc.response.map(field => field.name), ['buildId']);
  assert.ok(JSON.parse(rpc.exampleRequest).manifest.endsWith('HostingBuild.json'));
  assert.equal(JSON.parse(rpc.exampleResponse).buildId, 'sample');
});

const project = { id: 'p', parentId: null, name: '项目', description: '' };
const leaf = RPC => ({ id: 'x', parentId: 'p', name: '条目', description: '', api: { RPC } });
const sdk = () => ({ audience: 'SDK', routing: 'gateway', permission: '', example: '' });
const internal = routing => ({ audience: 'Internal', routing, permission: '读', example: '示例' });
const field = () => ({
  name: 'rows[].id', type: 'unsigned long long', required: true, defaultValue: null,
  unit: '', min: '0', max: '18446744073709551615', enum: [], description: '',
});
const request = () => ({
  kind: 'request', service: 'Test Service', method: 'Read Items', source: '',
  access: [sdk()], timeoutMs: null, request: [], response: [], event: [], errors: [],
  idempotency: '', retry: '', cancel: '', usage: '',
  exampleRequest: '', exampleResponse: '', exampleEvent: '',
});
const subscription = () => ({
  ...request(), kind: 'subscribe', access: [sdk(), internal('both')], timeoutMs: 60000,
  request: [field()], response: [{ ...field(), name: '$', required: false, defaultValue: '' }],
  event: [{ ...field(), name: 'state', type: 'string', enum: ['one', 'One', 'in progress'] }],
  errors: [{ code: 'REQUEST ERROR', description: '' }],
  exampleRequest: ' {\n  "rows": [{"id": 18446744073709551615}]\n} ',
  exampleResponse: 'null', exampleEvent: '{"state":"one"}',
});

function rejects(rpc, path, reason) {
  assert.throws(() => Catalog.validateRPC(rpc), error => {
    assert.ok(error instanceof CatalogError);
    assert.ok(error.message.includes('api.RPC' + path), error.message);
    if (reason) assert.match(error.message, reason);
    return true;
  });
}

test('独立 RPC 支持空表，订阅可声明事件，保留字段顺序和原始 JSON 文本', () => {
  for (const value of [request(), subscription(), { ...request(), kind: 'subscribe' }]) {
    const reversed = Object.fromEntries(Object.entries(value).reverse());
    const parsed = Catalog.validateRPC(reversed);
    assert.deepEqual(parsed, value);
    assert.deepEqual(Object.keys(parsed), Object.keys(value));
    const original = [project, leaf(value)];
    const catalog = new Catalog(original);
    assert.deepEqual(JSON.parse(JSON.stringify(catalog.all())), original);
  }
});

test('RPC 可与全部普通版本共存，但两种结构不能互换或混写', () => {
  const version = {
    kind: 'method', symbol: 'Read', header: '', source: '',
    signatures: [{ line: null, condition: '', declaration: '', parameters: [], returns: [] }],
    members: [], errors: [], threading: '', lifetime: '', usage: '', example: '',
  };
  const catalog = new Catalog([project, leaf(request())]);
  const api = { 'C++': version, Go: version, SQL: version, RPC: subscription() };
  assert.deepEqual(catalog.update('x', { api }).api, api);
  for (const key of Object.keys(version)) {
    if (!Object.hasOwn(request(), key)) rejects({ ...request(), [key]: version[key] }, '.' + key, /未知字段/);
  }
  rejects(version, '.kind');
  for (const language of ['Go', 'C++', 'SQL', 'rpc']) {
    assert.throws(() => catalog.update('x', { api: { [language]: request() } }), CatalogError);
  }
  assert.deepEqual(catalog.get('x').api, api);
  assert.deepEqual(catalog.update('x', { api: { RPC: request() } }).api, { RPC: request() });
});

test('RPC 每层记录均为对象，每个键必填且不容许未知字段', () => {
  for (const invalid of [null, undefined, false, 1, 'RPC', []]) rejects(invalid, '', /对象/);
  const value = subscription();
  for (const [record, path] of [
    [value, ''], [value.access[0], '.access[0]'], [value.errors[0], '.errors[0]'],
    ...['request', 'response', 'event'].map(key => [value[key][0], '.' + key + '[0]']),
  ]) {
    record.extra = true;
    rejects(value, path + '.extra', /未知字段/);
    delete record.extra;
    for (const [key, saved] of Object.entries(record)) {
      delete record[key];
      rejects(value, path + '.' + key, /缺少字段/);
      record[key] = null;
      if (!['defaultValue', 'timeoutMs'].includes(key)) rejects(value, path + '.' + key);
      record[key] = 3;
      if (key !== 'timeoutMs') rejects(value, path + '.' + key);
      record[key] = saved;
    }
  }
  for (const key of ['access', 'request', 'response', 'event', 'errors']) {
    for (const invalid of [null, [], '']) rejects({ ...value, [key]: [invalid] }, '.' + key + '[0]', /对象/);
  }
});

test('服务和方法保留大小写与内部空格，超时只接受 null 或 1 到 60000 的整数', () => {
  for (const key of ['service', 'method']) {
    for (const name of ['', ' ', '\ta', 'a\n', 'a\u3000']) rejects({ ...request(), [key]: name }, '.' + key);
  }
  for (const timeoutMs of [null, 1, 60000]) {
    const value = { ...request(), timeoutMs, source: '\n\t', usage: '  ' };
    assert.deepEqual(Catalog.validateRPC(value), value);
  }
  for (const timeoutMs of [false, -1, 0, 60001, 1.01, NaN, Infinity, '1']) {
    rejects({ ...request(), timeoutMs }, '.timeoutMs', /60000/);
  }
  for (const kind of ['Request', 'stream', '', 'function']) rejects({ ...request(), kind }, '.kind');
});

test('至少配置一种访问方，访问方唯一且与路由匹配', () => {
  for (const routing of ['service', 'instance', 'both']) {
    for (const access of [[internal(routing)], [internal(routing), sdk()]]) {
      assert.deepEqual(Catalog.validateRPC({ ...request(), access }).access, access);
    }
    rejects({ ...request(), access: [{ ...sdk(), routing }] }, '.access[0].routing', /SDK/);
  }
  rejects({ ...request(), access: [] }, '.access', /至少/);
  rejects({ ...request(), access: [sdk(), sdk()] }, '.access[1].audience', /重复/);
  rejects({ ...request(), access: [internal('both'), internal('service')] }, '.access[1].audience', /重复/);
  rejects({ ...request(), access: [sdk(), internal('gateway')] }, '.access[1].routing', /Internal/);
  rejects({ ...request(), access: [internal('auto')] }, '.access[0].routing');
  rejects({ ...request(), access: [{ ...sdk(), audience: 'sdk' }] }, '.access[0].audience');
});

test('每张字段表单独判重，枚举值按原文比较，默认值和范围保留字符串精度', () => {
  const shared = [field(), { ...field(), name: 'rows[].ID', defaultValue: '18446744073709551615' }];
  const value = { ...subscription(), request: shared, response: shared, event: shared };
  assert.deepEqual(Catalog.validateRPC(value), value);
  for (const table of ['request', 'response', 'event']) {
    const path = '.' + table;
    rejects({ ...value, [table]: [field(), field()] }, path + '[1].name', /重复/);
    const check = (change, suffix) =>
      rejects({ ...value, [table]: [{ ...field(), ...change }] }, path + '[0].' + suffix);
    for (const invalid of ['', ' ', ' field', 'field ', '\nfield', 1]) {
      check({ name: invalid }, 'name');
      check({ type: invalid }, 'type');
      check({ enum: [invalid] }, 'enum[0]');
    }
    check({ enum: ['a', 'a'] }, 'enum[1]');
    check({ enum: 'a' }, 'enum');
    check({ required: 'false' }, 'required');
    check({ defaultValue: false }, 'defaultValue');
  }
});

test('错误码按原文唯一，拒绝 OK 及带首尾空白的错误码', () => {
  const error = code => ({ code, description: '' });
  for (const code of ['OK', '', ' ', ' Bad', 'Bad ']) {
    rejects({ ...request(), errors: [error(code)] }, '.errors[0].code');
  }
  rejects({ ...request(), errors: [error('A'), error('A')] }, '.errors[1].code', /重复/);
  const errors = ['ok', 'A', 'a', 'Not Found'].map(error);
  assert.deepEqual(Catalog.validateRPC({ ...request(), errors }).errors, errors);
});

test('请求示例只接受对象，回复和事件接受任意 JSON，空字符串代表未填写', () => {
  for (const key of ['exampleRequest', 'exampleResponse', 'exampleEvent']) {
    for (const invalid of [' ', '{', 'NaN', '{"x":1,}', '{}{}']) {
      rejects({ ...subscription(), [key]: invalid }, '.' + key, /JSON/);
    }
    for (const invalid of [{}, [], false]) rejects({ ...subscription(), [key]: invalid }, '.' + key, /文本/);
  }
  for (const json of ['null', '[]', '"text"', 'false', '0']) {
    rejects({ ...request(), exampleRequest: json }, '.exampleRequest', /对象/);
    const value = { ...subscription(), exampleRequest: '{}', exampleResponse: json, exampleEvent: json };
    assert.deepEqual(Catalog.validateRPC(value), value);
  }
  rejects({ ...request(), event: [field()] }, '.event', /request/);
  rejects({ ...request(), exampleEvent: 'null' }, '.exampleEvent', /request/);
});

test('快照、创建、编辑统一校验，拒绝后目录原样保留', () => {
  const original = [project, leaf(request())];
  const catalog = new Catalog(original);
  const invalid = leaf({ ...subscription(), access: [internal('gateway')] });
  const expected = { name: 'CatalogError', message: /api\.RPC\.access\[0\]\.routing/ };
  assert.throws(() => new Catalog([project, invalid]), expected);
  assert.throws(() => catalog.create({ ...invalid, name: '新增' }), expected);
  assert.throws(() => catalog.update('x', { api: invalid.api, name: '改名' }), expected);
  assert.deepEqual(catalog.all(), original);
});

test('校验器及所有目录读写操作均隔离嵌套对象，重复引用也会分别复制', () => {
  const mutate = value => {
    value.access[0].example = '改动';
    value.request[0].name = 'changed';
    value.response.splice(0);
    value.event[0].enum.push('four');
    value.errors[0].description = '改动';
  };
  const source = subscription();
  mutate(Catalog.validateRPC(source));
  assert.deepEqual(source, subscription());
  const shared = [field()];
  const parsed = Catalog.validateRPC({ ...source, request: shared, response: shared });
  parsed.request[0].enum.push('one');
  assert.deepEqual(parsed.response, [field()]);
  const catalog = new Catalog([project, leaf(source)]);
  mutate(source);
  assert.deepEqual(catalog.get('x').api.RPC, subscription());
  const input = leaf(subscription());
  const created = catalog.create({ ...input, name: '新增' });
  mutate(input.api.RPC);
  mutate(created.api.RPC);
  assert.deepEqual(catalog.get(created.id).api.RPC, subscription());
  const changes = { api: { RPC: subscription() } };
  const updated = catalog.update('x', changes);
  mutate(changes.api.RPC);
  for (const node of [updated, catalog.get('x'), catalog.path('x')[1], catalog.children('p')[0], catalog.all()[1]]) {
    mutate(node.api.RPC);
  }
  assert.deepEqual(catalog.get('x').api.RPC, subscription());
});
