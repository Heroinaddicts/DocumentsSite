# 文档目录和发布方式

## 内容组织

项目对应 `Documents/` 下的一级目录。子集可以任意嵌套，每个目录都可同时包含子集和 API。接口是叶节点，同一接口的各种格式放在同一个文件里。父级由所在目录决定，重命名或移动时保持 ID 不变。

以 `GameSprout/Foundation/TimerApi/StartTimer.json` 为例，目录树从 Foundation 直接进入 TimerApi，然后打开 StartTimer。每一级目录的 `_meta.json` 保存名称、说明、ID 和排序号。选择目录时右侧显示直属子项和所有下级接口总数，选择接口时显示所选语言的声明、调用说明与示例。

## 文件约定

文件采用 UTF-8 编码。分组和接口共享以下字段。

| 字段 | 约定 |
| --- | --- |
| `id` | 全库唯一的非空字符串。编辑器创建时生成，用于链接和定位 |
| `name` | 展示名称，同级不区分大小写。不能使用路径分隔符、控制字符、单独的点或双点 |
| `description` | 说明文本，可以为空 |
| `order` | 同级排序用的正整数。相同序号按磁盘名称排列 |
| `api` | 仅接口文件包含。至少一个格式，键为 `C++`、`Go`、`SQL` 或 `RPC`。前三者保存语言签名，RPC 保存远程调用约定 |

普通名称直接用作目录或文件名。接口文件追加 `.json`。Windows 文件名不允许的部分符号和转义标记 `~` 以 `~HH` 表示，例如 `Vector2::Length` 对应 `Vector2~3A~3ALength.json`。名称首尾的点同样转义。系统保留名和目录元数据保留名加前缀 `~00`。页面始终显示 JSON 中的原名。

## 语言版本和签名

[JSON Schema](../schema/api.schema.json) 定义完整字段。以 [StartTimer](../Documents/GameSprout/Foundation/TimerApi/StartTimer.json) 为例，`api["C++"].signatures[0].parameters[2]` 给出第三个参数 `delay` 的类型、方向和毫秒单位。处理多个重载时遍历全部签名，并按条件选取适用项。

| 路径 | 读取约定 |
| --- | --- |
| `kind`、`symbol` | 区分方法、函数、回调、类型等类别，按完整符号名定位。显示名可独立修改 |
| `header`、`source` | 头文件、包路径或方言，以及源码位置。具体行号在各签名的 `line` 中 |
| `signatures[]` | 按重载或构建条件拆分。每项保留 `condition`、`declaration`、`parameters`、`returns` 和 `line` |
| `parameters[]` | 数组下标决定调用顺序，未命名参数保留空名称和原位置。每项包含 `name`、`type`、`direction`、`required`、`defaultValue`、`nullable`、`unit`、`description` 和 `constraints` |
| `returns[]` | 按顺序记录名称、类型和语义。支持多返回值。显式 `void` 用一项表示，无返回信息时为空数组 |
| `members[]` | 结构体字段、枚举项等的名称、类型、值和说明 |
| `errors[]` | 每条分别记录触发条件 `when` 和结果 `effect` |
| `threading`、`lifetime` | 调用线程、回调线程、对象所有权、资源有效期和释放规则 |
| `usage`、`example` | 补充流程说明和当前语言示例 |

`required` 代表调用时能否省略该位置。`nullable` 单独表示能否传空值，`null` 代表未知或不适用。`defaultValue` 保存源码表达式文本，JSON 的 `null` 表示没有默认表达式，字符串 `"0"` 表示默认值为零。方向的可选值是 `in`、`out`、`inout`、`unknown`。

约束由操作符、比较值和说明组成。`special` 表示特殊取值，`lengthFrom` 指向另一个长度参数，`note` 仅用于提示。比较值保留文本，可能是符号或表达式。消费者不应执行表达式。没有记录的单位、错误处理和线程约束保留空字符串或空数组，不能据此推断没有限制。

## C++ 类型与成员导航

