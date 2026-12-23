# LLBot OneBot 11 插件 1.3.0 动作索引

按安装包实际注册的 121 个基础动作生成。117 个有命名调用入口，另外 4 个返回明确的能力限制。索引和模拟路由检查不代表 QQ 真机支持。

用受信任的业务插件调用 `await e.bot.llbot.actions.get_group_album_list({group_id:e.group_id})`，得到响应 data。需要完整回执时沿用 `e.bot.llbot.call(action,params)`。使用前用 `e.bot.llbot.describe(name)` 核对动作和限制。账号不就绪时沿用适配器的拒绝策略。

群对象可以使用 `await e.group.llbot.actions.get_group_album_list()`。好友对象与成员对象也可使用 llbot.actions，仅挂载能确定对象归属的动作，相应 ID 自动绑定。参数列为调用提示。问号表示未显式标必填，空缺或继承的规则须查对应版本协议文档。业务插件负责权限、数据校验及确认操作对象。不要把任意动作名、令牌、地址或参数直接开放给聊天输入。部分动作会改变账号、成员、文件及协议端状态，或返回敏感数据。

| 动作名 | 模块 | 参数提示 | 入口 |
|---|---|---|---|
| `_delete_group_notice` | llbot/group | group_id notice_id | 可调用 |
| `_get_group_notice` | go-cqhttp | group_id | 可调用 |
| `_get_group_notice_acklist` | llbot/group | group_id notice_id list_type? | 可调用 |
| `_send_group_notice` | go-cqhttp | group_id content image? pinned? confirm_required? is_show_edit_card? tip_window? send_new_member? | 可调用 |
| `batch_delete_group_member` | llbot/group | group_id user_ids | 可调用 |
| `can_send_image` | system | 见协议定义 | 可调用 |
| `can_send_record` | system | 见协议定义 | 可调用 |
| `clean_cache` | system | 见协议定义 | 协议端清理动作尚未实现 |
| `create_group_album` | llbot/group/GroupAlbum | group_id name desc? | 可调用 |
| `create_group_file_folder` | go-cqhttp | group_id name | 可调用 |
| `delete_essence_msg` | go-cqhttp | message_id | 可调用 |
| `delete_friend` | go-cqhttp | user_id | 可调用 |
| `delete_group_album` | llbot/group/GroupAlbum | group_id album_id | 可调用 |
| `delete_group_file` | go-cqhttp | group_id file_id busid? | 可调用 |
| `delete_group_folder` | go-cqhttp | group_id folder_id | 可调用 |
| `delete_msg` | msg | message_id | 可调用 |
| `download_file` | go-cqhttp | url? base64? headers? | 可调用 |
| `download_flash_file` | llbot/file | share_link? file_set_id? | 可调用 |
| `fetch_custom_face` | llbot/msg | 见协议定义 | 可调用 |
| `fetch_emoji_like` | llbot/msg | message_id emoji_id? emojiId? count? cookie? | 可调用 |
| `forward_friend_single_msg` | llbot/msg | user_id message_id | 可调用 |
| `forward_group_single_msg` | llbot/msg | group_id message_id | 可调用 |
| `friend_poke` | llbot/user | user_id target_id? | 可调用 |
| `get_ai_characters` | llbot/msg | group_id? chat_type? | 可调用 |
| `get_config` | llbot/system | 见协议定义 | 可调用 |
| `get_cookies` | user | domain | 可调用 |
| `get_credentials` | system | domain | 可调用 |
| `get_csrf_token` | system | 见协议定义 | 可调用 |
| `get_doubt_friends_add_request` | llbot/user | count? | 可调用 |
| `get_essence_msg_list` | go-cqhttp | group_id | 可调用 |
| `get_file` | file | file? file_id? download? | 可调用 |
| `get_flash_file_download_urls` | llbot/file | share_link? file_set_id? | 可调用 |
| `get_flash_file_info` | llbot/file | share_link? file_set_id? | 可调用 |
| `get_forward_msg` | go-cqhttp | message_id? id? | 可调用 |
| `get_friend_list` | user | 见协议定义 | 可调用 |
| `get_friend_msg_history` | llbot/msg | user_id message_seq? count? reverseOrder? | 可调用 |
| `get_friends_with_category` | llbot/user | 见协议定义 | 可调用 |
| `get_group_album_list` | llbot/group/GroupAlbum | group_id | 可调用 |
| `get_group_album_media_list` | llbot/group/GroupAlbum | group_id album_id attach_info? | 可调用 |
| `get_group_at_all_remain` | go-cqhttp | group_id | 可调用 |
| `get_group_file_system_info` | go-cqhttp | group_id | 可调用 |
| `get_group_file_url` | go-cqhttp | group_id file_id | 可调用 |
| `get_group_files_by_folder` | go-cqhttp | group_id folder_id | 可调用 |
| `get_group_honor_info` | group | group_id type? | 可调用 |
| `get_group_ignore_add_request` | llbot/group | 见协议定义 | 协议端已改用 get_group_system_msg |
| `get_group_info` | group | group_id no_cache? | 可调用 |
| `get_group_list` | group | no_cache? | 可调用 |
| `get_group_member_info` | group | group_id user_id no_cache? | 可调用 |
| `get_group_member_list` | group | group_id no_cache? | 可调用 |
| `get_group_msg_history` | go-cqhttp | group_id message_seq? count? reverseOrder? | 可调用 |
| `get_group_root_files` | go-cqhttp | group_id | 可调用 |
| `get_group_shut_list` | llbot/group | group_id | 可调用 |
| `get_group_signed_list` | llbot/group | group_id | 可调用 |
| `get_group_system_msg` | go-cqhttp | 见协议定义 | 可调用 |
| `get_guild_list` | group | 见协议定义 | 协议端没有提供频道数据 |
| `get_image` | file | file download? | 可调用 |
| `get_login_info` | system | 见协议定义 | 可调用 |
| `get_msg` | msg | message_id | 可调用 |
| `get_private_file_url` | llbot/file | file_id | 可调用 |
| `get_profile_like` | llbot/user | start? count? | 可调用 |
| `get_profile_like_count` | llbot/user | user_id | 可调用 |
| `get_profile_like_me` | llbot/user | start? count? | 可调用 |
| `get_qq_avatar` | llbot/user | user_id? group_id? | 可调用 |
| `get_recommend_face` | llbot/msg | word | 可调用 |
| `get_record` | file | file out_format? | 可调用 |
| `get_rkey` | llbot/file | 见协议定义 | 可调用 |
| `get_robot_uin_range` | llbot/system | 见协议定义 | 可调用 |
| `get_status` | system | 见协议定义 | 可调用 |
| `get_stranger_info` | go-cqhttp | user_id | 可调用 |
| `get_version_info` | system | 见协议定义 | 可调用 |
| `group_poke` | llbot/group | group_id user_id | 可调用 |
| `llonebot_debug` | llbot/system | apiClass method args? | 可调用 |
| `mark_msg_as_read` | go-cqhttp | message_id | 可调用 |
| `move_group_file` | llbot/file | group_id file_id parent_directory target_directory | 可调用 |
| `ocr_image` | go-cqhttp | image | 可调用 |
| `rename_group_file` | llbot/file | group_id file_id current_parent_directory new_name | 可调用 |
| `rename_group_file_folder` | llbot/file | group_id folder_id new_folder_name | 可调用 |
| `reshare_flash_file` | llbot/file | share_link? file_set_id? | 可调用 |
| `scan_qrcode` | llbot/system | file | 协议端明确不支持扫码 |
| `send_forward_msg` | go-cqhttp | user_id? group_id? messages? message? message_type? source? news? summary? prompt? | 可调用 |
| `send_group_ai_record` | llbot/msg | character group_id text chat_type? | 可调用 |
| `send_group_forward_msg` | go-cqhttp | group_id messages source? news? summary? prompt? | 可调用 |
| `send_group_msg` | group | group_id message auto_escape? | 可调用 |
| `send_group_sign` | go-cqhttp | group_id | 可调用 |
| `send_like` | user | user_id times? | 可调用 |
| `send_msg` | msg | message_type? user_id? group_id? message auto_escape? | 可调用 |
| `send_pb` | llbot/system | cmd hex | 可调用 |
| `send_poke` | llbot/msg | group_id? user_id target_id? | 可调用 |
| `send_private_forward_msg` | go-cqhttp | user_id messages source? news? summary? prompt? | 可调用 |
| `send_private_msg` | msg | user_id message group_id? auto_escape? | 可调用 |
| `set_config` | llbot/system | milky? satori? ob11? webui? log? ffmpeg? musicCardSignUrl? musicSignUrl? msgCacheExpire? | 可调用 |
| `set_doubt_friends_add_request` | llbot/user | flag | 可调用 |
| `set_essence_msg` | go-cqhttp | message_id | 可调用 |
| `set_friend_add_request` | user | flag approve? remark? | 可调用 |
| `set_friend_category` | llbot/user | user_id category_id | 可调用 |
| `set_friend_remark` | llbot/user | user_id remark? | 可调用 |
| `set_group_add_request` | group | flag approve? reason? | 可调用 |
| `set_group_admin` | group | group_id user_id enable? | 可调用 |
| `set_group_ban` | group | group_id user_id duration? | 可调用 |
| `set_group_card` | group | group_id user_id card? | 可调用 |
| `set_group_file_forever` | llbot/file | group_id file_id | 可调用 |
| `set_group_kick` | group | group_id user_id reject_add_request? | 可调用 |
| `set_group_leave` | group | group_id | 可调用 |
| `set_group_msg_mask` | llbot/group | group_id mask | 可调用 |
| `set_group_name` | group | group_id group_name | 可调用 |
| `set_group_portrait` | go-cqhttp | group_id file | 可调用 |
| `set_group_remark` | llbot/group | group_id remark? | 可调用 |
| `set_group_special_title` | go-cqhttp | group_id user_id special_title? | 可调用 |
| `set_group_whole_ban` | group | group_id enable? | 可调用 |
| `set_input_status` | llbot/user | user_id event_type | 可调用 |
| `set_msg_emoji_like` | llbot/msg | message_id emoji_id set? | 可调用 |
| `set_online_status` | llbot/user | status ext_status battery_status | 可调用 |
| `set_qq_avatar` | llbot/user | file | 可调用 |
| `set_qq_profile` | go-cqhttp | nickname? personal_note? | 可调用 |
| `set_restart` | system | 见协议定义 | 可调用 |
| `unset_msg_emoji_like` | llbot/msg | message_id emoji_id | 可调用 |
| `upload_flash_file` | llbot/file | title? paths | 可调用 |
| `upload_group_album` | llbot/group/GroupAlbum | group_id album_id files | 可调用 |
| `upload_group_file` | go-cqhttp | group_id file name? folder? folder_id? | 可调用 |
| `upload_private_file` | go-cqhttp | user_id file name? | 可调用 |
| `voice_msg_to_text` | llbot/msg | message_id | 可调用 |
