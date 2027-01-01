# NGA 提醒助手

订阅 NGA 主题帖里的用户，有新回复时收到提醒。你可以在同一帖里关注多人，按时间读对话，也可以跨帖查看最新回复。

![置顶的主题会话中，分割线标出新消息，题主松风的回复靠右](assets/conversation.png)

## 启动

**直接运行**适合需要系统桌面通知的用户。准备 Python 3.11+ 和 [uv](https://docs.astral.sh/uv/) 后，在项目目录运行：

```bash
uv sync
uv run nga-reminder
```

**Docker Desktop** 用户也可以在项目目录运行：

```bash
docker compose up -d --build
```

两种方式都使用 [本机界面](http://127.0.0.1:8765/)。Docker 将订阅和设置保存在 `nga-data` 数据卷，重建容器会保留这些数据。

## 添加第一条订阅

1. 登录 [NGA](https://bbs.nga.cn)，按 F12，在「应用 / Application → Cookies」复制 `ngaPassportUid` 和 `ngaPassportCid`，分别填进引导页的账号设置。
2. 在 NGA 复制包含 `tid` 和 `authorid` 的主题链接。订阅楼主时，可以直接复制「只看楼主」的链接。订阅其他用户时，可以填写 `tid=主题ID&authorid=用户UID`。
3. 设置订阅起始时间与更新间隔。起始时间设在未来时，助手到点后开始检查。

| 添加订阅 | 设置提醒 |
| --- | --- |
| ![填写主题链接与订阅别名](assets/add-subscription.png) | ![设置订阅时间和更新间隔](assets/onboarding-settings.png) |

同一帖再关注其他人，打开「主题会话 → 用户管理」，输入对方的 UID。匿名回复无法按用户订阅。

配置账号后，添加或复制订阅时会先向 NGA 核对主题和用户。对方还没在帖里发言也能订阅。若提示找不到主题或用户，请核对 ID 后重试。未配置账号时可离线添加，但无法核验。

<details>
<summary>一次关注多人？试试「批量添加」</summary>

在「用户管理 → 批量添加」粘贴 UID 或 NGA 用户主页链接，用空格、逗号或换行分隔。核对预览后点「添加」，每次最多新增 50 人。助手会跳过已订阅、重复和格式有误的条目，并自动分配头像颜色。

![批量添加预览，6 项输入中有 3 位新用户、2 项跳过、1 项格式有误](assets/batch-add.png)

</details>

## 选择阅读模式

### 主题会话

适合同帖关注多人。在左侧输入主题名、别名、昵称、TID 或 UID 找到会话。打开后默认显示最新回复，向上翻可加载更早的记录。

#### 查找回复

点会话右上角的「查找」，输入关键词或楼层号（如 `#143`）。可多选用户、限定日期、只看题主，或切换时间排序。只搜索本帖自订阅起始时间以来已保存的回复，不会向 NGA 发起搜索请求。

![搜索「手柄」后，右侧列出匹配的回复，会话中高亮第 143 楼](assets/reply-search.png)

- **看上下文**　点搜索结果定位到对应楼层。点底部「返回搜索结果」，保留关键词和筛选条件。
- **追溯引用**　点带箭头的引用可查看原消息，再点「返回上次阅读」逐级返回。找不到原消息时只显示摘要。
- **回到最新**　翻看历史时，新回复不会打断阅读。点底部的「新消息」即可回到最新一条。

#### 管理会话

- **接着读**　点标题下的未读提示，跳到第一条未读回复。支持点击跳转的通知会直接打开对应会话，短暂高亮目标楼层。
- **整理会话**　右键左侧主题或点「⋯」，可置顶或将本帖标为已读。误点后可立即撤销。
- **只看一个人**　右键消息气泡（手机上长按），选「只看该用户」。取消筛选后回到原来的阅读位置。

<details>
<summary>查看消息菜单、用户管理和主题设置</summary>

消息菜单还可以复制正文或楼层链接。选「查看用户楼层」可向下翻看更早的回复，点「定位」回到会话查看上下文。会话、订阅列表和楼层侧窗都只自动标记实际显示过的回复。

![右键消息可复制、筛选用户或查看楼层](assets/message-menu.png)

点聊天头像可修改昵称和头像颜色。在「用户管理」里点皇冠设置题主，关闭弹窗后题主的回复靠右。点用户旁的「⋯」可暂停、恢复追踪或移除订阅。在「主题管理」中可修改主题别名和头像。

| 用户管理 | 主题管理 |
| --- | --- |
| ![用户管理中的更多操作菜单](assets/user-menu.png) | ![设置主题别名和头像](assets/topic.png) |

</details>

#### 复制订阅与删除主题

右键左侧主题或点「⋯」，选择以下操作。

- **复制订阅**　换到续帖时，输入目标主题 ID 即可。确认前可查看新增和跳过的人数，完成后自动打开目标会话。原帖订阅不变。
- **删除主题**　核对订阅和回复数量，按提示输入确认文字（如 `删除101`）。这会永久清除该主题的本地订阅、回复、通知记录和主题设置，不影响 NGA 原帖。

| 复制到已有主题 | 确认删除主题 |
| --- | --- |
| ![复制到续帖，新增 2 位用户，跳过已订阅的青岚](assets/copy-topic.png) | ![输入删除101，确认移除 3 条订阅和 126 条本地回复](assets/delete-topic.png) |

复制时，新订阅沿用昵称和头像颜色，默认开启追踪。已经订阅的用户保留原设置。目标主题未设题主时沿用原题主，已有题主则保持不变。

### 订阅列表

适合在不同帖子里关注用户。「全部通知」按发帖时间排列，最新回复在上方。点昵称或头像，只看该用户在这篇帖子里的回复。

![订阅列表按主题区分同名用户，左侧显示未读数量，右侧用红点标出未读回复](assets/main-dark.png)

- **找订阅**　左侧可搜昵称、主题名、UID 或 TID。同一个人在不同帖子里的订阅分行显示，主题名在昵称下方。手机上点左上角的返回箭头展开列表。
- **查回复**　点右上角「查找」，输入关键词或楼层号（如 `#143`）。在「全部通知」里可跨帖搜索，选中一条订阅后只查这条订阅。
- **管理未读**　切到「未读」集中查看。筛选未读或搜索回复时，浏览不会自动标为已读。点消息旁的「⋯」可切换已读状态，误点「全部已读」后可立即撤销。
- **看上下文**　点消息旁的主题名，进入「主题会话」并定位到该楼层。点底部「返回订阅列表」，保留搜索条件和阅读位置。

<details>
<summary>查看搜索和消息菜单示例</summary>

![左侧搜索青岚找到两条订阅，右侧在全部通知中搜索手柄，展开消息菜单可定位到主题会话](assets/inbox-search.png)

</details>

两种模式都能点楼层跳转到 NGA 原帖。浏览器会记住你的选择，切换模式不影响抓取和提醒。

<details>
<summary>不确定选哪种？点顶部的问号，查看根据订阅分布给出的建议。</summary>

![模式帮助根据同帖多人订阅的占比推荐主题会话](assets/mode-help.png)

</details>

## 导出回复

点右上角账号设置旁的导出按钮。可按主题、昵称、TID 或 UID 搜索，切换导出方式会保留勾选。

| 想保存什么 | 选择方式 | 下载结果 |
| --- | --- | --- |
| 同一帖里几个人的对话 | 按主题，展开主题可单选用户 | 每个主题一份文件，按回复时间从早到晚合并 |
| 每位用户在各帖的回复 | 按订阅，勾选所需订阅 | 每条订阅一份文件，即使来自同一帖也分开保存 |

![按主题导出，勾选其中两位用户，合并为一份 XLSX 文件](assets/export-subscriptions.png)

**XLSX** 每条回复一行，包含订阅名称、回复时间和回复内容。**JSON** 还保留订阅信息、引用和楼层链接。点「查看内容」可预览每份文件的前 5 条回复。

下载包含所选订阅的**全部本地记录**，不受当前订阅起始时间限制。单个文件直接下载，多个文件自动打包成 ZIP。

<details>
<summary>查看多主题 ZIP 示例</summary>

![选择两个主题后，预览 ZIP 内的两份 JSON 文件](assets/export-zip.png)

</details>

## Docker 桌面通知

Docker 容器通过宿主机上的桥接程序发送系统通知。先在项目目录的 `.env` 中设置同一随机口令：

```dotenv
NGA_BRIDGE_TOKEN=your-random-token
NGA_NOTIFY_WEBHOOK_TOKEN=your-random-token
```

重新执行 `docker compose up -d`，再在宿主机运行：

```bash
uv sync
uv run python scripts/notify_bridge.py
```

Windows 和 macOS 可直接运行。Linux 桌面需要安装 `notify-send`，例如 Ubuntu 的 `libnotify-bin`。打开「添加订阅 → 测试通知」确认通道。如需浏览器通知，在同一窗口开启并允许网页通知权限，使用时保留网页。

## 抓取频率与使用边界

助手通过只读接口查询回复。默认每 60 秒检查一轮，界面最短档位为 30 秒，请求基础间隔为 330 ms。Cookie 保存在本机。使用说明和来源见 [COMPLIANCE.md](COMPLIANCE.md)、[NGA 用户协议](https://bbs.nga.cn/misc/legal/1/agreement.html)、[通用版规](https://bbs.nga.cn/read.php?tid=22586501) 和 [robots.txt 地址](https://bbs.nga.cn/robots.txt)。

## 开发沙盒

```bash
docker compose -f compose.sandbox.yml up -d --build
```

打开 [沙盒界面](http://127.0.0.1:18765/)。沙盒有独立数据卷和内部网络，使用模拟 NGA 与通知接收器。用 `10001` 和 `sandbox` 配置账号，订阅 `tid=101&authorid=20001`，然后注入一条回复：

```bash
docker compose -f compose.sandbox.yml exec mock python /sandbox/mock_nga.py reply 101 20001 "沙盒测试回复"
```

沙盒默认关闭定时检查。执行 `curl -X POST http://127.0.0.1:18765/api/check` 手动检查，在网页查看通知列表。用 `docker compose -f compose.sandbox.yml logs mock` 查看模拟通知，模拟回复会随模拟容器重启清空。

```bash
uv sync --extra dev
uv run pytest
uv run ruff check src tests scripts
```

## 许可

MIT。协议实现参考 [ngapost2md](https://github.com/ludoux/ngapost2md)、[nga-hub-skill](https://github.com/beckyeeky/nga-hub-skill) 和 [NGA-Post-Saver](https://github.com/xhoxye/NGA-Post-Saver)。