同一目录中的 C++ 类型和它的公开成员各有自己的文件。类型页展示成员索引，按方法名、参数、返回类型或说明筛选。成员页提供所属类型链接。新建成员时，编辑器从所属类型带入头文件和源码路径，用类型的完整符号名与输入的短名拼出成员符号。新成员保存到该类型所在目录。重载用原成员的签名列表维护。

静态快照、本地保存响应和发布清单共用 `cppMembers`。键是类型文档 ID，值是按目录顺序排列的直属成员 ID 数组。构建时取成员 `symbol` 最后一个 `::` 之前的部分，精确匹配同目录、同 `source` 下唯一的 `kind: "type"`。没有唯一匹配的条目保留原位置。无直属成员的类型没有索引项。

导航将带 `::成员名` 后缀的条目收进对应类型，左侧和面包屑显示成员短名。原本使用短名的条目仍可从原目录直接访问。文件路径、`parentId`、清单中的 `path` 和详情页复制的 JSON 均以磁盘上的实际目录为准。移动或删除类型页不会连带移动或删除成员文件。

### C++ 类型引用

快照、发布清单和本地保存响应还包含 `cppReferences`。键是引用方的文档 ID，`types` 将类型拼写映射到定义文档 ID，`bases` 按声明顺序列出直接公开基类 ID。只有解析出引用的文档才有这一项。保存后重新生成关系，单个接口文件无需维护链接。AI 可按 `cppMembers` 找到方法，再按各方法的 `cppReferences` 遍历参数和返回类型的定义。

构建程序读取参数、返回值和结构体字段的 `type`，也读取类型头的公开继承和可识别的别名声明。优先按同一项目内的 C++ 作用域和完整符号解析，短名结合头文件、目录和候选唯一性判断。不存在对应文档、名称有歧义、复杂宏或模板无法确定时保留普通文本。说明和示例不参与解析。

类型页汇总本类型与直属成员实际引用的定义。同一源码、同一目录的结构体、枚举和别名列入「自定义数据结构」，其他同位置接口和回调另列。跨源码或跨目录的定义列入「公共类型」，基类单独展示。局部结构的字段还可引入其他类型，页面标注其引用来源并对循环去重。定义页的「引用此类型」列出直接使用方。公共头文件中的无关类型不会随整份文件加入。

## Go 类型与成员导航

GoEngine 按对插件公开的模块分组。`GFoundationApi / Core` 放置宿主入口、模块生命周期和日志等级，网络、定时器、任务、数据库代理、HTTP、Redis 和 RPC 各有独立子集。`GFoundationUtils` 下按功能或子包归档可选工具。`GFoundationApi.GetRpcApi` 属于宿主类型，取得的 `IRpcApi` 归入 `RpcApi`，可选绑定工具放在 `GFoundationUtils / Rpc`。项目和目录名称仅用于导航。

生成索引时按项目、导入路径、包名和接收者匹配 Go 方法。同一个包可跨文件或子集声明方法。例如 `rpc.Catalog.Markdown` 和 `rpc.Catalog` 分处两个源文件。静态快照、发布清单和编辑器响应均包含以下两张表。

| 键 | 内容 |
| --- | --- |
| `goMembers[类型ID]` | 直属方法的文档 ID 数组。结构体字段保存在类型文档的 `api.Go.members` 中 |
| `goReferences[使用方ID].types` | 从类型拼写到定义文档 ID 的映射，保留 `api.IRpcNode` 这样的包别名 |

服务端解析参数、返回值、字段、类型声明和泛型约束，按源文件解析导入别名。没有明确别名时，只对当前项目下能唯一定位的包名和类型建立链接。泛型形参、内置类型、缺失或冲突的定义保留原文。说明文字和示例不参与匹配。页面按同包同目录的结构体、相关接口和其他目录的公共类型汇总，并从定义页反查使用方。

## Hosting RPC

