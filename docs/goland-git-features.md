# GoLand Git 功能清单（QuickCommit 实现规格）

## 背景与目标

QuickCommit 要**替代 GoLand 里的整套 Git 功能**。用户现在主要靠 AI agent 写代码，打开 GoLand 基本只为了用它的 Git。所以评判标准是：GoLand 里常用的 Git 操作，这里都能完成，而且交互模型保持一致。功能多少不是目标。

核心场景：**审查 AI 改了什么，挑一部分提交，剩下的回滚或者先放着。**

和其他开源客户端（SourceGit、Gitnuro、GitHub Desktop 等）的根本区别：它们都用 stage/unstage（暂存区）模型；JetBrains 的模型是**勾选文件、hunk 或行直接提交，不经过暂存区**，再加上 Changelist 和 Shelve。这是本项目最重要的特征，必须保留。

> 只模仿交互，不复制 JetBrains 的图标、配色、产品名或任何素材。

### 名词
- **hunk**：diff 里一段连续的改动块。一个文件改了几处，就有几个 hunk。
- **Changelist**：IDE 层面的改动分组，跟 Git 无关。一个文件的不同 hunk 可以分属不同的 Changelist。
- **Shelve（搁置）**：把改动存成补丁文件后，从工作区撤掉，以后再恢复。和 `git stash` 类似，但可以只搁置一部分，并且和 Changelist 配合使用。

---

## 当前代码状态（2026-12-08，分支 feat/m0-app-shell，未提交）

技术栈：Go + Wails v3.1.0 + React/TypeScript + Monaco（裁剪过的，不带语言服务）。**M0 整体形态已完成**：

- **首页**：项目卡片（分支、ahead/behind、改动/未跟踪/冲突数、仓库状态、最近提交），添加（选文件夹）/移除，卡片上可直接打开项目或弹提交窗口
- **项目 tab**：可同时打开多个项目，重启后恢复；左侧工具窗口条（Project 占位、Commit ⌘0），底部 Git 工具窗口（⌘9，暂为最近 500 条提交的列表，带分支/远程/标签标记）；顶部分支控件 + 只读分支弹窗（本地/远程分支、搜索、跟踪信息）
- **Commit 工具窗口**：原模态提交界面装进 tab，提交后不关闭、自动刷新
- **模态提交窗口**：⌘K 或卡片上的 Commit… 打开独立窗口，提交或 Esc 后关闭
- **菜单栏图标**：点击弹出项目面板（分支、ahead/behind、改动数），点项目打开主窗口对应 tab；右键菜单 Open / Quit；关闭主窗口后应用留在菜单栏
- **文件监听**：macOS 用 FSEvents（每个仓库一个递归流），其他平台用 fsnotify；`.git` 里只关心 HEAD、index、refs 等；200ms 去抖、最长 1s
- **命令行**：`quickcommit [path]`、`quickcommit commit [path]`；主模式单实例，第二次启动把参数交给已运行的实例
- 代码位置：`core.go`（项目、仓库缓存、监听、事件）、`projectservice.go` / `gitservice.go` / `windowservice.go`（前端调用的服务）、`internal/project`（项目列表持久化，存在用户配置目录，可用 `QUICKCOMMIT_CONFIG_DIR` 覆盖）、`internal/watch`、`internal/git`（status 带分支信息、log、branches、仓库状态）；前端 `views/`（MainApp、Home、ProjectView、TrayPanel、CommitDialog）和 `components/`

**提交原理**：从 HEAD 建一个临时 index（先复制真实 index 以保留 stat 信息，再 `read-tree -m HEAD`），对勾选的路径执行 `git add -A`，然后带着 `GIT_INDEX_FILE` 执行 `git commit -F -`，最后只把已提交路径的真实 index `reset` 到新的 HEAD。用户自己的暂存区完全不受影响。按 hunk 提交时，把“add 整个文件”换成对临时 index 执行 `git apply --cached` 即可。

已知不足：新增文件的 diff 左侧会多显示一行空行；非 UTF-8 文本当作二进制处理；菜单栏图标、多窗口、单实例只在原生应用里有，server 模式下测不到。

---

## 整体形态（M0，先做）

从“只有一个模态窗口”改成多项目的 Git 客户端（2026-12-08 与用户确认）：

