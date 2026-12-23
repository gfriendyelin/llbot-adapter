# icqq 0.6.10 与 Miao-Yunzai 兼容核对

基线为 Miao-Yunzai 171cf1b、icqq 0.6.10、LLBot OneBot 11 插件 1.3.0。用 napcat-adapter e952e41 对照宿主接入思路，协议动作由 LLBot 对应版本的注册表核对。

## 云崽本体调用

抽查了本体 lib 和 plugins 中直接使用的账号、群、好友与成员接口。下表为接口和路径核对情况。完整业务、游戏数据、外部权限与 QQ 投递仍需真实环境。

| 入口 | 适配内容 |
|---|---|
| lib/plugins/loader.js、lib/common/common.js | 按 self_id 找 Bot、群成员与权限、私聊、合并转发、引用和延时撤回 |
| plugins/other/restart.js | 显式 Bot[uin] 后按原群或原用户发送 |
| plugins/genshin/model/exportLog.js | 群和私聊文件发送，入站文件 name、fid，getFileUrl |
| plugins/genshin/model/mysNews.js | 指定 Bot 取群与主动推送 |
| plugins/system、plugins/other | 账号统计、昵称和权限、群成员缓存、通知及申请 |

## RC.4 对原 46 项的核对

核对 Miao-Yunzai 171cf1b 仓库下 108 个受版本控制的 JS、MJS、CJS、TS 源文件，检查直接名称引用与上下文。外部插件和动态拼接的调用不在这项静态核对的保证范围内。

- 直接调用只有 `Client.login()`，位于 `lib/bot.js:22`、`lib/events/login.js:220`。`lib/bot.js:19` 在开启 `skip_login` 时已走另一分支。因此 LLBot 模式没有发现依赖这 46 项的本体业务调用。
- 验证流程使用 submitSlider、sendSmsCode、submitSmsCode，是三个旧别名的新版写法，也仅用于原生登录。目录变量 dir 属于插件加载器等对象，`plugins/system/invite.js` 监听的是邀请事件并调用 `e.approve()`，没有调用 `Group.invite()`。
- 补充 4 个同步读取入口 `cookies`、`getCookies()`、`bkn`、`getCsrfToken()`。底层使用 LLBot OneBot 11 1.3.0 的异步查询。仅对已固定账号和明确配置的域加载，缓存未就绪、断线或超时时返回空字符串或 0。以模拟数据验证，实际登录态尚未验证。
- 另有两个本地兼容字段。`dir` 在首次访问时创建独立的 `data/llbot-adapter/<账号>` 目录，`bid` 与 icqq 0.6.10 初始化值相同，为空字符串。二者均无需协议动作。

### 缺少等价实现的 40 项

按所属类分别计算同名入口。依据为 LLBot OneBot 11 插件 1.3.0 的注册处理器和实际参数语义。其他协议、私有接口及未来版本不在本次结论内。

