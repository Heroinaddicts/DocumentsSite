# TrainingField2 脚本 API 验证

左键点地一次，角色应走向目标。按住方向键会接管移动，松键或失焦应停下。联机时，第二名玩家可以看到第一名玩家移动，但不能替他改目标或叫停。**先看命令分发结果，再看固定步的实际位移，最后核对模型和相机。** `Submitted` 只表示本机已提交命令，角色仍可能在墙前停下。

本文面向接入脚本的项目作者，也给 Framework 和 Runtime 的接口维护者提供复核用例。`MoveTo` 在世界 XZ 平面沿直线接近目标，Y 由物理与项目运动器决定。遇墙需要绕行时，项目应先规划可达路点。

## 先复现最后一步

下面是与训练场相同速度的独立 C++20 示例。把代码保存为 `example.cpp`，把开发仓的 `GameSprout/GameSproutFramework/Api` 和 `GameSprout/GameSproutRuntime/Api` 加到包含路径。只需头文件，无需创建场景或连接服务器。

```cpp
#include <GameSproutFramework/Players.h>
#include <cmath>
#include <iostream>

int main() {
    using namespace GameSproutFramework;
    PlayerMotion pose{};
    pose.Position = {10.0, 2.0, 20.0};
    pose.Velocity.Y = -1.f;
    PlayerInput input{};
    input.MoveTarget = GameSproutRuntime::WorldPoint{10.015, 9.0, 20.0};
    const MovementSettings settings{.Speed = 1.8f / 1.4f};
    constexpr float dt = 1.f / 60.f;

    const auto step = CharacterMovement::Resolve(pose, input, dt, settings);
    if (step.Status != MovementStatus::Moving ||
        std::abs(step.Velocity.X - .9f) > .0001f || step.Velocity.Y != -1.f ||
        step.Velocity.Z != 0.f || !step.Target || step.Input.MoveTarget) return 1;

    pose.Position.X = 10.015;
    if (CharacterMovement::Resolve(pose, input, dt, settings).Status !=
        MovementStatus::Arrived) return 2;
    if (CharacterMovement::Resolve(pose, input, 0.f, settings).Status !=
        MovementStatus::Invalid) return 3;
    std::cout << step.Velocity.X << " " << step.Velocity.Y << " " << step.Velocity.Z << '\n';
}
```

预期退出码为 0，输出 `0.9 -1 0`，单位为米每秒。还差 1.5 厘米时，最后一步水平速度降到 `0.015 × 60`，竖直速度保持原值。第二次只修改 X，目标与当前位置仍有 7 米高度差，结果仍为 `Arrived`。第三次传入零步长得到 `Invalid`。`Resolve` 只计算建议值，不能据此认定胶囊已经移动或目标可达。

## 在场景里追踪一次点击

以下项目路径从发布仓 `TestProjects/Sanguo/` 起算。开发仓提供公开头文件，项目示例和测试使用发布仓源码。

| 核对位置 | 场景中的实际配置 |
| --- | --- |
| `Assets/Scenes/TrainingField2.scene` | `Gameplay/Player` 的文件 ID 为 `235972`，挂动态刚体、Y 轴胶囊和下面两个脚本。胶囊高 1.76 米、半径 0.32 米 |
| `Assets/Scripts/ThirdPersonWalker.h` | 继承 `GameSproutFramework::ClientScript<>`。相机对象 `15`、`Visual` 对象 `235977`、动画器组件 `236180`。待机、走路和两组起跳、腾空、落地共 8 个片段引用 |
| `Assets/Scripts/TrainingAuthority.h` | 继承 `GameSproutFramework::ServerScript<>`。两端的场景字段 `WalkSpeed` 均约为 1.285714 米每秒，`InitialYawDegrees` 均为 19.194 度 |

文件 ID 用于装配场景。脚本在 Runtime 所属线程的当前回调中取 `Players()` 和 `Self()`。前者返回对应执行域的玩家视图，后者返回当前脚本宿主的运行时对象 ID。不要把视图、输入引用或临时查询的对象指针存到下次回调。每个角色分别持有 `CharacterMovement`、项目运动状态和表现偏移。跨进程比较世界、席位、入席代次及控制代次，各进程内部再用对象 ID 定位角色。

### 1. 确定谁能控制谁