[RegisterBuild 示例](examples/RegisterBuild.json) 对应 Hosting 的 `HostingServices/HostingDeploy/BuildRegistry.go`。以 `api.RPC` 为根读取，字段定义见 [Schema 的 RPC 部分](../schema/api.schema.json#/$defs/RPC)。Hosting 使用 TCP + UTF-8 JSON v1。连接上的 `id` 用于关联响应，业务幂等键在具体请求字段中定义。文档 ID、连接请求号和业务 ID 彼此独立。

下表的传输字段对应 Hosting。其他 RPC 的实际传输方式和载荷位置以各入口的调用说明与示例为准。例如 Agent 的 MCP 工具通过标准输入输出交换 JSON-RPC 消息，响应载荷位于 `result`。工具调用的业务参数位于 `params.arguments`。

| 路径 | 读取约定 |
| --- | --- |
| `service`、`method`、`source` | 目标服务、注册名和注册位置。订阅的事件名也放在 `method`。索引里的 `languages.RPC.symbol` 由前两个字段用点连接生成 |
| `kind` | `request` 为一次请求回复。 `subscribe` 先收到确认，随后可能收到多条事件 |
| `access[]` | 至少一项，每种 `audience` 最多一项。`SDK` 的 `routing` 为 `gateway`，通过 HostingManagement 访问。`Internal` 可按服务轮询 `service`、指定实例 `instance` 或兼有两种方式 `both`。各项的 `permission` 与 `example` 记录权限和调用代码 |
| `timeoutMs` | 示例超时值，整数 1 至 60000 毫秒或 `null`。订阅超时针对初始确认 |
| `request[]`、`response[]`、`event[]` | 分别描述请求 `params`、成功响应或订阅确认的 `data`、推送的 `data`。普通调用的 `event` 必须为 `[]` |
| `exampleRequest`、`exampleResponse`、`exampleEvent` | 载荷以原始 JSON 文本存储，保留 64 位整数精度。空串表示未提供，普通调用的事件示例必须为空。请求示例须为对象，另两项可为任意 JSON 值 |
| `errors[]` | 每一项含唯一的 `code` 和 `description`。成功码 `OK` 不可作为错误码 |
| `idempotency`、`retry`、`cancel`、`usage` | 重复请求、重试、取消及调用说明。网络超时或取消后的处理以具体方法约定为准 |

字段表沿用 Hosting 的路径记法。`name` 在各自表内唯一，`$` 表示根值，点分隔对象层级，`[]` 表示数组元素。例如 `profiles` 的类型为 `array`，`profiles[].maxPlayers` 的类型为 `int`。`type` 保留类型原文，`required` 表示是否必填。`defaultValue` 为文本或 `null`，`unit`、`min`、`max`、`description` 为文本，`enum` 是不重复的字符串列表。空表仅表示没有列出字段。

示例会检查 JSON 语法和请求顶层类型。程序还会检查字段路径和错误码是否重复。站点不会连接 Hosting 发送请求，也不会根据开放范围过滤发布的 JSON。

## 保存与并发

本地编辑器的 `POST /api/change` 接收当前版本、操作及单个节点。操作包括 `create`、`update`、`remove`。由服务根据节点 ID 和目标父级计算文件路径。浏览器只提交文档内容和目录关系。编辑器限制同项目移动，拒绝循环、同名冲突、把接口作为上级或删除非空目录。

服务串行处理写入。保存前从磁盘读取目录并核对版本，发现页面过期时返回冲突并保留表单输入。修改时在目标目录内暂存，写完后替换目标 JSON。移动分组时一并移动整个目录。写入后重新读取并校验，重建静态索引。如果校验或索引更新出错，会尝试恢复原文件并报告失败。进程意外中止后，可通过 `go run . -check` 查验，再根据磁盘内容重建索引。

## 静态阅读

静态页和编辑页共用界面。默认首页选择 GameSprout 下的 Foundation，点击「全部项目」可浏览其他项目。搜索覆盖目录、名称、功能、各语言签名和 RPC 约定，精确名称优先。

`data/catalog.js` 包含版本摘要和完整节点，供直接打开 HTML 使用。目录关系在生成时写入 `parentId`。详情页复制的 JSON 与磁盘接口文件字段相同。程序可通过 `data/index.json` 查看同一版本的接口清单，读取 `schema` 指向的格式定义，用 `entries[].url` 按需读取接口。静态站点无需数据库、导入操作或浏览器存储。使用本地编辑服务保存后，刷新静态页即可查看。
