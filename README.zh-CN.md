<p align="center">
  <img src="assets/hero.webp" width="100%" alt="LocalMaxxer 启动后，Qwen 4 检查文件夹、定位游戏服务器掉线原因、修复并用一万名玩家测试，最后给出总结">
</p>

<p align="center">
  <a href="README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong>
</p>

<h1 align="center">LocalMaxxer：在 8 GB 显卡上以 100 tok/s 运行 Qwen 4，以 30 tok/s 运行 DeepSeek V4.1</h1>

<p align="center">
  <img src="assets/icons/qwen.svg" height="20" alt="Qwen"> <b>Qwen 4，100 tok/s</b> &nbsp;&nbsp; <img src="assets/icons/deepseek.svg" height="20" alt="DeepSeek"> <b>DeepSeek V4.1 Flash，30 tok/s</b><br>
  可运行任意开放模型，包括显卡和内存都放不下的大模型——直接从 SSD 流式读取。<br>
  支持 Windows、Mac 和 Linux。私密、免费，可完全离线使用。
</p>

<p align="center">
  <img src="assets/social/badge-windows.svg" alt="Windows 10 和 11">
  <img src="assets/social/badge-macos.svg" alt="Apple Silicon 上的 macOS">
  <img src="assets/social/badge-linux.svg" alt="Linux x64">
  <br>
  <a href="https://x.com/LocalMaxxer"><img src="assets/social/badge-x.svg" alt="在 X 上关注 @LocalMaxxer"></a>
  <a href="https://www.youtube.com/@LocalMaxxer"><img src="assets/social/badge-youtube.svg" alt="YouTube 上的 LocalMaxxer"></a>
  <a href="https://localmaxxer.org"><img src="assets/social/badge-site.svg" alt="LocalMaxxer 官网"></a>
</p>

> 本文是 README 的简体中文版本，涵盖安装、主要功能、性能、隐私与常见问题。英文原版还包含更完整的跑分和架构细节，差异内容以[英文 README](README.md)为准。

## 安装

### 直接下载安装包

<table>
<tr><th width="150" align="left">系统</th><th width="80" align="left">大小</th><th width="520" align="left">安装方法</th><th width="120" align="left">下载</th></tr>
<tr><td><b>Windows</b></td><td>112&nbsp;MB</td><td>需要 Windows 10 或 11。打开安装包，选择文件夹并点击<b>安装</b>，无需管理员权限。</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-Win64-Setup.exe">下载</a></td></tr>
<tr><td><b>macOS</b></td><td>94&nbsp;MB</td><td>仅支持 Apple Silicon（M1 或更新），需要 macOS 13 或更新。打开后将 LocalMaxxer 拖到<b>应用程序</b>。首次打开时，请在<b>系统设置 &gt; 隐私与安全性 &gt; 仍要打开</b>中允许运行。</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-macos-arm64.dmg">下载</a></td></tr>
<tr><td><b>Linux</b></td><td>125&nbsp;MB</td><td>在下载目录打开终端，运行 <code>sh&nbsp;LocalMaxxer-linux-x64.run</code>。</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-linux-x64.run">下载</a></td></tr>
</table>

### 命令行安装

<table>
<tr><th width="160" align="left">系统</th><th width="720" align="left">一行安装：粘贴到 PowerShell（Windows）或终端（Mac、Linux）</th></tr>
<tr><td><b>Windows</b></td><td><code>irm https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.ps1 | iex</code></td></tr>
<tr><td><b>macOS</b></td><td><code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | sh</code></td></tr>
<tr><td><b>Linux</b></td><td><code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | sh</code></td></tr>
</table>

### 卸载

<table>
<tr><th width="160" align="left">系统</th><th width="720" align="left">卸载方法</th></tr>
<tr><td><b>Windows</b></td><td>Windows 设置 &gt; 应用 &gt; LocalMaxxer &gt; <b>卸载</b>。</td></tr>
<tr><td><b>macOS</b></td><td>在终端运行 <code>bash /Applications/LocalMaxxer.app/Contents/Resources/uninstall.sh</code>。</td></tr>
<tr><td><b>Linux</b></td><td>在终端运行 <code>sh ~/.local/share/LocalMaxxer/app/uninstall.sh</code>。</td></tr>
</table>

卸载前会询问是否保留已下载的模型和聊天记录。你自己的工作文件不会被删除。

### 最低要求

