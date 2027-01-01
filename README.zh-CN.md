<div align="center">

<img src="build/appicon.png" width="112" alt="QuickCommit 图标">

# QuickCommit

**不用打开 IDE 的 JetBrains 风格 Git 客户端。**
审查 AI 编程助手改了什么，只提交你想要的 hunk，剩下的回滚或者搁置。

![Go](https://img.shields.io/badge/Go-00ADD8?logo=go&logoColor=white)
![Wails v3](https://img.shields.io/badge/Wails-v3-DF0000)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Monaco](https://img.shields.io/badge/Monaco-editor-1E1E1E?logo=visualstudiocode&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-菜单栏应用-000000?logo=apple&logoColor=white)

[English](README.md) · 简体中文

</div>

![提交工具窗口：session.go 的一个 hunk 不提交，README.md 和 logo.png 未勾选，下方是 Git Log](docs/screenshots/commit.png)

<sub>**不经过暂存区的提交。** 勾选文件、hunk 或单独几行，按 `⌘Enter` 提交。这里 `session.go` 有一个 hunk 不进这次提交。</sub>

**审查 agent 刚改了什么。** 改动列表可以只看最近 15 分钟、1 小时或今天改过的文件，一次只审查一轮改动。

![改动树上的时间过滤菜单，右侧是双栏 diff](docs/screenshots/review.png)

**任何编辑器都能调出的提交窗口。** `quickcommit commit <path>` 只打开这个窗口，可以在 JetBrains IDE、VS Code、Cursor、Zed 或终端里绑定快捷键。

![独立的提交窗口](docs/screenshots/commit-window.png)

**所有仓库都在菜单栏。** 每个项目的分支、ahead/behind、改动和冲突，点一下就能看到。

![菜单栏面板，列出六个项目](docs/screenshots/menu-bar.png)

**JetBrains IDE 的 Git 功能，不用打开 IDE。** 带分支图的 Log、分支管理、cherry-pick、交互式 rebase、三栏合并、Shelve 等。

![带分支图和提交详情的 Git Log](docs/screenshots/log.png)

## 为什么做这个

现在很多人让 Claude Code、Cursor、Codex、Copilot、Aider、Kiro 写大部分代码，
打开 GoLand 或 IntelliJ IDEA 基本只为了用它的 Git：带复选框的提交对话框、diff、
Changelist、Shelve（搁置）、Log 和三栏合并工具。

QuickCommit 把这套 Git 功能做成了一个轻量的原生桌面应用：启动快，常驻 macOS 菜单栏，
同时监听你所有的仓库，交互方式和 JetBrains IDE 一致。其他大多数 Git 客户端用的是
stage / unstage（暂存区）模型。

**勾选文件、hunk 甚至单独几行，直接提交，不用管暂存区。**

## 亮点

- **不经过暂存区的提交。** 在树里勾选文件、hunk 或行，按 `⌘Enter` 就提交。
  你自己 `git add` 过的 index 完全不受影响（[原理](#提交是怎么实现的)）。
- **为审查 AI 写的代码而设计。** agent 在后台改文件时，改动列表和 diff 实时刷新。
  时间过滤器可以只看最近 15 分钟、1 小时、今天或指定时间之后改过的文件，
  一次只审查 agent 的一轮改动。
- **Changelist 和 Shelve。** 把不相关的改动分组，只提交其中一组，其余的存成补丁先放着，
  以后整体或部分恢复。Shelve 也可以按 hunk 和行：只把文件里的一处改动先放下，其余的留着。
- **菜单栏总览。** 点一下就能看到所有项目的分支、ahead/behind 和改动文件数；
  鼠标悬停可以展开文件列表，直接在那里提交或 fetch，全屏应用上面也能弹出。
- **任何编辑器都能调用的模态提交窗口。** `quickcommit commit <path>` 只打开提交对话框，
  可以在 GoLand、IntelliJ IDEA、VS Code、Cursor、Zed 或终端里绑定快捷键。
- **完整的 JetBrains IDE Git 功能：** 带分支图的 Log、分支弹窗和 Smart Checkout、交互式 rebase、
  cherry-pick、reset、revert、三栏冲突合并、Annotate（blame）、文件历史、stash、补丁、
  worktree，以及 `⌃V` 操作弹窗。
- **底层就是 `git` 命令行。** 所有操作都调用 git CLI，hooks、GPG/SSH 签名、credential helper、
  ssh-agent 和 `.gitconfig` 的行为和终端里完全一样。Git 控制台会显示执行过的每一条命令。
- **纯本地，不收集数据。** 不需要账号，没有遥测，除了你触发的 git 命令（以及你打开的自动 fetch）
  不访问网络。应用数据放在用户配置目录或 `.git/quickcommit/`，不写进工作区。

## 适合谁

- 用 AI 编程助手写代码，想在 push 之前**审查改动，拆成干净的小提交**。
- 喜欢 **JetBrains 的提交对话框、Changelist 和 Shelve**，但不想为了提交代码启动整个 IDE。
- 平时用 **VS Code、Cursor、Zed、Neovim 或终端**，缺一个好用的部分提交界面。
- 同时维护**很多仓库**，想在菜单栏一眼看到它们的状态。

## 和其他工具对比

| | QuickCommit | JetBrains IDE 自带 Git | 暂存区模型的客户端（SourceGit、Fork、GitKraken…） |
|---|---|---|---|
| 提交方式 | 勾选文件、hunk、行 | 勾选文件、hunk、行 | 先 stage / unstage，再提交 |
| Changelist 和 Shelve | ✅ | ✅ | 一般没有 |
| 需要打开 IDE 项目 | 不需要 | 需要 | 不需要 |
| 实时查看 agent 正在改的文件，带时间过滤 | ✅ | 实时列表，没有时间过滤 | 不一定 |
| 菜单栏显示所有仓库 | ✅ | 没有 | 不一定 |
| 任何编辑器都能调出提交窗口 | ✅ `quickcommit commit` | 不能 | 不能 |
| 使用 git 命令行（hooks、签名、配置） | ✅ | ✅ | 不一定 |

## 功能

**本地改动和提交**
- 改动树按目录分组或平铺，JetBrains 风格的文件类型图标
- 按文件、hunk 或单行提交；Amend；每个仓库单独保存提交信息草稿
- Commit and Push（`⌥⌘K`）；git hooks 照常执行，hook 失败时输出显示在提交窗口里
- 按文件、hunk、行回滚（`⌥⌘Z`）；Add、加入 `.gitignore`、Show Diff、与剪贴板比较
- Changelist（`F6` 移动）；按整个文件，或只按勾选的 hunk 和行搁置（提交按钮下拉的 Shelve Checked Changes…、diff 右键的 Shelve Selected Changes…）；Unshelve 可以整体或部分恢复，并和之后的改动合并
- 双栏或单栏 diff、字词级高亮、语法高亮、忽略空白、`F7`/`⇧F7` 跳转；diff 窗口里用 `←`/`→` 切换改动文件
- 图片、PDF、音频和视频可以在查看器里打开，在所有 diff 里左右对比（图片显示大小和尺寸，可以缩放）
- Log 里提交的改动可以在独立窗口打开（回到上次关闭时的位置，哪块屏幕都可以），也可以放回主窗口

**Log 和分支**
- 和 JetBrains IDE 一样的分支图 Log；按分支、作者、日期、路径、文本过滤；列宽可拖动
- 提交详情里有改动文件树和 diff；可以对比两个提交
- Cherry-pick、Revert、Reset（soft / mixed / hard / keep）、交互式 rebase（pick / reword / edit / squash / fixup / drop）、修改提交信息、合并多个提交、drop
- 分支弹窗：checkout、Smart Checkout、新建、重命名、删除、merge、rebase、比较、收藏
- Fetch、Pull、Push 窗口（`⇧⌘K`，默认 `--force-with-lease`）、Update Project（`⌘T`）、界面内认证弹窗
- 远程管理、Clone、标签；New Tag 会列出已有标签，并给出下一个 patch、minor、major 版本号

**历史、冲突和文件**
- 文件历史、选中代码行的历史（`git log -L`）、Annotate / blame
- 三栏合并工具解决冲突；merge、rebase、cherry-pick 进行中时显示 Continue / Abort / Skip
- 项目文件树和只读 Monaco 查看器，带改动标记
- Markdown 文件可以只看渲染预览，或和文本并排、同步滚动，相对路径的图片从仓库加载；SVG 同样有 Text / Split / Preview
- JSON 在查看器、diff 和合并工具里都有高亮和折叠
- Go to File（`⇧⌘O`）、最近文件（`⌘E`）、Find in Files（`⇧⌘F`，有 ripgrep 时用 ripgrep）

**工具**
- Stash、创建 / 应用补丁、worktree、Git 控制台、设置、自动 fetch
- Terminal 工具窗口（`⌥F12`），每个标签一个你自己的 shell；文件和目录的右键菜单里有 Open in Terminal

## 安装

打了版本标签的版本会发布在 [GitHub Releases](https://github.com/God-Jay/QuickCommit/releases)，
支持 macOS 13 及以上：`macos-universal`（Apple Silicon 和 Intel 都能用）和 `macos-arm64`
（只支持 Apple Silicon，体积更小）。应用是 ad-hoc 签名，没有公证。如果 macOS 提示已损坏或无法打开，
把它移到 `/Applications` 后运行：

```bash
xattr -dr com.apple.quarantine /Applications/quickcommit.app
```

命令行入口是 `/Applications/quickcommit.app/Contents/MacOS/quickcommit`。

也可以从源码构建（主要支持 macOS；Windows 和 Linux 可以通过 Wails 构建，但测试较少）：

```bash
# 需要 Go 1.27+、Node.js（带 npm）和 Wails v3 CLI
go install github.com/wailsapp/wails/v3/cmd/wails3@latest

git clone <本仓库地址> quickcommit && cd quickcommit
wails3 build                     # 生成 bin/quickcommit
```

## 使用

```bash
quickcommit [path]          # 打开应用；添加并打开 path 处的仓库
quickcommit commit [path]   # 只打开提交窗口（给 IDE 外部工具用），结束后输出结果
```

应用单实例运行：再次启动会把参数交给已经在运行的实例。`quickcommit commit` 例外，它作为单独的进程运行，
这样才能等窗口关闭后输出结果。
关闭主窗口后应用留在菜单栏；从菜单栏图标退出。

- **Projects 标签页**：每个仓库一张卡片，显示分支、ahead/behind、改动和最近一次提交，随文件变化实时更新。
  拖动卡片可以排序，菜单栏面板按同样的顺序显示项目；卡片上的 Menu bar 开关控制项目是否在菜单栏显示。
  添加的文件夹还不是 Git 仓库时，会询问是否在那里初始化一个。
- **项目标签页**：IDE 风格的工具窗口。左边是 Commit（`⌘0`）和 Project（`⌘1`）；下面是 Git Log（`⌘9`）、
  History、Stash、Console 和 Terminal（`⌥F12`）；顶部是分支控件。`⌘K` 打开提交窗口。
- **菜单栏图标**：所有项目的分支和改动；点一个就打开它。

| 快捷键 | 功能 |
|---|---|
| `⌘K` | 打开当前项目的提交窗口 |
| `⌘Enter` | 提交 |
| `⌥⌘K` | 提交并推送 |
| `⇧⌘K` | 推送 |
| `⌘T` | Update Project |
| `⌥⌘Z` | 回滚 |
| `F6` | 移动到另一个 Changelist |
| `⌘D` | 显示 diff |
| `⌘0` / `⌘9` / `⌘1` | 切换 Commit / Git / Project 工具窗口 |
| `⌥F12` | 切换 Terminal |
| `⇧⌘O` / `⌘E` / `⇧⌘F` | Go to File / 最近文件 / Find in Files |
| `⌃V` | VCS 操作弹窗 |
| `Esc` | 关闭提交窗口（保留提交信息草稿） |
| `↑ ↓ ← →` / `空格` | 在树里移动 / 展开折叠 / 切换勾选 |
| `F7` / `⇧F7` | diff 里的下一处 / 上一处改动 |
| `⌘R` / `F5` | 刷新 |

Windows 和 Linux 上 `⌘` 对应 `Ctrl`。

### 在编辑器里打开提交窗口

**GoLand / IntelliJ IDEA / 其他 JetBrains IDE**：Settings → Tools → External Tools → `+`：
- Program：`/Applications/quickcommit.app/Contents/MacOS/quickcommit`（自己构建的话用 `bin/quickcommit` 的完整路径）
- Arguments：`commit $ProjectFileDir$`

然后在 Settings → Keymap → External Tools 里绑定快捷键。

**VS Code / Cursor**：在 `.vscode/tasks.json` 里加一个任务，再给
`workbench.action.tasks.runTask` 绑定快捷键：

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "QuickCommit",
      "type": "process",
      "command": "/full/path/to/bin/quickcommit",
      "args": ["commit", "${workspaceFolder}"],
      "presentation": { "reveal": "never" }
    }
  ]
}
```

**终端 / AI agent 会话**：agent 改完之后运行 `quickcommit commit .`，窗口关闭时会输出结果。

## 提交是怎么实现的

提交从不使用你自己的 index（`git add` 的状态）：

1. 从 HEAD 创建一个临时 index（先复制真实 index，保留 stat 信息，git 不用重新计算整棵树的哈希）。
2. 用 `git add -A` 把勾选的文件加进去（重命名会同时加入新旧两个路径）。
3. 让 `GIT_INDEX_FILE` 指向临时 index，执行 `git commit -F -`，所以 hooks 和签名的行为和终端里一样。
4. 只把提交过的路径在真实 index 里重置为新的 HEAD。

部分提交（只提交文件里的某些 hunk 或行）时，第 2 步改为根据选择生成补丁，
先确认这个文件的 diff 和界面上显示的一致，再用 `git apply --cached --unidiff-zero` 应用到临时 index。

## 常见问题

**会不会影响我已经用 `git add` 暂存的内容？**
不会。提交通过临时 index 完成，之后只在真实 index 里重置提交过的路径。

**pre-commit hook、提交签名、credential helper 能用吗？**
能。QuickCommit 调用的是你自己配置的 `git`。pre-commit hook 看到的就是这次实际提交的内容（只提交部分 hunk 时也一样），所以任何语言的 lint 和格式化检查都放在 hook 里（直接写，或用 pre-commit、husky + lint-staged、lefthook）。QuickCommit 自己不做检查。git 在终端里会问的认证信息，这里会以弹窗形式出现（通过 `GIT_ASKPASS`）。

**它会修改我的代码吗？**
不会。diff 和文件查看器都是只读的。回滚、搁置和冲突解决属于 git 操作，丢弃任何内容前都会确认。

**Changelist 和 Shelf 存在哪里？**
在 `.git/quickcommit/` 和用户配置目录里，不会往工作区写任何文件。

**支持 Windows 和 Linux 吗？**
可以通过 Wails v3 构建，快捷键使用 `Ctrl`。日常使用和测试都在 macOS 上；Windows 的认证弹窗还没测试过。

## 已知限制

- Changelist 按设计以文件为单位。想先放下文件里的一部分改动，用按 hunk 或行搁置。
- 只有修改过的文件能拆开搁置；新文件和删除的文件只能整文件搁置。
- 重命名、二进制和子模块文件只能整文件提交。
- 合并工具不处理 delete/modify 和二进制冲突（请用 Accept Yours / Theirs）。
- 交互式 rebase 不能跨越 merge commit。

## 开发

```bash
wails3 dev                       # 热重载
wails3 build                     # 生成 bin/quickcommit
go test ./internal/...           # git 层测试（真实 git + 临时仓库）
```

在浏览器里测试界面：先 `wails3 task build:server`，再运行
`QUICKCOMMIT_CONFIG_DIR=/tmp/qc WAILS_SERVER_PORT=8765 bin/quickcommit-server`，
打开 http://localhost:8765（`?view=tray` 和 `?view=commit&root=…` 显示其他窗口）。
`QUICKCOMMIT_CONFIG_DIR` 让测试不影响你真实的项目列表。

代码结构见 [英文 README](README.md#layout)。功能规格、对照最新 JetBrains IDE 做的需求取舍和待做清单见
[docs/goland-git-features.md](docs/goland-git-features.md)。

## 参与贡献

欢迎提 Issue 和 Pull Request。每个 git 功能都在 `internal/git/` 里有基于真实临时仓库的测试，
提交改动时请一起补上。QuickCommit 只模仿 JetBrains 的交互方式，不使用它的图标、配色或产品名。

如果 QuickCommit 让你不用再为了提交代码打开 IDE，点个 ⭐ 能帮更多人找到它。

---

<sub>关键词：Git 图形界面、Git 客户端、部分提交、按 hunk 提交、按行提交、git add -p 替代、
JetBrains 提交对话框、不打开 GoLand / IntelliJ 使用 Git、Changelist、Shelve 搁置、
菜单栏 Git、macOS Git 客户端、审查 AI 代码改动、Claude Code、Cursor、Codex、Copilot、
Aider、Kiro、Wails、Go、React、Monaco。</sub>
