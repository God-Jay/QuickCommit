# GoLand Git 功能清单（QuickCommit 实现规格）

## 背景与目标

QuickCommit 要**替代 GoLand 里的整套 Git 功能**。用户现在主要靠 AI agent 写代码，打开 GoLand 基本只为了用它的 Git。所以评判标准是：GoLand 里常用的 Git 操作，这里都能完成，而且交互模型保持一致。功能多少不是目标。

核心场景：**审查 AI 改了什么，挑一部分提交，剩下的回滚或者先放着。**

和其他开源客户端（SourceGit、Gitnuro、GitHub Desktop 等）的根本区别：它们都用 stage/unstage（暂存区）模型；JetBrains 的模型是**勾选文件、hunk 或行直接提交，不经过暂存区**，再加上 Changelist 和 Shelve。这是本项目最重要的特征，必须保留。

不照搬 JetBrains 的每个细节。JetBrains 的一些设计依赖它的编辑器（比如实时跟踪编辑器里的改动范围），而 QuickCommit 没有编辑器，文件大多是 AI agent 在外部改的。这类地方按“对核心场景最合理”来定，取舍记录在下面的“需求取舍”一节。

> 只模仿交互，不复制 JetBrains 的图标、配色、产品名或任何素材。

### 名词
- **hunk**：diff 里一段连续的改动块。一个文件改了几处，就有几个 hunk。
- **Changelist**：IDE 层面的改动分组，跟 Git 无关。QuickCommit 的 Changelist 以文件为单位。
- **Shelve（搁置）**：把改动存成补丁文件后，从工作区撤掉，以后再恢复。和 `git stash` 类似，但可以只搁置一部分，并且和 Changelist 配合使用。

---

## 当前状态（2026-12-11，`main` 分支）

M0–M5 已实现。技术栈：Go + Wails v3.1.0 + React/TypeScript + Monaco。下文各节默认都已实现；没做完的条目标了 **（待做）**，汇总在“待做”一节。

- **结构**：后端每个功能区一个服务（`changesservice.go`、`logservice.go`、`branchservice.go`、`remoteservice.go`、`filesservice.go`、`historyservice.go`、`conflictservice.go`、`toolsservice.go`、`terminal.go`），在 `services.go` 注册；git 操作都在 `internal/git`，另有 `internal/changes`（Changelist、Shelf）、`internal/askpass`、`internal/settings`、`internal/project`、`internal/watch`。前端功能区在 `frontend/src/components/<区域>/`，通过 `extensions.tsx`（工具窗口、顶栏按钮、横幅）和 `actions.ts`（动作总线）接入。
- **已在界面里验证过**（server 模式 + 测试仓库）：按 hunk 部分提交、Push 到 bare 远程、分支弹窗、Smart Checkout、三栏合并解决冲突并完成 merge、Project 文件树和只读查看器、Go to File、Annotate、⌃V 操作弹窗、Stash 创建/Pop、Git Console、设置对话框、Log 右键菜单。
- **未在界面里逐项验证**：交互式 rebase、Reset、Cherry-pick 等 Log 操作，Pull/Update Project、Clone、远程管理、标签、Changelist、Shelf、回滚、文件历史、Find in Files、补丁、Worktree、自动 fetch（这些都有 Go 单元测试）；认证弹窗、菜单栏图标、多窗口、单实例只能在原生应用里测。
- **已知限制**：重命名、二进制、子模块文件只能整文件提交；合并工具不处理 delete/modify 和二进制冲突（用 Accept Yours/Theirs）；交互式 rebase 不支持跨 merge commit；Windows 的 askpass 脚本未测试。

---

## 需求取舍（2026-12-11）

对照代码逐条检查后，下面这些条目和最初的规格不一致。参考最新的 JetBrains IDE 做法，逐条做了决定。

