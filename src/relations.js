(function () {
  'use strict';

  const targets = new Set(['type', 'enum', 'alias', 'callback']);
  const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

  // Go symbols can preserve generic arguments and pointer receivers.
  const receiver = value => value.replace(/\[[^\]]*\]/g, '').replace(/[()*\s]/g, '');

  // Index only relationships resolved during publication. Display names and prose
  // cannot identify a type, particularly when two namespaces share its name.
  function index(nodes, groups, references, language = 'C++') {
    const go = language === 'Go';
    const versionOf = node => node?.api?.[language];
    if (!isObject(groups)) throw new Error('文档快照缺少 ' + language + ' 类型成员索引。');
    if (!isObject(references)) throw new Error('文档快照缺少 ' + language + ' 类型引用索引。');
    const owners = new Map();
    const types = new Map();
    const users = new Map();
    const roots = new Map();
    function project(node) {
      if (!roots.has(node.id)) {
        let root = node;
        while (root.parentId !== null) root = nodes.get(root.parentId);
        roots.set(node.id, root.id);
      }
      return roots.get(node.id);
    }
    for (const [id, members] of Object.entries(groups)) {
      const owner = nodes.get(id);
      const type = versionOf(owner);
      if (type?.kind !== 'type' ||
          !type.symbol || !(go ? type.header : type.source) || !Array.isArray(members)) {
        throw new Error('类型成员索引的所有者无效 ' + id);
      }
      for (const member of members) {
        const node = nodes.get(member);
        const version = versionOf(node);
        const symbol = version?.symbol || '';
        const boundary = symbol.lastIndexOf('::');
        const matches = go
          ? version?.kind === 'method' && version.header === type.header && project(node) === project(owner) &&
            receiver(symbol.slice(0, symbol.lastIndexOf('.'))) === receiver(type.symbol) && !symbol.endsWith('.')
          : version && node.parentId === owner.parentId && version.source === type.source &&
            boundary === type.symbol.length && symbol.startsWith(type.symbol) && symbol.slice(boundary + 2).trim();
        if (!matches || owners.has(member)) throw new Error('类型成员索引关系无效 ' + id + ' → ' + member);
        owners.set(member, id);
      }
    }
    for (const [id, refs] of Object.entries(references)) {
      const origin = nodes.get(id);
      if (!versionOf(origin) || !isObject(refs?.types) || (!go && !Array.isArray(refs.bases))) {
        throw new Error('类型引用索引的来源无效 ' + id);
      }
      const tokens = new Map(Object.entries(refs.types));
      const ids = new Set(tokens.values());
      for (const [name, target] of tokens) {
        const node = nodes.get(target);
        if (!name.trim() || target === id || !targets.has(versionOf(node)?.kind) || project(origin) !== project(node)) {
          throw new Error('类型引用索引的目标无效 ' + id + ' → ' + target);
        }
      }
      for (const base of go ? [] : refs.bases) {
        if (versionOf(origin).kind !== 'type' || !ids.has(base) || !['type', 'alias'].includes(versionOf(nodes.get(base)).kind)) {
          throw new Error('基类引用无效 ' + id + ' → ' + base);
        }
      }
      types.set(id, tokens);
      for (const target of ids) {
        if (!users.has(target)) users.set(target, []);
        users.get(target).push(id);
      }
    }

    function label(id) {
      const node = nodes.get(id);
      const version = versionOf(node);
      const head = version.signatures[0].declaration.split('{', 1)[0];
      const struct = version.kind === 'type' && (/\b(?:struct|union)\b/.test(head) ||
        (version.members.length > 0 && !Object.hasOwn(groups, id) && !/\bclass\s/.test(head)));
      const path = [];
      for (let folder = nodes.get(node.parentId); folder?.parentId; folder = nodes.get(folder.parentId)) {
        path.push(folder.name);
      }
      return {
        id, symbol: version.symbol, kind: struct ? 'struct' : version.kind, source: version.source,
        path: path.reverse().join(' / '), description: node.description, fields: version.members.length,
        children: Object.hasOwn(groups, id) ? groups[id].length : 0,
      };
    }

    function describe(id) {
      const origin = versionOf(nodes.get(id));
      if (!origin) return null;
      const members = Object.hasOwn(groups, id) ? groups[id] : [];
      const bases = !go && Object.hasOwn(references, id) ? references[id].bases : [];
      const local = [], related = [], shared = [];
      const direct = new Set(members);
      const seen = new Set([id, ...bases]);
      // Follow field types of local records as well, so a nested request payload
      // is discoverable. Never pull in a sibling service's entire API surface.
      const pending = [id, ...members];
      const scanned = new Set();
      for (const source of pending) {
        if (scanned.has(source)) continue;
        scanned.add(source);
        const links = types.get(source);
        const ids = links ? [...links.values()] : [];
        if (source === id) {
          for (const child of members) {
            if (['type', 'enum', 'alias'].includes(versionOf(nodes.get(child)).kind)) ids.push(child);
          }
        }
        for (const target of ids) {
          if (seen.has(target)) continue;
          seen.add(target);
          const item = label(target);
          if (direct.has(target) && item.kind === 'callback') continue;
          if (source !== id && !direct.has(source)) item.via = label(source);
          const sameScope = go ? versionOf(nodes.get(target)).header === origin.header : item.source === origin.source;
          if (!sameScope || nodes.get(target).parentId !== nodes.get(id).parentId) shared.push(item);
          else if (['struct', 'enum', 'alias'].includes(item.kind)) {
            local.push(item);
            if (!direct.has(target)) pending.push(target);
          } else related.push(item);
        }
      }
      const usedBy = (users.get(id) || []).filter(source => !direct.has(source)).map(label);
      return { bases: bases.map(label), local, related, shared, usedBy, lookup: source => types.get(source) };
    }
    describe.owner = id => owners.get(id);
    describe.members = id => Object.hasOwn(groups, id) ? groups[id].slice() : [];
    return describe;
  }

  // Keep punctuation, whitespace and qualifiers intact, including nested templates.
  function parts(text, links, language) {
    if (!links?.size) return [text];
    const result = [];
    let start = 0;
    const token = language === 'Go' ? /[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*)*/gu : /[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*/g;
    for (const match of text.matchAll(token)) {
      const id = links.get(match[0]);
      if (!id) continue;
      if (match.index > start) result.push(text.slice(start, match.index));
      result.push({ id, text: match[0] });
      start = match.index + match[0].length;
    }
    if (start < text.length) result.push(text.slice(start));
    return result;
  }

  const types = { index, parts };
  if (typeof window !== 'undefined') window.DocumentsTypes = types;
  if (typeof module !== 'undefined' && module.exports) module.exports = types;
})();