| 模式与对象 | 应观察到的身份 | 验证方法 |
| --- | --- | --- |
| 单机的 `Player` | `Local` | `Players()` 没有网络服务时仍可发出本地命令。`TrainingAuthority::OnInitialized` 检查执行域后跳过生成，场景原刚体只驱动一次 |
| 服务器的 `Player N` | `Authority` | `TrainingAuthority.cpp:21–109` 为在线席位创建胶囊并调用 `GrantControl`。新对象尚未挂树时，返回真表示已接受请求。生成当步跳过模拟，后续核对控制者和控制代次 |
| 本机的 `Player` | `AutonomousProxy` | `ThirdPersonWalker.cpp:284–295,326–374` 在采集输入前检查 `HasControl` 与 `Latest`。两者都成功才按权威位置和速度初始化并调用 `BindPresentation`。每个控制代次只初始化一次，解绑后需要重新绑定 |
| 客户端看到的 `Player N` | `SimulatedProxy` | 每名对方角色有独立的模型和动态胶囊。对该根调用 `MoveTo` 和 `Stop` 都应返回 `Denied`，仍可在固定步按权威意图模拟 |
| 未准入或未绑定的根 | `Pending` | 对有效却尚未绑定的根提交输入得到 `Pending`，不能执行本地处理器。挂树前的临时表现根也须等待 |
| 已销毁的根 | `Invalid` | 旧 ID 再次查询或分发均应失效。换人后不能通过旧玩家句柄取得新玩家状态 |

`Find` 接收席位 1 至 32，缺席得到空句柄。`Latest` 返回假时跳过本次初始化，不使用输出。就算席位相同，也要检查 `PlayerHandle::Generation`。同一玩家撤权再授予时，还要检查 `ControlGeneration`。任一代次变化都需要丢弃旧目标、跳跃阶段和表现残差。`Owner` 与控制权分别判断。

### 2. 从指针位置得到世界目标

`ThirdPersonWalker.cpp:140–222` 先处理焦点和按键，再处理点击。下列片段均摘自该脚本，依赖其成员与当前回调上下文。脚本使用 `GameSproutRuntime` 和 `GameSproutFramework` 两个命名空间。

1. 在 `EarlyUpdate` 中用 `GetInputState()` 读取按键。WASD 按相机偏航转成归一化世界方向。方向有效时立即调用 `Move` 并返回，同帧点击不抢占方向键。空格用 `Pressed`，连续按住只产生一次起跳请求。
2. 右键未按住、左键刚按下且指针未被 UI 捕获时，取鼠标按下事件的位置。先检查点击是否在 `ContentRect` 内，排除黑边。训练场把指针位置和内容矩形一起用作宿主局部逻辑坐标，`Viewport::TryScreenToNdc` 按比例换算，不执行 DPI 转换，也不裁去黑边。若按物理像素调用，应同时转换点和矩形。主相机必须与脚本绑定相机相同，投影宽高比取 `RenderSize.X / RenderSize.Y`。
3. 用显示视图矩阵的逆矩阵还原近、远裁剪面上的点。以近点为起点，把两点差向量归一化，射程取原向量长度。选用物理查询，沿用角色自身的忽略列表，并和相机可见层取交集。

```cpp
    PhysicsRaycastHit hit;
    std::string error;
    auto query = _Model.Motor.Query;
    query.CollisionMask &= settings.CullingMask;
    if (runtime->Raycast(scene, {origin, direction}, span.Length(), hit, query, error) && hit.Normal.Y >= .64f)
        MoveTo(hit.Position);
```

这里的 `settings` 是相机设置，`origin`、`direction` 和 `span` 由上一步算出。`Raycast` 为假时不读命中结果。无命中时错误文本可为空，场景无效、方向为零或距离非正等查询错误可查 `error`。法线门槛 `0.64` 是训练场规则。越界、未命中或坡面不合格都不会下达新目标。

```cpp
InputDispatchResult ThirdPersonWalker::MoveTo(WorldPoint target) {
    const auto result = _Model.Movement.MoveTo(Players(), Self(), target);
    if (result == InputDispatchResult::Executed || result == InputDispatchResult::Submitted)
        _KeyboardMoving = false;
    return result;
}
```

`ThirdPersonWalker.cpp:126–138` 的 `Stop()` 使用相同的结果判断。`Executed` 表示同步执行，`Submitted` 表示向本机受控通道提交。方向与目标互斥，目标各分量必须有限。有效控制者提交非法输入可得到 `InvalidInput`。直接使用 `PlayerView::DispatchInput` 走本地或权威执行时还须传同步处理器，否则返回 `MissingHandler`。观察者无权驱动，暂停或释放期间也不能执行新动作。

