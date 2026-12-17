# GameSprout 发布接口基线

2026-12-17 复核。**以开发工作区录入 API 时，有 6 个公开接口头不能直接套用到发布提交 `abefa773`。** 其中 4 个涉及公开声明变化，另 2 个保留原签名但调用条件有变。发布仓本地也有未提交改动，直接比较工作区只会看到 2 个接口头有差异。

本页只记录版本差异和核对方法。完整接口由定义方在 [Documents/GameSprout](../../Documents/GameSprout) 维护。同一符号沿用一个条目，重载分列在 `signatures`，环境与生命周期写在对应条目中。下文源码位置相对于各仓库的 `GameSprout/`，行号取自本次开发工作区。

## 哪些版本可以对照

| 输入 | 全部头文件 | 接口头 | 接口头 SHA-256 |
| --- | ---: | ---: | --- |
| 发布提交 `abefa77308de4ca60bfd6a390be8c7fb6cde0942` | 947 | 201 | `953da1a4d45e72ef206791bdd689b4f59882705a0c50974a5216c6a0c5f8ceaf` |
| 发布工作区 | 954 | 201 | `33c0a4e55ae2f9b25a0a8219c2e420bebb91f19e11474c286954098b0f801bea` |
| 开发提交 `d3037a193e0b35a81aee42bd9a95ef0b088ea158` | 952 | 201 | `5290c22a261f6c31938cbfa01132d6753372e5fac48584b3412b5f9d07ae0a83` |
| 开发工作区 | 954 | 201 | `a7d307ff32212962453be56cdddcf5a17baf8d3e35cd4cd55c18f3742651ea8e` |

开发提交指向 Foundation `0e2feb95aa2049f6a415c16407a88bfd6c358980`、GRHI `0a0c3f5f090030ff3c7822d8790e798db5fe7c81`。提交比对按 gitlink 在子仓库读对象，工作区比对读取子仓库实际文件。发布仓直接包含两份源码。工作区摘要用于辨认当时的未提交内容，仅靠提交号不能复原工作区。

| 对照方向 | 全部路径差异 | 接口头差异 | 说明 |
| --- | ---: | ---: | --- |
| 发布提交 → 开发工作区 | 42 | 6 | 195 个接口头内容相同，6 个修改，无增加或删除 |
| 发布工作区 → 开发工作区 | 3 | 2 | 两处监听契约，另有测试夹具 `Tests/MultiplayerIntegration/RemoteFixture.h` |
| 发布提交 → 发布工作区 | 41 | 5 | 下表中除 `LocalTcp.h` 外的 5 个头已有本地修改 |
| 开发提交 → 开发工作区 | 26 | 5 | `IGameVersions.h` 的复用接口已在开发提交中，另 5 个头仍有工作区变化 |

## 六处差异

| 公开头文件 | 发布提交 | 开发工作区 | 发布工作区 |
| --- | --- | --- | --- |
| `Module/Interface/IServerManager.h` | 空 `GameHost` 选择 SSH 转发，无独立监听字段 | 新增 `GameBind`、两个取址方法和 `ValidListenIPv4`，远程监听默认使用全部 IPv4 网卡 | 已有字段及取址方法，空监听地址仍跟随连接地址，缺少 `ValidListenIPv4` |
| `Foundation/LocalTcp/include/Foundation/LocalTcp.h` | 直连监听只接受数字单播 IPv4 | 公开签名不变，允许显式通配监听，Linux 直连监听支持地址复用 | 与发布提交一致 |
| `GameSproutPlayer/Api/GameSproutHost/ClientHostApi.h` | 客户端启动地址限回环 | 字段类型与 ABI 版本不变，区分 Framework 远程直连和自定义 Host 回调 | 与开发工作区一致 |
| `Module/Interface/IBuildSetting.h` | 鸿蒙默认 `Environment`，无运行包复用扩展 | 签名模式改为 `ProjectLocal`，新增两个回调别名和可选构建接口 | 与开发工作区一致 |
| `Module/Interface/IGameVersions.h` | 版本存储提供捕获、恢复 | 增加独立可选接口 `ILocalPlayVersionStore`，原接口保留 | 与开发工作区一致 |
| `Foundation/Utils/XDumper.hpp` | 无参单例，从环境取配置 | 新增 `DumpSettings` 和带参重载，首次调用确定配置 | 与开发工作区一致 |

### 连接地址和监听地址不能混用

`IServerManager.h` 第 15–45 行的 `ServerProfile` 新增 `std::string GameBind`，改变结构布局。使用这份结构的编辑器和模块应以相同头文件构建。新增方法签名如下。