| 条目 | JetBrains 的做法 | 决定 | 理由 |
|---|---|---|---|
| 同一个文件的 hunk 分属不同 Changelist | 支持（partial changelists），依赖编辑器实时跟踪改动范围 | **不做**，改为按 hunk/行搁置（已实现） | 文件大多被 AI agent 在外部改写，hunk 的归属很难稳定跟踪，容易归错。这个功能要解决的是“先放下文件里的一部分改动”，按 hunk/行搁置就能做到，而且复用提交已有的选择模型 |
| 搁置 hunk 或行 | 通过 partial changelists 间接做到；diff 里的操作作用于光标所在的整个改动块 | **已实现**：提交按钮下拉的 Shelve Checked Changes… 使用和提交相同的勾选（文件、hunk、行）；diff 右键的 Shelve Selected Changes… 搁置选中范围碰到的整个 hunk | 核心场景里“剩下的先放着”经常只涉及文件的一部分。diff 里按整个 hunk 搁置，和 JetBrains diff 里的操作一致，也避免只搁置半个替换（比如只搁置 `+` 行、留下 `-` 行） |
| Log 的 Fixup… / Squash Into… | [把本地改动追加到选中的提交](https://www.jetbrains.com/help/idea/edit-project-history.html)：在 Commit 窗口勾选改动，Log 里选目标提交，再执行 Commit and Rebase | **待做**：改成 JetBrains 的语义 | 现在的实现是把选中的提交合进它的父提交，和 JetBrains 同名操作的含义不同。“AI 修了前面某个提交里的问题”是常见情况，正好需要这个操作。合并相邻提交仍然可以用多选的 Squash Commits… 和交互式 rebase |
| Extract Selected Changes to Separate Commit | Log 的提交详情里选几个文件，拆成一个单独的提交 | **待做**（优先级低） | 用来拆分 AI 一次提交的大改动 |
| Checkout Revision 遇到冲突的本地改动 | 和切换分支一样，提示 Smart Checkout / Force Checkout | **待做** | 现在只报错，要求先提交或搁置。和分支切换保持一致 |
| Git Console 显示命令输出 | 显示命令和输出 | **待做**：同时保存 stdout（截断） | 现在只保存 stderr。`commit`、`merge`、`stash` 的结果信息在 stdout 里，排查问题时需要 |
| Update Project 用 Shelve 清理工作区 | [可以选 Stash 或 Shelve](https://www.jetbrains.com/help/idea/shelving-and-unshelving-changes.html) | **不做**，只用 stash | QuickCommit 的 Changelist 按路径记录，stash 恢复后文件仍在原来的 Changelist 里，用 Shelve 没有额外好处。stash 还能被其他 git 工具看到 |
| 合并工具、Push、本地 Show Diff 做成独立窗口 | 合并工具和 Push 都是模态对话框；diff 可以在编辑器标签或独立窗口里打开 | **不做**，保持应用内对话框 | 这些都是“做完就关”的操作，模态对话框和 JetBrains 一致。需要大屏看 diff 时用提交窗口（⌘K）；Log 的提交改动已经可以在独立窗口打开 |
| Log 路径过滤时追踪重命名（`--follow`） | 文件历史追踪重命名 | **不做** | `git log --follow` 只支持单个文件，而 Log 的路径过滤可以选多个路径和目录。单个文件的重命名历史用 Show History（已带 `--follow`） |
| 删除已合并的本地分支前确认 | 直接删除，通知里提供 Restore | **按 JetBrains**：直接删除，提示里可以恢复 | 已合并的分支删掉不会丢提交，恢复只需一次点击。未合并的分支和远程分支仍然先确认 |
| `quickcommit commit` 也走单实例 | 无对应功能 | **不做**，单独进程 | 给 IDE External Tool 和终端用，需要阻塞到窗口关闭并打印结果，所以必须是单独的进程 |
| Go to File 绑定 ⌘P | Go to File 是 ⇧⌘O | **不做** | 和 JetBrains 一致，只用 ⇧⌘O |
| 内置提交前检查（gofmt 等） | Before Commit 里有代码检查、格式化等 | **已删除** | 只支持 Go，且检查的是磁盘上的整个文件。各语言的检查放在 pre-commit hook 里，hook 看到的是实际提交的内容 |

### 待做

按优先级：

1. **Fixup… / Squash Into…（JetBrains 语义）**：在 Log 里选中一个提交，选 Fixup… 或 Squash Into…，打开提交窗口并显示目标提交。提交按钮变成 Commit and Rebase：用勾选的文件、hunk、行提交一个 `fixup!` 或 `squash!` 提交（Squash Into 可以编辑信息），然后执行 `git rebase --autosquash`，没勾选的改动用 `--autostash` 保留。目标提交已推送时先警告（和 Edit Commit Message 一样）。去掉现在“合进父提交”的单选 Fixup… / Squash Into…。
2. **Checkout Revision 的 Smart Checkout**：本地改动和目标提交冲突时，弹出和分支切换相同的 Smart Checkout / Force Checkout 选择。
3. **Git Console 保存 stdout**：和 stderr 一样截断后保存，展开时一起显示。
4. **Extract Selected Changes to Separate Commit**：在 Log 的提交详情里选几个文件，把它们的改动拆成一个单独的提交（只限当前分支上未推送的提交，推送过的先警告）。

---

## 整体形态（M0）

多项目的 Git 客户端：

1. **主窗口 = 首页 + 项目 tab**
   - **首页（Home）**：已添加的 Git 项目以**卡片**展示，每张卡片显示分支、上游、ahead/behind、改动文件数、最近一次提交、仓库状态（merge/rebase 进行中等），随文件变化实时更新。可以添加（选文件夹）、Clone、移除、打开项目。
   - **项目 tab**：每个打开的项目占一个 tab，可以同时打开多个项目。tab 里是 JetBrains 风格的工具窗口布局：
     - **Commit**（⌘0）：本地改动和 Shelf
     - **Git**（⌘9）：Log
     - **Project**（⌘1）：文件树和只读文件查看器
     - **History**、**Stash**、**Console**、**Terminal**（⌥F12）
     - 顶部有**分支控件**，点开就是分支弹窗
2. **菜单栏图标（macOS 状态栏 / 系统托盘）**：点击弹出一个小面板，列出所有项目及其分支状态（分支、ahead/behind、改动数）；悬停项目显示改动文件，可以直接提交或 fetch；点项目就打开主窗口并切到它的 tab。关掉主窗口后应用仍留在菜单栏。
3. **模态提交窗口**：⌘K 弹出，等同于 2025.1 之前 JetBrains 的模态提交对话框。提交后关闭，主窗口自动刷新。
4. **独立窗口**：提交窗口；Log 里提交的改动（可以放回主窗口）。Log 的改动窗口在上次关闭的位置打开（大小也一样），不管那是哪块屏幕、主窗口在哪；从没关过，或者那个位置已经不在任何一块屏幕上（比如拔掉了外接屏），就居中在打开它的窗口上方；多开时依次错开。和 JetBrains 一样，位置按显示器组合分别记录（只用内置屏、接外接屏各一份），存在用户配置目录的 `windows.json`。合并工具、Push、本地 Show Diff 是应用内的模态对话框（见“需求取舍”）。
5. **命令行**：`quickcommit [path]` 添加并打开项目，应用单实例运行，第二次启动把参数转给已在运行的实例。`quickcommit commit [path]` 只弹提交窗口，作为单独的进程运行，窗口关闭后打印结果并退出（给 IDE 的 External Tool 和终端用）。
6. **文件监听**：工作区或 `.git` 里的 HEAD、index、refs 变化后自动刷新（去抖动），AI 在后台改文件时列表实时更新。

多个项目之间不做合并视图（不是 GoLand 一个项目多 Git 根的模型）：每个项目各自独立，首页和菜单栏面板负责“一眼看全部”。

---

## M1 本地改动和提交

### 1.1 改动树
- 按目录分组和平铺两种模式，单子目录链合并显示，状态着色，JetBrains 风格的文件类型图标
- Changelist 层级：`Changes`（默认）和用户新建的列表，加上 `Unversioned Files`
- 复选框可以勾整个 Changelist、目录、文件；文件只勾了部分 hunk 或行时显示半选
- 右键菜单：Show Diff、Rollback、Add to VCS（未跟踪文件）、Ignore（加入 .gitignore）、Delete、Move to Another Changelist、Shelve Changes、Create Patch、Show History、Jump to Source、Open in Terminal
- 双击文件或按 Enter：打开完整 diff
- **时间过滤**：只显示最近 15 分钟、1 小时、今天或指定时间之后改过的文件，用来逐次审查 agent 的改动。被过滤掉的文件不会被提交
- 监听文件变化，自动刷新

### 1.2 diff 查看
- 双栏和单栏、字词级高亮、语法高亮、忽略空白、折叠未改动区域、F7 / ⇧F7 跳转
- **按 hunk 勾选**：每个 hunk 旁边的复选框决定是否“包含进提交”，状态和改动树联动
- **按行勾选**：在一个 hunk 里只选某几行
- diff 和文件查看器都**只读**。改代码在 IDE 或 agent 里做；按 hunk 回滚这类 git 操作保留
- 每个 hunk 有回滚按钮（把这个 hunk 恢复成 HEAD 的内容）
- 右键菜单：Include / Exclude Selected Lines in Commit、Rollback Selected Lines…、Shelve Selected Changes…（选中范围碰到的整个 hunk）
- 在当前文件的最后一个改动按 F7，跳到下一个文件的第一个改动

### 1.3 部分提交（实现要点）
- 用勾选的 hunk 或行生成补丁，对临时 index 执行 `git apply --cached --unidiff-zero`
- 按行勾选：没选中的 `+` 行从补丁里删掉，没选中的 `-` 行改成上下文行，再重新计算 hunk 头
- 提交前检查文件的 diff 和显示时一致，不一致就拒绝提交，避免提交 agent 刚改过的内容
- 提交之后，真实 index 里只重置提交过的路径；部分提交的文件，工作区里剩下的改动保留不动

### 1.4 回滚（Rollback，⌥⌘Z）
- 按文件、目录、Changelist、hunk、行回滚
- 新增文件回滚 = 从 git 里去掉，可以选择同时删除文件
- 删除的文件回滚 = 恢复
- 回滚前确认，列出将受影响的文件

### 1.5 提交信息和提交选项
- Amend（自动带出上次的信息）、首行长度提示、按仓库保存草稿
- 历史提交信息（最近的提交信息列表）
- 作者覆盖（`--author`）、Sign-off；签名遵循 git 配置（`commit.gpgsign`）
- 显示提交身份（`user.name` / `user.email`），没配置时提示
- 提交按钮下拉：**Commit**、**Commit and Push…**（⌥⌘K）、Create Patch、Shelve Checked Changes…
- Commit and Rebase（Fixup / Squash Into 的目标提交）**（待做）**，见“待做”第 1 条

### 1.6 提交前检查
- 正常执行 Git hooks，失败时在提交窗口里显示 hook 的输出
- 不做内置检查（见“需求取舍”）。pre-commit hook 运行时 `GIT_INDEX_FILE` 指向临时 index，看到的就是这次实际提交的内容

### 1.7 Changelist
- 新建、重命名、删除；设置**活动 Changelist**（新出现的改动自动归入它）
- 文件移动到另一个 Changelist（F6、右键菜单、拖动）
- 提交时可以只提交某个 Changelist（勾选 Changelist 节点）
- 以文件为单位；不做同一个文件的 hunk 分属不同 Changelist（见“需求取舍”）
- 数据存在 `.git/quickcommit/` 里，**不能写进工作区**

### 1.8 Shelve（搁置）
- 把选中的文件、目录或 Changelist 搁置：生成补丁文件保存起来，然后从工作区撤掉
- 只搁置文件的一部分：
  - 提交按钮下拉的 **Shelve Checked Changes…**：搁置勾选的文件、hunk 和行，和提交用同一套勾选。搁置后这些文件取消勾选，剩下的改动不会被顺带勾上
  - diff 右键的 **Shelve Selected Changes…**：搁置选中范围碰到的整个 hunk
  - 只搁置并回滚选中的部分，其余改动留在工作区。补丁相对 HEAD 保存，和整文件搁置的格式一样
  - 只有修改过的文件能拆开搁置；新文件、删除的文件只能整文件搁置。勾选的内容和磁盘上不一致时拒绝搁置
- 恢复时先直接应用补丁；文件在搁置后又改过（比如部分搁置时留下的改动紧挨着搁置的改动），就对每个修改过的文件做三方合并（搁置时的 HEAD 版本、工作区、HEAD 加补丁）。有冲突时什么都不改，Shelf 保留，并列出冲突的文件
- Shelf 列表：查看内容、恢复（可以只恢复一部分，恢复到指定 Changelist）、重命名、删除、导出补丁
- 存放位置：`.git/quickcommit/shelf/`
- 和 Stash 分开，两者都有（Stash 见 M5）

---

## M2 Git Log 和分支

### 2.1 Log 视图（Git 工具窗口里的 Log 标签）
- 提交图：分支线用不同颜色（和 GoLand 一样先排远程分支：本地分支领先远程时，没推送的提交用本地分支的颜色，已推送的用远程分支的颜色），列有提交说明、作者、日期、短 hash，以及分支和标签标记；列宽可以拖动
- 过滤：分支、作者、日期范围、路径、文本搜索（支持正则、区分大小写、按 hash）
- 高亮：自己的提交、当前分支的提交
- 左侧分支面板：本地和远程分支树，可以收藏，双击按该分支过滤（和 JetBrains 一致）
- 右侧详情：这个提交改动的文件树、完整提交信息、所属的分支和标签（contained in branches）；双击文件打开 diff
- 选中两个提交：对比它们之间的差异
- 可以开多个 Log 标签（每个标签有自己的过滤条件）
- 性能：十万级提交也要流畅，分页加载和虚拟列表；图的泳道在 Go 端计算
- 路径过滤不追踪重命名（见“需求取舍”）

### 2.2 Log 右键操作
- Checkout Revision（进入 detached HEAD）；本地改动冲突时提供 Smart Checkout **（待做）**
- New Branch… / New Tag…（从这个提交创建）
- Cherry-Pick、Revert Commit
- Reset Current Branch to Here…（soft / mixed / hard / keep）
- Interactive Rebase from Here…（pick、reword、edit、squash、fixup、drop，拖动调整顺序）
- Edit Commit Message、Squash Commits…（多选）、Drop Commit
- Fixup… / Squash Into…：把本地改动追加到选中的提交 **（待做，改语义）**，见“待做”第 1 条
- Extract Selected Changes to Separate Commit **（待做）**
- Push All up to Here…
- Copy Revision Number、Create Patch
- Compare with Local、Show Repository at Revision

### 2.3 分支弹窗
- 顶部搜索框；分组：最近用过、本地、远程、标签，可以收藏
- 对选中分支的操作：
  - Checkout
  - New Branch from '…'
  - Checkout and Rebase onto Current
  - Compare with Current、Show Diff with Working Tree
  - Rebase Current onto Selected、Merge into Current
  - Pull into Current Using Rebase / Merge（远程分支）
  - Push…、Rename…、Delete（远程分支也可以删）
  - 设置或取消跟踪的上游分支
- New Branch 对话框：勾选“创建后切换”，名字冲突时可以覆盖
- **Smart Checkout**：本地改动和目标分支冲突时，自动 stash、切换、再恢复

### 2.4 拉取和推送
- **Update Project**（⌘T）：fetch，然后 merge 或 rebase；本地有改动时自动 stash（不用 Shelve，见“需求取舍”）；结束后给出结果摘要（拉到了哪些提交和文件）
- **Fetch**
- **Pull…** 对话框：选择远程和分支，选项有 `--rebase`、`--ff-only`、`--no-commit`、`--squash`
- **Push 窗口**（⇧⌘K）：列出待推送的提交和每个提交的文件；目标分支可以改；可以推送标签；Force push 默认用 `--force-with-lease`；受保护分支禁止强推；推送被拒时提供 merge 或 rebase 后重推的选项
- 认证：HTTPS 和 SSH 都走用户自己的 credential helper 和 ssh-agent；需要输入时通过 `GIT_ASKPASS` 在界面里弹窗询问
- 长时间运行的操作流式输出进度，并且可以取消

### 2.5 其他
- Merge… / Rebase… 对话框（各自的选项）
- 远程管理（增删改）、Clone 对话框
- 标签：新建、删除（本地和远程）、推送

---

## M3 历史、Blame 和冲突

### 3.1 文件历史
- Show History：文件或目录的提交列表（追踪重命名），选中某个提交就显示这个文件在该提交的 diff
- Show History for Selection：选中的几行代码的历史（`git log -L`）
- 对比：和某个分支、某个版本、本地版本比较
- 两个分支之间的文件差异列表

### 3.2 Annotate（Blame）
- 在文件查看器的左侧栏显示每行的作者和日期，按时间远近着色
- 点某一行，显示该提交的详情和 diff
- Annotate Previous Revision（看这一行的上一个版本）
- 实现：`git blame --porcelain`

### 3.3 冲突解决
- merge、rebase、cherry-pick、unstash 出现冲突时，弹出**冲突文件列表**：Accept Yours / Accept Theirs / Merge…
- **三栏合并工具**：左边是自己的版本，右边是对方的版本，中间是结果
  - 每处改动有箭头按钮，用来接受左边或右边，也可以忽略
  - “应用所有不冲突的改动”（一键）
  - 中间结果可以直接编辑；全部解决后标记为已解决（`git add`）
  - 实现：用 `git ls-files -u` 列出冲突，分别取 stage 1、2、3 的版本作为基础版本、自己的版本、对方的版本
- 仓库处于 merge / rebase / cherry-pick / revert 进行中时：顶部显示状态，提供 Continue / Abort / Skip

---

## M4 文件查看（不开 IDE 也能看代码）

- 项目文件树：按 .gitignore 隐藏忽略的文件，用颜色标出改动状态
- 文件查看器（Monaco）：语法高亮，**只读**；Annotate、文件历史、与任意版本比较都从这里进入
- **查看器左侧的改动标记**：用色条表示新增、修改、删除；点色条弹出这段的 diff，可以就地回滚（回滚是 git 操作，不算编辑）
- Go to File（⇧⌘O）、全局搜索 Find in Files（⇧⌘F，有 ripgrep 时用 ripgrep，结果可以跳转）
- 最近打开的文件（⌘E）

---

## M5 补全

- Stash：Stash Changes（带说明、可以保留 index、可以包含未跟踪文件）、Unstash（apply 或 pop，可以恢复到新分支）、查看 stash 的 diff
- Create Patch / Apply Patch
- VCS 操作快捷弹窗（⌃V）：常用 Git 操作的快捷列表
- Git 命令日志（Console）：显示执行过的每一条 git 命令、耗时、退出码和 stderr；保存 stdout **（待做）**
- Worktree 管理
- Terminal 工具窗口：每个标签一个用户的 shell；文件和目录的右键菜单里有 Open in Terminal
- 设置：git 可执行文件路径、更新方式（merge 或 rebase）、受保护分支、自动 fetch 的间隔

---

## 快捷键（macOS 默认键位，和 JetBrains 保持一致）

| 快捷键 | 功能 |
|---|---|
| ⌘K | 提交 |
| ⌥⌘K | 提交并推送 |
| ⇧⌘K | 推送 |
| ⌘T | Update Project |
| ⌥⌘Z | 回滚 |
| ⌘0 / ⌘9 / ⌘1 | Commit / Git / Project 工具窗口 |
| ⌥F12 | Terminal 工具窗口 |
| ⌘D | 显示 diff |
| F7 / ⇧F7 | 下一处 / 上一处改动 |
| F6 | 移动到另一个 Changelist |
| ⌃V | VCS 操作弹窗 |
| ⇧⌘O / ⌘E / ⇧⌘F | Go to File / 最近文件 / Find in Files |
| ⌘Enter / Esc | 在提交窗口里提交 / 取消 |
| 空格 | 在树里切换勾选 |

Windows 和 Linux 上 ⌘ 换成 Ctrl。其余操作没有固定键位要求。

---

## 实现约束
- 所有 git 操作都通过 `git` 命令行（不用 go-git 或 libgit2），保证 hooks、签名、凭证、用户配置与终端里一致
- IDE 层面的数据（Changelist、Shelf、设置）放在 `.git/quickcommit/` 或用户配置目录里，**不写进工作区**
- 写操作前，状态要从磁盘重新读，不能依赖前端可能已经过时的状态
- 会丢数据的操作（reset --hard、force push、删除未合并或远程分支、丢弃改动）都要先确认。删除已合并的本地分支不确认，提示里可以一键恢复（和 JetBrains 一致）
- 每个功能在 `internal/git/`（Changelist 和 Shelf 在 `internal/changes/`）里配套写单元测试，用真实 git 加临时仓库
