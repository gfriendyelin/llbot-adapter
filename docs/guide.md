# LLBot 适配器进阶指南

让 Miao-Yunzai 通过 OneBot 11 正向或反向 WebSocket 接入一个或多个 LLBot 账号。插件装在云崽端，默认关闭。初次使用建议先在测试群验证。

**从 0.1 至 0.4 升级**　停掉云崽，备份 `plugins/llbot-adapter/config/config.yaml`，将新版同名目录覆盖到原位置后重启。插件读取配置时会自动补齐缺少的默认值，保留原文件。原正向连接可以继续使用。未配置时默认转交通知，不转交申请；显式设置的 `events.notices: false` 仍然有效。

## 多账号和默认路由

单账号可以继续使用原来的 `connection` 和 `account.expectedSelfId`。启用多账号时，请把原账号也填入列表。列表非空后，连接地址、身份和令牌以各行配置为准，原来的超时、重连及消息策略仍然共用。顶层 `enabled` 控制整个适配器，每行的 `enabled` 只控制该账号。

先按下文安装插件和设置云崽，再把这些字段写入插件的 `config/config.yaml`。示例中的第二个账号需要在启动云崽的环境中设置 `LLBOT_SECOND`，并在 LLBot 端配置相同的令牌。

```yaml
enabled: true
defaultAccount: 10001
accounts:
  - selfId: 10001
    name: 主号
    enabled: true
    mode: forward-ws
    url: ws://127.0.0.1:3001
    tokenEnv: LLBOT_MAIN
  - selfId: 10002
    name: 副号
    enabled: true
    mode: reverse-ws
    host: 127.0.0.1
    port: 3002
    path: /onebot/v11/ws
    tokenEnv: LLBOT_SECOND
```

每个 `selfId` 必须唯一，默认账号必须存在且启用。两个启用的账号不能共用同一正向地址或冲突的反向监听端口。每条连接都核对实际登录账号。共用同一个群时，默认忽略来自其他已配置机器人账号的消息，避免互相触发。

| 调用位置 | 使用的账号 |
| --- | --- |
| 处理消息、通知和申请时的 `e.reply()`、`e.bot` 和全局 `Bot` | 接收事件的账号，跨异步调用保持一致 |
| 无事件上下文的定时任务调用 `Bot.sendGroupMsg()` | `defaultAccount` |
| `Bot[10002].sendPrivateMsg()` | 已挂载的 10002，调用前检查账号是否就绪 |
| 已经取得的 `group` 或 `friend` 对象 | 取得对象时的账号 |

以上全局路由采用默认的 `compatibility.defaultBot: true`。关闭时请显式使用事件或账号对象。账号未就绪或明确离线时，发送失败，其他账号不代发。每个账号独立维护缓存、队列和连接。适配器为 Miao 的会话上下文和冷却区分账号。第三方插件自行维护的状态和 Redis 键仍需自行区分账号。

## 锅巴配置