```text
std::string ServerProfile::GameAddress() const
std::string ServerProfile::GameListenAddress() const
static constexpr bool ServerProfile::ValidListenIPv4(std::string_view value) noexcept
```

- `GameAddress()` 按值返回 `GameHost`，空时取 SSH 主机 `Host`。`GameListenAddress()` 对非本机条目在 `GameBind` 为空时返回 `"0.0.0.0"`，本机条目原样返回 `GameBind`。发布工作区在空值时返回 `GameAddress()`。
- 开发版的 `ValidListenIPv4` 接受精确的 `"0.0.0.0"` 或通过 `ServerProfile::ValidDirectIPv4` 的值。客户端仍按后者验证。两个取址方法本身不负责验证。`Module/ServerManager/ServerManager.cpp` 第 75–84 行在创建会话前分别验证，失败返回空对象并设置 `error`。
- `ServerGamePorts::First` 和 `Last` 同为零表示尚未配置。保存和开局要求 1–65535 的升序闭区间，剔除 `Excluded` 及 SSH 端口后还须有可用端口。见 `Module/ServerManager/GamePorts.cpp` 的 `CompileGamePorts`。`RemotePlaySnapshot::DirectIPv4` 和 `Port` 只在 `RemotePlayPhase::Ready` 读取，表示客户端连接的 IPv4 和远端游戏端口。

`LocalTcp.h` 第 48、50 行保留两条公开签名。这里是受信测试网络的明文 TCP。

```text
bool Foundation::LocalTcp::ListenDirect(std::string_view numericIpv4, std::uint16_t port, std::uint32_t maxPeers)
bool Foundation::LocalTcp::ConnectDirect(std::string_view numericIpv4, std::uint16_t port)
```

开发版监听可用端口 0 让系统分配，`maxPeers` 为 1–32。指定单播地址绑定失败不会重试通配地址。Linux 的 `ListenDirect` 在绑定前设置 `SO_REUSEADDR`，普通 `Listen` 保持回环策略。连接目标须为单播地址和非零端口。同步失败返回 `false`，通过 `LastError()` 取原因。连接请求被接受后仍要在所属线程驱动 `Pump()` 并用 `Poll()` 等待 `Connected`，异步失败看事件的 `Error`。同一线程负责关闭和销毁。

实际使用见 `GameSproutPlayer/Replication/LocalReplication.cpp` 第 264–267 行。若只更新默认监听地址却沿用发布版 LocalTcp，显式传入通配地址会走绑定失败分支。

```cpp
const bool listening = directIPv4.empty() ? state.Tcp.Listen(launch.Port, MaxSeats)
                                         : state.Tcp.ListenDirect(directIPv4, launch.Port, MaxSeats);
if (!listening)
    return {ServerHostState::Failed, 0, "bind", "REPLICATION_BIND_FAILED"};
```

### Player Host 的版本号相同，允许的启动场景有变化

`ClientHostApi.h` 第 45–55、82 行的 `GameSproutHost::ClientHostABIVersion` 仍为 2，`GameSproutHost::ClientHostLaunch::Host` 仍为 `std::string_view`。非 `127.0.0.1` 的目标须用 TCP 和 Framework 复制。自定义 Host 仍只能收到 `127.0.0.1`，不符合条件时在 `Resolve` 阶段报错。

`GameSproutHost::ClientHostAPI::Start` 的声明仍为 `void (*Start)(GameSproutRuntime::IGameSproutRuntime*, const ClientHostLaunch&, void*& state, ClientHostStatus&) noexcept = nullptr;`。见 `GameSproutPlayer/Client/LocalMultiplayer.cpp` 第 71、89、130 行的检查与 `_Api->Start(&runtime, launch, _State, status);`。回调在 Runtime 所属线程串行执行，启动字符串只借用到 `Start` 返回，需要留存就复制。进入过 `Start` 即使失败或状态为空也须在卸载前配对一次 `Stop`。

### 构建与版本复用

`IBuildSetting.h` 第 58、100 行将 `HarmonySigningMode::Environment` 替换为 `HarmonySigningMode::ProjectLocal`，并修改 `HarmonyLocalBuildSettings::SigningMode` 的默认值。当前枚举是 `enum class HarmonySigningMode { ProjectLocal, Unsigned, ConfigurationFile };`。项目本机模式从 `UserSettings/PlayerExport.json` 的 `HarmonyOS.signing-config` 读绝对路径。未提供时可生成未签名 HAP，真机运行需要签名。显式文件模式缺路径会阻止构建。见 `Module/BuildSetting/HarmonyBuildEnvironment.cpp` 第 123–128、252–278 行。示例和文档中不要记录签名材料。