| 类型 | 类 | 未覆盖名称 | 原因 |
|---|---|---|---|
| 本地认证与登录 | Client | `login`、`password_md5`、`sliderLogin`、`sendSMSCode`、`submitSMSCode` | QQ 登录及验证由 LLBot 客户端负责。云崽开启 skip_login 后不执行原生登录。 |
| 频道与讨论组 | Client | `pickDiscuss`、`pickGuild`、`guilds`、`reloadGuilds`、`getGuildList`、`getGuildInfo`、`getChannelInfo`、`getChannelList`、`getGuildMemberList`、`sendGuildMsg`、`sendDiscussMsg` | get_guild_list 在此版只返回 null，无可用频道或讨论组接口。 |
| 黑名单及陌生人 | Client | `blacklist`、`reloadBlackList`、`reloadStrangerList` | 没有全量拉取接口。getStrangerList 只能读当前会话观察到的用户。 |
| 资料与收藏 | Client | `setGender`、`setBirthday`、`setDescription`、`deleteStamp` | set_qq_profile 仅映射昵称与签名，收藏表情只能读取。 |
| 好友分组管理 | Client | `addClass`、`deleteClass`、`renameClass` | 只能查询分组或将好友移入已有分组。 |
| 匿名群管理 | Client | `setGroupAnonymousBan`、`setGroupAnonymous` | 没有匿名开关及匿名禁言接口。 |
| 群成员屏蔽 | Client | `setGroupMemberScreenMsg` | 群消息免打扰无法替代指定成员屏蔽。 |
| 主动社交 | Client | `addFriend`、`inviteFriend` | 申请审批无法主动加好友或邀请入群。 |
| 匿名与群内操作 | Group | `setScreenMemberMsg`、`allowAnony`、`muteAnony`、`getAnonyInfo`、`invite` | 没有指定成员屏蔽、匿名及主动邀请的等价接口。 |
| 好友验证 | User | `getAddFriendSetting` | 没有读取对方好友验证方式的接口。 |
| 私聊文件 | Friend | `recallFile` | 普通消息撤回无法等价撤回离线文件。 |
| 群成员操作 | Member | `setScreenMsg`、`addFriend` | 没有指定成员屏蔽、主动加好友的等价接口。 |

## 命名核对

从对应 .d.ts 中提取各主类直接声明的公开成员名，按对象检查入口是否存在。包含属性，重载只计一次。未将私有项、基类、合并声明和依赖的全部能力纳入统计。存在同名入口不保证参数和行为完全等价。

### Client

已提供的名称共 76 项。

`pickGroup`、`pickFriend`、`pickMember`、`pickUser`、`logger`、`config`、`fl`、`sl`、`gl`、`gml`、`classes`、`status`、`nickname`、`sex`、`age`、`stamp`、`tiny_id`、`stat`、`setOnlineStatus`、`setNickname`、`setSignature`、`getSignature`、`setAvatar`、`getRoamingStamp`、`getSystemMsg`、`reloadFriendList`、`reloadGroupList`、`cleanCache`、`getVideoUrl`、`getForwardMsg`、`makeForwardMsg`、`imageOcr`、`getFriendList`、`getGroupList`、`setEssenceMessage`、`removeEssenceMessage`、`getStrangerList`、`getStrangerInfo`、`getGroupInfo`、`getGroupMemberList`、`getGroupMemberInfo`、`sendPrivateMsg`、`sendGroupMsg`、`sendGroupSign`、`sendTempMsg`、`deleteMsg`、`reportReaded`、`getMsg`、`getChatHistory`、`setGroupWholeBan`、`setGroupName`、`sendGroupNotice`、`setGroupAdmin`、`setGroupSpecialTitle`、`setGroupCard`、`setGroupKick`、`setGroupBan`、`setGroupLeave`、`sendGroupPoke`、`deleteFriend`、`sendLike`、`setPortrait`、`setGroupPortrait`、`acquireGfs`、`setFriendAddRequest`、`setGroupAddRequest`、`group`、`user`、`em`、`online_status`、`getCookies`、`getCsrfToken`、`cookies`、`bkn`、`dir`、`bid`

未提供的名称包括 `pickDiscuss`、`pickGuild`、`password_md5`、`guilds`、`blacklist`、`login`、`setGender`、`setBirthday`、`setDescription`、`deleteStamp`、`addClass`、`deleteClass`、`renameClass`、`reloadStrangerList`、`reloadGuilds`、`reloadBlackList`、`getGuildList`、`getGuildInfo`、`getChannelInfo`、`getChannelList`、`getGuildMemberList`、`sendGuildMsg`、`sendDiscussMsg`、`setGroupAnonymousBan`、`setGroupAnonymous`、`setGroupMemberScreenMsg`、`addFriend`、`inviteFriend`、`sliderLogin`、`sendSMSCode`、`submitSMSCode`。

### Group