1. **主窗口 = 首页 + 项目 tab**
   - **首页（Home）**：已添加的 Git 项目以**卡片**展示，每张卡片显示分支、上游、ahead/behind、改动文件数、最近一次提交、仓库状态（merge/rebase 进行中等），随文件变化实时更新。可以添加（选文件夹）、移除、打开项目。
   - **项目 tab**：每个打开的项目占一个 tab，可以同时打开多个项目。tab 里是 JetBrains 风格的工具窗口布局：
     - **Commit**：本地改动（相当于 GoLand 的 Commit 工具窗口，⌘0）
     - **Git**：Log 等（相当于 Git 工具窗口，⌘9）
     - **Project**：文件树和只读文件查看器（M4）
     - 顶部有**分支控件**，点开就是分支弹窗
   - 选择 tab 而不是每个项目一个窗口：多项目状态、快捷键、文件监听集中管理更简单；以后可以补“在新窗口打开”。
2. **菜单栏图标（macOS 状态栏 / 系统托盘）**：点击弹出一个小面板，列出所有项目及其分支状态（分支、ahead/behind、改动数），点项目就打开主窗口并切到它的 tab。关掉主窗口后应用仍留在菜单栏。
3. **模态提交窗口**：⌘K 弹出，沿用现有实现（它就是 2025.1 之前的模态提交对话框）。提交后关闭，主窗口自动刷新。
4. 独立窗口：完整 diff 窗口、冲突合并窗口、Push 窗口等（Wails v3 支持多窗口）。
5. 命令行：`quickcommit [path]` 添加并打开项目；`quickcommit commit [path]` 只弹模态提交窗口（给 GoLand 的 External Tool 用）。应用单实例运行，第二次启动把参数转给已在运行的实例。
6. **文件监听**提前到 M0：工作区或 `.git` 里的 HEAD、index、refs 变化后自动刷新（去抖动），AI 在后台改文件时列表实时更新。

多个项目之间不做合并视图（不是 GoLand 一个项目多 Git 根的模型）：每个项目各自独立，首页和菜单栏面板负责“一眼看全部”。

---

## 实施顺序（2026-12-08 与用户确认）

文档里的 M 编号表示功能分组，不代表先后。实际顺序：

1. **M0 整体形态**：首页卡片、项目 tab、工具窗口框架、菜单栏面板、文件监听；现有提交界面装进 Commit 工具窗口，⌘K 弹模态提交窗口
2. **第一批**：M2 的 Git Log（2.1、2.2）、分支弹窗（2.3）、拉取和推送（2.4），以及 M3 的文件历史（3.1）和 Annotate（3.2）。需要“自动搁置”的地方（Smart Checkout、Update Project）先用 `git stash`，Shelve 做好后再切换
3. **M1 其余部分**：按 hunk 和按行提交、回滚、Changelist、Shelve
4. 冲突解决（3.3）、M4 文件查看、M5

---

## M1 本地改动和提交

### 1.1 改动树
- [x] 按目录分组和平铺两种模式，单子目录链合并显示，状态着色，未跟踪文件单独成组（已实现）
- [ ] 显示 Changelist 层级：`Changes`（默认）和用户新建的列表，加上 `Unversioned Files`
- [ ] 复选框可以勾整个 Changelist、目录、文件；文件只勾了部分 hunk 时显示半选
- [ ] 右键菜单：Show Diff、Rollback、Add to VCS（未跟踪文件）、Ignore（加入 .gitignore）、Delete、Move to Another Changelist、Shelve Changes、Create Patch、Show History、Jump to Source
- [ ] 双击文件：在主窗口里打开完整 diff（或者跳到文件查看器）
- [ ] **监听文件变化，自动刷新**（已提前到 M0）：AI 在后台改文件时列表要实时更新。`.git` 只关心 HEAD、index、refs 的变化，用来发现外部执行的 git 操作

### 1.2 diff 查看
- [x] 双栏和单栏、字词级高亮、语法高亮、忽略空白、折叠未改动区域、F7 / ⇧F7 跳转（已实现）
- [ ] **按 hunk 勾选**：每个 hunk 旁边的复选框决定是否“包含进提交”，状态和改动树联动
- [ ] **按行勾选**：在一个 hunk 里只选某几行
- ~~右侧可以编辑~~：已决定 diff 和文件查看器都**只读**（2026-12-08）。改代码在 IDE 或 agent 里做；按 hunk 回滚这类 git 操作保留
- [ ] 每个 hunk 有回滚按钮（把这个 hunk 恢复成 HEAD 的内容）
- [ ] 在当前文件的最后一个改动按 F7，跳到下一个文件的第一个改动

