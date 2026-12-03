# Until 23 Community · 天穹工作台

Windows x64 桌面工作台。下载社区版 Setup.exe，双击安装并打开「Until 23 Community」。使用已编译的安装包无需安装 Node.js、Git 或配置 API Key。

- **今日和天象**可离线运行，包含倒计时、专注、目标、月相、日落与节气。观测地可在天象页自行设置。
- **市场**需要联网获取公开行情。持仓由用户自行录入。行情可用性、延迟与历史覆盖取决于数据源。
- **系统性能**使用随包提供的 Windows 本地采集器。温度和 GPU 数据取决于驱动和设备支持。
- **快搜**默认在桌面、文档、下载、图片目录内搜索。需要全盘索引时，可自行安装 Everything 并在设置里启用。
- **剪贴板历史**默认关闭，可在设置中启用。**AI 集成**也默认关闭。使用额度、圆桌或 AI 指令需要自行安装并登录兼容客户端。将个人目标或持仓摘要用于 AI 另有独立开关。

社区版使用独立的 Windows 应用标识和 Electron 用户数据目录。公共源码不包含开发者的用户配置、历史记录、持仓、凭据或 AI 客户端。

## 在 Windows 上从源码构建

需要 Node.js 22.12 或更高版本、npm、PowerShell 和 Windows 自带的 .NET Framework 4.x 编译器。首次安装开发依赖需要联网。

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

构建脚本从 native 目录的 C# 源码生成遥测和搜索桥接工具，再生成 release 目录下的 Windows x64 安装包。

## 许可说明

package.json 将项目代码声明为 MIT。第三方组件和字体的声明位于 build/licenses，Electron 安装目录也包含运行时许可。品牌标识、图像和第三方行情内容的使用受其各自权利约束。对外发布前需确认随包美术素材来源和行情使用条件。
