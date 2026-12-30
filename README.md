# NGA 提醒助手

订阅 NGA 主题帖里的用户，有新回复时收到提醒。你可以在同一帖里关注多人，按时间读对话，也可以跨帖查看最新回复。

![主题会话中，松风的回复靠右，青岚和远川的回复靠左](assets/conversation.png)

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

同一帖再关注其他人，打开「主题会话 → 用户管理」，输入对方的 UID 即可。匿名回复无法按用户订阅。

## 选择阅读模式

**主题会话** 适合同帖关注多人。左侧按主题汇总未读数，右侧按时间排列回复。打开会话或收到新回复时自动滚到最新一条，向上滚动可加载更早的回复。点标题旁的「原帖」可回到 NGA。

- **用户管理**：新增订阅时，助手会自动挑选本帖较少使用的头像颜色。点铅笔或聊天头像可修改昵称和颜色。
- **设置题主**：点皇冠设置或取消题主。关闭用户管理后，会话按新设置排列，题主的回复靠右显示。
- **更多操作**：点用户旁的「⋯」可查看楼层、暂停或恢复追踪、移除订阅。关闭楼层侧窗后可继续编辑。
- **主题管理**：为当前主题设置别名和头像，方便在左侧列表里辨认。

| 用户管理 | 主题管理 |
| --- | --- |
| ![用户管理中的更多操作菜单](assets/user-menu.png) | ![设置主题别名和头像](assets/topic.png) |

**订阅列表** 适合零散订阅。选「全部通知」跨帖浏览最新回复，或点左侧的订阅只看该用户在对应帖里的回复。

![订阅列表的全部通知，最新回复在上方](assets/main-dark.png)

两种模式都能点楼层跳转到 NGA 原帖。浏览器会记住你的选择，切换模式不影响抓取和提醒。

<details>
<summary>不确定选哪种？点顶部的问号，查看根据订阅分布给出的建议。</summary>

![模式帮助根据同帖多人订阅的占比推荐主题会话](assets/mode-help.png)

</details>

## 导出订阅

点右上角账号设置旁的导出按钮，勾选要保存的订阅。选一条直接下载，选多条会打包成 ZIP，每个订阅一份文件。

- **XLSX** 适合用 Excel 阅读和筛选。每条回复占一行，包含订阅名称、回复时间和回复内容。
- **JSON** 保留订阅信息和完整回复，适合存档或进一步处理。

![导出订阅弹窗，已勾选两条订阅和 XLSX 格式](assets/export-subscriptions.png)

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
