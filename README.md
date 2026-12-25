# Miao-Yunzai LLBot 适配器

让 [Miao-Yunzai](https://github.com/yoimiya-kokomi/Miao-Yunzai) 通过 OneBot 11 WebSocket 接入 [LLBot](https://github.com/LuckyLilliaDev/LuckyLilliaBot)。适配器安装在云崽端，QQ 登录由 LLBot 负责。支持单账号、多账号，以及在同一个云崽进程中混用正向和反向连接。

**当前版本 `1.0.0-RC.4`** · 对照 Miao-Yunzai 使用的 icqq 0.6.10 接口。自动化测试使用模拟协议端，QQ 实际投递和第三方插件兼容性请先在测试群验证。

## 支持情况

| 项目 | 支持情况 |
| --- | --- |
| 云崽宿主 | 面向 Miao-Yunzai，已有 3.1.3 快照的模拟联调记录。TRSS-Yunzai 请使用内置的 OneBot 11 适配器，其他分支未验证 |
| 收发消息 | 群聊和私聊、图文、@、表情、引用、撤回、普通合并转发，以及语音和视频消息段 |
| 多账号 | 每个账号单独连接，可指定默认发送账号、绑定群聊、过滤入站消息 |
| 通知和申请 | 默认转交群及好友通知，好友和群申请默认关闭，可分别配置 |
| 群管理和文件 | 提供成员管理、群公告、群文件和私聊文件等接口，具体能力取决于 LLBot 版本和账号权限 |
| 配置和运维 | 支持锅巴配置、热重载、联系人刷新、状态统计和只读诊断 |

适配器覆盖常用 icqq 调用，如 `e.reply()`、`e.group`、`Bot[uin]` 和 `Bot.pickFriend()`。密码登录、私有协议、频道、讨论组等功能不在兼容范围内。详细行为见 [icqq 兼容性清单](icqq-compatibility.md)和 [LLBot 动作索引](LLBot-API.md)。

## 安装

需要一个已安装且可运行的 Miao-Yunzai，以及已登录 QQ 的 LLBot。适配器要求 Node.js ≥ 18.17，同时请满足你的云崽版本的运行要求。

1. 在 **Miao-Yunzai 根目录**安装适配器和依赖。

   ```bash
   git clone --depth=1 https://github.com/gfriendyelin/llbot-adapter.git ./plugins/llbot-adapter
   pnpm install
   ```

2. 在云崽的 `config/config/bot.yaml` 中设置 `skip_login: true`。主人 QQ、黑白名单和命令权限继续使用云崽的配置。避免同时启用会接管同一账号或默认 Bot 的适配器。
3. 在 LLBot 的 WebUI 安装并启用 `@luckylillia-dev/plugin-onebot11`。新建 **OneBot 11** WebSocket 连接，消息格式选择 **数组**。在下方任选一种连接方式。
4. 将 `plugins/llbot-adapter/config/default.yaml` 复制为同目录的 `config.yaml`。把下方配置片段合并进去，保留其余设置。首次加载也会自动生成配置，默认关闭。

手动更新前请备份适配器的 `config/config.yaml`。旧版单账号配置仍可使用，新增的配置项会读取默认值。**旧配置中的 `events.notices: false` 不会被覆盖**。使用进退群通知插件时，请在锅巴「LLBot 适配器 → 事件」打开「通知事件」，或将 `events` 下的 `notices` 改为 `true` 后重载。无需开启「申请事件」。

## 连接方式

| 方式 | 谁发起连接 | 同机部署示例 |
| --- | --- | --- |
| 正向 WS | 云崽连接 LLBot | `ws://127.0.0.1:3001` |
| 反向 WS | LLBot 连接云崽 | `ws://127.0.0.1:3002/onebot/v11/ws` |

### 正向 WS

在 LLBot 添加 **WebSocket 正向**，使用同时收取事件和调用 API 的根路径。下面的端口是 OneBot 11 WebSocket 端口。WebUI 端口及单独的 `/event` 或 `/api` 路径不能用于这里。

```yaml
enabled: true
connection:
  mode: forward-ws
  url: ws://127.0.0.1:3001
  tokenEnv: LLBOT_ACCESS_TOKEN
account:
  expectedSelfId: 123456789  # 换成机器人的 QQ 号
```

如果 LLBot 设置了 Token，在启动云崽的环境里设置同值的 `LLBOT_ACCESS_TOKEN`，也可写入本地配置的 `connection.token`。存在非空环境变量时优先使用环境变量。

### 反向 WS

在 LLBot 添加 **WebSocket 反向**，使用收发一体的 **Universal** 连接，将目标设为表中的反向地址。两端必须使用同一个非空 Token，适配器端必须填写机器人 QQ 号。

```yaml
enabled: true
connection:
  mode: reverse-ws
  reverse:
    host: 127.0.0.1
    port: 3002
    path: /onebot/v11/ws
  tokenEnv: LLBOT_ACCESS_TOKEN
account:
  expectedSelfId: 123456789  # 必填，换成机器人的 QQ 号
```

跨主机或分容器时，把 `127.0.0.1` 换成连接发起方能访问的地址。反向模式还需让监听地址对 LLBot 可达。使用受信网络和 Token。需要加密时，正向可使用 `wss://`，反向监听可由反向代理提供 TLS。Token 保存在运行环境或本地的 `config/config.yaml` 中，避免写入 URL 或提交到 Git。

### 验证连接

重启云崽，等待日志出现 `[LLBot-Adapter] 已就绪`。先用主人账号私聊发送 `#llbot状态`，确认显示的 QQ 和在线状态，再到测试群试一次 `#状态`。无法收信时，从适配器目录运行配置检查。

```bash
pnpm run doctor
# 指定 --connect 才连接配置中的测试账号，执行只读查询
pnpm run doctor --connect
```

反向模式的命令行联调需要独占监听端口。若云崽已经连上，请在当前连接上用 `#llbot诊断`。

## 多账号与锅巴

参考 [多账号配置样例](config/multi.example.yaml)。在 `accounts` 中填入所有要连接的账号，每行使用唯一的 `selfId`，`defaultAccount` 指向其中一个已启用账号。处理消息时以收到事件的账号回复，定时任务通过全局 `Bot` 发送时使用默认账号。想为某个群指定回复账号，可以在对应账号设置 `bindGroups`。更多路由和过滤规则见[进阶指南](docs/guide.md#同群回复和账号过滤)。

已安装[锅巴插件](https://github.com/guoba-yunzai/guoba-plugin)时，可在 **LLBot 适配器**面板配置连接、默认账号和自动重连。正向与反向连接分两个列表，群过滤等进阶设置在 `config/config.yaml` 中修改。插件已加载且运行环境就绪时，保存会尝试应用配置。手动改 YAML 后可用 `#llbot重载`，也可重启云崽。

| 主人指令 | 用途 |
| --- | --- |
| `#llbot状态` / `#llbot诊断` | 查看当前账号状态或运行只读联调 |
| `#llbot统计` | 查看收发、过滤、API 错误和断线统计 |
| `#llbot刷新` | 刷新当前账号的好友和群列表 |
| `#llbot重连` / `#llbot重载` | 重连当前账号或重新读取配置 |

## 关于文件

单份内联媒体默认上限为 5 MiB。大文件可以用 LLBot 可访问的 HTTP(S) 地址，或者设置 `media.localFiles: shared`，并按 [默认配置](config/default.yaml)填写共享路径映射。语音和视频默认不转码，设置 `media.transcode: true` 后可调用 PATH 中的 FFmpeg 转换内联媒体。完整的文件接口、通知和申请说明见[进阶指南](docs/guide.md)。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| `WS_AUTH` 或始终无法连接 | 核对两端的 Token、环境变量、连接方向和 WebSocket 端口 |
| `ACCOUNT_MISMATCH` | 核对 LLBot 登录的 QQ 与 `expectedSelfId` 或 `selfId` |
| 反向 WS 一直等待或 `EADDRINUSE` | 检查端口占用、监听地址、路径及 LLBot 的 Universal 连接设置 |
| 聊天里出现原始 CQ 字符 | 检查 LLBot 的消息格式是否设为数组 |

更多排查方法见[进阶指南的常见问题](docs/guide.md#常见问题)。

## 开发与反馈

在适配器独立检出目录运行以下命令。测试使用本机模拟协议端，无需登录 QQ。

```bash
pnpm install --frozen-lockfile
pnpm run check
pnpm test
pnpm run doctor --config config/default.yaml
```

欢迎[提交 Issue](https://github.com/gfriendyelin/llbot-adapter/issues/new)，附上云崽和 LLBot 版本、连接方向、错误码及最小复现步骤。请先移除令牌、QQ 号和聊天内容等私密信息。

感谢 [napcat-adapter](https://github.com/qiannqq/napcat-adapter) 提供云崽适配思路与文档结构参考。