**不要每个空闲帧都调用 `Stop()`。** 只在手动移动刚结束时调用一次。失焦要清除待处理的点击与跳跃，并释放自己锁定的鼠标。即使同帧重新获得焦点，也先处理 `FocusLostThisFrame`，再接受新的输入。

### 3. 每个固定步计算一次运动

`ThirdPersonWalker.cpp:224–264` 在 `FixedUpdate` 中逐个模拟本机和远端胶囊。下面摘录 `Simulate` 中取得启用刚体后的部分。`root` 是本世界中的角色根，`model` 是该角色自己的状态，`seconds` 是固定步长。

```cpp
    const auto players = Players();
    const MovementSettings settings{.Speed = WalkSpeed, .SupportObject = model.Motor.SupportObject};
    const auto origin = root->GetTransform()->GetWorldMatrix().Translation();
    const auto step = model.Movement.FixedUpdate(players, root->GetInstanceID(), seconds, settings);
    if (step.Status == MovementStatus::Invalid) {
        model.Correction.Reset();
        model.Motor.ReleaseDrive(body);
        return;
    }
    if (step.Correction) model.Motor.Restore(model.RootID, *step.Correction);
```

- `FixedUpdate` 需要处于有效脚本的固定步内，步长和速度必须是正的有限数值。失效时按上方分支清理。训练场使用自定义运动器，同一对象同一步不要再调用 `Drive` 或重复消费输入。
- `TrainingMotor.cpp:21–46,153–226` 使用 `step.Velocity` 的 X、Z，结合地面、台阶和移动支撑计算 Y，最后调用 `SetLinearVelocity`。把方向重新归一化再乘全速会丢失最后一步的限速。跳跃由落地条件和按下沿触发，预备约 0.20 秒后仍在地面才给出 4.2 米每秒的起跳速度。这两个数值由项目定义。
- `TrainingAuthority.cpp:76–109` 检查玩家与控制代次，在服务器用自己的 `WalkSpeed` 和支撑物 ID 计算固定步。`SetMotion` 提交朝向与动作，位置及线速度由框架在成功物理步后采集。提交返回假不能视作已发布。`Latest` 是最近的权威快照，观察连续运动要读运行对象的变换。
- `MovementSettings` 默认到达半径为 0.01 米。目标持续没有足够进展时，默认 0.5 秒后可得到 `Blocked`，设置 `BlockedSeconds = 0` 会关闭进度超时。`MovementStep::Target` 保留本步目标，`Input.Wish` 是解算后的水平意图。用 `PlayerMotion::MoveResult` 核对权威终态。项目的 `Training::Blocked` 是动作中的接触标志，不能代替目标终态。

### 4. 分开观察胶囊、模型和相机

| 阶段 | 观察点与失败处理 |
| --- | --- |
| 固定步 | `GetWorldMatrix` 读取物理根。`step.CorrectedPosition` 表示本步实际应用的位置校正，`step.Correction` 还要求恢复运动阶段，`step.CorrectionBlocked` 表示扫掠限制或拒绝了校正。不要把权威坐标再直接写一次 |
| `Update` | `ThirdPersonWalker.cpp:376–418` 读取 `GetPresentationWorldMatrix`。`CorrectionOffset::Record` 在固定步使用校正前的位置，`Advance` 每个显示帧只调用一次。默认用 0.15 秒消除水平偏差，默认距离上限 1 米。路径不安全、失焦、换控或搭乘平台时清掉残差。只有模型和镜头使用偏移 |
| 切换动作 | `ThirdPersonWalker.cpp:94–116,266–282` 使用 `RootMotionMode::ExtractOnly`。片段引用有效且改变时调用 `PlayClip`，成功才更新播放缓存。待机、走路和空中循环，起跳、落地各播一次。只看到位置变化不能证明动画正确 |
| `LateUpdate` | `ThirdPersonWalker.cpp:420–460` 相机复用本机模型的同一份 `ViewOffset`。从关注点向后做遮挡检测，必要时缩短 3.8 米的跟随距离，再调用 `LookAt`。脚步效果按各自角色更新 |
| `OnRelease` | `ThirdPersonWalker.cpp:462–482` 解除表现绑定、移除远端模型、释放脚步效果并恢复模板与鼠标。`TrainingAuthority.cpp:113–125` 先核对 `ControlledObject`，仍是自己的模拟体才撤权，随后销毁本局模拟体。旧回调视图不可再用 |