Windows 本机联调有两个可选扩展。下列声明摘自 `IBuildSetting.h` 第 186–193 行和 `IGameVersions.h` 第 50–56 行，都在全局命名空间。

```cpp
using TryReusePlay = std::function<bool(const std::string& key, bool& hit, std::string& error)>;
using ReusablePlayBuild = std::function<bool(const std::string& stagingRoot,
    const std::function<bool()>& cancelled, const TryReusePlay& reuse, std::string& error)>;
class IReusableLocalPlay {
public:
    virtual ~IReusableLocalPlay() = default;
    virtual bool PrepareReusableLocalPlay(int clientCount, ReusablePlayBuild& out, std::string& error) = 0;
};

class ILocalPlayVersionStore {
public:
    virtual ~ILocalPlayVersionStore() = default;
    virtual bool TryReuseLocal(const std::string& id, const std::string& stagingRoot,
                               const std::function<bool()>& cancelled, GameVersionInfo& out,
                               bool& hit, std::string& error) = 0;
};
```

1. 编辑器线程通过 `dynamic_cast` 查询两项能力。`IReusableLocalPlay::PrepareReusableLocalPlay` 接收 1–32 个客户端，先清空 `out`。工程服务未就绪、构建忙或仍在播放时返回 `false` 并填写 `error`。缺扩展时可走原来的 `IBuildSetting::PrepareLocalPlay`。见 `Module/BuildSetting/BuildInputs.cpp` 第 94–136 行。
2. 调用方持有独占的空暂存目录，在工作线程调用一次返回的构建函数。`reuse` 仅在该次同步调用中借用。回调返回 `true` 且 `hit == false` 时应留空暂存目录供正常构建。任务结束前保持资源管线和编译器有效。
3. `ILocalPlayVersionStore::TryReuseLocal` 针对已有的一对本机包重新核验清单。版本未命中时可以成功返回且不动原树，由调用方清理再构建。无效 ID、取消或清单损坏返回 `false`。命中时核对原版本号并持有新 `GameVersionInfo::Lease` 至游戏结束。见 `Module/GameVersions/VersionStore.cpp` 第 31–40 行及 `VersionTransfer.cpp` 第 111–126 行。

调用点摘自 `Module/MultiplayerSession/MultiplayerSession.cpp` 第 237–240 行和 `SessionPackages.cpp` 第 105 行，分别位于准备阶段和工作线程。

```cpp
auto* reusable = dynamic_cast<IReusableLocalPlay*>(_BuildSetting);
if (reusable && dynamic_cast<ILocalPlayVersionStore*>(source.Store.get())) {
    prepared = reusable->PrepareReusableLocalPlay(initial.Config.ClientCount, source.Reusable, error)
        && source.Reusable;
}
```

```cpp
if (moved && !catalog->TryReuseLocal(id, Root().toStdString(), cancelled, version, hit, error)) return false;
```

### 崩溃文件配置

`XDumper.hpp` 第 16–30 行新增 `FoundationUtils::DumpSettings final`，其中 `ArtifactRoot`、`RunId`、`Generation` 均为默认值为 `nullptr` 的 `const char*`。在 `FoundationUtils::XDumper::GetInstance` 原条目合并两条声明。

```cpp
static XDumper& GetInstance();
static XDumper& GetInstance(const DumpSettings& settings);
```

首次调用确定单例配置，工作线程启动前完成。UTF-8 字符串仅在首次初始化时借用，调用方不释放返回的单例。无参入口传入空配置，默认根目录为 `Dump`，运行标识和代次分别为 `unmanaged`、`unknown`。后续传参不会重新配置。`FoundationUtils::XDumper::SetDumpFilename` 的签名仍为 `void SetDumpFilename(const char* dumpName);`。空指针或空字符串不生效，Windows 已显式配置根目录时只取文件名。该方法不返回写盘成功状态。

`Foundation/Tests/DumpSettings/Checks.cpp` 第 7–10 行验证单例身份。

```cpp
using namespace FoundationUtils;
const DumpSettings settings{"local dumps", "run/id", "42"};
auto& dumper = configured ? XDumper::GetInstance(settings) : XDumper::GetInstance();
if (&dumper != &XDumper::GetInstance({"other", "other", "other"})) return 2;
```

## 覆盖范围和复核方式