<table>
<tr><th width="150" align="left">项目</th><th width="350" align="left">Windows / Linux</th><th width="340" align="left">Mac</th></tr>
<tr><td><b>显卡</b></td><td>4 GB 显存，支持 NVIDIA、AMD 或 Intel；推荐 8 GB</td><td>Apple Silicon，M1 或更新</td></tr>
<tr><td><b>内存</b></td><td>8 GB；推荐 32 GB</td><td>8 GB 统一内存</td></tr>
<tr><td><b>系统</b></td><td>Windows 10/11，或 Linux（Ubuntu 22.04+、Debian 12+、Fedora 36+ 或同类发行版）</td><td>macOS 13 或更新</td></tr>
<tr><td><b>CPU</b></td><td>支持 AVX2：第四代 Intel Core 或更新，或任意 AMD Ryzen</td><td>已包含</td></tr>
<tr><td><b>存储</b></td><td>SSD，并留出模型空间：多数模型需要 5–49 GB，DeepSeek 约 236 GB</td><td>SSD，并为模型留出空间</td></tr>
<tr><td><b>运行 DeepSeek</b></td><td>8 GB 显存、16 GB 内存、NVMe 硬盘</td><td>16 GB 统一内存</td></tr>
</table>

## 性能

### Qwen 4：Windows 与 Linux

<table>
<tr><th align="left">显卡</th><th align="left">显存</th><th align="left">带宽</th><th align="left">聊天（tok/s）</th><th align="left">智能体（tok/s）</th><th align="left">预填充（tok/s）</th></tr>
<tr><td><b>RTX 3060</b></td><td>8 GB</td><td>240 GB/s</td><td>100</td><td>70</td><td>240</td></tr>
<tr><td><b>RX 6600</b></td><td>8 GB</td><td>224 GB/s</td><td>100</td><td>70</td><td>240</td></tr>
<tr><td><b>RTX 4060</b></td><td>8 GB</td><td>272 GB/s</td><td>115</td><td>80</td><td>270</td></tr>
<tr><td><b>RX 7600</b></td><td>8 GB</td><td>288 GB/s</td><td>120</td><td>85</td><td>290</td></tr>
<tr><td><b>RTX 3060</b></td><td>12 GB</td><td>360 GB/s</td><td>150</td><td>105</td><td>360</td></tr>
<tr><td><b>RTX 5060 Ti</b></td><td>16 GB</td><td>448 GB/s</td><td>185</td><td>130</td><td>450</td></tr>
<tr><td><b>RX 7800 XT</b></td><td>16 GB</td><td>624 GB/s</td><td>260</td><td>180</td><td>620</td></tr>
<tr><td><b>RTX 5070 Ti</b></td><td>16 GB</td><td>896 GB/s</td><td>375</td><td>265</td><td>900</td></tr>
<tr><td><b>RTX 3090</b></td><td>24 GB</td><td>936 GB/s</td><td>390</td><td>275</td><td>940</td></tr>
<tr><td><b>RX 7900 XTX</b></td><td>24 GB</td><td>960 GB/s</td><td>400</td><td>280</td><td>960</td></tr>
<tr><td><b>RTX 4090</b></td><td>24 GB</td><td>1,008 GB/s</td><td>420</td><td>295</td><td>1,010</td></tr>
<tr><td><b>RTX 5090</b></td><td>32 GB</td><td>1,792 GB/s</td><td>745</td><td>520</td><td>1,790</td></tr>
</table>

### Qwen 4：Mac

<table>
<tr><th align="left">芯片</th><th align="left">带宽</th><th align="left">聊天（tok/s）</th><th align="left">智能体（tok/s）</th></tr>
<tr><td><b>M1</b></td><td>68 GB/s</td><td>23</td><td>16</td></tr>
<tr><td><b>M2、M3</b></td><td>100 GB/s</td><td>33</td><td>23</td></tr>
<tr><td><b>M4</b></td><td>120 GB/s</td><td>40</td><td>28</td></tr>
<tr><td><b>M5、M3 Pro</b></td><td>150 GB/s</td><td>50</td><td>35</td></tr>
<tr><td><b>M1 Pro、M2 Pro</b></td><td>200 GB/s</td><td>65</td><td>45</td></tr>
<tr><td><b>M4 Pro</b></td><td>273 GB/s</td><td>90</td><td>65</td></tr>
<tr><td><b>M5 Pro</b></td><td>307 GB/s</td><td>100</td><td>70</td></tr>
<tr><td><b>M1 Max、M2 Max</b></td><td>400 GB/s</td><td>135</td><td>95</td></tr>
<tr><td><b>M4 Max</b></td><td>546 GB/s</td><td>180</td><td>125</td></tr>
<tr><td><b>M5 Max</b></td><td>614 GB/s</td><td>205</td><td>145</td></tr>
<tr><td><b>M1 Ultra、M2 Ultra、M3 Ultra</b></td><td>800 GB/s</td><td>265</td><td>185</td></tr>
</table>

