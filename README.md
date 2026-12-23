# DocumentsSite

按项目架构组织的接口文档站。打开 [index.html](index.html) 即可查看 [GameSprout](index.html#/read/gamesprout) 和 [GoEngine](index.html#/read/goengine-root)。左侧选择项目、子集或接口，右侧显示详情。按 `/` 可搜索符号、参数、类型、约束、功能和示例。详情页可直接查看或复制完整 JSON。

## 阅读与编辑

多人同时录入时请先阅读[多会话录入规范](docs/多会话录入规范.md)。运行 `go run . -audit GameSprout/Foundation` 可只读检查指定子树。并行阶段请勿启动编辑服务或写入全站索引。

| 使用场景 | 操作 |
| --- | --- |
| 在本地或 GitHub Pages 阅读 | 打开 `index.html`，静态页面支持离线搜索和接口格式切换 |
| 在 Windows 编辑 | 双击 [start.cmd](start.cmd)，保持控制台运行，访问 [本地编辑器](http://127.0.0.1:8765/) |
| 在终端启动编辑服务 | 在仓库根目录运行 `go run .`，按 Ctrl+C 停止。可以通过 `go run . -port 8766` 换端口 |
| 直接维护 JSON | 刷新编辑站可读取当前文件。运行 `go run . -build` 更新发布用的两个静态索引 |
| 检查发布内容 | 运行 `go run . -check`，核对文档格式、目录与已有静态索引 |

编辑服务使用 Go 1.25 或更高版本的标准库，只监听本机。静态阅读无需安装 Go。点击静态页的「打开本地编辑器」可跳转到默认端口下的同一条目。

在 Editor 下点开 `IIDEWindow` 等 C++ 类型，可按方法、回调分类筛选，也可输入成员名、参数或返回类型，按 Enter 打开首个结果。点成员详情的「所属类型」可返回。编辑模式下，用类型页的「新建成员」录入独立方法或回调，只需填写短名及其调用细节。给已有方法添加重载时，直接编辑该方法的签名列表。

类型页在接口列表下方列出实际使用的自定义数据结构、相关接口和公共类型。长列表可通过顶部的分区按钮跳转。点声明、参数、返回值或字段中的类型链接查看定义，点定义页的「引用此类型」返回使用方。例如，`IPrimitiveAuthoring` 的 `CreatePrimitive` 使用 Runtime 的 `PrimitiveType`，进入枚举页可查看 6 个可选值。

从 [GoEngine](index.html#/read/goengine-root) 进入 `GFoundationApi / Core`，查看 `IModule` 的插件生命周期和 `GFoundationApi` 的服务入口。点 `GetTimerApi` 的返回类型进入 `ITimerApi`，选择 `StartTimer` 后可从参数表打开 `TimerCallback`。工具包的 [rpc.Call](Documents/GoEngine/GFoundationUtils/Rpc/Call.json) 也可以从参数跳到宿主接口 `IRpcNode`。Go 类型页支持新建方法，跨文件的方法可修改源码位置。

## 文件布局

```text
Documents/
  GameSprout/
    _meta.json
    Foundation/
      _meta.json
      TimerApi/
        _meta.json
        StartTimer.json
        KillTimer.json
      NetApi/
        _meta.json
        LaunchTcpSession.json
  GoEngine/
    _meta.json
    GFoundationApi/
      Core/
        GFoundationApi.json
        GFoundationApi.GetRpcApi.json
      RpcApi/
        IRpcApi.json
    GFoundationUtils/
      Rpc/
        Call.json
data/
  catalog.js
  index.json
schema/
  api.schema.json
```

[Documents](Documents) 是唯一的文档数据源。每个项目或子集拥有一个 `_meta.json`，每个接口拥有一个 JSON 文件。C++、Go、SQL 和 RPC 可以单独使用，也可出现在同一份接口文件里。可参考 [StartTimer.json](Documents/GameSprout/Foundation/TimerApi/StartTimer.json) 和 [RegisterBuild.json](docs/examples/RegisterBuild.json)。

在编辑站点选择目标目录，点击「新建子集」或「新建接口」。每个语言版本都可单独添加签名、参数、约束、返回值、成员和错误。用上下箭头调整顺序。声明原文和结构化字段分别维护，修改签名时需同步更新参数和返回值。点击「编辑」也可重命名或移动到同项目的其他子集。保存成功时对应文件与两个索引已更新。删除接口会删除其文件，只有空目录可以删除。其他标签页需刷新才能看到最新内容，遇到版本冲突请先复制未保存的草稿再刷新。

`data/catalog.js` 是直接打开 HTML 所用的完整只读快照。`data/index.json` 供程序发现单个文档。发布时一起提交 `Documents/`、`schema/` 和 `data/`，并保留站点 HTML、`src/`、`assets/` 的相对位置。向 GitHub Pages 发布时保留站点根目录的 `.nojekyll`，以便直接提供以下划线开头的 JSON 文件。Git 合并时先解决源文档冲突，再重新生成快照。网站不执行 Git 提交或推送。

## 录入 Hosting RPC

1. 在目标目录下点击「新建接口」，填写名称和功能说明，选择「RPC」。首次选择会替换未填写的 C++ 空表单。也可编辑已有接口并添加 RPC。
2. 选择「请求回复」或「事件订阅」，填写实际注册的服务名和方法或事件名。例如 `HostingDeploy.RegisterBuild` 的目标服务是 `HostingDeploy`，SDK 入口是 `HostingManagement`。
3. 勾选开放范围。初始只勾选「内部调用」。可分别记录 SDK 和内部调用的路由、权限、代码示例。两者共用字段表。详情页可切换入口。
4. 分别录入请求、响应和适用的事件字段。用 `profiles[].maxPlayers` 这样的路径记录嵌套字段。示例只填 `params` 或 `data` 的 JSON 内容。错误码、幂等、重试与取消规则独立维护。
5. 保存后可按 `服务名.方法名`、字段路径或错误码搜索，通过「查看 JSON」检查磁盘格式。

站点只记录文档。开放范围用于说明调用权限，发布的文件、索引和复制的 JSON 都包含全部入口的信息。对外发布前请检查内容，勿录入凭据。示例位于 `docs/examples/`，不会自动出现在正式目录。

## AI 和工具读取

先读 [JSON 清单](data/index.json)，按 `id` 或完整符号名选择条目。用 `file` 在仓库中定位文件，或将 `url` 拼接在站点根路径后读取。两者均相对于站点根目录。每份接口文件符合[单条 API 的 JSON Schema](schema/api.schema.json)。可在本地服务运行时用 Node.js 执行以下示例。

```js
const root = new URL('http://127.0.0.1:8765/')
const read = async path => (await fetch(new URL(path, root))).json()
const index = await read('data/index.json')
const entry = index.entries.find(item =>
  item.languages['C++']?.symbol === 'Foundation::ITimerApi::StartTimer')
const page = await read(entry.url)
for (const signature of page.api['C++'].signatures) {
  console.table(signature.parameters)
  console.table(signature.returns)
}
```

读取某个 C++ 类型的直属成员时，沿用上面的清单，按 `cppMembers` 中的 ID 查找独立文件。类型自身的 `members[]` 用于数据字段。

```js
const byId = new Map(index.entries.map(row => [row.id, row]))
const owner = index.entries.find(row => row.languages['C++']?.symbol === 'IIDEWindow')
const members = (index.cppMembers[owner.id] ?? []).map(id => byId.get(id))
console.table(members.map(row => ({ ...row.languages['C++'], file: row.file })))
```

`index.cppReferences` 记录每个文档直接引用的类型。下面用发布清单定位几何体枚举定义，无需从中文说明中提取参数或匹配相似文件名。

```js
const create = index.entries.find(row =>
  row.languages['C++']?.symbol === 'IPrimitiveAuthoring::CreatePrimitive')
const refs = index.cppReferences[create.id]
const primitive = byId.get(refs.types['GameSproutRuntime::PrimitiveType'])
console.table((await read(primitive.url)).api['C++'].members)
```

Go 使用 `goMembers` 和 `goReferences`。例如下面从宿主类型找到获取定时器的方法，再沿返回类型读取接口。GoEngine 的原 85 个 RPC 条目保留文档 ID，按模块重排后，文件路径请从最新清单读取。

```js
const host = index.entries.find(row => row.languages.Go?.symbol === 'GFoundationApi.GFoundationApi')
const getter = index.goMembers[host.id].map(id => byId.get(id))
  .find(row => row.languages.Go.symbol === 'GFoundationApi.GFoundationApi.GetTimerApi')
const timer = byId.get(index.goReferences[getter.id].types.ITimerApi)
console.table(index.goMembers[timer.id].map(id => byId.get(id).languages.Go))
```

维护 GoEngine 时可运行 [Go 源码核验工具](tools/goengine-check/README.md) 对照公开声明检查漏项和签名差异。

查找 RPC 时筛选 `entry.languages.RPC?.symbol`，再读取对应文件的 `api.RPC.request`、`response` 和 `event`。各字段的含义、示例格式与访问范围见[设计说明](docs/design.md#hosting-rpc)。

旧原型留在浏览器里的项目不会被读取、搬移或清除。文件格式、命名和保存流程见[设计说明](docs/design.md)。

## 验证

```powershell
go test ./...
go vet ./...
go run . -check
node --test tests/*.test.cjs
```

Node.js 测试使用内置测试框架，以 Node.js 24 验证。另有一个只读工具，用于对比 Foundation SDK 公开 C++ 声明。使用 Python 3.10+ 与支持 C++20 的 Clang，在同级仓库布局中运行以下命令。

```powershell
$sdk = '..\GameSprout\GameSprout\Foundation'
python -B tools/foundation.py $sdk --check
python -B tools/foundation.py $sdk --inventory
```

核对工具按稳定 ID 检查缺项、符号、源码位置、逐条声明、参数顺序、类型、默认值、返回类型和成员结构，允许人工编写说明、调整子集和新增接口。初始版本覆盖 FoundationApi 和 Utils 自有公共接口，包含回调、类型、常量和公共宏，排除私有实现、平台实现文件及第三方依赖。同名重载共用一个文件，各自有独立的签名与参数表。示例是调用片段，部分需要宿主或派生类上下文。