跨脚本触发目标移动时，参考 `Tools/TrainingNetwork/Processes/TrainingProbe.cpp:145–171`。测试探针在 Runtime 所属线程借用本次有效的 `ThirdPersonWalker`，通过 `IScriptDispatcher::InvokeScript` 同步进入它自己的回调再调用 `MoveTo` 或 `Stop`。先检查调度是否成功及错误文本，再检查命令的返回值。外部调度不提供固定步上下文。

## 可复验的结果

**2026-12-17，Windows ARM64 Release。** 开发仓 `d3037a19`，发布仓 `abefa773`。训练场代码取自发布仓，核对了两个仓库中 Framework 实现和 Runtime 公开头文件在本例所用版本的一致性。运行时 DLL 取自开发仓 `Bin/PlayerTemplate/Windows` 的独立副本，`GameSproutRuntime.dll` 的 SHA-256 前缀为 `1516356C9E66`。

`Tools/TrainingNetwork/TrainingFieldChecks.cpp` 使用真实 Runtime、训练场脚本与简化骨架。多人用例在同一个测试进程内分别建立服务器世界和客户端世界。地形用例读取训练场出生区的 `Ground_3_3.mesh`。完整场景共 2,321 个对象，本轮只静态核对了角色相关的绑定。

| 用例 | 通过标准 | 本次观测 |
| --- | --- | --- |
| `GroundMovement` | 点击后无固定步的帧位移小于 1 毫米。到达误差小于 1.5 厘米，方向键可接管。黑边或无命中点击不启动移动 | 到达误差 1.75 毫米，A 键接管后向左移动 0.237 米 |
| `ObjectInput` 和 `Players` | 对方无权操作。撤权再授予后旧输入失效，同席换人后旧模拟体和旧远端模型失效 | 同一玩家控制代次从 1 到 3。另测腾空中同席换人，旧模拟体与远端模型均消失 |
| `NetworkMovement` | 双方独立移动，远端移动和停止均被拒绝。服务器到达误差小于 1.5 厘米，停止漂移小于 1 毫米 | 服务器到达误差 1.65 毫米，停止和失焦漂移均为 0 |
| `NetworkMovement` 的服务器专属墙 | 服务器向前移动 0.33 米，允许偏差小于 2 厘米。两端与服务器的水平误差均小于 5 厘米，终态为 `Blocked` | 实际移动 0.33 米，本机与观察端误差分别约 2.60 和 0.62 厘米 |
| `StateMovement` | 每秒 60 步，持续 625 步。每个客户端只产生 1 个非空输入帧，各自接收不超过 5 个非空状态帧 | 两端各发 1 帧，各收 4 帧。在相对第 300、600 步校验，保留 2 厘米小偏差，修正 18 厘米偏差。这里只数应用帧 |
| `DisplayCorrection` | 引入 0.5 米横向偏差，胶囊先校正，模型在 9 帧内收敛，相机与模型的横向位移差小于 1 毫米 | 最大单帧横向回移约 5.56 厘米 |
| `DelayedWallJump` | 延迟 7、8、9 步分别检查，三端各起跳一次。两端动画均按前跳、空中、落地、待机播放 | 每组各一次，高度约 0.756 米，未观察到重复起跳 |

### 如何重跑

从发布仓根目录执行。`$bin` 指向同一版本、同一架构的开发仓 `Bin` 目录，下例使用 Windows ARM64。检查每条命令的退出码，结束后核对并清理本次独占的 `$work` 临时目录。

```powershell
$tools = 'TestProjects/Sanguo/Tools/TrainingNetwork'
$work = Join-Path $env:TEMP ("TrainingField-" + [guid]::NewGuid().ToString("N"))
$build = Join-Path $work 'build'
$runtime = Join-Path $work 'sdk'
$compiler = Join-Path $bin 'Tools/GameSproutScriptBuild.exe'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null
foreach ($name in 'GameSproutRuntime.dll', 'GRHI.dll', 'SDL3.dll') {
    Copy-Item -LiteralPath "$bin/PlayerTemplate/Windows/$name" -Destination $runtime
}
cmake -S $tools -B $build -A ARM64 "-DRUNTIME_BIN=$runtime"
cmake --build $build --config Release
ctest --test-dir $build -C Release --no-tests=error --output-on-failure -V
python -B -u "$tools/Processes/run.py" --compile-only --compiler $compiler
python -B -m unittest discover -s "$tools/Processes" -p test_moveto.py -v
python -B -m unittest discover -s "$tools/Processes" -p test_bindings.py -v
```

