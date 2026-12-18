<p align="center">
  <img src="build/icon.png" width="68" height="68" alt="Until 23 的落日图标">
</p>
<h1 align="center">Until 23 Community</h1>
<p align="center">
  <strong>离收工还有多久？今天最想做完哪三件事？</strong><br>
  天穹工作台把倒计时、今日目标和专注记录放在 Windows 桌面上。
</p>
<p align="center">
  <a href="https://github.com/Miao62/Until-23/releases/download/v5.5.1/Until.23.Community.Setup.5.5.1.exe"><strong>下载 Windows x64 安装包</strong></a><br>
  <a href="https://github.com/Miao62/Until-23/releases/tag/v5.5.1">v5.5.1 发行说明</a>
  · <a href="#安装与校验">安装与校验</a>
  · <a href="LICENSE">MIT 许可</a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/today-light.png">
  <img src="docs/images/today-dark.png" width="100%" alt="今日工作台。18:36 距离收工还有约 4 小时 24 分钟，三件目标已完成两件，今天已专注 95 分钟。">
</picture>

<p align="center"><em>社区版实机截图，任务、文件、负载和行情均为演示数据。</em></p>

[第一次使用](#第一次使用) · [天象](#天象) · [云盘与互传](#云盘与互传) · [系统性能](#系统性能) · [市场行情](#市场行情) · [更多快捷键](#更多快捷键) · [连接与数据](#连接与数据) · [源码构建](#源码构建)

## 第一次使用

**23:00 是默认的收工时间。** 打开「设置 → 每日节奏」，改好「目标截止时间」后点「保存时间设置」。如果把起点设为「每日首次唤醒」，进度就从 Until 23 当天首次记录的时间算起。凌晨 4 点换日，过了午夜再收工也能记在前一天。

假设你正在筹备一场摄影展。拍摄清单已经整理好，12 张街景照片也选好了，今晚只差一篇前言。

1. **记下目标。** 在应用里按 <kbd>Ctrl</kbd> + <kbd>K</kbd> 打开指令浮岛，输入 `t 写完摄影展前言`，回车添加。每天最多记三件事。
2. **留出 25 分钟。** 再按 `Ctrl+K`，输入 `f 25` 并回车。计时结束后，「今日」的时间带上会多一段专注记录。
3. **收工，给明天留句话。** 勾掉写完的前言，点「今日收工」，再打开右上角的「复盘」。选好导出内容，写下「明日第一件事」，点「复制 Markdown」就能贴进笔记。

<p align="center">
  <img src="docs/images/wrap-up.png" width="600" alt="日落复盘。三件事全部完成，四段专注合计 120 分钟，明天先把前言发给策展人。">
</p>

## 天象

下次出门拍街景，按 `Ctrl+9` 打开天象仪，点击右上角的地名，选好城市后点「保存观测地」。想拍暖色的街道，看「傍晚黄金」。想拍日落后刚亮灯的街景，看「傍晚蓝调」。拖动月相滑块，还能预览接下来几晚的月亮。

![上海的月相与太阳光律。示例当天日落时间为 17:15，傍晚蓝调从 17:30 持续到 17:39。](docs/images/celestial.png)

## 云盘与互传

- **把手机里的照片传到电脑**　两台设备连上同一个可信局域网，按 `Ctrl+0` 打开互传页，点「开启互传」，再用手机扫码。传完后点「停止互传」。
- **把作品备份到云盘**　按 `Ctrl+8` 打开云盘，点「连接 Google Drive」并在浏览器授权。进入目标文件夹，拖入文件即可上传。勾选多个文件可批量下载，底部会显示传输进度。

![Google Drive 的秋日摄影展文件夹。布展记录视频正在上传，展厅平面图已下载完成。](docs/images/drive-files.png)

## 系统性能

导出照片时电脑变慢了？按 `Ctrl+3` 查看 CPU、内存、GPU、网络和磁盘曲线，再到「进程管理」按占用排序。进程列表每秒刷新，可以暂停、搜索、定位文件。查找占用某个端口的程序时，用「端口速查」。

![系统性能概览。四张图分别显示处理器、内存、显卡及网络与磁盘的负载变化。](docs/images/performance.png)

结束进程或释放端口前请先保存工作。应用会要求确认，并检查进程启动时间，以免误关复用了同一 PID 的进程。

## 市场行情

按 `Ctrl+2` 打开「市场 → 全球指数」，点开八张资产卡片中的任意一张。默认看日 K，切到「1 分钟」后，最新一根蜡烛会随报价变化。点一下分钟图，用左右方向键逐根查看开盘价、最高价、最低价和收盘价，按 `End` 回到最新一根。

![BTC 分钟图。右侧显示最新报价，下方显示收线倒计时、当日数据和价格预警设置。](docs/images/minute.png)

市场页还提供价格预警、宏观指标和个人 ETF 持仓模拟。分钟图使用本机时间，午休和隔夜时段压缩显示，缺少报价的地方用虚线标记。

市场页可见时，应用全天按秒请求 BTC 报价，其他资产只在交易时段按秒请求。数据来自新浪财经、东方财富、Yahoo Finance、Binance 或 Kraken，可能延迟。

## 更多快捷键

| 快捷键 | 可以做什么 |
| --- | --- |
| `Alt+Space` | 在其他窗口呼出指令浮岛。快捷键被占用时，应用会尝试注册 `Ctrl+Shift+Space`。 |
| `Ctrl+1` | 回到今日，打开白噪音，查看近 14 天的收工记录。 |
| `Ctrl+5` | 快搜文件。默认查找桌面、文档、下载和图片目录，可选用 Everything 索引。 |
| `Ctrl+6` | 查看剪贴板历史，需先在设置中开启记录。 |
| `Ctrl+4` | 查看 Antigravity 和 Codex 的额度与本地用量，切换已识别的 Codex 账号。需先启用 AI。 |
| `Ctrl+7` | 打开圆桌，让多个模型讨论同一问题。需先启用 AI 并配置相应客户端。 |

## 安装与校验

从 [v5.5.1 发行页](https://github.com/Miao62/Until-23/releases/tag/v5.5.1) 下载 Windows x64 的 `.exe` 安装包。已有社区版可直接安装升级，无需安装 Node.js 或 Git。安装包尚未进行 Windows 代码签名，建议在运行前核对文件。

<details>
<summary><strong>如何核对 v5.5.1 安装包的 SHA-256？</strong></summary>

在下载目录打开 PowerShell，运行以下命令。

```powershell
Get-FileHash -Algorithm SHA256 '.\Until.23.Community.Setup.5.5.1.exe'
```

核对输出中的 `Hash` 是否与下面的值一致，字母大小写不影响结果。如果不一致，请勿运行该文件。

```text
3624f5a0f484d23ac50aae19902ca2af9024afab96f1d42f3d59610f1aeb10de
```

</details>

## 连接与数据

社区版使用独立的 Windows 应用标识 `studio.until23.community` 和用户数据目录。**AI 连接、向 AI 提供目标或持仓摘要、剪贴板历史和 Everything 全盘索引默认关闭。** 云盘需单独授权，手机互传需手动开启。

使用额度或圆桌功能前，先安装相应客户端，然后在设置里打开「连接本机 AI 客户端」。启用后，如果本机已登录 Codex，应用会读取登录信息并在本机应用数据目录保存账号副本。切换 Codex 账号会改变本机登录状态，默认会尝试重启正在运行的 Codex 桌面端，请先保存工作。

<details>
<summary><strong>Google Drive 权限、下载位置与撤销授权</strong></summary>

授权页会显示 [rclone](https://rclone.org/drive/)。应用申请读取云端文件以及创建、管理通过该客户端打开或创建的文件所需的权限。登录信息在本机加密保存。共享 OAuth 客户端不可用时，可按[配置指南](https://rclone.org/drive/#making-your-own-client-id)创建桌面应用客户端，再从云盘页导入自己的 JSON 配置。请勿把配置文件上传到代码仓库。

下载内容保存在系统下载目录下的 `Until 23 Community 云盘` 文件夹。断开连接会清除本机云盘登录信息。要撤销访问权限，请前往 Google 账号设置。

</details>

<details>
<summary><strong>手机互传的网络、文件大小限制与接收位置</strong></summary>

- **同一局域网**使用未加密的 HTTP，仅在可信的专用网络中开启。单个文件最大 100 MB。
- **跨网测试模式**要求 Windows OpenSSH 客户端。手机页面通过 localhost.run 提供，Cloudflare STUN 协助直连，无法直连时可能使用 ppng.io 中转加密数据。第三方服务可见连接信息和流量大小，仅在信任这些服务时使用。单个文件最大 20 MB。
- 每次开启最多接收 1 GB，收发各限 200 个文件。请妥善保管二维码。关闭窗口或连续 15 分钟没有传输会停止共享。接收文件保存在系统下载目录下的 `Until 23 Community 收件箱`。

</details>

## 源码构建

<details>
<summary><strong>在 Windows 上安装依赖、测试和打包</strong></summary>

需要 Node.js 22.12 或更高版本、npm、Windows PowerShell 和 .NET Framework 4.x 编译器。首次安装依赖和准备云盘组件需要联网。在仓库根目录运行以下命令。

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

构建脚本会从 `native/` 编译遥测、搜索和进程管理工具。`scripts/prepare-drive.ps1` 从 rclone 官方下载 Windows x64 版 v1.76.1，并核对压缩包和可执行文件的 SHA-256。已下载同版本官方压缩包时，可将环境变量 `UNTIL23_RCLONE_ARCHIVE` 指向该 ZIP 文件的绝对路径。安装包输出到 `release/`。

</details>

## 许可

项目代码采用 [MIT 许可](LICENSE)。随附组件和字体的声明见 [build/licenses](build/licenses)，包括 [rclone 许可](build/licenses/rclone.txt)。Electron 安装目录包含运行时许可。品牌标识、图像和第三方行情内容的使用受各自条款约束。
