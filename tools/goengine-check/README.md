# 核验 GoEngine 公开 API 文档

在 DocumentsSite 根目录执行。默认源码位于相邻仓库 `../GameSproutHosting/GoEngine`，文档位于 `Documents/GoEngine`。

```powershell
go run ./tools/goengine-check
go run ./tools/goengine-check -engine D:/Github/GameSproutHosting/GoEngine -docs Documents/GoEngine -rpc
```

命令只读取 Go 源码和单页 JSON，通过 Go AST 提取声明。它不加载引擎依赖、不运行引擎，也不生成站点索引。每行显示该文件对应的已收录数和预期数。汇总按完整符号去重，缺失、重复、未知符号及不匹配项会导致非零退出码。

默认核对 `GFoundationApi`、`GFoundationUtils` 根包、`DbValue` 和 `Rpc`。Windows 插件入口只核对 `client.Export`、`client.Adapter`、`client.Module`、`client.Module.Has` 和 `client.Module.Invoke`。在 `Adapter.members` 中检查 `Exports` 与 `Wrap`。加上 `-rpc` 仅核对 `GetRpcApi`、`IRpcApi.go` 和 RPC 绑定包。

- 按包名、接收者及名称组成完整符号，核对 `source`、行号、声明、参数、返回值及导出字段的名称、类型和顺序。允许只写准确的结构体或接口类型头。接口方法单独核对，可省去 `members` 中的重复记录。
- 声明前可列出源码中的 `import`，路径与别名须一致。声明比对允许格式差异和成组参数的等价展开。
- 多平台同名函数共用一页，`source` 指向其中一个真实文件。各版本的 `condition` 分别标明 `darwin`、`linux` 或 `windows`，`line` 对应该平台的源文件。

本命令不检查示例行为、说明文字或运行时语义。