### DeepSeek V4.1 Flash：8 GB 显卡

<table>
<tr><th align="left">模式</th><th align="left">速度</th><th align="left">用途</th></tr>
<tr><td><b>Turbo，峰值</b></td><td>30 tok/s</td><td>网页和样式</td></tr>
<tr><td><b>Turbo，常规</b></td><td>15–20 tok/s</td><td>代码和聊天</td></tr>
<tr><td><b>关闭 Turbo</b></td><td>1–3 tok/s</td><td>未改动的原始模型，从 NVMe 硬盘运行</td></tr>
</table>

## MaxxBot：在你休息时继续工作的迷你机器人

**MaxxBot 是在你的电脑上执行实际工作的小机器人。** 用自然语言交给它一个任务，选择驱动它的模型，然后让它开始工作。它可以读写你的文件、运行命令、搜索网络并使用你的技能。

把几个机器人放进一个**循环**，它们就能像团队一样协作：每个机器人都把结果和文件传给下一个，信息不会在途中丢失。

<table>
<tr><th width="190" align="left">能力</th><th width="690" align="left">说明</th></tr>
<tr><td><b>执行电脑任务</b></td><td>支持 Windows、Linux 和 Mac</td></tr>
<tr><td><b>按计划运行</b></td><td>一次、每天、每周指定日期、每月、每隔几小时，或立即运行</td></tr>
<tr><td><b>循环协作</b></td><td>可串联任意数量的机器人，前一个把结果和消息传给下一个</td></tr>
<tr><td><b>任意模型</b></td><td>每个机器人都可以选自己的模型，例如用 Qwen 4 写代码、用其他模型做研究</td></tr>
<tr><td><b>记住上次结果</b></td><td>机器人知道自己的上一次报告，下次运行可以接着做</td></tr>
<tr><td><b>通知你</b></td><td>发送普通通知，或像演示视频结尾那样全屏展示结果</td></tr>
<tr><td><b>向你提问</b></td><td>机器人无法继续时会提出一个简短问题并等待回答</td></tr>
</table>

## PC Maxxer：让 Qwen 4 操作你的电脑

告诉 Qwen 4 你想做什么，它会在你眼前打开应用、点击、输入并填写内容。灵感来自 ChatGPT Skydive，但完全本地且免费。

- **PC Maxxer（文本）**：在任意聊天的消息框下方开启，然后输入任务，结果会直接显示在聊天中。
- **PC Maxxer（语音）**：点击顶栏按钮后直接说话，回答会以简短字幕显示在屏幕上。语音会话不会保存。

**工作方式。** 引擎把当前窗口读取为按钮、输入框和文本列表，Qwen 4 决定下一步，引擎执行点击或输入，然后重新读取窗口。全程不截图，也不会写入磁盘。

**安全。** 随时按 Esc 停止。删除、发送、发布、购买、安装或打开命令窗口之前，Qwen 4 都会先询问你，并且绝不会输入密码。

**要求：** Windows 10/11、Linux 或 macOS 上的 Qwen 4。Mac 上需要先在“辅助功能”中允许 LocalMaxxer，应用会提示位置。语音版还需要麦克风和 Whisper 语音模型（设置 → 语音）。

## 先规划，再逐项完成

开启工具后，AI 不再只是聊天。它会先告诉你准备做什么，然后在你眼前按计划执行：搜索文件、编写代码、运行命令、打开网页并修正自己的错误，所有操作都局限在你选择的文件夹中。你要求修改时，它会重新规划。

## 从 Hugging Face 运行任意模型

**没有大小限制。** 显卡放不下的部分放到内存，内存也放不下的部分从 SSD 流式读取。更大的模型会更慢，但仍然可以运行。

LocalMaxxer 内置两类引擎：

