(function () {
  'use strict';

  class CatalogError extends Error {
    constructor(message) {
      super(message);
      this.name = 'CatalogError';
    }
  }

  function requireRecord(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new CatalogError('目录节点格式无效。');
    }
  }

  function validId(id) {
    return typeof id === 'string' && id.length > 0 && id.trim() === id;
  }

  const languages = new Set(['C++', 'Go', 'SQL', 'RPC']);

  // Validate and copy each level independently, including shared input objects.
  function scalar(test, expected) {
    return (value, path) => {
      if (!test(value)) throw new CatalogError(path + ' 必须是' + expected + '。');
      return value;
    };
  }

  function choice(...options) {
    return scalar(value => options.includes(value), options.join('、') + ' 之一');
  }

  function list(item, requiredItem = '') {
    return (value, path) => {
      if (!Array.isArray(value)) throw new CatalogError(path + ' 必须是数组。');
      if (requiredItem && !value.length) {
        throw new CatalogError(path + ' 至少需要一个' + requiredItem + '。');
      }
      return Array.from(value, (entry, i) => item(entry, path + '[' + i + ']'));
    };
  }

  function uniqueList(item, key = '', requiredItem = '') {
    const parse = list(item, requiredItem);
    return (value, path) => {
      const entries = parse(value, path);
      const seen = new Map();
      entries.forEach((entry, index) => {
        const id = key ? entry[key] : entry;
        const location = path + '[' + index + ']' + (key ? '.' + key : '');
        if (seen.has(id)) throw new CatalogError(location + ' 与 ' + seen.get(id) + ' 重复。');
        seen.set(id, location);
      });
      return entries;
    };
  }

  function record(fields) {
    const entries = Object.entries(fields);
    return (value, path) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new CatalogError(path + ' 必须是对象。');
      }
      const result = {};
      for (const [key, parse] of entries) {
        if (!Object.hasOwn(value, key)) throw new CatalogError('缺少字段 ' + path + '.' + key + '。');
        result[key] = parse(value[key], path + '.' + key);
      }
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(fields, key)) throw new CatalogError('未知字段 ' + path + '.' + key + '。');
      }
      return result;
    };
  }

  const text = scalar(value => typeof value === 'string', '文本');
  const boolean = scalar(value => typeof value === 'boolean', '布尔值');
  const optionalText = scalar(value => value === null || typeof value === 'string', '文本或 null');
  const typeName = scalar(value => typeof value === 'string' && value.trim(), '非空类型名称');
  const parameter = record({
    name: text, type: typeName, direction: choice('in', 'out', 'inout', 'unknown'),
    required: boolean, defaultValue: optionalText,
    nullable: scalar(value => value === null || typeof value === 'boolean', '布尔值或 null'),
    unit: text, description: text,
    constraints: list(record({
      operator: choice('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'special', 'lengthFrom', 'note'),
      value: text, description: text,
    })),
  });
  const signature = record({
    line: scalar(value => value === null || (Number.isSafeInteger(value) && value > 0), '有效的正整数或 null'),
    condition: text, declaration: text, parameters: list(parameter),
    returns: list(record({ name: text, type: typeName, description: text })),
  });
  const version = record({
    kind: choice('method', 'function', 'callback', 'macro', 'type', 'enum', 'constant', 'alias', 'procedure', 'query'),
    symbol: text, header: text, source: text, signatures: list(signature, '签名'),
    members: list(record({ name: text, type: text, value: text, description: text })),
    errors: list(record({ when: text, effect: text })),
    threading: text, lifetime: text, usage: text, example: text,
  });

  const rpcName = scalar(validId, '非空文本且首尾不能有空白');
  const rpcFields = uniqueList(record({
    name: rpcName, type: rpcName, required: boolean, defaultValue: optionalText,
    unit: text, min: text, max: text, enum: uniqueList(rpcName), description: text,
  }), 'name');
  const rpcAccess = record({
    audience: choice('SDK', 'Internal'), routing: choice('gateway', 'service', 'instance', 'both'),
    permission: text, example: text,
  });

  function jsonExample(params = false) {
    return (value, path) => {
      if (text(value, path) === '') return '';
      let parsed;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new CatalogError(path + ' 必须是合法的 JSON 文本，或留空。');
      }
      if (params && (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))) {
        throw new CatalogError(path + ' 必须是表示 params 的 JSON 对象。');
      }
      // Keep the original text, including formatting and integers beyond JS precision.
      return value;
    };
  }

  const rpc = record({
    kind: choice('request', 'subscribe'), service: rpcName, method: rpcName, source: text,
    access: uniqueList(rpcAccess, 'audience', '访问配置'),
    timeoutMs: scalar(value => value === null || (Number.isInteger(value) && value >= 1 && value <= 60000),
      '1 至 60000 之间的整数毫秒值或 null'),
    request: rpcFields, response: rpcFields, event: rpcFields,
    errors: uniqueList(record({
      code(value, path) {
        if (value === 'OK') throw new CatalogError(path + ' 不能使用成功码 OK。');
        return rpcName(value, path);
      },
      description: text,
    }), 'code'),
    idempotency: text, retry: text, cancel: text, usage: text,
    exampleRequest: jsonExample(true), exampleResponse: jsonExample(), exampleEvent: jsonExample(),
  });

  function normalizedApi(api) {
    requireRecord(api);
    const entries = Object.entries(api);
    if (!entries.length) throw new CatalogError('请至少选择一种接口格式。');
    const result = {};
    for (const [language, content] of entries) {
      if (!languages.has(language)) throw new CatalogError('接口格式仅支持 C++、Go、SQL 或 RPC。');
      result[language] = language === 'RPC' ? Catalog.validateRPC(content) : version(content, 'api.' + language);
    }
    return result;
  }

  function normalizedNode(value) {
    requireRecord(value);
    const { id, parentId, name, description } = value;
    if (!validId(id) || (parentId !== null && !validId(parentId))) {
      throw new CatalogError('目录节点或上级节点的标识无效。');
    }
    if (typeof name !== 'string' || !name.trim()) {
      throw new CatalogError('请填写名称。');
    }
    if (name.trim() === '.' || name.trim() === '..') throw new CatalogError('名称不能是 . 或 ..。');
    if (/[\/\\\u0000-\u001f\u007f]/u.test(name)) {
      throw new CatalogError('名称不能包含斜杠、反斜杠或控制字符。');
    }
    if (typeof description !== 'string') {
      throw new CatalogError('目录说明必须是文本。');
    }
    const node = { id, parentId, name: name.trim(), description };
    if (Object.hasOwn(value, 'order')) {
      if (!Number.isSafeInteger(value.order) || value.order < 1) throw new CatalogError('目录序号必须是正整数。');
      node.order = value.order;
    }
    if (Object.hasOwn(value, 'api')) {
      if (parentId === null) throw new CatalogError('接口必须归属项目或子集。');
      node.api = normalizedApi(value.api);
    }
    return node;
  }

  const nameKey = name => name.normalize('NFC').toLowerCase();

  function copy(node) {
    return node.api ? { ...node, api: normalizedApi(node.api) } : { ...node };
  }

  function duplicateName(parentId) {
    return new CatalogError(parentId === null ? '已有同名项目。' : '该位置已有同名子集或接口。');
  }

  function randomId() {
    const api = globalThis.crypto;
    if (api?.randomUUID) return api.randomUUID();
    // getRandomValues is also available when randomUUID requires a secure origin.
    if (!api?.getRandomValues) throw new CatalogError('当前环境无法生成目录标识。');
    const bytes = api.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  class Catalog {
    #nodes = new Map();

    static validateRPC(value) {
      const result = rpc(value, 'api.RPC');
      result.access.forEach(({ audience, routing }, index) => {
        const path = 'api.RPC.access[' + index + '].routing';
        if (audience === 'SDK' && routing !== 'gateway') {
          throw new CatalogError(path + ' 对 SDK 只能使用 gateway。');
        }
        if (audience === 'Internal' && routing === 'gateway') {
          throw new CatalogError(path + ' 对 Internal 只能使用 service、instance 或 both。');
        }
      });
      if (result.kind === 'request') {
        if (result.event.length) throw new CatalogError('api.RPC.event 在 request 模式下必须是空数组。');
        if (result.exampleEvent !== '') throw new CatalogError('api.RPC.exampleEvent 在 request 模式下必须为空字符串。');
      }
      return result;
    }

    constructor(nodes = []) {
      if (!Array.isArray(nodes)) throw new CatalogError('目录快照必须是数组。');
      const names = new Map();
      for (const value of nodes) {
        const node = normalizedNode(value);
        if (this.#nodes.has(node.id)) throw new CatalogError('目录快照中存在重复标识。');
        const keys = names.get(node.parentId) ?? new Set();
        const key = nameKey(node.name);
        if (keys.has(key)) throw duplicateName(node.parentId);
        keys.add(key);
        names.set(node.parentId, keys);
        this.#nodes.set(node.id, node);
      }

      // A snapshot may list children first. Validate all ancestry without recursion.
      const checked = new Set();
      for (const node of this.#nodes.values()) {
        if (node.parentId !== null) this.#requireParent(node.parentId);
        if (checked.has(node.id)) continue;
        const chain = new Set();
        let id = node.id;
        while (id !== null && !checked.has(id)) {
          if (chain.has(id)) throw new CatalogError('目录快照中存在循环引用。');
          chain.add(id);
          id = this.#requireNode(id).parentId;
        }
        for (const visited of chain) checked.add(visited);
      }
    }

    #requireNode(id) {
      const node = this.#nodes.get(id);
      if (!node) throw new CatalogError('目录节点不存在。');
      return node;
    }

    #requireParent(id) {
      if (this.#requireNode(id).api) throw new CatalogError('接口下不能包含子集或其他接口。');
    }

    #save(node) {
      const key = nameKey(node.name);
      for (const other of this.#nodes.values()) {
        if (other.parentId === node.parentId && other.id !== node.id && nameKey(other.name) === key) {
          throw duplicateName(node.parentId);
        }
      }
      this.#nodes.set(node.id, node);
      return copy(node);
    }

    get(id) {
      const node = this.#nodes.get(id);
      return node ? copy(node) : null;
    }

    children(parentId) {
      const result = [];
      for (const node of this.#nodes.values()) {
        if (node.parentId === parentId) result.push(copy(node));
      }
      return result;
    }

    path(id) {
      const result = [];
      let current = this.#nodes.get(id);
      while (current) {
        result.push(copy(current));
        current = this.#nodes.get(current.parentId);
      }
      return result.reverse();
    }

    all() {
      return Array.from(this.#nodes.values(), copy);
    }

    create(input) {
      requireRecord(input);
      const { parentId, description = '' } = input;
      if (parentId !== null) this.#requireParent(parentId);
      let id;
      do { id = randomId(); } while (this.#nodes.has(id));
      return this.#save(normalizedNode({ ...input, id, description }));
    }

    update(id, changes) {
      const current = this.#requireNode(id);
      requireRecord(changes);
      const next = normalizedNode({ ...current, ...changes, id });
      if (Boolean(current.api) !== Boolean(next.api)) {
        throw new CatalogError('子集与接口不能相互转换。');
      }
      if (next.parentId !== current.parentId) {
        if (current.parentId === null || next.parentId === null) {
          throw new CatalogError('项目与子集不能相互转换。');
        }
        this.#requireParent(next.parentId);
        const destination = this.path(next.parentId);
        if (destination.some(node => node.id === id)) {
          throw new CatalogError('不能移动到自身或自己的下级目录。');
        }
        if (destination[0].id !== this.path(id)[0].id) {
          throw new CatalogError('不能跨项目移动子集或接口。');
        }
      }
      return this.#save(next);
    }

    remove(id) {
      this.#requireNode(id);
      if (this.children(id).length) throw new CatalogError('请先移走或删除下级子集和接口。');
      this.#nodes.delete(id);
    }
  }

  const exported = { Catalog, CatalogError };
  if (typeof window !== 'undefined') window.DocumentsCatalog = exported;
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
})();
