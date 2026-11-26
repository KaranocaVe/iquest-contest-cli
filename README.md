# IQuest Contest CLI

用 Node.js 操作 IQuest GPU 内核评测平台。支持 CUDA C++、Triton 和 CuTe DSL，默认使用 H20。参赛账号可以查赛事、题目和排名，生成代码模板，运行样例和提交正式评测。

## 安装与登录

需要 Node.js 22.12 或更新版本。首次浏览器登录需要 Microsoft Edge。

软件包托管于 GitHub Packages，继承私有仓库的访问权限。先为 npm 配置包的 scope，并使用带 `read:packages` 权限的 GitHub classic PAT 登录 npm registry。安装后可直接运行 `iquest`。

```sh
npm config set @karanocave:registry https://npm.pkg.github.com
npm login --scope=@karanocave --registry=https://npm.pkg.github.com --auth-type=legacy
npm install -g @karanocave/iquest-contest-cli
iquest auth login
iquest auth status --json
```

也可以从源码运行：

```sh
gh repo clone KaranocaVe/iquest-contest-cli
cd iquest-contest-cli
npm ci
npm link
iquest auth login
iquest auth status --json
```

`auth login` 打开独立的 Edge 窗口。在网页完成 GitHub 登录后，CLI 将 IQuest 会话保存在 `${XDG_CONFIG_HOME:-$HOME/.config}/iquest/session-cookie`，权限为 `0600`。可用 `IQUEST_SESSION_FILE` 指定路径。无界面执行可通过 secret manager 注入 `IQUEST_COOKIE`，也可以通过标准输入将该站点的 Cookie header 传给 `iquest auth import`。环境变量优先于本地文件。用 `iquest auth logout` 删除本地会话，加 `--remote` 同时在 IQuest 退出。若浏览器共用同一会话，远端退出也可能使浏览器需要重新登录。环境变量由调用方清除。

## 交互式终端

```sh
iquest tui
```

终端至少 105 列时会同时显示三栏。左栏选择赛事和题目，中栏查看题面、单题榜、赛事总榜和提交历史，右栏预览源码、选择语言和 GPU，并实时查看评测。65–104 列时保留左栏并切换主栏，更窄时只显示当前栏。

鼠标可点击赛事、题目、标签页、提交记录、工作区按钮和底部栏切换。滚轮滚动指针下的列表、题面、源码或结果。支持 SGR 鼠标协议的终端默认开启这些操作。要把鼠标交回终端用于原生文本选择，运行 `iquest tui --no-mouse`。

题面按终端宽度排版 Markdown 标题、列表、引用、表格、代码和链接。LaTeX 公式以终端可读的文本显示。链接在支持 OSC 8 的终端中可打开，图片显示替代文字及链接。

单题榜和赛事总榜顶部固定显示自己的名次，自己的行标为 `You`。点击 `My rank` 或在榜单中按 `m` 可跳到该行。 点击 `t Chart` 或按 `t` 查看当前榜单的分数分布，横轴为名次，纵轴为分数。图中用绿色标出自己的位置，可点击曲线或用 ↑/↓ 查看对应选手的分数。

`History` 的 `Score` 列直接显示每次提交的分数，尚无分数时显示 `—`。 点击 `t Trend` 或按 `t` 查看分数走势，再按一次回到列表。横轴按北京时间显示提交时间，纵轴为分数。点击图中位置、滚轮或按 ↑/↓ 可查看相邻数据点。全部历史按赛事和赛题分组，用 ‹/› 或逗号和句号切换。曲线包含有分数和时间的未作废提交。

| 按键 | 操作 |
| --- | --- |
| `Tab` / `Shift+Tab`，`1` / `2` / `3` | 切换或直接跳到指定栏 |
| 左栏方向键、`Enter` | 切换赛事与题目列表、移动光标、打开选中项 |
| 中栏 `←` / `→`，`↑` / `↓` | 切换标签页、翻阅；历史中 `a` 切换单题与全部，`Enter` 打开详情，`v` 查看源码 |
| 右栏 `e` / `l` / `g` / `t` | 选择本机文件、切换语言和 GPU、在源码与模板之间切换 |
| 右栏 `r` / `s` / `j` | 运行样例、确认正式提交、按 ID 重连评测。输入 ID 时按 `Tab` 切换 Job ID 与 Request ID |
| 右栏 `o` | 切换源码区与评测区的滚动焦点。源码区用 `←` / `→` 横向滚动 |
| `R` / `Esc` / `q` | 刷新数据、取消当前操作、退出。输入时可用 `Ctrl+U` 清空 |

切换题目或窗口大小时，已启动的评测会留在右栏并继续更新。退出时若评测尚未结束，终端会打印可用于恢复等待的命令。TUI 使用与 CLI 相同的 IQuest 会话，Agent 可直接调用下文的 JSON 命令。

## zsh 补全

在执行过 `compinit` 的 zsh 会话中运行：

