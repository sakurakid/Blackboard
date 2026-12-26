# Blackboard 开发指南

小黑板把一次开发任务放在独立的 Git 工作树中。模型可以分工写代码，用户能核对差异、运行项目测试并决定是否提交。应用保存任务和对话，各厂商的 CLI 负责模型调用。运行本地示例和自动化测试无需模型账号。

## 从一次发送读懂项目

| 阶段 | 从哪里看 | 关键行为 |
| --- | --- | --- |
| 编辑与发送 | [主界面](../src/renderer/src.tsx) · [消息类型](../src/shared.ts) | 选择项目、任务、模型和附件，预览下一轮上下文 |
| 跨进程调用 | [预加载桥接](../src/preload/index.ts) · [主进程](../src/main/index.ts) | 界面通过限定的 IPC 方法发请求，主进程管理窗口、系统对话框和打开文件 |
| 任务状态 | [工作进程](../src/main/worker.ts) · [引擎](../src/main/engine.ts) · [历史](../src/main/history.ts) | 在独立进程维护任务、草稿、运行记录及重启恢复 |
| 模型协作 | [回合](../src/main/turn.ts) · [分工](../src/main/planning.ts) · [CLI 适配器](../src/main/providers.ts) | 冻结本轮上下文和权限，按依赖执行最多 8 步，记录真实回复和操作 |
| 变更与撤回 | [工作树](../src/main/workspace.ts) · [并行写入](../src/main/native-work.ts) · [合并](../src/main/merge.ts) · [快照](../src/main/checkpoints.ts) | 以磁盘差异为准，汇入独立步骤，校验撤回前后的文件内容 |
| 验证与交付 | [项目测试](../src/main/project-tests.ts) · [分支合并](../src/main/branch-merge.ts) | 测试结果绑定具体版本，确认后提交到本地任务分支，合回基准需要单独操作 |

例如要改“点开回复里的文件”，先看 [链接识别](../src/renderer/output-links.ts)，再看 [本地路径检查](../src/main/outputs.ts)。前者识别 Markdown、盘符和行号，后者在打开前核对任务、工作树和文件类型。可单独复测这两个模块。

```sh
node --import tsx --test tests/output-links.test.ts tests/outputs.test.ts
```

## Windows 上迭代

准备 Node.js 24、npm 和 Git for Windows。在项目根目录运行 `npm ci`。开发时用 `npm run dev`，修改依赖或切换到锁文件不同的分支后重新安装。

```powershell
npm test
npm run win
npm run smoke:win
```

- `npm test` 在临时仓库中运行测试。测试进程单独使用 [测试 Git 配置](../tests/gitconfig)，避免机器上的换行、身份和签名设置影响结果。正常运行时仍沿用目标项目的 Git 配置。
- `npm run win` 先执行 TypeScript 检查，再编译主进程、工作进程、预加载脚本和界面，最后生成 `dist/windows/Blackboard.exe` 和所需资源。重新打包前关闭应用，保留 `dist/windows` 内的构建清单。
- `npm run smoke:win` 直接启动刚打包的应用，使用隔离数据和本地测试脚本。失败时可在 PowerShell 里设置 `$env:DESK_APP = (Resolve-Path 'dist/windows/Blackboard.exe').Path`，再用 `node tests/workflow-smoke.cjs` 等命令单独重跑。

- `npm run zip:win` 只从已构建的 Windows 目录按清单归档，核对文件、解压后的逐文件摘要和 ZIP 摘要。在独立临时目录启动解压后的应用，检查离线模拟讨论、退出保存、重启和重复启动。需要 Windows PowerShell 和 .NET Framework。通过后输出到 `dist`，不覆盖同名产物。程序未经代码签名。
- 可用 `npm run zip:win -- --upgrade-from .local-data/win-prior` 验证原位置升级。只指定由自己构建且信任的旧版本，脚本会复制并实际运行旧程序。使用前确认该目录确为要验证的版本。

### 0.4.2 的 Windows x64 验证

本次使用 Node.js 24.14.1、npm 11.11.0、Git for Windows 2.53.0 和 Electron 41.10.7。自动化测试开启本机回环后共 185 项，184 项通过，0 项失败。Codex CLI 0.179.0 在临时用户目录连接本地模拟服务，完成讨论、只读评审和开发三种请求。未安装 Claude，跳过其真实 CLI 回环，另用模拟 CLI 验证协作。Windows 子进程测试核对了中文工作目录、断流和停止后的孙进程退出。