### 1.3 部分提交（实现要点）
- 用勾选的 hunk 或行生成补丁，对临时 index 执行 `git apply --cached --unidiff-zero`（或者生成完整上下文的补丁）
- 按行勾选：没选中的 `+` 行从补丁里删掉，没选中的 `-` 行改成上下文行，再重新计算 hunk 头
- 提交之后，真实 index 里对应路径的同步规则要重新考虑：部分提交的文件，index 应该等于新的 HEAD，工作区里剩下的改动保留不动

### 1.4 回滚（Rollback，⌥⌘Z）
- 按文件、目录、Changelist、hunk、行回滚
- 新增文件回滚 = 从 git 里去掉，可以选择同时删除文件
- 删除的文件回滚 = 恢复
- 回滚前确认，列出将受影响的文件

### 1.5 提交信息和提交选项
- [x] Amend（自动带出上次的信息）、首行长度提示、按仓库保存草稿（已实现）
- [ ] 历史提交信息（下拉选择，最近 N 条）
- [ ] 作者覆盖（`--author`）、Sign-off、签名（遵循 git 配置）
- [ ] 提交按钮下拉：**Commit**、**Commit and Push…**（⌥⌘K）、Create Patch

### 1.6 提交前检查（可配置，可以放到 M5）
- 对勾选的 Go 文件执行 gofmt / goimports、golangci-lint、指定的 go test
- 发现问题时列出来，提供“仍然提交”和“查看”两个选项
- 正常执行 Git hooks，失败时显示 hook 的输出（已实现）

### 1.7 Changelist
- 新建、重命名、删除；设置**活动 Changelist**（新出现的改动自动归入它）
- 文件或 hunk 移动到另一个 Changelist（F6）
- 提交时可以只提交某个 Changelist
- 同一个文件的不同 hunk 可以分属不同 Changelist（行级 Changelist，最难，可以排到后面）
- 数据存在仓库外，或者 `.git/quickcommit/` 里，**不能写进工作区**

### 1.8 Shelve（搁置）
- 把选中的文件、hunk 或 Changelist 搁置：生成补丁文件保存起来，然后从工作区撤掉
- Shelf 列表：查看内容、恢复（可以只恢复一部分，恢复到指定 Changelist）、删除
- 存放位置：`.git/quickcommit/shelf/`
- 和 Stash 分开，两者都要有（Stash 见 M5）

---

## M2 Git Log 和分支

### 2.1 Log 视图（Git 工具窗口里的 Log 标签）
- 提交图：分支线用不同颜色，列有提交说明、作者、日期、短 hash，以及分支和标签标记
- 过滤：分支、作者、日期范围、路径、文本搜索（支持正则、区分大小写、按 hash）
- 高亮：自己的提交、当前分支的提交
- 左侧分支面板：本地和远程分支树，可以收藏，点击就按该分支过滤
- 右侧详情：这个提交改动的文件树、完整提交信息、所属的分支和标签（contained in branches）；选中文件显示 diff
- 选中两个提交：对比它们之间的差异
- 可以开多个 Log 标签（每个标签有自己的过滤条件）
- 性能：十万级提交也要流畅，需要分页加载和虚拟列表；图的泳道在 Go 端计算
- 实现：`git log --topo-order --format=<hash,parents,author,date,refs,subject> -z`，支持 `--follow`、路径过滤

### 2.2 Log 右键操作
- Checkout Revision（进入 detached HEAD）
- New Branch… / New Tag…（从这个提交创建）
- Cherry-Pick、Revert Commit
- Reset Current Branch to Here…（soft / mixed / hard / keep）
- Interactive Rebase from Here…（编辑器里可以 pick、reword、edit、squash、fixup、drop，拖动调整顺序）
- Edit Commit Message（改历史提交的信息）、Fixup / Squash Into…、Drop Commit
- Push All up to Here…
- Copy Revision Number、Create Patch
- Compare with Local、Show Repository at Revision

### 2.3 分支弹窗
- 顶部搜索框；分组：最近用过、本地、远程，可以收藏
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
- **Smart Checkout**：本地改动和目标分支冲突时，自动搁置、切换、再恢复

### 2.4 拉取和推送
- **Update Project**（⌘T）：所有仓库 fetch，然后 merge 或 rebase；本地有改动时自动 stash 或 shelve；结束后给出一个结果摘要（拉到了哪些提交和文件）
- **Fetch**
- **Pull…** 对话框：选择远程和分支，选项有 `--rebase`、`--ff-only`、`--no-commit`、`--squash`
- **Push 窗口**（⇧⌘K）：按仓库列出待推送的提交和每个提交的文件；目标分支可以改；可以推送标签；Force push 默认用 `--force-with-lease`；受保护分支禁止强推；推送被拒时提供 merge 或 rebase 后重推的选项
- 认证：HTTPS 和 SSH 都走用户自己的 credential helper 和 ssh-agent；如果需要输入，通过 `GIT_ASKPASS` 指向一个小程序，在界面里弹窗询问（当前代码设了 `GIT_TERMINAL_PROMPT=0`，需要配合这个处理）
- 长时间运行的操作要流式输出进度，并且可以取消