在已安装[锅巴插件](https://github.com/guoba-yunzai/guoba-plugin)的云崽中，进入 **LLBot 适配器**。面板可以启用适配器、编辑连接、选择默认账号和切换自动重连。

**正向 WS 连接**和**反向 WS 连接**分别通过两个列表配置，可以同时使用。正向填地址，反向填监听 IP、端口和路径。每个账号可单独设置令牌或令牌环境变量名。把**默认账号**填为已启用的机器人 QQ。保存连接时若留空，选用第一个启用的账号。正常运行时保存即生效，未加载适配器时请重启云崽。

账号列表为空时，面板会把 YAML 顶层的单账号 `connection` 和 `account.expectedSelfId` 合成成一行显示，保存后写入 `accounts`，顶层连接保持原样不被清空。首次从单账号迁移时默认账号自动落到第一个启用账号。

**连接令牌** 是明文输入框，直接显示和编辑 `config.yaml` 中的值，清空即删除。环境变量 `tokenEnv` 存在时仍然优先于令牌。只有可信管理员应有配置权限。保存前会校验配置，失败时保留原文件。

群过滤、同群路由、消息兼容选项、重连次数、队列和缓存等设置请在 `config.yaml` 中修改。用面板编辑已有账号的连接时，会保留该账号的群过滤规则。

本机测试台使用相同的配置读写和校验代码，连接由测试台分配，保存后在模拟环境立即应用。尚未在完整锅巴后台验证页面渲染和登录权限。

## RC.4 更新

本体按 `skip_login: true` 部署无需新增配置。新增按账号隔离的 dir 目录及 bid 字段。[46 项核对和剩余清单](../icqq-compatibility.md)说明了本体调用位置及限制。

网页会话兼容默认关闭，只有受信业务插件明确需要时才在本地配置 `compatibility.webSessionDomains`。该列表仅接受 icqq 0.6.10 的 Domain，空列表不发请求，空字符串代表显式允许默认域。要求固定 expectedSelfId 或多账号 selfId。共用该配置的所有启用账号均适用。只应在受信的协议连接和插件环境使用，不在聊天、截图、日志或配置文件中输出会话内容。

LLBot 的异步查询结果仅在进程内短时保存。每 4 分钟尝试刷新，5 分钟后失效，断开或离线时清空。未配置、未就绪、访问未授权域或查询失败时，同步方法 getCookies、getCsrfToken 和对应字段 cookies、bkn 返回空字符串或 0。异步加载期间业务代码应检查空值。本版仅在模拟环境中验证。

## 其他接口

以 Miao-Yunzai 使用的 icqq 0.6.10 为基准。详见[兼容范围和缺项](../icqq-compatibility.md)及[LLBot 动作索引](../LLBot-API.md)。

- 账号对象提供 `bot.group(gid)(listener)` 和 `bot.user(uid)(listener)`，返回可调用的退订函数。新增名片、头衔、群解散、点赞、戳一戳撤回及独立闪传进度事件，沿用通知开关。
- 新增好友与群备注、好友分组、共同群、禁言列表、收藏表情、视频链接、头像别名、私聊文件信息和文件转发。好友删除仅支持显式选择不拉黑。新增按申请人及原始序号核对的操作入口。
- 命名动作与原有底层调用共用当前账号的连接、超时、回执和离线保护。业务插件调用时自行限定操作者和目标。不要把接口名与参数直接作为聊天命令。

业务插件可以在授权群事件中这样查询。

```js
const bot = e.bot
const capabilities = bot.llbot.listActions()
const albums = await e.group.llbot.actions.get_group_album_list()
const profile = await bot.llbot.actions.get_stranger_info({user_id: e.user_id})
```

## icqq 兼容性

本版以 Miao-Yunzai 所用的 icqq 0.6.10 为接口基准。napcat-adapter 仅用于参考宿主对接方式。保留原有的 LLBot 配置。实际投递和具体协议版本的能力仍需实机验证。

| 插件调用 | 当前行为 |
|---|---|
| `Bot.getFriendList()`、`Bot.getGroupList()` | 同步返回当前账号的好友和群缓存。使用 `await Bot.getGroupList(true)` 重新获取群列表，返回刷新后的 Map |
| `group.muteMember(uid)` | 默认 600 秒。直接调用 member.mute() 和 Bot.setGroupBan(gid,uid) 仍为 1800 秒。0 解除，成功时 Promise 解析为 undefined |
| `group.getFileUrl(fid)`、`group.fs.mv(fid,pid)` | 前者返回字符串，后者移动文件。mv、rename 和 rm 成功时返回 void。原有 move 仍可使用 |
| `pickGroup`、`pickMember`、`pickFriend` | 可传 strict，严格模式在当前账号的缓存中检查身份。新增 uid、gid、member.group、title、mute_left、asFriend、asMember、getSimpleInfo |
| `Bot.getChatHistory(message_id,count)` | 由缓存或 get_msg 取得会话和 message_seq。序号缺失时拒绝猜测。group.getChatHistory 的第一个参数是会话序号，0 表示最近消息。好友对象的非零时间戳在最近 100 条中筛选，精确序号查询使用 bot.getFriendMsgHistory |
| `group.markRead(seq)`、`friend.markRead(time)` | 使用当前连接的入站记录，区分群、好友和临时会话。无参数时选最近记录。无法定位时报告 READ_TARGET_UNKNOWN。明确持有真实 ID 时可调用 Bot.reportReaded(id) |
| `group.getAtAllRemainder()`、`group.setAvatar(file)`、`group.sign()` | 分别返回当前账号剩余次数、void、包含 result 的对象。更换群头像使用 set_group_portrait |
| `Bot.imageOcr(file)` | 将 LLBot 的 texts 转为 wordslist、language，支持 String(result)。请只传允许交给协议端识别的图片，协议端可能上传素材 |
| `Bot.getSystemMsg()` | 查询未处理的进群申请、邀请及当前连接中收到的未处理好友申请。只有能唯一匹配当前连接已接收事件的申请可调用 approve，与原事件共用单次处理限制 |
| `Bot.setOnlineStatus(status)`、`Bot.getSignature()` | 支持 11、31、41、50、60、70，使用 LLBot 标准状态并将扩展状态和电量设为 0。签名来自当前账号的 long_nick。online_status 是本地记录，未实时同步其他客户端的状态变动 |

**已知边界**　不提供完整的 icqq 私有协议、密码登录、旧协议消息编码、seq/rand 撤回、频道及讨论组、匿名管理或全部个性化资料接口。没有将 NapCat 的专用方法列为兼容要求。外部协议端不支持的功能可能返回 API 错误。图片识别、状态、已读及系统申请请在授权的隔离环境做最终验证。

## 多账号及扩展能力

正式插件只加载适配层和主人诊断指令。下列群管理、资料变更和文件方法供业务插件调用，调用方需要校验操作权限。先在离线测试台核对动作，再连接测试账号。

### 同群回复和账号过滤

```yaml
enabled: true
defaultAccount: 10001
groupMode: single
accounts:
  - selfId: 10001
    mode: forward-ws
    url: ws://127.0.0.1:3001
    tokenEnv: LLBOT_MAIN
    blockGroups: [3456]
  - selfId: 10002
    mode: forward-ws
    url: ws://127.0.0.1:3003
    tokenEnv: LLBOT_SECOND
    bindGroups: [1234]
    allowGroups: [1234, 5678]
    blockUsers: [8099]
```

- 这些规则作用于多账号列表的入站消息。先按账号检查屏蔽用户、允许群、屏蔽群。空白名单不限制。私聊只检查屏蔽用户。通知、申请和主动发送沿用各自的入口。
- 同一群只能绑定一个启用账号。绑定优先，绑定的机器人离线时不由其他账号回复。禁用绑定账号后，该绑定在停用期间失效。
- 未绑定的群默认沿用 `independent`，各自接收。选择 `single` 后，只让消息中第一个被 @ 的已启用机器人处理，无命中时选默认账号。所选账号不在群内、未上线或被过滤时不会代答。多进程需另行协调。
- 定时任务仍使用默认账号。需要按指定账号主动发送时请使用 `Bot[uin]`。群绑定不会改写显式发送目标。

### 热更新与运维

锅巴面板中的可编辑字段见上文。超时、队列和缓存等高级选项通过 YAML 配置。运行环境就绪后，保存会触发热更新。只调整名字、过滤、绑定和默认账号时会复用连接。重建会话时会重置其内存统计和缓存。新连接在 12 秒内完成账号初始化后才提交文件，新会话在提交前不执行业务。连接失败或文件替换失败时恢复原配置并重新启动必要的旧连接。回滚后的网络恢复时间取决于协议端。反向连接需要 LLBot 在等待期内接入。

| 主人指令 | 功能 |
| --- | --- |
| `#llbot状态`、`#llbot诊断` | 查看当前账号和只读联调结果 |
| `#llbot统计` | 各账号收发、过滤、业务 API 次数、错误比例、平均耗时及断线次数 |
| `#llbot刷新` | 刷新当前账号的好友列表与群列表 |
| `#llbot重连` | 断开当前会话并重试；重连次数用尽后执行会清零计数重新连接 |
| `#llbot重载` | 手动修改 YAML 后读取并应用，查看云崽日志核对结果 |

手工编辑 YAML 时请自行保留备份。重载失败会保留运行配置，磁盘上的手工编辑仍需自行修正。未启动的适配器无法接收指令，使用锅巴或重启云崽。切换云崽自身的 `skip_login` 仍需重启。运行日志会提示离线、断开和联系人刷新失败。设置 `cache.refreshSeconds` 为 30 至 86400 秒可定时刷新，0 表示关闭。`logging.debug` 记录动作名和耗时，不记录参数。

### 重连次数

正向连接断开后按指数退避自动重连，`connection.reconnect` 控制行为：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enable` | `true` | 关闭后断线不再自动重连，需要手动执行 `#llbot重连` |
| `maxAttempts` | `10` | 连续失败达到该次数后停止重连并在日志提示；`0` 表示不限次数 |
| `initialDelayMs` | `1000` | 首次重连等待，之后按指数退避递增 |
| `maxDelayMs` | `30000` | 退避上限 |

次数用尽后适配器进入 `failed` 状态并暂停事件队列，日志会提示检查 LLBot。此时执行 `#llbot重连` 会清零计数重新连接。锅巴可以切换自动重连，次数和等待时间通过 YAML 调整。

### 消息和扩展方法

以下示例中的 `bot` 是 `e.bot` 或 `Bot[uin]`，`g` 是 `bot.pickGroup(groupId)`，`f` 是 `bot.pickFriend(userId)`。扩展能力取决于协议版本、登录状态和账号权限。消息 ID 请取自实际返回值。

| 能力 | 方法 |
| --- | --- |
| 历史与转发 | `g.getChatHistory(0, 20)`、`f.getChatHistory(0, 20)`、`bot.getForwardMsg(resid)`，历史记录单次 1 至 100 条 |
| 回应 | `g.setReaction(messageId, emojiId, true)`，传 false 撤销，`bot.fetchEmojiLike(messageId, emojiId)` 查询 |
| 群公告 | `g.announce(text, image, { pinned: true })`、`g.getNotices()`、`g.deleteNotice(noticeId)` |
| 精华、签到与荣誉 | `g.addEssence(id)`、`g.getEssence()`、`g.removeEssence(id)`、`g.sign()`、`g.getSignedList()`、`g.getHonorInfo('all')` |
| 联系人和临时消息 | `f.thumbUp(2)`、`bot.getStrangerInfo(uid)`、`bot.sendTempMsg(groupId, uid, content)` |
| 机器人资料 | `bot.setNickname(name)`、`bot.setSignature(text)`、`bot.setAvatar(buffer)` |
| 群文件 | `g.fs.mkdir(name)`、`g.fs.stat(fid)`、`g.fs.search(keyword)`、`g.fs.rename(fid, name)`、`g.fs.move(fid, folderId)`、`g.fs.rm(fid)`、`g.fs.df()` |

```js
const card = g.makeForwardMsg([{ message: '第一条' }, { message: '第二条' }], {
  title: '群内摘要', summary: '2 条消息', prompt: '点击查看', news: ['第一条', '第二条']
})
const result = await g.sendMsg(card)
if (result.forward_id) await g.getForwardMsg(result.forward_id)
```

`compatibility.forwardQuote` 默认 `reject`。设为 `node` 时，转发附带的引用会变成第一条转发节点，QQ 原生气泡样式仍需实机确认。`compatibility.parseCQ` 默认关闭，开启后解析入站字符串。出站纯字符串保持纯文本。业务插件可以显式调用 `bot.llbot.parseCQ(text)` 解析可信内容。开启通知后可接收表情回应及精华消息变更。

### 文件与转码边界

文件夹在群根目录创建。指定目录上传用 `g.fs.upload(file, folderId, name, callback)`，回调值 0、50、100 分别表示开始、材料已准备和取得文件 ID，协议端没有提供连续的网络字节进度。搜索遍历根目录和一级子目录。删除、移动和改名会先重新查询文件，校验群和会话。文件夹删除会操作真实数据，请先检查目录内容。

`g.fs.download(file)` 和 `f.getFileUrl(fid)` 取链接。将群文件保存到本机用 `g.fs.saveAs(file, destination, { allowedOrigins: ['https://可信下载主机'] })`。白名单应来自管理员配置，目标文件由调用方指定，不接收消息中的任意路径。仅接受指定来源的 HTTP(S)，拒绝重定向和覆盖，默认最多 64 MiB。协议端的本地路径需通过共享目录访问。

`media.transcode: true` 使用 PATH 中的 FFmpeg，把内联语音转成 MP3、内联视频转成 H.264 MP4，单次限时 30 秒。需要相应编码器。远程链接与共享 URI 直接转交。FFmpeg 是可选外部依赖，发布包未内置。大文件可使用共享目录映射或可访问的 URL。

接口按 [LLBot OneBot 11 插件 1.3.0](https://www.npmjs.com/package/@luckylillia-dev/plugin-onebot11/v/1.3.0) 核对，另见[群历史](https://llonebot.apifox.cn/api-156808591)、[私聊历史](https://llonebot.apifox.cn/api-227239657)、[转发详情](https://llonebot.apifox.cn/api-159742006)和[表情回应](https://llonebot.apifox.cn/api-167098304)。当前版本按本机模拟协议端验收。

## 先检查配置

装好依赖后，在插件目录运行 `node scripts/doctor.js`。默认只校验 `config/config.yaml`，不会创建文件、启动云崽、连接或监听端口。还没有本地配置时，可以用 `node scripts/doctor.js --config config/default.yaml` 检查样例。

多账号默认检查 `defaultAccount`，用 `--account` 指定其他启用账号。可直接运行 `node scripts/doctor.js --config config/multi.example.yaml --account 10002` 离线验证示例。工具会先校验整份配置。

若要检查指定的测试账号，先核对地址和单账号的 `expectedSelfId` 或多账号的 `selfId`，再显式运行 `node scripts/doctor.js --connect`。这一步允许在 `enabled: false` 时单独运行。正向模式连接配置的地址，反向模式需独占配置的端口，最多等待 10 秒。若云崽已占用反向端口，使用下方聊天诊断即可。工具只调用 [OneBot 11 查询接口](https://github.com/botuniverse/onebot-11/blob/master/api/public.md)，逐步检查登录、状态、版本及图片和语音能力。账号不符或离线就停止，不发消息，不读好友和群列表，不审批，不自动重连。

加 `--json` 可输出结构化报告。报告包含状态码、检查项和耗时，省略地址、令牌、账号、昵称与协议端原文。退出码 0 为正常，1 为失败，2 为部分可选能力受限或未知。`CONFIG_OK` 仅说明配置有效，`READY` 仅说明只读检查通过，实际投递仍需测试。

云崽已在线时，主人发送 `#llbot状态` 可看本地状态，发送 `#llbot诊断` 会在现有连接上执行上述查询，并在当前会话回复检查结果。请优先私聊使用。适配器无法收信时请使用命令行。

## 正向 WS 安装

1. 在 LLBot 的 WebUI 安装并启用 `@luckylillia-dev/plugin-onebot11`，添加 **WebSocket 正向** 连接，选用**数组**消息格式。同机部署可使用 `ws://127.0.0.1:3001`。根路径 `/` 同时收事件和调用 API，`/event` 与 `/api` 各自只提供一部分功能。具体设置见 [LLBot 协议开发对接](https://luckylillia.com/guide/develop)。
2. 解压到 Miao-Yunzai 的 `plugins` 目录，确认文件路径是 `plugins/llbot-adapter/index.js`。在云崽根目录执行 `pnpm install`。若已有旧版本，先保留自己的 `config/config.yaml`。
3. 在云崽的 `config/config/bot.yaml` 里设置 `skip_login: true`。主人 QQ、黑白名单、别名和权限沿用云崽配置。避免同时启用其他接管默认 Bot 的适配器。
4. 将插件目录下的 `config/default.yaml` 复制为同目录的 `config.yaml`。也可以先启动一次云崽，让插件自动生成。修改下列字段，保留其余默认值。

```yaml
enabled: true
connection:
  mode: forward-ws
  url: ws://127.0.0.1:3001
  tokenEnv: LLBOT_ACCESS_TOKEN
  token: ""
account:
  expectedSelfId: 123456789  # 改为机器人自己的 QQ 号
```

5. 若 LLBot 设置了 Token，给启动云崽的进程设置同值的 `LLBOT_ACCESS_TOKEN`，或填写插件的 `connection.token`。环境变量优先。不要把 Token 填进 URL 或发到聊天中。跨机器连接需要令牌，使用受信网络或 `wss://`。容器里的 `127.0.0.1` 指向当前容器，分容器部署时要改用云崽能访问的地址。
6. 重启云崽。日志出现 `[LLBot-Adapter] 已就绪` 后，用主人账号发送 `#llbot状态` 核对账号和在线状态，然后在群里试 `#状态`。未连上时请直接检查控制台日志。

## 改用反向 WS

若希望 LLBot 主动连接云崽，保留上述宿主安装步骤，在 LLBot 中只建立一条反向连接。选择收发一体的 Universal 模式和数组消息格式，同机地址用 `ws://127.0.0.1:3002/onebot/v11/ws`。在两端设置相同的非空 Token。以下为插件配置片段，请合并到已有的同名配置项。

```yaml
enabled: true
connection:
  mode: reverse-ws
  reverse:
    host: 127.0.0.1
    port: 3002
    path: /onebot/v11/ws
  tokenEnv: LLBOT_ACCESS_TOKEN
  token: ""  # 此示例从云崽进程的环境变量读取
account:
  expectedSelfId: 123456789  # 必填，改为机器人 QQ 号
```

插件按 [OneBot 11 反向 WS 规范](https://github.com/botuniverse/onebot-11/blob/master/communication/ws-reverse.md) 接收带 `Authorization: Bearer …` 的连接，每次仅接入一个客户端。路径必须完全匹配，不接受查询参数、浏览器 Origin 或分离的 API/Event 连接。收到 `X-Self-ID`、`X-Client-Role` 时会校验，接入后再次查询 `get_login_info` 核对账号。断开后等待 LLBot 重连。监听端提供明文 WS，跨主机请使用受信网络或通过反向代理终止 TLS。

## 通知与申请

锅巴「LLBot 适配器 → 事件」可分别设置「通知事件」和「申请事件」。进退群插件只需 `events.notices: true`（默认开启），不需要 `events.requests`（默认关闭）。手动编辑 YAML 后请执行 `#llbot重载` 或重启。只切换这两项不会重连。**先核对云崽和其他插件的自动加好友、接受邀请、自动退群等策略**。适配器只负责转交事件和执行调用，宿主插件可能立即采取行动。

| 开关 | 转交给 Miao 的事件 |
| --- | --- |
| `notices` | `notice.group` 下的 increase、decrease、admin、ban、recall、poke、upload，`notice.friend` 下的 increase、recall、poke |
| `requests` | `request.friend.add`、`request.friend.single`、`request.group.add`、`request.group.invite` |

原始上报保存在 `e.raw_event`。戳一戳用 `e.operator_id` 和 `e.target_id` 区分操作者与目标。群撤回的 `e.user_id` 是发送者。事件结构参考 [OneBot 通知](https://github.com/botuniverse/onebot-11/blob/master/event/notice.md)。

申请由业务插件在确认权限和意图后调用 `await e.approve(同意与否, 备注或理由)`。第一个参数用布尔值，第二个参数用于好友备注或拒绝加群的理由。也可用 `Bot.setFriendAddRequest(flag, approve, remark)` 或 `Bot.setGroupAddRequest(flag, approve, reason)`。保留原始字符串 flag，不要转成数字或写入公共日志。同一条申请只提交一次，调用失败或超时也不自动重试。断开连接或缓存淘汰后旧申请失效。

## 上线与离线事件

适配器在账号就绪和状态翻转时广播系统事件，与 NapCat 适配器的 `system.online` / `system.offline` 保持一致。监听器按 `system`、`system.online`、`system.offline`、`system.offline.heartbeat`、`system.offline.kickoff` 逐级触发，可用 `Bot.on('system.online', e => {})` 订阅，多账号时也可用 `Bot[QQ].on(...)`。

| 触发时机 | 事件 | `e.sub_type` |
| --- | --- | --- |
| 账号初始化完成、联系人就绪 | `system.online` | 无 |
| 心跳报告 QQ 离线 | `system.offline` | `heartbeat` |
| 心跳报告恢复上线 | `system.online` | 无 |
| LLBot 推送 `bot_offline` | `system.offline` | `kickoff` |

事件携带 `post_type: 'system'`、`notice_type`、`self_id`、`bot`、`adapter: 'LLBot'` 和 `raw_event`。同一状态不重复推送：连续离线心跳只发一次，其他账号的掉线通知会被忽略。系统事件只广播给监听器，不经过宿主 `deal`，因此不会触发插件的常规消息处理流程。

## 群管理和文件接口

以下方法供已有插件调用。正式环境会实际执行操作，调用方负责限制操作者权限，协议端还会检查机器人权限。群管理动作参考 [OneBot 11 公开 API](https://github.com/botuniverse/onebot-11/blob/master/api/public.md)。

| 用途 | 方法与约束 |
| --- | --- |
| 成员管理 | `e.group.muteMember(uid, 秒数)` 默认 600 秒，传 0 解除。另有 `kickMember(uid, msg, block)`、`setCard(uid, card)`、`setAdmin(uid, enable)`、`setTitle(uid, title, duration)`、`pokeMember(uid)` |
| 群设置 | `e.group.muteAll(enable)`、`e.group.setName(name)`、`e.group.quit()`。退群调用固定传 `is_dismiss: false` |
| 群文件 | `e.group.fs.upload(file, '/', name)` 和 `e.group.sendFile(file, '/', name)` 上传到根目录，传入目录 ID 可指定位置。用 `e.group.fs.ls(pid, start, limit)` 列目录，默认根目录前 100 条。向 `e.group.fs.download(file)` 传列表条目或 fid，读取返回对象的 `url` |
| 私聊文件 | `e.friend.sendFile(file, name)` 返回协议端文件 ID。文件单独发送，不与消息段混发 |

上传可传 Buffer、文件路径或 HTTP(S) 地址。返回的 `file://` 链接指向协议端文件系统，`download` 返回链接。没有文件 ID 时会上报 `MISSING_FILE_ID`，请先核对上传结果。接口参考 LLBot 的[群文件上传](https://llonebot.apifox.cn/api-155975222)、[私聊上传](https://llonebot.apifox.cn/api-227234065)、[群文件列表](https://llonebot.apifox.cn/api-227237874)与[文件链接](https://llonebot.apifox.cn/api-227239277)。

## 建议的实机验收

| 操作 | 预期 |
| --- | --- |
| 在测试群发一次 `#状态`，私聊发一次 `#llbot状态` | 各回复一次，账号正确。非主人无法读取诊断信息 |
| 使用已有插件发 `#帮助` | 能收到完整图片。图片渲染仍由原插件和云崽完成 |
| 使用带引用、延时撤回的回复 | 引用正确，撤回的是机器人刚发出的消息 |
| 测试一条常规合并转发和一轮上下文对话 | 转发可打开，下一条回复能继续对话 |
| 断开后恢复同一账号的 WS | 已超时的发送不会自动补发，新指令可用 |
| 核对宿主自动化设置后单独开启通知，在测试群戳机器人 | 已安装的监听插件收到一次对应事件，操作者与目标正确 |
| 通过已有插件上传一个无敏感内容的小文件 | QQ 能打开该文件，协议回执及目录条目的 ID 对应 |

## 兼容范围

- 群聊与私聊支持文本、图片、@、表情、引用、按消息 ID 查询及撤回、普通合并转发。默认忽略自身消息和 `message_sent`。
- 支持 `e.reply()`、`e.group`、`e.friend`、`e.member`、`Bot[uin]`、`Bot.pickGroup()`、`Bot.pickFriend()`、`Bot.pickMember()`、`Bot.fl/gl/gml` 等。群成员按需加载。账号就绪后，定时任务可通过全局 Bot 发送。需要原始 OneBot 响应时使用 `Bot[uin].llbot.call(action, params)`。
- Miao 继续负责黑白名单、冷却、主人判断、命令和上下文。icqq 0.6.10 锁定了联系人方法，插件会在原实例上派生全局 Bot 并沿用原监听器。其他插件若在适配器就绪前保存了旧的 Bot 引用，建议在执行时重新读取全局 Bot。
- 图片支持 Buffer、Uint8Array、ArrayBuffer 和本地文件。二进制视图只发送有效字节。图片段的 `file` 也可用 PNG、JPEG、GIF、WebP 的 Base64 Data URI。单份内联媒体默认上限 5 MiB。大文件可用 LLBot 能访问的 HTTP(S) 图片地址，或设置 `media.localFiles: shared` 并按默认配置中的示例填写路径映射。共享模式要求 LLBot 能读取映射后的文件。
- 语音和视频支持 `record`、`video` 消息段，沿用媒体大小限制，默认不转码。实际播放取决于源格式和协议端。
- [合并转发](https://llonebot.apifox.cn/api-226189162)默认接受普通节点。`compatibility.nestedForward` 默认 `reject`，设为 `flatten` 可按顺序展开嵌套节点，`nodes` 会尝试原生嵌套，属实验性功能。最多嵌套 4 层，总节点上限 200。
- 引用请传真实 `message_id`。本版未实现 icqq 的 `seq/rand`、私有协议及签名接口。

## 常见问题

| 日志或现象 | 处理方式 |
| --- | --- |
| `WS_AUTH`、`WS_POLICY` | 核对两端 Token、环境变量优先级和访问策略。不要把令牌附到日志或 URL 中 |
| `QQ_OFFLINE` 或 `STATUS_UNKNOWN` | 分别表示 QQ 明确离线和未取得可靠在线状态。核对登录和状态接口响应 |
| `DEGRADED` | 账号在线，查看具体可选检查项。返回“不支持”、接口失败和没有明确回答会分别显示 |
| `ACCOUNT_NOT_READY` 或 `ACCOUNT_OFFLINE` | 等待目标账号就绪或重新上线。不会自动补发或改用其他账号 |
| `ACCOUNT_MISMATCH` 或 `ACCOUNT_CHANGED` | 核对实际账号和 `expectedSelfId`。反向连接账号不符时会断开并继续等待。正向模式会停止，修改后重启云崽 |
| `EADDRINUSE` 或反向 WS 一直等待 | 检查监听端口占用、路径、Token 和 LLBot 的反向连接类型。端口冲突修复后需重启 |
| `ADAPTER_CONFLICT` | 检查 `skip_login` 和其他适配器是否占用相同账号或默认 Bot |
| `WS_ERROR` 或反复重连 | 检查正向 WS 地址、端口、令牌和网络。不要使用 WebUI 端口 |
| `API_TIMEOUT` 或 `MISSING_MESSAGE_ID` | 发送结果未知，先确认聊天记录，避免重复发送 |
| 消息里出现原始 CQ 字符 | 将 LLBot 上报格式设为数组。纯字符串按文本处理 |

停用时设置插件的 `enabled: false` 并重启。若要恢复原有登录方式，同时还原云崽原来的 `skip_login` 配置。

## 测试记录

本仓库包含 144 项自动化测试，使用本机回环地址和临时端口，无需 QQ 账号。在安装好依赖的插件目录执行 `pnpm run check` 和 `pnpm test`。历史联调使用了独立测试台，同时覆盖正向和反向 WS。测试台及其演示指令不随本仓库提供。

使用 [Miao-Yunzai 3.1.3 快照](https://github.com/yoimiya-kokomi/Miao-Yunzai/tree/171cf1be6ef4f3900b4e2be452f3015974296cc6)、icqq 0.6.10、Node.js 24 验证串行和并行加载。测试台使用云崽的 Bot、事件监听器、加载器、Runtime、渲染入口、主动复读示例和状态插件。另有 [miao-plugin 帮助模块](https://github.com/yoimiya-kokomi/miao-plugin/tree/202a4d694e192b175f7a48d719ccdd6dc0a4793a/apps/help) 参与指令、身份过滤及图片回复测试。模板和 SVG 渲染后端为测试台专用。OneBot、Redis、游戏数据和宿主配置为模拟。尚未验证真实 QQ 投递、原版 Chromium 主题、完整游戏业务或其他插件的全部能力。