| 打包版测试 | 实际核对内容 |
| --- | --- |
| [桌面操作](../tests/smoke.cjs) | 启动、本地示例、切换型号、草稿恢复、黑板和新建任务 |
| [讨论和切换](../tests/discussion-smoke.cjs) | 无项目讨论、粘贴图片、两个 Git 项目和讨论之间键盘切换、草稿互不覆盖 |
| [阅读位置和提醒](../tests/reading-smoke.cjs) | 长回复阅读位置、后台完成、折叠项目提醒、草稿和已读时机 |
| [独立回答](../tests/direct-smoke.cjs) | 两家与三家模拟 CLI、取消后保留原问题、单次发送、每家独立显示来源和答复 |
| [多文件开发](../tests/workflow-smoke.cjs) | 引用文件、修改、测试、提交、清理及继续追问 |
| [步骤窗口](../tests/inspector-smoke.cjs) | 步骤失败和重试后，详情窗口跟随新结果 |
| [输出预览](../tests/outputs-smoke.cjs) | 文本、图片和网页链接，拦截系统打开动作并核对目标 |
| [多模型协作](../tests/collaboration-smoke.cjs) | 并行失败、改派、只读审阅、带日志修复、记到黑板 |
| [本地依赖](../tests/dependencies-smoke.cjs) | 工作树临时使用本地 npm 依赖、清理临时副本和退出保存 |
| [中文构建路径](../tests/windows-path-smoke.cjs) | 在中文空格目录构建、启动和退出，在另一个中文项目目录运行依赖隔离测试 |

另在带中文和空格的临时路径验证 0.4.0 → 0.4.1、0.4.1 → 0.4.2 覆盖升级，核对旧版对话、草稿、单实例及全新解压启动。ZIP 内共 88 个文件。校验同一份 0.4.0 构建目录时，独立 Node 进程的峰值工作集由 335.3 MiB 降至 44.3 MiB。使用 `process.resourceUsage().maxRSS`，分块读取前后各一次，该数值仅反映构建校验。

十组打包版测试均通过。它们不验证真实模型的登录、额度、回答质量或线上权限。macOS 需在对应平台运行 `npm run mac` 验证。

### Windows 性能复测

关闭开发中的应用，执行 `npm run win` 后运行 `npm run bench:win -- 5`。每次启动都使用独立测试目录和模拟 CLI。首轮单列，以下为其后五轮的中位数和范围。文件缓存并未清空。首屏计时从 Playwright 启动应用到「打开项目」按钮可用。内存是界面稳定一秒后 Electron 进程的私有字节之和，未包含真实模型进程。

| 指标 | 0.2.0 | 0.2.1 |
| --- | ---: | ---: |
| 首屏渲染脚本，十进制 KB | 1803.5 | 353.5 |
| 首屏，ms | 492（408–516） | 411（409–412） |
| 空闲，MiB | 274.8（270.7–278.2） | 267.3（266.9–269.5） |
| 创建示例到差异可见，ms | 824（818–842） | 835（830–853） |
| 打开示例后，MiB | 309.5（307.2–311.9） | 304.3（302.4–306.8） |
| 首次表格回复，ms | 93（87–203） | 110（104–197） |
| 首次公式回复，ms | 89（84–95） | 102（90–185） |
| 表格和公式都加载后，MiB | 337.3（328.2–347.4） | 337.5（328.4–341.2） |

首轮单独测得首屏 437 和 427 ms。五次样本适合比较本机趋势，不能证明冷启动更快或优于其他产品。按需加载会把部分开销移到首次使用。用 `node tests/performance-win.cjs 1 --fallback` 可单独验证排版模块加载失败时仍可阅读原文，重新加载窗口后草稿保留。

### 0.2.2 多文件任务切换

执行 `npm run bench:switch` 可复测本地引擎在讨论和 Git 工作树之间切换的开销。每个文件只有一行修改，每种数量测三次，记录从选择任务到生成快照的耗时。这里不包含窗口绘制和外部模型用时。

| 已修改文件 | 优化前中位数 | 优化后中位数 | 每次切换的 Git 调用 |
| ---: | ---: | ---: | ---: |
| 0 | 70 ms | 72 ms | 3 → 3 |
| 1 | 129 ms | 126 ms | 5 → 5 |
| 20 | 616 ms | 125 ms | 24 → 5 |
| 80 | 2137 ms | 177 ms | 84 → 6 |

小文本按文件数量、总字节数和参数长度分批读取差异。遇到路径、顺序、区块行数或尾部数据不符，整批退回逐个读取。每个文件仍按实际内容校验。大文件、二进制文件、敏感路径和特殊 Git 配置沿用保守处理，耗时可能高于上表。另一组与自动化测试同时进行的复测中，80 文件中位数为 203 ms。

## 本地数据与提交范围

保留默认工程布局时，正常数据位于 `.local-data/desktop`，自动化测试使用同级的 `checks` 和 `smoke-*` 目录。单独移动 Windows 程序目录后，数据根目录也会变化。备份或迁移前先退出应用，保留原始数据和相关 Git 仓库。

请仅打开可信项目。工作树用于隔离文件变更，项目测试仍会在本机执行。提交代码前检查 `git status` 和 `git diff --cached`，避免带入登录信息、对话、日志及打包产物。

更多细节见[架构说明](architecture-design.md)、[任务验收标准](task-lifecycle-spec.md)和[界面设计](ui-design.md)。这些文档将早期方案单独折叠，排查当前行为时优先看正文和对应测试。