已提供的名称共 34 项。

`info`、`name`、`is_owner`、`is_admin`、`all_muted`、`mute_left`、`fs`、`pickMember`、`getAvatarUrl`、`renew`、`getMemberMap`、`addEssence`、`removeEssence`、`sendFile`、`sendMsg`、`recallMsg`、`setName`、`muteAll`、`announce`、`setRemark`、`getAtAllRemainder`、`markRead`、`getChatHistory`、`getFileUrl`、`setAvatar`、`sign`、`quit`、`setAdmin`、`setTitle`、`setCard`、`kickMember`、`muteMember`、`pokeMember`、`getMuteMemberList`

未提供的名称包括 `setScreenMemberMsg`、`allowAnony`、`muteAnony`、`getAnonyInfo`、`invite`。

### User

已提供的名称共 17 项。

`uid`、`user_id`、`asFriend`、`asMember`、`getAvatarUrl`、`thumbUp`、`getSimpleInfo`、`getChatHistory`、`markRead`、`recallMsg`、`sendMsg`、`addFriendBack`、`setFriendReq`、`setGroupReq`、`setGroupInvite`、`getFileInfo`、`getFileUrl`

未提供的名称包括 `getAddFriendSetting`。

### Friend

已提供的名称共 13 项。

`info`、`nickname`、`sex`、`remark`、`class_id`、`class_name`、`setRemark`、`setClass`、`poke`、`delete`、`sendFile`、`forwardFile`、`searchSameGroup`

未提供的名称包括 `recallFile`。

### Member

已提供的名称共 17 项。

`gid`、`info`、`group_id`、`card`、`title`、`is_friend`、`is_owner`、`is_admin`、`mute_left`、`group`、`renew`、`setAdmin`、`setTitle`、`setCard`、`kick`、`mute`、`poke`

未提供的名称包括 `setScreenMsg`、`addFriend`。

### Gfs

已提供的名称共 16 项。

`gid`、`group_id`、`group`、`client`、`df`、`stat`、`dir`、`ls`、`mkdir`、`rm`、`rename`、`mv`、`upload`、`forward`、`forwardOfflineFile`、`download`

本次提取的名称均有对应入口。

## 使用边界

- 授权、登录和私有协议由 LLBot 处理。无法还原原 icqq 的本地设备、密码登录、频道、讨论组、匿名群管理和底层协议操作。接口索引只针对 LLBot 的 OneBot 11 模块。
- 未把黑名单、好友分组创建、主动加好友、邀请、屏蔽指定群员等功能替换成效果不同的操作。deleteFriend 和 friend.delete 必须显式传 false 才仅删除，不代为拉黑。
- 陌生人列表只记录本连接观察到的私聊用户。分组名称需调用 reloadFriendCategories，searchSameGroup 可能查多份成员列表。sex、age 在调用自身资料查询后更新。
- getSystemMsg 的好友部分来自当前连接事件缓存，进群申请取自协议端。审批仅允许与当次连接匹配且未处理的申请。
- 通过协议取链接再上传实现文件转发，可能消耗上传流量。群转群仅接受本会话取到的真实文件对象，私聊文件和视频链接依赖协议端缓存。cleanCache 只清理适配器的表情缓存。
- 私聊历史时间筛选只搜索最近 100 条，按 icqq 最多返回 20 条。较早位置无法确认时返回错误。消息引用与撤回使用真实 message_id。
- 分享及位置转为文本。小表情使用普通表情映射。闪照拒绝降级以免意外公开。Miao 原加载器清空 segment.button，不能把 QQ 交互按钮计为已验证。
- 账号的 group、user 订阅可调用返回的函数退订，未提供完整 TripTrap 链式接口。仅显式订阅 notice.llbot.flash_file 接收无用户身份的闪传进度。
- 详见 [LLBot 动作索引](LLBot-API.md) 与 [安装说明](README.md)。
