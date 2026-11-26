# IQuest Contest CLI

用 Node.js 操作 IQuest GPU 内核评测平台。支持 CUDA C++、Triton 和 CuTe DSL，默认使用 H20。参赛账号可以查赛事、题目和排名，生成代码模板。

## 安装与登录

需要 Node.js 22.12 或更新版本。首次浏览器登录需要 Microsoft Edge。

```sh
gh repo clone KaranocaVe/iquest-contest-cli
cd iquest-contest-cli
npm ci
npm link
iquest auth login
iquest auth status --json
```

`auth login` 打开独立的 Edge 窗口。在网页完成 GitHub 登录后，CLI 将 IQuest 会话保存在 `${XDG_CONFIG_HOME:-$HOME/.config}/iquest/session-cookie`，权限为 `0600`。可用 `IQUEST_SESSION_FILE` 指定路径。无界面执行可通过 secret manager 注入 `IQUEST_COOKIE`，也可以通过标准输入将该站点的 Cookie header 传给 `iquest auth import`。环境变量优先于本地文件。用 `iquest auth logout` 删除本地会话。