本次独立示例退出码为 0。`Sanguo.TrainingStandalone` 和 `Sanguo.TrainingPlayers` 两项 CTest 通过。隔离编译生成 `GameLogic.dll`，两组 Python 记录校验测试分别通过 11 项和 5 项。`--compile-only` 只构建临时脚本包。真实一服两客进程、画面、声音及脚步粒子效果本轮未验收。完整联调的依赖与命令见发布仓 `Tools/TrainingNetwork/README.md` 和 `Tools/TrainingNetwork/Processes/README.md`。

## 文档收录复核

**2026-12-17，41 个方法均在站点源目录中找到唯一对应的 C++ 条目，41 段原文示例均编译通过。** 本轮核对 `Documents/GameSprout/Framework/` 和 `Documents/GameSprout/Runtime/` 的源 JSON。发布索引另行复核。

| 方法组 | 匹配的源条目 | 编译通过的示例 |
| --- | ---: | ---: |
| `PlayerView`、`ServerPlayers`、`ClientPlayers` | 13 / 13 | 13 / 13 |
| `CharacterMovement`、`CorrectionOffset` | 9 / 9 | 9 / 9 |
| Runtime 的脚本、输入、场景、数学、相机、物理和动画接口 | 19 / 19 | 19 / 19 |

按完整符号查找，逐项比对 `api["C++"]` 的头文件、源码相对路径、声明起始行和签名。核对范围包括 68 个形参的位置、类型、名称、默认值及 41 个返回类型。检查了每个示例的调用对象和上下文，也将清单中的调用位置对回项目源码或本页示例。

每个 `example` 独立编译为一个目标文件，使用 Windows ARM64、MSVC 19.52、C++20、Release。以下是复核时使用的上下文。

- Framework 的 22 段示例放在各自的派生脚本成员函数内，包含 `<GameSproutFramework/Scripts.h>` 并引入 `GameSproutFramework` 和 `GameSproutRuntime`。`ServerPlayers` 用 `ServerScript<>`，其他片段用 `ClientScript<>`。按需提供玩家句柄 `player` 或 `driver`、预期控制代次 `expected`、根对象 ID `rootID`、秒数 `dt` 或 `deltaSeconds`、刚体引用 `body`，以及成员 `CharacterMovement movement` 和 `CorrectionOffset offset`。
- Runtime 的 19 段示例各自保留原有包含指令和函数定义，直接编译。`Raycast` 核对的是输出 `PhysicsRaycastHit` 的物理查询方法，`InvokeScript` 取脚本调度器的同步方法。方法同名时按完整类名区分。
- 以上结果覆盖示例的编译。另行执行了本页的 `Resolve` 示例，输出 `0.9 -1 0`。运行中的角色行为见前面的小场景测试记录。

## 供接口文档复核的调用清单

下表列出 **22 个 Framework 方法和 19 个 Runtime 方法**。每行的「源 JSON」直接打开该方法的正式源文件。调用位置默认位于发布仓 `TestProjects/Sanguo/Assets/Scripts/`。`TrainingProbe.cpp` 位于 `TestProjects/Sanguo/Tools/TrainingNetwork/Processes/`，用于测试输入分发及跨脚本调用。`Resolve` 的直接调用见本页 `example.cpp` 第 15 行，项目脚本通过 `CharacterMovement::FixedUpdate` 使用它。

- Framework 的头文件路径相对于 `GameSprout/GameSproutFramework/Api/`。脚本包含 `<GameSproutFramework/Scripts.h>`。`Players()` 和 `Self()` 是派生脚本可用的受保护成员，见 `GameSproutFramework/Scripts.h:203–204`。表中 `Players.h` 的包含路径为 `GameSproutFramework/Players.h`。
- Runtime 的头文件路径相对于 `GameSprout/GameSproutRuntime/Api/`。`CharacterMovement` 中的 `ID`、`Point` 分别代表 `std::uint64_t`、`GameSproutRuntime::WorldPoint`，`CorrectionOffset` 的 `Delta` 代表 `GameSproutRuntime::Vector3d`。调用方使用公开类型构造参数。
- 签名保留形参顺序、默认值和限定符，省略内联函数体。后续发布核对可用完整符号在清单中按 `languages["C++"].symbol` 查找，核实 `file` 与本表的链接指向同一份 JSON。详见[站点录入规范](../多会话录入规范.md)。

