(function () {
  'use strict';

  const { Catalog, CatalogError } = window.DocumentsCatalog;

  function readSnapshot(snapshot) {
    if (!snapshot || typeof snapshot.revision !== 'string' || !snapshot.revision.trim() ||
        !Array.isArray(snapshot.nodes)) {
      throw new CatalogError('文档快照缺少有效版本或节点列表。');
    }
    const catalog = new Catalog(snapshot.nodes);
    const groups = snapshot.cppMembers;
    if (!groups || typeof groups !== 'object' || Array.isArray(groups)) {
      throw new CatalogError('文档快照缺少 C++ 类型成员索引。');
    }
    const nodes = new Map(snapshot.nodes.map(node => [node.id, node]));
    const owners = new Map();
    for (const [id, members] of Object.entries(groups)) {
      const owner = nodes.get(id);
      const type = owner?.api?.['C++'];
      if (type?.kind !== 'type' || !type.symbol || !type.source || !Array.isArray(members)) {
        throw new CatalogError('类型成员索引的所有者无效 ' + id);
      }
      for (const member of members) {
        const node = nodes.get(member);
        const version = node?.api?.['C++'];
        const boundary = version?.symbol.lastIndexOf('::');
        if (!version || owners.has(member) || node.parentId !== owner.parentId || version.source !== type.source ||
            boundary !== type.symbol.length || !version.symbol.startsWith(type.symbol) ||
            !version.symbol.slice(boundary + 2).trim()) {
          throw new CatalogError('类型成员索引关系无效 ' + id + ' → ' + member);
        }
        owners.set(member, id);
      }
    }
    const describe = window.DocumentsCpp.index(nodes, groups, snapshot.cppReferences);
    return { revision: snapshot.revision, catalog, owners, describe };
  }

  class CatalogStore {
    #snapshot;
    #pending = false;
    #error = '';

    constructor() {
      try {
        if (window.DocumentsLoadError) throw new CatalogError(window.DocumentsLoadError);
        this.#snapshot = readSnapshot(window.DocumentsSnapshot);
      } catch (error) {
        this.#error = error.message;
        this.#snapshot = { revision: '', catalog: new Catalog(), owners: new Map() };
      }
    }

    get catalog() { return this.#snapshot.catalog; }
    ownerOf(id) { return this.#snapshot.owners.get(id); }
    cppFor(id) { return this.#snapshot.describe(id); }
    get revision() { return this.#snapshot.revision; }
    get error() { return this.#error; }
    get editable() { return !this.#error && window.document.documentElement.dataset.mode === 'editor'; }
    get pending() { return this.#pending; }

    async change(action, input) {
      if (!this.editable) throw new CatalogError('当前为只读模式，请使用本地编辑服务。');
      if (this.#pending) throw new CatalogError('上一次修改正在写入，请稍候。');

      // Validate on a separate catalog. Only a verified server snapshot becomes visible.
      const draft = new Catalog(this.catalog.all());
      let node;
      if (action === 'create') node = draft.create(input);
      else if (action === 'update') node = draft.update(input.id, input);
      else if (action === 'remove') {
        node = draft.get(input.id);
        draft.remove(input.id);
      } else {
        throw new CatalogError('不支持的目录操作。');
      }

      this.#pending = true;
      try {
        let response;
        try {
          response = await window.fetch('./api/change', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ revision: this.revision, action, node }),
          });
        } catch {
          throw new CatalogError('无法确认写入结果，请检查本地编辑服务是否正在运行。');
        }
        let result;
        try {
          result = await response.json();
        } catch {
          throw new CatalogError('编辑服务未返回有效数据，请刷新页面核对写入结果。');
        }
        if (!response.ok) {
          throw new CatalogError(typeof result?.error === 'string' && result.error.trim()
            ? result.error : '本地编辑服务未能保存修改。');
        }
        const next = readSnapshot(result);
        const saved = next.catalog.get(node.id);
        if (action === 'remove' ? saved : !saved) {
          throw new CatalogError('文档快照与操作结果不符，请刷新页面核对。');
        }
        this.#snapshot = next;
        return saved;
      } finally {
        this.#pending = false;
      }
    }
  }

  window.DocumentsStore = CatalogStore;
})();
