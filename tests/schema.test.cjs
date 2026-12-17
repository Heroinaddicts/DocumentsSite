const test = require('node:test');
const assert = require('node:assert/strict');
const { Catalog, CatalogError } = require('../src/catalog.js');
const schema = require('../schema/api.schema.json');
const defs = schema.$defs;

// Generate a complete input from the schema and submit it to the application's
// own validator. This exercises every nested field without a second validator.
function sample(spec) {
  if (spec.$ref) {
    assert.match(spec.$ref, /^#\/\$defs\/\w+$/);
    return sample(defs[spec.$ref.split('/').at(-1)]);
  }
  if (spec.examples) return spec.examples[0];
  if (spec.enum) return spec.enum[0];
  switch (Array.isArray(spec.type) ? spec.type[0] : spec.type) {
    case 'object': return Object.fromEntries(Object.entries(spec.properties).map(([key, field]) => [key, sample(field)]));
    case 'array': return [sample(spec.items)];
    case 'integer': return spec.minimum;
    case 'string': return 'sample';
    case 'boolean': return false;
    default: assert.fail('无法构造字段 ' + JSON.stringify(spec));
  }
}

function checkVersion(version) {
  const catalog = new Catalog();
  const root = catalog.create({ name: 'Project', parentId: null });
  return catalog.create({ name: 'Sample', parentId: root.id, api: { Go: version } }).api.Go;
}

test('单接口 Schema 只收录磁盘字段，完整样本由实际目录模型无损接收', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.deepEqual(Object.keys(schema.properties).sort(), ['api', 'description', 'id', 'name', 'order']);
  assert.equal(schema.properties.order.minimum, 1);
  const api = schema.properties.api;
  assert.equal(api.minProperties, 1);
  assert.equal(api.additionalProperties, false);
  assert.deepEqual(Object.keys(api.properties).sort(), ['C++', 'Go', 'RPC', 'SQL']);
  for (const key of ['C++', 'Go', 'SQL']) assert.equal(api.properties[key].$ref, '#/$defs/Version');
  assert.equal(api.properties.RPC.$ref, '#/$defs/RPC');
  for (const spec of [schema, ...Object.values(defs)]) {
    if (spec.type !== 'object') continue;
    assert.equal(spec.additionalProperties, false);
    assert.deepEqual([...spec.required].sort(), Object.keys(spec.properties).sort());
  }
  const { order, ...node } = sample(schema);
  const catalog = new Catalog([{ id: 'p', name: 'Project', description: '', parentId: null }, { ...node, parentId: 'p' }]);
  assert.deepEqual(catalog.get(node.id).api, node.api);
});

test('RPC 单独建档时可选请求或订阅，访问方式、事件和超时遵循同一约定', () => {
  const { properties, then } = defs.RPC;
  assert.deepEqual(properties.kind.enum, ['request', 'subscribe']);
  assert.equal(defs.RPC.if.properties.kind.const, 'request');
  assert.equal(then.properties.event.maxItems, 0);
  assert.equal(then.properties.exampleEvent.const, '');
  assert.deepEqual(properties.timeoutMs.type, ['integer', 'null']);
  assert.equal(properties.timeoutMs.minimum, 1);
  assert.equal(properties.timeoutMs.maximum, 60000);
  assert.equal(properties.access.minItems, 1);
  assert.equal(properties.access.maxItems, 2);
  assert.equal(properties.access.then.minContains, 1);
  assert.equal(properties.access.then.maxContains, 1);

  const rpc = sample(defs.RPC);
  const sdk = rpc.access[0];
  assert.equal(sdk.audience, defs.RPCAccess.if.properties.audience.const);
  assert.equal(sdk.routing, defs.RPCAccess.then.properties.routing.const);
  const catalog = new Catalog([{ id: 'p', name: 'Project', description: '', parentId: null }]);
  const node = catalog.create({ parentId: 'p', name: 'Sample', api: { RPC: rpc } });
  assert.deepEqual(node.api, { RPC: rpc });
  assert.throws(() => Catalog.validateRPC({ ...rpc, kind: 'request' }), CatalogError);
  assert.throws(() => Catalog.validateRPC({ ...rpc, signatures: [] }), CatalogError);
  const request = { ...rpc, kind: 'request', event: [], exampleEvent: '', timeoutMs: null };
  assert.deepEqual(catalog.update(node.id, { api: { RPC: request } }).api.RPC, request);
  for (const routing of defs.RPCAccess.else.properties.routing.enum) {
    const internal = { ...sdk, audience: 'Internal', routing };
    const access = [internal, sdk];
    assert.deepEqual(Catalog.validateRPC({ ...rpc, access, timeoutMs: 60000 }).access, access);
    assert.throws(() => Catalog.validateRPC({ ...rpc, access: [{ ...sdk, routing }] }), CatalogError);
  }
});