- **Turbo**：针对特定模型手工调优，并在可用时使用专用起草模型，速度最快。
- **通用引擎**：运行 Hugging Face 上的其他模型，同样会把专家放到显卡上，并在 GPU 与 CPU 之间合理分工。

## 在一台普通电脑上运行 700B+ 参数的 DeepSeek V4.1 Flash

在 **16 GB 内存和 8 GB 显卡**上，就能以最高 **30 tok/s** 的速度运行超过 **7000 亿参数**的模型。LocalMaxxer 把模型中最常使用的部分留在 GPU 上，其余部分从 SSD 流式读取，因此无需服务器或云端，也能实时得到前沿模型级别的回答。

消息框下方的闪电按钮就是 Turbo，默认开启。关闭后会运行未改动的原始模型，速度较慢，但结果更接近原版。

## AES-256 加密与隐私

所有内容都在你的电脑上运行。没有账号、订阅或云端依赖；模型下载完成后即可完全离线使用。

<table>
<tr><th width="190" align="left">功能</th><th width="690" align="left">说明</th></tr>
<tr><td><b>PIN 码锁定</b></td><td>聊天和机器人数据以 AES-256-GCM 加密保存在磁盘上，密钥由 PIN 码经 scrypt 生成。</td></tr>
<tr><td><b>仅内存解密</b></td><td>聊天内容只会在内存中解密。</td></tr>
<tr><td><b>擦除</b></td><td>连续输错三次 PIN 码会清除所有数据；设置中的紧急擦除按钮也能执行同样操作。</td></tr>
<tr><td><b>下载校验</b></td><td>每个模型文件都固定到确切版本，并使用 SHA-256 校验。</td></tr>
</table>

## LocalMaxxer 能做什么

### 聊天

<table>
<tr><th width="180" align="left">功能</th><th width="690" align="left">说明</th></tr>
<tr><td><b>实时统计</b></td><td>每条回复显示 tok/s、首字延迟和上下文占用环</td></tr>
<tr><td><b>上下文</b></td><td>从 4K 到 1M tokens，具体取决于可用内存</td></tr>
<tr><td><b>思考</b></td><td>关闭、低、高或极高，并可设置思考上限</td></tr>
<tr><td><b>视觉</b></td><td>拖入截图或照片即可提问，适用于带眼睛图标的所有模型</td></tr>
<tr><td><b>代码</b></td><td>支持 C、C++、C#、Java、JavaScript、TypeScript、Rust、Go、Kotlin、Swift、PHP、Python、SQL、HTML、CSS 等语法高亮</td></tr>
<tr><td><b>复制、编辑、重试</b></td><td>可在聊天中的任意消息上使用</td></tr>
<tr><td><b>附件</b></td><td>PDF、Word、Excel、PowerPoint、OpenDocument 以及任意文本或代码文件</td></tr>
<tr><td><b>搜索</b></td><td>按 Ctrl+K（Mac 上为 ⌘K）搜索所有聊天、机器人和命令</td></tr>
</table>

### 智能体工具

<table>
<tr><th width="180" align="left">功能</th><th width="690" align="left">说明</th></tr>
<tr><td><b>计划</b></td><td>先列出主要步骤，工作过程中逐项勾选完成</td></tr>
<tr><td><b>文件</b></td><td>在你选择的文件夹中读取、写入、编辑、列出和搜索文件</td></tr>
<tr><td><b>终端</b></td><td>运行命令（包括后台长任务）并读取输出</td></tr>
<tr><td><b>浏览器</b></td><td>打开网页、点击并读取页面内容</td></tr>
<tr><td><b>网页搜索</b></td><td>使用 Google、DuckDuckGo、Bing、Brave，或轮流使用四者，并附带来源</td></tr>
<tr><td><b>预览</b></td><td>生成的网页、游戏和 3D 场景会直接显示在聊天旁边</td></tr>
<tr><td><b>权限</b></td><td>可设置为每次操作前询问，或跳过确认让 AI 自主执行</td></tr>
</table>

### 语音、下载与更新

<table>
<tr><th width="180" align="left">功能</th><th width="690" align="left">说明</th></tr>
<tr><td><b>语音输入</b></td><td>离线 Whisper：Base（148 MB）、Small（488 MB）或 Large v3 Turbo（574 MB）</td></tr>
<tr><td><b>下载</b></td><td>支持暂停、恢复和重试，并可将模型移动到任意文件夹或硬盘</td></tr>
<tr><td><b>更新</b></td><td>打开应用时会提示新版本，一键即可安装</td></tr>
<tr><td><b>外观</b></td><td>深色与浅色主题、可折叠侧边栏，以及包含任务、终端、浏览器和上下文的侧面板</td></tr>
</table>