### GameSproutFramework

| 完整符号 | 头文件与行号 | 头文件签名 | 源条目与调用位置 |
| --- | --- | --- | --- |
| `GameSproutFramework::PlayerView::Identity` | `Players.h:339` | `NetworkIdentity Identity(std::uint64_t object) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/PlayerView~3A~3AIdentity.json) · `TrainingAuthority.cpp:78` |
| `GameSproutFramework::PlayerView::DispatchInput` | `Players.h:360` | `InputDispatchResult DispatchInput(std::uint64_t object, PlayerInput input, const std::function<void(const PlayerInput&)>& execute = {}) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/PlayerView~3A~3ADispatchInput.json) · `TrainingProbe.cpp:31` |
| `GameSproutFramework::PlayerView::Find` | `Players.h:385` | `PlayerHandle Find(std::uint64_t seat) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/PlayerView~3A~3AFind.json) · `ThirdPersonWalker.cpp:355` |
| `GameSproutFramework::PlayerView::HasControl` | `Players.h:389` | `bool HasControl(PlayerHandle player) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/PlayerView~3A~3AHasControl.json) · `ThirdPersonWalker.cpp:343` |
| `GameSproutFramework::PlayerView::ControlGeneration` | `Players.h:393` | `std::uint64_t ControlGeneration(PlayerHandle player) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/PlayerView~3A~3AControlGeneration.json) · `ThirdPersonWalker.cpp:329` |
| `GameSproutFramework::PlayerView::Latest` | `Players.h:403` | `bool Latest(PlayerHandle player, PlayerMotion& out) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/PlayerView~3A~3ALatest.json) · `ThirdPersonWalker.cpp:343` |
| `GameSproutFramework::ServerPlayers::GrantControl` | `Players.h:412` | `bool GrantControl(PlayerHandle player, std::uint64_t object) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/ServerPlayers~3A~3AGrantControl.json) · `TrainingAuthority.cpp:42` |
| `GameSproutFramework::ServerPlayers::RevokeControl` | `Players.h:416` | `bool RevokeControl(PlayerHandle player) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/ServerPlayers~3A~3ARevokeControl.json) · `TrainingAuthority.cpp:118` |
| `GameSproutFramework::ServerPlayers::ControlledObject` | `Players.h:420` | `std::uint64_t ControlledObject(PlayerHandle player) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/ServerPlayers~3A~3AControlledObject.json) · `TrainingAuthority.cpp:117` |
| `GameSproutFramework::ServerPlayers::SetMotion` | `Players.h:430` | `bool SetMotion(PlayerHandle player, std::uint64_t object, float yawDegrees, std::uint32_t action) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/ServerPlayers~3A~3ASetMotion.json) · `TrainingAuthority.cpp:109` |
| `GameSproutFramework::ClientPlayers::Local` | `Players.h:439` | `PlayerHandle Local() const` | [源 JSON](../../Documents/GameSprout/Framework/Players/ClientPlayers~3A~3ALocal.json) · `ThirdPersonWalker.cpp:328` |
| `GameSproutFramework::ClientPlayers::BindPresentation` | `Players.h:445` | `bool BindPresentation(PlayerHandle player, std::uint64_t object) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/ClientPlayers~3A~3ABindPresentation.json) · `ThirdPersonWalker.cpp:288` |
| `GameSproutFramework::ClientPlayers::UnbindPresentation` | `Players.h:449` | `bool UnbindPresentation(PlayerHandle player, std::uint64_t object) const` | [源 JSON](../../Documents/GameSprout/Framework/Players/ClientPlayers~3A~3AUnbindPresentation.json) · `ThirdPersonWalker.cpp:319` |
| `GameSproutFramework::CharacterMovement::Reset` | `Players.h:509` | `void Reset() noexcept` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CharacterMovement~3A~3AReset.json) · `ThirdPersonWalker.cpp:466` |
| `GameSproutFramework::CharacterMovement::Move` | `Players.h:511` | `InputDispatchResult Move(const PlayerView&, ID object, PlayerInput input);` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CharacterMovement~3A~3AMove.json) · `ThirdPersonWalker.cpp:209` |
| `GameSproutFramework::CharacterMovement::MoveTo` | `Players.h:512` | `InputDispatchResult MoveTo(const PlayerView& players, ID object, Point target)` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CharacterMovement~3A~3AMoveTo.json) · `ThirdPersonWalker.cpp:127` |
| `GameSproutFramework::CharacterMovement::Stop` | `Players.h:517` | `InputDispatchResult Stop(const PlayerView& players, ID object);` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CharacterMovement~3A~3AStop.json) · `ThirdPersonWalker.cpp:134` |
| `GameSproutFramework::CharacterMovement::FixedUpdate` | `Players.h:518` | `MovementStep FixedUpdate(const PlayerView&, ID object, float seconds, MovementSettings settings = {});` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CharacterMovement~3A~3AFixedUpdate.json) · `ThirdPersonWalker.cpp:233` |
| `GameSproutFramework::CharacterMovement::Resolve` | `Players.h:520` | `static MovementStep Resolve(PlayerMotion pose, PlayerInput input, float seconds, MovementSettings settings = {});` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CharacterMovement~3A~3AResolve.json) · `example.cpp:15` |
| `GameSproutFramework::CorrectionOffset::Reset` | `Players.h:158` | `void Reset() noexcept` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CorrectionOffset~3A~3AReset.json) · `ThirdPersonWalker.cpp:227` |
| `GameSproutFramework::CorrectionOffset::Record` | `Players.h:165` | `void Record(GameSproutRuntime::WorldPoint before, const MovementStep& step, float seconds = .15f, double maxDistance = 1.) noexcept` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CorrectionOffset~3A~3ARecord.json) · `ThirdPersonWalker.cpp:255` |
| `GameSproutFramework::CorrectionOffset::Advance` | `Players.h:183` | `[[nodiscard]] Delta Advance(const GameSproutRuntime::IRigidbodyComponent& body, float dt) noexcept` | [源 JSON](../../Documents/GameSprout/Framework/CharacterMovement/CorrectionOffset~3A~3AAdvance.json) · `ThirdPersonWalker.cpp:380` |

### GameSproutRuntime

| 完整符号 | 头文件与行号 | 头文件签名 | 源条目与调用位置 |
| --- | --- | --- | --- |
| `GameSproutRuntime::IGameSproutRuntime::GetScriptExecutionDomain` | `GameSproutRuntimeApi.h:684` | `virtual ScriptExecutionDomain GetScriptExecutionDomain() const` | [源 JSON](../../Documents/GameSprout/Runtime/Scripts/IGameSproutRuntime~3A~3AGetScriptExecutionDomain.json) · `ThirdPersonWalker.cpp:95` |
| `GameSproutRuntime::IGameSproutRuntime::GetInputState` | `GameSproutRuntimeApi.h:698` | `virtual const RuntimeInputState& GetInputState() const` | [源 JSON](../../Documents/GameSprout/Runtime/Input/IGameSproutRuntime~3A~3AGetInputState.json) · `ThirdPersonWalker.cpp:179` |
| `GameSproutRuntime::IGameSproutRuntime::GetInputViewportMetrics` | `GameSproutRuntimeApi.h:832` | `virtual RuntimeInputViewportMetrics GetInputViewportMetrics() const` | [源 JSON](../../Documents/GameSprout/Runtime/Input/IGameSproutRuntime~3A~3AGetInputViewportMetrics.json) · `ThirdPersonWalker.cpp:144` |
| `GameSproutRuntime::IGameSproutRuntime::GetUIPointerCapture` | `GameSproutRuntimeApi.h:846` | `virtual std::uint64_t GetUIPointerCapture(RuntimePointerId) const` | [源 JSON](../../Documents/GameSprout/Runtime/UI/IGameSproutRuntime~3A~3AGetUIPointerCapture.json) · `ThirdPersonWalker.cpp:217` |
| `GameSproutRuntime::IGameSproutRuntime::Raycast` | `GameSproutRuntimeApi.h:720` | `virtual bool Raycast(IScene*,const WorldRay&,double maxDistance,PhysicsRaycastHit&, const PhysicsQuerySettings&,std::string& error)` | [源 JSON](../../Documents/GameSprout/Runtime/Physics/IGameSproutRuntime~3A~3ARaycast.json) · `ThirdPersonWalker.cpp:171` |
| `GameSproutRuntime::IScriptDispatcher::InvokeScript` | `GameSproutRuntimeApi.h:545` | `virtual bool InvokeScript(const IScript* target, const std::function<void(IScript&)>& invoke, std::string& error) = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/Scripts/IScriptDispatcher~3A~3AInvokeScript.json) · `TrainingProbe.cpp:154` |
| `GameSproutRuntime::IGameObject::GetInstanceID` | `GameSproutRuntimeApi.h:160` | `virtual std::uint64_t GetInstanceID() const = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/World/IGameObject~3A~3AGetInstanceID.json) · `TrainingAuthority.cpp:39` |
| `GameSproutRuntime::IScene::GetMainCamera` | `GameSproutRuntimeApi.h:291` | `virtual ICameraComponent* GetMainCamera() const = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/World/IScene~3A~3AGetMainCamera.json) · `ThirdPersonWalker.cpp:142` |
| `GameSproutRuntime::ITransformComponent::GetWorldMatrix` | `GameSproutRuntimeApi.h:332` | `virtual Mat4d GetWorldMatrix() const = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/World/ITransformComponent~3A~3AGetWorldMatrix.json) · `ThirdPersonWalker.cpp:232` |
| `GameSproutRuntime::ITransformComponent::GetPresentationWorldMatrix` | `GameSproutRuntimeApi.h:335` | `virtual Mat4d GetPresentationWorldMatrix() const` | [源 JSON](../../Documents/GameSprout/Runtime/World/ITransformComponent~3A~3AGetPresentationWorldMatrix.json) · `ThirdPersonWalker.cpp:405` |
| `GameSproutRuntime::ICameraComponent::GetProjectionMatrix` | `GameSproutRuntimeApi.h:458` | `virtual bool GetProjectionMatrix(float aspect, Mat4& output) const = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/Rendering/ICameraComponent~3A~3AGetProjectionMatrix.json) · `ThirdPersonWalker.cpp:154` |
| `GameSproutRuntime::ICameraComponent::GetPresentationViewMatrix` | `GameSproutRuntimeApi.h:459` | `virtual bool GetPresentationViewMatrix(Mat4d& output) const` | [源 JSON](../../Documents/GameSprout/Runtime/Rendering/ICameraComponent~3A~3AGetPresentationViewMatrix.json) · `ThirdPersonWalker.cpp:153` |
| `GameSproutRuntime::ICameraComponent::LookAt` | `GameSproutRuntimeApi.h:462` | `bool LookAt(WorldPoint worldTarget, Vector3 worldUp = {0.0f, 1.0f, 0.0f})` | [源 JSON](../../Documents/GameSprout/Runtime/Rendering/ICameraComponent~3A~3ALookAt.json) · `ThirdPersonWalker.cpp:442` |
| `GameSproutRuntime::RuntimeInputState::GetKey` | `RuntimeInputApi.h:183` | `InputButtonState GetKey(InputKey key) const` | [源 JSON](../../Documents/GameSprout/Runtime/Input/RuntimeInputState~3A~3AGetKey.json) · `ThirdPersonWalker.cpp:205` |
| `GameSproutRuntime::RuntimeInputState::GetMouseButton` | `RuntimeInputApi.h:187` | `InputButtonState GetMouseButton(InputMouseButton button) const` | [源 JSON](../../Documents/GameSprout/Runtime/Input/RuntimeInputState~3A~3AGetMouseButton.json) · `ThirdPersonWalker.cpp:214` |
| `GameSproutRuntime::Viewport::TryScreenToNdc` | `Math/Viewport.h:17` | `bool TryScreenToNdc(Vector3 screen, Vector3& output) const` | [源 JSON](../../Documents/GameSprout/Runtime/Math/Viewport~3A~3ATryScreenToNdc.json) · `ThirdPersonWalker.cpp:152` |
| `GameSproutRuntime::IRigidbodyComponent::SetLinearVelocity` | `RuntimePhysicsApi.h:89` | `virtual bool SetLinearVelocity(Vector3) = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/Physics/IRigidbodyComponent~3A~3ASetLinearVelocity.json) · `TrainingMotor.cpp:215` |
| `GameSproutRuntime::IAnimatorComponent::SetRootMotionMode` | `RuntimeAnimationApi.h:36` | `virtual bool SetRootMotionMode(RootMotionMode) = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/Animation/IAnimatorComponent~3A~3ASetRootMotionMode.json) · `ThirdPersonWalker.cpp:98` |
| `GameSproutRuntime::IAnimatorComponent::PlayClip` | `RuntimeAnimationApi.h:65` | `virtual bool PlayClip(const ResourceReference&, float seconds = 0, float speed = 1, bool loop = true) = 0;` | [源 JSON](../../Documents/GameSprout/Runtime/Animation/IAnimatorComponent~3A~3APlayClip.json) · `ThirdPersonWalker.cpp:280` |