test('RPC 字段路径和错误码按键判重，示例保留 JSON 原文并检查内容', () => {
  const rpc = sample(defs.RPC);
  for (const key of ['request', 'response', 'event']) {
    assert.equal(defs.RPC.properties[key].$ref, '#/$defs/RPCFields');
    const field = rpc[key][0];
    field.name = 'rows[].id';
    field.max = '18446744073709551615';
    field.defaultValue = null;
    const duplicate = [field, { ...field, description: '另一条说明' }];
    assert.throws(() => Catalog.validateRPC({ ...rpc, [key]: duplicate }), CatalogError);
  }
  assert.equal(defs.RPCField.properties.enum.uniqueItems, true);
  assert.equal(defs.RPCError.properties.code.not.const, 'OK');
  const error = rpc.errors[0];
  assert.throws(() => Catalog.validateRPC({ ...rpc, errors: [error, { ...error, description: '' }] }), CatalogError);
  assert.throws(() => Catalog.validateRPC({ ...rpc, errors: [{ ...error, code: 'OK' }] }), CatalogError);
  assert.equal(defs.RPC.properties.exampleRequest.anyOf[1].contentSchema.type, 'object');
  rpc.exampleRequest = '{"id":18446744073709551615}';
  rpc.exampleResponse = 'null';
  rpc.exampleEvent = '[1, 2]';
  assert.deepEqual(Catalog.validateRPC(rpc), rpc);
  for (const invalid of [{ exampleRequest: '[]' }, { exampleRequest: '{bad}' }, { exampleResponse: '[' }, { exampleEvent: ' ' }]) {
    assert.throws(() => Catalog.validateRPC({ ...rpc, ...invalid }), CatalogError);
  }
});

test('签名、参数、约束和返回值与目录校验规则一致', () => {
  const version = sample(defs.Version);
  const signature = version.signatures[0];
  const parameter = signature.parameters[0];
  const result = signature.returns[0];
  const constraint = parameter.constraints[0];
  assert.equal(defs.Version.properties.signatures.minItems, 1);
  assert.equal(defs.Signature.properties.line.minimum, 1);
  assert.equal(defs.Signature.properties.line.maximum, Number.MAX_SAFE_INTEGER);
  for (const [field, spec, key, values] of [
    [version, defs.Version, 'kind', ['method', 'function', 'callback', 'macro', 'type', 'enum', 'constant', 'alias', 'procedure', 'query']],
    [parameter, defs.Parameter, 'direction', ['in', 'out', 'inout', 'unknown']],
    [constraint, defs.Constraint, 'operator', ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'special', 'lengthFrom', 'note']],
  ]) {
    assert.deepEqual(spec.properties[key].enum, values);
    for (const value of values) {
      field[key] = value;
      assert.deepEqual(checkVersion(version), version);
    }
  }
  for (const [field, spec, key, type] of [
    [signature, defs.Signature, 'line', 'integer'],
    [parameter, defs.Parameter, 'defaultValue', 'string'],
    [parameter, defs.Parameter, 'nullable', 'boolean'],
  ]) {
    assert.deepEqual(spec.properties[key].type, [type, 'null']);
    delete field[key];
    assert.throws(() => checkVersion(version), CatalogError);
    field[key] = null;
    assert.deepEqual(checkVersion(version), version);
  }
  for (const [field, spec] of [[parameter, defs.Parameter], [result, defs.ReturnValue]]) {
    const type = new RegExp(spec.properties.type.pattern, 'u');
    assert.match('const char*', type);
    assert.doesNotMatch('  ', type);
    field.type = '  ';
    assert.throws(() => checkVersion(version), CatalogError);
    field.type = 'int';
  }
  parameter.name = '';
  parameter.defaultValue = 'nullptr';
  signature.parameters.push({ ...parameter, name: 'size', unit: 'bytes', defaultValue: null, constraints: [] });
  signature.returns.push({ name: 'err', type: 'error', description: '' });
  assert.deepEqual(checkVersion(version), version);
});
