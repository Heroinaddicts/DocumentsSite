# Player 和 Foundation 网络接口核验

在 DocumentsSite 根目录运行。默认读取相邻 GameSprout 仓的当前工作区。用 `--repo` 可改为其他引擎根目录。NetApi 使用只读的 `tools/foundation.py` 调用 Clang，支持 `--compiler`。

```powershell
python -B tools/domains/Player/test_inventory.py
python -B tools/domains/Player/inventory.py Player > "$build/player-expected.json"
python -B tools/domains/Player/inventory.py NetApi > "$build/net-expected.json"
go run . -audit GameSprout/Player -expect "$build/player-expected.json"
go run . -audit GameSprout/Foundation/NetApi -expect "$build/net-expected.json"
```

`$build` 指本次自建的临时目录。运行后清理两份中间清单。使用 PowerShell 7 或其他默认 UTF-8 的终端重定向。

Player 范围为 `GameSprout/GPlayer/Api` 下的头文件。函数表回调各自独立，头文件注释中约定的可选 C 导出按接口录入，类和结构体的字段另看成员表。内部握手与分片实现不单列为公开接口。声明提取器按当前头文件的单行声明格式识别，遇到新的宏、跨行声明或嵌套类型时需复核解析规则。

NetApi 范围由 Foundation 的 SDK 清单分组决定。三参与四参监听入口共用完整符号，类外定义沿用类内声明。测试使用另一个类的同名方法、同名自由函数及私有方法验证归属，防止将类外实现当作额外接口。

`-expect` 只核对声明与符号。另运行 `python -B tools/foundation.py ../GameSprout/GameSprout/Foundation --check` 核对 Foundation 的参数、成员、返回与行号。该命令同时报告其他 Foundation 目录的差异。