| 归属 | 头文件数 | 计入路径 |
| --- | ---: | --- |
| Foundation | 44 | `Foundation/FoundationApi/`、`Foundation/Utils/` 顶层自有 `.hpp`（去除两个 SafeString 平台实现）、`Foundation/LocalTcp/include/` |
| GRHI、GPhysics | 2、1 | `GRHI/GRHIApi/`、`GPhysics/GPhysics.h` |
| Runtime、Framework、Player Host | 53、7、2 | 各自的 `Api/`，Runtime 排除 `Internal/` |
| Editor、Module、View | 1、52、39 | `GameSproutEditor/Api/`、`Module/Interface/`、`View/Interface/` |

按头文件计数，一个头可含多个类型和方法。全量扫描另外覆盖引擎目录下的共享实现、资源格式、工具、测试和第三方头，用于发现范围外改动。它们不计入 201 个接口头。正式 `TestProjects`、独立 Hosting、游戏资源和构建产物不在此基线。只读源码核对不证明二进制兼容性、运行行为或各域录入完整率。

另外检查了头文件以外的调用变化，供相应条目的维护者复核。

- `GameSproutAgent/DocumentationQuery.cpp` 的本地文档查询从环境配置改为应用旁的 `GameSproutDocs.json` 或一次 `--docs-config=<绝对路径>`。配置异常时报告查询失败。
- `Module/DeveloperBridge/DeveloperBridge.cpp` 与 `Tools/Developer/mcp_server.py` 使用同一私有会话文件，编辑器参数为 `--developer-bridge=<绝对路径>`，工具参数为 `--project <工程路径> --editor <会话文件路径>`。旧版布尔开关不能直接沿用。无有效配置时桥接不启动。
- `GameSproutRuntime/CMakeLists.txt` 的蒙皮包围盒工作线程数改用构建选项 `GAMESPROUT_RUNTIME_SKIN_WORKERS`（`AUTO`、`0`、`2`、`4`）。`Tools/FrameTimingOptions.h` 以 Windows 进程选项 `--frame-timing=<绝对文件前缀>` 控制计时。以上项目不新增 C++ 接口条目。

### 只读重跑

从文档站根目录运行 [compare.py](../../tools/domains/release-baseline/compare.py)。需要 Python 3.10+ 和支持 `--no-lazy-fetch` 的 Git。可选的 `--clang` 通过本站 [foundation.py](../../tools/foundation.py) 提取两边工作区的 Foundation 声明。

```powershell
$release = 'D:/sanguo_engine'
$dev = 'D:/Github/GameSprout'
python -B -X utf8 tools/domains/release-baseline/compare.py --release $release --dev $dev --all --clang clang++
```

- 默认读取两个仓库各自的 `HEAD` 及其工作区。加 `--release-rev abefa773 --dev-rev d3037a19` 可固定两份提交，工作区仍取实况。工作区枚举 Git 已跟踪和未忽略的未跟踪文件，按磁盘内容读取，跳过已删除文件。工具不切换版本、不拉取、不更新索引。
- 接口头摘要按相对 `GameSprout/` 的路径排序，逐项输入 UTF-8 路径、零字节、CRLF 归一为 LF 的内容、零字节。保留注释和空白。`+`、`-`、`~` 表示新增、删除、修改。退出码 0 表示完成比对，差异数量看输出。无 `--all` 时只展开接口头差异。
- 另按开发仓 `Tools/Developer/sdk_index.py` 的 `sdk_hash` 规则，先 Runtime 后 Player，包含 4 个 Runtime 内部头，使用仓库相对路径。两边提交的 SDK 摘要均为 `97229f6f677bd374e42e48bd4329bc9566914c1086db8aff374ea1f89185c0a4`，两边工作区均为 `6097b100c6421774fcb212317355340f660b8080d87a4454a16d1b5792f1a6b9`。仅 `ClientHostApi.h` 的注释变动就会改变此摘要。
- 本次 Clang 提取两边工作区 Foundation 各 741 个符号组、779 条声明，忽略行号后差异为 0。另用 Clang C++20 对两边的 6 个头执行语法检查和关键签名、版本、地址校验的编译期断言，均通过。未运行联机、出包或崩溃测试。

定位具体改动时，先用工作区差异确定路径，再对照发布提交。以下命令不修改文件，`git diff --no-index` 在有差异时返回 1。

```powershell
$p = 'GameSprout/Module/Interface/IServerManager.h'
git --no-optional-locks -C $release show "abefa773:$p"
git --no-optional-locks diff --no-index --ignore-cr-at-eol -- "$release/$p" "$dev/$p"
git --no-optional-locks -C "$dev/GameSprout/Foundation" diff HEAD -- LocalTcp/include/Foundation/LocalTcp.h Utils/XDumper.hpp
```