```zsh
source <(iquest completion zsh)
```

要永久启用，可把这一行放到 `~/.zshrc` 的 `compinit` 之后。若已配置自定义补全目录，也可以运行 `iquest completion zsh > /path/to/completions/_iquest`，并确保此目录在初始化补全之前已位于 `fpath` 中。补全支持子命令、选项、语言和文件路径，按 Tab 不发起网络请求。

## 评测

取当前可见赛事的 ID，然后选一道题。下面用 SELU 作为示例。

```sh
iquest contests list --json
iquest problems list "$contest" --json
iquest problems show "$contest" selu --json
iquest problems template "$contest" selu --language triton > solution.py
# 实现 solution.py 中的内核
iquest run "$contest" selu solution.py --wait --events --json
iquest submit "$contest" selu solution.py --wait --events --json
```

`.cu` 和 `.cpp` 默认识别为 CUDA，`.py` 默认识别为 Triton。CuTe DSL 使用 `--language cute`。从 stdin 读取代码时，文件参数写 `-`，同时指定 `--language`。

### Agent 调用约定

- stdout 是一个 JSON 值。加 `--json` 输出紧凑格式。模板和源码命令直接输出文本。
- 启动评测时，stderr 先收到 `evaluation.request`，其中含 `requestId`。加 `--wait` 后还会收到含 `jobId` 和 `submissionId` 的受理消息。加 `--events` 可实时读到 SSE 进度与结果。所有诊断和错误各占一行 JSON。
- 每个账号同时运行一个评测。用 `--wait` 串行执行 Run 和 Submit，或在调度器里按账号串行化。
- 异步调用省略 `--wait`。受理回执含 `requestId` 和 `jobId`。有正式提交时也含 `submissionId`。
- 调用方可用 `--request-id UUID` 提前指定请求身份。只对相同模式、题目、语言、GPU 和源码复用该 ID。
- 断线或超时后，可用 `iquest evaluations show "$request_id" --request-id --json` 核实受理，或用 `iquest evaluations wait "$job_id" --json` 回放并等待。带 `--after N` 从事件 N 之后开始。终止 CLI 等待后，平台继续运行已受理的评测。
- 等待结果的 `events` 数组包含本次回放的编号事件。测试、benchmark、日志和可用的 PTX/SASS 随平台事件返回。正式提交详情也可用 `iquest submissions show "$submission_id" --json` 查询。

| 退出码 | 含义 |
| --- | --- |
| 0 | 请求成功，或者等待结果为 `PASSED` / `ACCEPTED` |
| 1 | 平台、协议、网络或本地 I/O 错误 |
| 2 | 命令参数错误 |
| 3 | 会话无效或已过期 |
| 10 | 评测结束，结果未通过 |
| 12 | 等待超时，保留请求或任务 ID 以继续查询 |

## 其他命令

| 命令 | 用途 |
| --- | --- |
| `contests show <contest>` | 赛事状态、题目和提交配额 |
| `contests standings <contest>` | 赛事总榜 |
| `problems leaderboard <contest> <problem>` | 单题榜 |
| `submissions list [--contest <id>] [--problem <slug>]` | 自己的提交历史 |
| `submissions show <id>` | 提交详情、测试和 benchmark |
| `submissions source <id>` | 输出有权限查看的提交源码 |
| `submissions invalidate <id>` | 作废自己的提交 |
| `user <username>` | 公开参赛者资料 |
| `health` | 平台就绪状态 |

有组织者权限时，可用 `iquest organizer --help` 查看赛事配置、邀请、GPU 用量、队列状态和评审命令。配置文件使用 `id`、`title`、`opensAt`、`closesAt`、`submitLimit` 和 `tasks`。日期使用 ISO 8601，`tasks` 的元素使用 `slug` 和 `basePoints`。评审文件使用 `submissionId`、`expectedRevision`、`sourceSha256`、`verdict`（`VALID` 或 `INVALID`）、`reason` 和 `evidenceRefs`。用 `organizer review <submission-id>` 查询当前评审数据。

## 开发

`npm test` 验证命令参数、tRPC 请求、会话导入、退出协议、断线恢复、SSE 事件重放，以及 TUI 的鼠标点击、滚轮、Markdown、提交确认、终端缩放和跨栏评测。CLI 直接使用评测网页当前的 tRPC 与评测协议 v2。

更新 `package.json` 和 lockfile 中的版本后，从默认分支手动运行 **Publish npm package**。工作流会测试并发布到 GitHub Packages，再从 registry 取回已发布的 tarball 作为 Actions artifact。

2026 年 11 月 26 日在 H20 上用 SELU 验证了三种语言的样例 Run 和正式 Submit。另验证了编译失败、等待超时后恢复、请求 ID 幂等、提交详情及作废。组织者命令通过模拟服务验证了请求参数，真实参赛账号验证了权限拒绝。正式评测和样例均未返回 PTX/SASS，相关事件解析由本地测试覆盖。