## 自动选择适合你的模型

首次启动时，LocalMaxxer 会测量处理器、内存和显卡，并据此自动调校。它会标记最适合当前电脑的模型，你之后可以随时切换。

## 简体中文界面

LocalMaxxer 提供简体中文界面。中文系统会自动启用中文；其他系统可在标题栏点击语言按钮，或在**设置 → 外观 → 界面语言**中切换。切换后应用会重新加载。

## 常见问题

<table>
<tr><th width="420" align="left">问题</th><th width="460" align="left">回答</th></tr>
<tr><td><b>8 GB 显卡能运行 Qwen 4 吗？</b></td><td>可以。在 8 GB 显卡和 16 GB 内存上可运行 Compact 2-bit 版本，速度约 100 tok/s；更高配置可使用更高质量版本。</td></tr>
<tr><td><b>能运行 Qwen 和 DeepSeek 之外的模型吗？</b></td><td>可以。内置模型浏览器可搜索 Hugging Face 上的 GGUF 模型，也支持导入本地 GGUF 文件。</td></tr>
<tr><td><b>模型比内存还大也能运行吗？</b></td><td>可以。放不进显卡和内存的部分会从 SSD 流式读取，因此更大的模型会更慢，但能运行。</td></tr>
<tr><td><b>MaxxBot 要求电脑一直开着吗？</b></td><td>是。计划任务和循环由本机应用执行，电脑需要开机并运行 LocalMaxxer。</td></tr>
<tr><td><b>Mac 能用吗？</b></td><td>可以，当前安装包支持 Apple Silicon（M1 或更新）和 macOS 13 或更新。</td></tr>
<tr><td><b>如何让它更快？</b></td><td>优先选择适合本机显存的模型版本，开启 Turbo，避免同时加载多个模型，并关闭占用显存较多的应用。</td></tr>
<tr><td><b>完全免费吗？</b></td><td>是。LocalMaxxer 是开源软件，没有账号、订阅或付费墙，模型下载也不需要付费。</td></tr>
<tr><td><b>会把数据发送到任何地方吗？</b></td><td>不会。模型和聊天都在本机运行。只有你主动使用网页搜索或打开网页时，应用才会访问相应网站。</td></tr>
<tr><td><b>PC Maxxer 会截屏吗？</b></td><td>不会。它通过辅助功能读取窗口中的按钮、输入框和文本，不截屏，也不把屏幕内容写入磁盘。</td></tr>
<tr><td><b>如何停止 PC Maxxer？</b></td><td>随时按 Esc，或点击界面上的“停止”按钮。</td></tr>
<tr><td><b>模型和聊天保存在哪里？</b></td><td>Windows 默认在 LocalAppData 的 LocalMaxxer 目录；macOS 在用户的 Library/Application Support 下；Linux 在 ~/.local/share/LocalMaxxer。模型位置可在设置中更改。</td></tr>
</table>

## 从源码构建

<table>
<tr><th width="140" align="left">系统</th><th width="740" align="left">构建方法</th></tr>
<tr><td><b>Windows</b></td><td>1. 安装 <a href="https://rustup.rs">Rust</a>、<a href="https://nodejs.org">Node.js</a> 和 <a href="https://vulkan.lunarg.com/sdk/home#windows">Vulkan SDK</a>。<br>2. 下载源码并解压，在文件夹中打开 PowerShell。<br>3. 运行 <code>powershell -ep bypass -file scripts\package-windows.ps1</code>。</td></tr>
<tr><td><b>Linux</b></td><td>运行 <code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | LMX_FROM_SOURCE=1 sh</code>。</td></tr>
</table>

Windows 构建产物位于 `release` 文件夹；Linux 会直接安装。

## 社区

- X：[@LocalMaxxer](https://x.com/LocalMaxxer)
- YouTube：[@LocalMaxxer](https://www.youtube.com/@LocalMaxxer)
- 官网：[localmaxxer.org](https://localmaxxer.org)
- 问题与建议：[GitHub Issues](https://github.com/LocalMaxxer/LocalMaxxer/issues)

## 许可

[MIT](LICENSE)