### 2.5 其他
- Merge… / Rebase… 对话框（各自的选项）
- 远程管理（增删改）、Clone 对话框
- 标签：新建、删除、推送

---

## M3 历史、Blame 和冲突

### 3.1 文件历史
- Show History：文件或目录的提交列表，选中某个提交就显示这个文件在该提交的 diff
- Show History for Selection：选中的几行代码的历史（`git log -L`）
- 对比：和某个分支、某个版本、本地版本比较
- 两个分支之间的文件差异列表

### 3.2 Annotate（Blame）
- 在文件查看器的左侧栏显示每行的作者和日期，按时间远近着色
- 点某一行，显示该提交的详情和 diff
- Annotate Previous Revision（看这一行的上一个版本）
- 实现：`git blame --porcelain`

### 3.3 冲突解决（替代 GoLand 的关键）
- merge、rebase、cherry-pick、unstash 出现冲突时，弹出**冲突文件列表**：Accept Yours / Accept Theirs / Merge…
- **三栏合并工具**：左边是自己的版本，右边是对方的版本，中间是结果
  - 每处改动有箭头按钮，用来接受左边或右边，也可以忽略
  - “应用所有不冲突的改动”（一键）
  - 中间结果可以直接编辑；全部解决后标记为已解决（`git add`）
  - 实现：用 `git ls-files -u` 列出冲突，用 `git show :1:path`、`:2:path`、`:3:path` 分别取基础版本、自己的版本、对方的版本
- 仓库处于 merge / rebase / cherry-pick 进行中时：顶部显示状态，提供 Continue / Abort / Skip

---

## M4 文件查看（不开 IDE 也能看代码）

- 项目文件树：按 .gitignore 隐藏忽略的文件，用颜色标出改动状态
- 文件查看器（Monaco）：语法高亮，**只读**；Annotate、文件历史、与任意版本比较都从这里进入
- **查看器左侧的改动标记**：用色条表示新增、修改、删除；点色条弹出这段的 diff，可以就地回滚（回滚是 git 操作，不算编辑）
- 按文件名快速打开（⇧⌘O 或 ⌘P）、全局搜索（用 ripgrep，结果可以跳转）
- 最近打开的文件

---

## M5 补全

- Stash：Stash Changes（带说明、可以保留 index）、Unstash（apply 或 pop，可以恢复到新分支）、查看 stash 的 diff
- Create Patch / Apply Patch
- VCS 操作快捷弹窗（⌃V）：常用 Git 操作的快捷列表
- Git 命令日志：显示执行过的每一条 git 命令和输出，用来排查问题
- Worktree 管理
- 设置：git 可执行文件路径、更新方式（merge 或 rebase）、提交前检查、受保护分支、自动 fetch 的间隔

---

## 快捷键（macOS 默认键位，尽量保持一致）

| 快捷键 | 功能 |
|---|---|
| ⌘K | 提交 |
| ⌥⌘K | 提交并推送 |
| ⇧⌘K | 推送 |
| ⌘T | Update Project |
| ⌥⌘Z | 回滚 |
| ⌘9 / ⌘0 | Git 工具窗口 / Commit 工具窗口 |
| ⌘D | 显示 diff |
| F7 / ⇧F7 | 下一处 / 上一处改动 |
| F6 | 移动到另一个 Changelist |
| ⌃V | VCS 操作弹窗 |
| ⌘Enter / Esc | 在提交窗口里提交 / 取消 |
| 空格 | 在树里切换勾选 |

其余操作没有固定键位要求。

---

## 实现约束
- 所有 git 操作都通过 `git` 命令行（不用 go-git 或 libgit2），保证 hooks、签名、凭证、用户配置与终端里一致
- IDE 层面的数据（Changelist、Shelf、设置）放在 `.git/quickcommit/` 或用户配置目录里，**不写进工作区**
- 写操作前，状态要从磁盘重新读，不能依赖前端可能已经过时的状态（现有的 `Commit` 已经这样做）
- 危险操作（reset --hard、force push、删除分支、丢弃改动）都要先确认
- 每个功能在 `internal/git/` 里配套写单元测试（真实 git 加临时仓库，参照现有的 `git_test.go`）
