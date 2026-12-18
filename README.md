# Until 23 Community · 天穹工作台 v5.5.1

[下载 Windows x64 安装包](https://github.com/Miao62/Until-23/releases/download/v5.5.1/Until.23.Community.Setup.5.5.1.exe) · [查看发行说明](https://github.com/Miao62/Until-23/releases/tag/v5.5.1)

已有社区版可直接安装升级。使用安装包无需安装 Node.js 或 Git。安装包尚未进行 Windows 代码签名，下载后可使用 PowerShell 的 `Get-FileHash` 核对 SHA-256。

```powershell
Get-FileHash -Algorithm SHA256 '.\Until.23.Community.Setup.5.5.1.exe'
```

```text
3624f5a0f484d23ac50aae19902ca2af9024afab96f1d42f3d59610f1aeb10de
```

## 从 5.4.2 升级

- **日 K 与分钟 K**　打开「市场 → 全球指数」，点击任意一张资产卡片。默认显示日 K，选择「1 分钟」即可查看短线走势。移动鼠标或用左右方向键查看每根 K 线的开盘价、最高价、最低价和收盘价，按 End 返回最新一根。
- **盘中更新**　行情到达时，当前 K 线和现价线随报价变化。跨分钟后，第一笔新报价开启下一根 K 线。支持收线倒计时，涨跌颜色沿用个人设置。
- **修复分钟图断档**　四个海外期货的分钟历史和实时报价改用同一来源，三个亚洲指数增加备用数据源。修复历史行情延迟导致最新几根 K 线与前段走势脱节的问题。

分钟图按本机时间显示。BTC 全天、其他资产在交易时段内按秒请求报价。报价和历史数据来自新浪财经、东方财富、Yahoo Finance、Binance 或 Kraken，可能存在延迟。午休和隔夜时段压缩显示，缺失的分钟只用实际行情补齐。

## 5.4.2 的主要功能

- **进程管理**　打开「性能 → 进程」查看 CPU、内存和 PID。列表每秒刷新，可暂停、搜索、排序和定位文件。结束进程或释放端口前会显示确认框，并核对进程的启动时间，保护关键系统进程。
- **Google Drive**　按 `Ctrl+8` 连接自己的云盘。支持拖放上传、批量下载、创建文件夹、搜索和查看传输进度。大文件使用分块上传，遇到临时限流或网络中断会显示倒计时，最多自动重试 3 次。修复了进度数字可能被误判成限流的问题。
- **手机互传**　按 `Ctrl+0` 开启共享，手机扫码即可收发文件。支持同一局域网互传和跨网测试模式，跨网优先直连，必要时可中转。更新了连接恢复、传输进度和重复接收保护。
- **Antigravity 额度**　启用 AI 后优先使用客户端提供的用量查询，区分未授权、网络异常和查询限流，减少已登录时的误报。

## 连接与数据

社区版使用独立的 Windows 应用标识 `studio.until23.community` 和用户数据目录。AI 连接、向 AI 提供目标或持仓摘要、剪贴板历史和 Everything 全盘索引默认关闭，可分别启用。使用 AI 功能需自行安装相应客户端。云盘需单独授权，手机互传需手动开启。

### 云盘

打开「云盘 → 连接 Google Drive」，在系统浏览器中选择 Google 账号。授权页会显示 [rclone](https://rclone.org/drive/)。应用申请读取云端文件以及创建、管理通过该客户端打开或创建的文件所需的权限。登录信息在本机加密保存。共享 OAuth 客户端不可用时，可按[配置指南](https://rclone.org/drive/#making-your-own-client-id)创建桌面应用客户端，再从云盘页导入自己的 JSON 配置。请勿上传配置文件到代码仓库。

下载内容保存在系统下载目录下的 `Until 23 Community 云盘` 文件夹。断开连接会清除本机云盘登录信息。要撤销访问权限，请前往 Google 账号设置。

### 手机互传

- 同一局域网模式使用未加密的 HTTP，仅在可信的专用网络中开启。单个文件最大 100 MB。
- 跨网测试模式要求 Windows OpenSSH 客户端。手机页面通过 localhost.run 提供，Cloudflare STUN 协助直连，无法直连时可能使用 ppng.io 中转加密数据。第三方服务可见连接信息和流量大小，仅在信任这些服务时使用。单个文件最大 20 MB。
- 请妥善保管二维码。用完后点击「停止互传」。关闭窗口或连续 15 分钟没有传输也会停止共享。接收文件保存在系统下载目录下的 `Until 23 Community 收件箱`。

## 其他模块

- **今日与天象**　查看今日剩余时间、天文台表盘、目标与 14 天节奏轨迹。支持专注计时、声景、日落复盘、月相与日出日落观测。
- **市场**　查看全球指数、日 K 和 1 分钟 K、价格预警、宏观指标与个人 ETF 持仓模拟。实际报价更新频率取决于数据源和网络。
- **性能**　查看 CPU、内存、GPU、网络与磁盘曲线，以及进程和监听端口。结束进程可能导致未保存的内容丢失。
- **快搜与剪贴**　默认搜索桌面、文档、下载和图片目录，可选 Everything 索引与剪贴板历史。
- **可选 AI 模块**　支持 Antigravity 和 Codex 额度与本地用量统计、Codex 多账号管理、三模型圆桌与指令浮岛。

## 在 Windows 上从源码构建

需要 Node.js 22.12 或更高版本、npm、Windows PowerShell 和 .NET Framework 4.x 编译器。首次安装依赖和准备云盘组件需要联网。

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

构建脚本会从 `native/` 编译遥测、搜索和进程管理工具。`scripts/prepare-drive.ps1` 从 rclone 官方下载 Windows x64 版 v1.76.1，并核对压缩包和可执行文件的 SHA-256。已下载同版本官方压缩包时，可将环境变量 `UNTIL23_RCLONE_ARCHIVE` 指向该 ZIP 文件的绝对路径。安装包输出到 `release/`。

## 许可

项目代码采用 [MIT 许可](LICENSE)。随附组件和字体的声明见 [build/licenses](build/licenses)，包括 [rclone 许可](build/licenses/rclone.txt)。Electron 安装目录包含运行时许可。品牌标识、图像和第三方行情内容的使用受各自条款约束。
