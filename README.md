<p align="center">
  <img src="assets/hero.webp" width="100%" alt="LocalMaxxer starting up, then Qwen 4 checking a folder, finding out why a game server drops players, fixing it, testing it with 10,000 players and summing it up">
</p>

<h1 align="center">LocalMaxxer: Qwen 4 At 100 tok/s And DeepSeek V4.1 At 30 tok/s On An 8 GB GPU</h1>

<p align="center">
  <img src="assets/icons/qwen.svg" height="20" alt="Qwen"> <b>Qwen 4 at 100 tok/s</b> &nbsp;&nbsp; <img src="assets/icons/deepseek.svg" height="20" alt="DeepSeek"> <b>DeepSeek V4.1 Flash at 30 tok/s</b><br>
  Runs any open model, including models too large for GPU/RAM - by streaming from SSD.<br>
  On Windows, Mac and Linux. Private, free and 100% offline.
</p>

<p align="center">
  <img src="assets/social/badge-qwen.svg" alt="Qwen 4: 100 tok/s">
  <img src="assets/social/badge-deepseek.svg" alt="DeepSeek V4.1: 30 tok/s">
  <img src="assets/social/badge-rust.svg" alt="Engine: Rust">
  <br>
  <img src="assets/social/badge-windows.svg" alt="Windows 10 and 11">
  <img src="assets/social/badge-macos.svg" alt="macOS on Apple Silicon">
  <img src="assets/social/badge-linux.svg" alt="Linux x64">
  <br>
  <a href="https://x.com/LocalMaxxer"><img src="assets/social/badge-x.svg" alt="Follow @LocalMaxxer on X"></a>
  <a href="https://www.youtube.com/@LocalMaxxer"><img src="assets/social/badge-youtube.svg" alt="LocalMaxxer on YouTube"></a>
  <a href="https://localmaxxer.org"><img src="assets/social/badge-site.svg" alt="LocalMaxxer website"></a>
</p>

## Install

### Ready Installers

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="90" align="left">Size</th><th width="520" align="left">Install Instructions</th><th width="110" align="left">Download</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td>112&nbsp;MB</td><td>Windows 10 or 11. Open it, pick a folder and click <b>Install</b>. No admin rights needed.</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-Win64-Setup.exe">Download</a></td></tr>
<tr><td><img src="assets/icons/apple.svg" height="16" alt="">&nbsp;<b>macOS</b></td><td>94&nbsp;MB</td><td>Apple Silicon only (M1 or newer), macOS 13 or newer. Open it and drag LocalMaxxer to <b>Applications</b>. The first time, allow it under <b>System Settings &gt; Privacy &amp; Security &gt; Open Anyway</b>.</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-macos-arm64.dmg">Download</a></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>125&nbsp;MB</td><td>Open a terminal in your Downloads folder and run <code>sh&nbsp;LocalMaxxer-linux-x64.run</code></td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-linux-x64.run">Download</a></td></tr>
</table>

### Terminal Install

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="720" align="left">One-shot install: paste it in PowerShell (Windows) or a terminal (Mac, Linux)</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td><code>irm https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.ps1 | iex</code></td></tr>
<tr><td><img src="assets/icons/apple.svg" height="16" alt="">&nbsp;<b>macOS</b></td><td><code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | sh</code></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td><code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | sh</code></td></tr>
</table>

### Uninstall

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="720" align="left">Uninstall</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td>Windows Settings &gt; Apps &gt; LocalMaxxer &gt; <b>Uninstall</b>.</td></tr>
<tr><td><img src="assets/icons/apple.svg" height="16" alt="">&nbsp;<b>macOS</b></td><td>Run <code>bash /Applications/LocalMaxxer.app/Contents/Resources/uninstall.sh</code> in a terminal.</td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>Run <code>sh ~/.local/share/LocalMaxxer/app/uninstall.sh</code> in a terminal.</td></tr>
</table>

Each one asks before it deletes your downloaded models and chats, so you can keep them for later. Your own files are never touched.

### Minimum Requirements

<table>
<tr><th width="170" align="left">Requirement</th><th width="360" align="left">Windows and Linux</th><th width="360" align="left">Mac</th></tr>
<tr><td><b>Graphics</b></td><td>4 GB, NVIDIA, AMD or Intel. Ideal: 8 GB</td><td>Apple Silicon, M1 or newer</td></tr>
<tr><td><b>Memory</b></td><td>8 GB of RAM. Ideal: 32 GB</td><td>8 GB of unified memory</td></tr>
<tr><td><b>System</b></td><td>Windows 10 or 11, or Linux (Ubuntu 22.04+, Debian 12+, Fedora 36+ or similar)</td><td>macOS 13 or newer</td></tr>
<tr><td><b>CPU</b></td><td>With AVX2: Intel Core 4th gen or newer, or any AMD Ryzen</td><td>Included</td></tr>
<tr><td><b>Storage</b></td><td>An SSD with room for your model: 5 to 49 GB for most, 236 GB for DeepSeek</td><td>An SSD with room for your model</td></tr>
<tr><td><b>For DeepSeek</b></td><td>8 GB graphics card, 16 GB of RAM, NVMe drive</td><td>16 GB of unified memory</td></tr>
</table>

### Tested On

<table>
<tr><th width="170" align="left">System</th><th width="270" align="left">Device</th><th width="210" align="left">Memory</th><th width="240" align="left">Memory speed</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b><br><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>NVIDIA GeForce RTX 3060</td><td>8 GB</td><td>240 GB/s</td></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b><br><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>AMD Radeon RX 6600</td><td>8 GB</td><td>224 GB/s</td></tr>
<tr><td><img src="assets/icons/apple.svg" height="16" alt="">&nbsp;<b>macOS</b></td><td>Mac mini M4</td><td>16 GB unified</td><td>120 GB/s</td></tr>
</table>

An RTX 3090 moves 936 GB per second. These two cheap cards only move a little over 200, about 4x less, and **they still reach 100 tok/s**.

## LocalMaxxer Speeds

### <img src="assets/icons/qwen.svg" height="22" alt=""> Qwen 4 On Windows And Linux

<table>
<tr><th width="220" align="left">GPU</th><th width="100" align="left">VRAM</th><th width="160" align="left">Bandwidth</th><th width="140" align="left">Chat (tok/s)</th><th width="140" align="left">Agent (tok/s)</th><th width="130" align="left">Prefill (tok/s)</th></tr>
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

### <img src="assets/icons/apple.svg" height="22" alt=""> Qwen 4 On Mac

<table>
<tr><th width="320" align="left">Chip</th><th width="190" align="left">Bandwidth</th><th width="190" align="left">Chat (tok/s)</th><th width="190" align="left">Agent (tok/s)</th></tr>
<tr><td><b>M1</b></td><td>68 GB/s</td><td>23</td><td>16</td></tr>
<tr><td><b>M2, M3</b></td><td>100 GB/s</td><td>33</td><td>23</td></tr>
<tr><td><b>M4</b></td><td>120 GB/s</td><td>40</td><td>28</td></tr>
<tr><td><b>M5, M3 Pro</b></td><td>150 GB/s</td><td>50</td><td>35</td></tr>
<tr><td><b>M1 Pro, M2 Pro</b></td><td>200 GB/s</td><td>65</td><td>45</td></tr>
<tr><td><b>M4 Pro</b></td><td>273 GB/s</td><td>90</td><td>65</td></tr>
<tr><td><b>M5 Pro</b></td><td>307 GB/s</td><td>100</td><td>70</td></tr>
<tr><td><b>M1 Max, M2 Max</b></td><td>400 GB/s</td><td>135</td><td>95</td></tr>
<tr><td><b>M4 Max</b></td><td>546 GB/s</td><td>180</td><td>125</td></tr>
<tr><td><b>M5 Max</b></td><td>614 GB/s</td><td>205</td><td>145</td></tr>
<tr><td><b>M1 Ultra, M2 Ultra, M3 Ultra</b></td><td>800 GB/s</td><td>265</td><td>185</td></tr>
</table>

### <img src="assets/icons/deepseek.svg" height="22" alt=""> DeepSeek V4.1 Flash On An 8 GB GPU

<table>
<tr><th width="320" align="left">Mode</th><th width="190" align="left">Speed</th><th width="380" align="left">What it does</th></tr>
<tr><td><b>Turbo, peak</b></td><td>30 tok/s</td><td>Web pages and styling</td></tr>
<tr><td><b>Turbo, normal</b></td><td>15 to 20 tok/s</td><td>Code and chat</td></tr>
<tr><td><b>Turbo off</b></td><td>1 to 3 tok/s</td><td>The untouched model, on an NVMe drive</td></tr>
</table>

## MaxxBot: Tiny Bots That Work While You Sleep

<p align="center"><img src="assets/maxxbot.webp" width="100%" alt="MaxxBot in LocalMaxxer: three bots pass their work along a ring, then the last one drops in over the whole screen and says that the video scripts are ready"></p>

**MaxxBots are tiny bots that do real jobs on your computer.** Give one a job in plain words, pick the model that powers it, and let it go. It can read and write your files, run commands, search the web and use your skills.

Put a few of them in a **cycle** and they work as a team: every bot hands its results and files to the next one, so nothing gets lost on the way.

<table>
<tr><th width="200" align="left">What bots can do</th><th width="690" align="left">How it works</th></tr>
<tr><td><b>Any PC task</b></td><td>On Windows, Linux and Mac</td></tr>
<tr><td><b>Run on a schedule</b></td><td>Once, daily, on certain weekdays, monthly, every few hours, or right now</td></tr>
<tr><td><b>Work in a cycle</b></td><td>As many bots as you like, one after another, with a message from each one to the next</td></tr>
<tr><td><b>Use any model</b></td><td>Every bot has its own model: Qwen 4 for one, Mistral for another, DeepSeek for the hard one</td></tr>
<tr><td><b>Remember</b></td><td>A bot knows its last report, so the next run picks up where it left off</td></tr>
<tr><td><b>Tell you</b></td><td>As a normal notification, or across your whole screen like at the end of the clip above</td></tr>
<tr><td><b>Ask you</b></td><td>When a bot can't go on without you, it asks one short question and waits</td></tr>
</table>

## PC Maxxer: Qwen 4 Uses Your Computer

<p align="center"><img src="assets/pc-maxxer.png" width="100%" alt="PC Maxxer: you ask out loud, and Qwen 4 opens Notepad and writes down how to make pizza dough"></p>

Inspired by ChatGPT Skydive, but local and free. Tell Qwen 4 what you want, and it opens apps, clicks, types and fills things in on your PC or Mac while you watch.

- **PC Maxxer (Text):** switch it on under the message box in any chat, then type the task. The answer lands in your chat.
- **PC Maxxer (Voice):** click the button in the top bar and just talk. It answers in short captions on your screen. Voice sessions aren't saved anywhere.

**How it works.** The engine reads the window you're using as a list of buttons, fields and text. Qwen 4 picks the next step, the engine clicks or types it, and then it reads the window again. There are no screenshots and nothing is written to disk.

**Safety.** Press Esc at any time to stop it. Qwen 4 asks you first before anything that deletes, sends, posts, buys, installs or opens a command window, and it never types passwords.

**Needs:** Qwen 4 on Windows 10/11, Linux or macOS. On a Mac, allow LocalMaxxer once under Accessibility; the app shows you where. The voice version also needs a microphone and a Whisper voice model (Settings → Voice).

## It Plans First, Then Ticks It Off

<p align="center"><img src="assets/screens/plan.png" width="100%" alt="Qwen 4 fixing a login that crashes, with its plan below: check the folder and fix the login are done, run the tests is running"></p>

Turn on Tools and it stops just talking. It reads your message, tells you what it's about to do, and works through its plan while you watch: it searches your files, writes code, runs commands, opens pages, and fixes its own mistakes, all inside a folder you choose. Ask for a change and it makes a new plan.

It feels like running a frontier model at home, because that's pretty much what you're doing.

## Run Any Model From Hugging Face

<p align="center"><img src="assets/screens/models-search.png" width="100%" alt="Searching for Qwen3 4B in LocalMaxxer: the app marks the best version for this PC and estimates about 150 tokens per second before the download"></p>

**There's no size limit.** What doesn't fit on your graphics card goes to your RAM, and what doesn't fit there is streamed from your SSD. Bigger models get slower, but they run.

### Turbo Models

<table>
<tr><th width="260" align="left">Model</th><th width="180" align="left">From</th><th width="450" align="left">Good for</th></tr>
<tr><td><img src="assets/icons/qwen.svg" height="16" alt=""> <b>Qwen 4</b></td><td>Alibaba</td><td>Everything. Code, agents, bots, PC Maxxer and videos</td></tr>
<tr><td><img src="assets/icons/qwen.svg" height="16" alt=""> <b>Qwen 4 Uncensored</b></td><td>AtomicChat</td><td>The same model without the lectures</td></tr>
<tr><td><img src="assets/icons/deepseek.svg" height="16" alt=""> <b>DeepSeek V4.1 Flash</b></td><td>DeepSeek</td><td>Over 700 billion parameters on a normal PC</td></tr>
<tr><td><img src="assets/icons/mistral.svg" height="16" alt=""> <b>Mistral 5 Nano</b></td><td>Mistral AI</td><td>A 95 billion parameter all-rounder that sees pictures</td></tr>
<tr><td><img src="assets/icons/nvidia.svg" height="16" alt=""> <b>Nemotron 3.5 Bolt</b></td><td>NVIDIA</td><td>Small and quick, also on 4 GB cards. Sees pictures</td></tr>
<tr><td><img src="assets/icons/liquid.svg" height="16" alt=""> <b>LFM2.5</b></td><td>Liquid AI</td><td>The fastest one, for computers with 8 GB of memory</td></tr>
</table>

### Two Engines In One App

<table>
<tr><th width="200" align="left">Engine</th><th width="460" align="left">What it does</th><th width="230" align="left">Models</th></tr>
<tr><td><b>Turbo</b></td><td>Tuned by hand for one model at a time, with its own drafter wherever there is one</td><td>The list above</td></tr>
<tr><td><b>General</b></td><td>Runs everything else, and gets the same care: experts on the card, work split between GPU and CPU</td><td>All of Hugging Face</td></tr>
</table>

## Get 100 tok/s With Qwen 4 On An 8 GB GPU

<p align="center"><img src="assets/speed-qwen.webp" width="100%" alt="Qwen 4 writing a path tracer at 100 tokens per second in LocalMaxxer"></p>

That's what 100 tokens per second looks like. Here's what each setup gets:

<table>
<tr><th width="130" align="left">Your RAM</th><th width="400" align="left">Model</th><th width="200" align="left">Speed</th><th width="160" align="left">Prefill</th></tr>
<tr><td><b>8 GB</b></td><td>LFM2.5 8B-A1B (5.2 GB)</td><td>150 tok/s</td><td>–</td></tr>
<tr><td><b>16 GB</b></td><td>Qwen 4 Compact 2-bit (23.9 GB)</td><td>100 tok/s</td><td>120 tok/s</td></tr>
<tr><td><b>24 GB</b></td><td>Qwen 4 Standard 4-bit (32.9 GB)</td><td>100 tok/s</td><td>240 tok/s</td></tr>
<tr><td><b>32 GB</b></td><td>Qwen 4 High 4-bit (36.6 GB) or High 5-bit (42.4 GB)</td><td>100 tok/s</td><td>240 tok/s</td></tr>
<tr><td><b>64 GB</b></td><td>Qwen 4, any version up to 8-bit (49 GB)</td><td>100 tok/s</td><td>240 tok/s</td></tr>
</table>

## DeepSeek V4.1 Flash: 700B+ Parameters On A Normal PC

<p align="center"><img src="assets/speed-deepseek.webp" width="100%" alt="DeepSeek V4.1 Flash writing a web page at 30 tokens per second in LocalMaxxer"></p>

**This changes the world of local AI.** You can run a model with more than **700 billion parameters** on **16 GB of RAM and an 8 GB graphics card**, at a speed you actually want to use: **up to 30 tok/s**.

**The kind of AI that fills a server room now runs on the PC under your desk.** LocalMaxxer keeps the hottest parts of the model on your GPU and streams the rest from your SSD while it writes, so 700 billion parameters answer you live, on hardware you already own. No server, no cloud, no bill. Just you and a frontier model.

**Turbo makes it possible.** It's the lightning button under the message box, and it's on by default. Turn it off when you want the untouched model and have time to wait.

## Qwen 4 vs DeepSeek V4.1 Flash (1214)

<p align="center"><img src="assets/qwen-vs-deepseek.webp" width="100%" alt="A camera flight through two Minecraft-style worlds side by side: Qwencraft by Qwen 4 on the left and DeepCraft by DeepSeek V4.1 Flash on the right"></p>

One prompt, two models, two playable Minecraft-style games. On the left is **[Qwencraft](https://localmaxxer.org/qwencraft)** by Qwen 4, on the right **[DeepCraft](https://localmaxxer.org/deepcraft)** by DeepSeek V4.1 Flash. Play both in your browser. You can walk around, break and place blocks, and blow things up with TNT.

**Qwen 4 showed impressive coding skills here.** Terrain, textures, collisions, water, TNT chain reactions and sound: a small model wrote all of it into one file, and it holds up next to a frontier model many times its size.

<table>
<tr><th width="200" align="left"></th><th width="345" align="left"><img src="assets/icons/qwen.svg" height="16" alt="">&nbsp;<b>Qwen 4 35B-A3B</b></th><th width="345" align="left"><img src="assets/icons/deepseek.svg" height="16" alt="">&nbsp;<b>DeepSeek V4.1 Flash (1214)</b></th></tr>
<tr><td><b>Peak speed</b></td><td>100 tok/s</td><td>30 tok/s</td></tr>
<tr><td><b>Download</b></td><td>23.9 to 49 GB</td><td>235.9 GB</td></tr>
<tr><td><b>Needs</b></td><td>16 GB of RAM</td><td>16 GB of RAM and an 8 GB graphics card</td></tr>
<tr><td><b>Runs on</b></td><td>Windows, Linux, Mac</td><td>Windows, Linux, Mac</td></tr>
<tr><td><b>Play the game</b></td><td><a href="https://localmaxxer.org/qwencraft">localmaxxer.org/qwencraft</a></td><td><a href="https://localmaxxer.org/deepcraft">localmaxxer.org/deepcraft</a></td></tr>
</table>

<details>
<summary><b>Show the full Minecraft prompt</b></summary>

```text
Build a playable Minecraft-style game in one complete HTML file called qwencraft.html,
using three.js. I want to walk around in first person, break blocks, place blocks and
blow things up with TNT. Write the whole file in one go, with no placeholders.

Setup: an import map
{"imports":{"three":"https://unpkg.com/three@0.160.0/build/three.module.js"}} and a
module script that does import * as THREE from 'three'. Use only three core: no addons,
no PointerLockControls, no image files. Full-window WebGLRenderer with antialias,
setPixelRatio(Math.min(devicePixelRatio, 2)), ACESFilmicToneMapping, outputColorSpace =
SRGBColorSpace, shadowMap enabled with PCFSoftShadowMap, and a resize handler.

World data: a Uint8Array for 64 x 48 x 64 blocks (x, y, z), 0 is air. Write getBlock(x,
y, z), which returns 0 outside the world, and setBlock(x, y, z, id). The block at x, y,
z fills the space from x to x + 1, so its mesh center is at x + 0.5, y + 0.5, z + 0.5,
and Math.floor of a position gives its block. Use this rule everywhere.

Textures: draw every texture in code on a 16x16 canvas, pixel by pixel, as a
CanvasTexture with magFilter and minFilter NearestFilter, generateMipmaps false and
colorSpace SRGBColorSpace. Every pixel is the base color times a random factor between
0.85 and 1.1, so it looks like real pixel art.
- grass: top is green 0x6aad3d. Sides are dirt with the top 3 to 5 pixels of each column
  green. Bottom is dirt.
- dirt 0x8a5a33, stone 0x7d7d7d, sand 0xe3cf8f, leaves 0x3f8f2f with 25% of the pixels
  much darker.
- log: sides are 0x6b4a2b with darker vertical stripes, top and bottom are light rings.
- planks: 0xb08550 with a dark line every 4 rows and a few short vertical seams.
- cobblestone: gray stones with dark gaps. brick: red bricks with light mortar lines.
- glass: light blue border pixels and a fully transparent middle, using alphaTest 0.5.
- TNT: sides are red 0xd8372a with a white band in the middle 6 rows and the letters TNT
  in dark pixels on it. Top and bottom are red with a dark dot in the middle.

Rendering: for each block type build one InstancedMesh from a shared BoxGeometry(1, 1,
1) and an array of 6 MeshLambertMaterials in the order +x, -x, +y, -y, +z, -z. Only add
blocks that touch air or glass on at least one side. Set frustumCulled = false,
castShadow and receiveShadow. Write rebuild(), which removes the old meshes, disposes
them and builds them again, and call it once after every change.

Terrain: for every x and z the top height is h = Math.floor(10 + 4 * Math.sin(x * 0.09 +
1) * Math.cos(z * 0.08) + 2 * Math.sin((x + z) * 0.13) + 1.5 * Math.cos(x * 0.21 - z *
0.17)). Stone up to h - 4, then dirt, then grass at h. Where h is 8 or less, use sand
instead of grass and dirt. The water surface is one flat transparent blue plane at y =
8.7, opacity 0.65, that moves up and down very slowly.

Trees: 14 trees on grass, at least 6 blocks apart and away from the house. Trunk 5 logs
tall, leaves 5x5 for two layers, then 3x3 for two layers, with some corners missing.

House: first flatten x 36 to 44 and z 22 to 30 to height 11 with grass on top and clear
everything above it. Then build a house on it at x 37 to 43 and z 23 to 29: cobblestone
floor, log corner posts, plank walls 4 high, glass windows on every side, a 1 wide and 2
high door hole in the middle of the z = 29 wall, and a stepped brick roof.

Sky: scene.background is a vertical gradient from 0x4a90e2 at the top to 0xcfe8ff at the
bottom, with matching fog from 45 to 110. A big square white sun, and 12 flat blocky
white clouds at y 40 that drift slowly. HemisphereLight(0xcfe8ff, 0x6b5a3a, 1.1) and
DirectionalLight(0xfff1d6, 2.4) from (70, 80, 40) aimed at (32, 8, 32), with a shadow
camera of -45 to 45, near 1, far 200, mapSize 2048 and bias -0.0005.

Player: 0.6 wide, 1.8 tall, eyes at 1.62. Start at x 40.5, z 38.5 on top of the ground,
looking at the house, which is toward -z. camera.rotation.order = 'YXZ'. Forward is
(-sin(yaw), 0, -cos(yaw)) and right is (cos(yaw), 0, -sin(yaw)). Moving the mouse right
turns right and moving it up looks up. Limit pitch to 1.55 either way. WASD to walk at
4.5, Shift to run at 7.5, Space to jump with speed 8.6, gravity 26, fall speed limited
to 25, and dt limited to 0.033. For collisions, move on x, then z, then y, and after
each one undo that move if the player's box touches a solid block. Only allow jumping
when standing on something. Falling below y = -10 puts the player back at the start.

Mouse: clicking the page locks the pointer. If pointer lock is not available, dragging
turns the camera instead. To find the block being looked at, step from the camera along
its direction 0.05 at a time for up to 6 blocks, and remember the last air block before
the hit. Draw a thin black wireframe box around the target block. Left click breaks it.
Right click places the selected block in that last air block, but never inside the
player. Turn off the right-click menu.

TNT: left click on a TNT block lights it instead of breaking it. It blinks white for 1.5
seconds, then every block within 4.5 blocks disappears, except at y = 0. Other TNT in
range lights up too and explodes 0.3 seconds later, so chains work. Shake the camera
and push the player away.

Effects: breaking a block throws 14 small cubes in its color with gravity, and an
explosion throws 150 plus orange and gray smoke cubes that fade out. Use one
InstancedMesh with at most 800 cubes for all of them. Show the selected block in the
bottom right corner like a held block, attached to the camera (add the camera to the
scene), and swing it on every click. Make short break, place and explosion sounds with
WebAudio noise.

Screen: a white crosshair in the middle, and a Minecraft-style hotbar with 9 slots at
the bottom showing the real block textures: grass, dirt, stone, cobblestone, planks,
log, glass, brick, TNT. Keys 1 to 9 and the mouse wheel pick a slot, and the selected
slot has a thick white border. Before the first click, the camera slowly circles the
world at radius 42 and height 30, with a big blocky title "QWENCRAFT" and "Click to
play" under it.

Before you finish, read your code once and check that every function and variable you use
is defined, that the player cannot walk or fall through blocks, and that it starts with
no errors.
```

</details>

## Qwen 4 Makes Videos By Writing Code

<p align="center"><img src="assets/code-videos.webp" width="100%" alt="Four videos Qwen 4 wrote as code: a grandpa and a penguin on the ice, a shoe ad, a coffee shop ad and a little witch with a ghost"></p>

**Every one of these came from a single sentence.** No video model, no stock clips, all on an 8 GB graphics card: Qwen 4 writes the film as a program, and LocalMaxxer draws every frame.

<table>
<tr><th width="200" align="left">Clip</th><th width="690" align="left">What was typed</th></tr>
<tr><td><b>1</b></td><td><i>a grandpa teaches a little penguin to ice skate</i></td></tr>
<tr><td><b>2</b></td><td><i>cool ad for running shoes, brand is Velo</i></td></tr>
<tr><td><b>3</b></td><td><i>make a tiktok ad for my coffee shop called Night Owl</i></td></tr>
<tr><td><b>4</b></td><td><i>a little witch loses her broom and a ghost helps her find it</i></td></tr>
</table>

<p align="center"><img src="assets/screens/video.png" width="100%" alt="The Video tab in LocalMaxxer: the chat on the left, the finished film on the right"></p>

Open the **Video** tab, pick **Animation (Code)** and describe what you want. Then change it by asking: *"make it 7 seconds"*, *"orange and black"*, *"slow motion on the jump"*.

<p align="center"><img src="assets/video-code.png" width="100%" alt="You ask for a video, Qwen 4 writes it as code, LocalMaxxer draws every frame and saves an MP4 with voice and music"></p>

<table>
<tr><th width="200" align="left">What</th><th width="690" align="left">Details</th></tr>
<tr><td><b>Kinds of films</b></td><td>Stories, ads, explainers and app demos, each with its own way of directing</td></tr>
<tr><td><b>Cast</b></td><td>People with moods and outfits, costumes from knight to astronaut, animals, robots, a dragon, etc.</td></tr>
<tr><td><b>Places</b></td><td>Forests, mountains, cities by day and night, shops, rooms, oceans, space, etc.</td></tr>
<tr><td><b>Formats</b></td><td>YouTube 1920×1080, Shorts, TikTok and Reels 1080×1920, square 1080×1080</td></tr>
<tr><td><b>Length</b></td><td>Up to 5 minutes, saved as an H.264 MP4 with sound</td></tr>
<tr><td><b>Sound</b></td><td>Music in many styles, sound effects and four narrator voices, all made on your PC</td></tr>
<tr><td><b>Self-checks</b></td><td>Qwen 4 looks at frames of its own film and fixes what's wrong before you see it</td></tr>
</table>

## Images And Video On Your Graphics Card

<p align="center"><img src="assets/screens/image.png" width="100%" alt="The Image tab in LocalMaxxer with a golden retriever puppy wearing sunglasses on a beach at sunset"></p>

Want photos and real footage instead of animation? Pick a model, describe it, done. Not quite right? Keep talking to it: *"make the background cartoon style too"*. **Small tweak** keeps the picture almost exactly, **New take** tries a fresh start.

<table>
<tr><th width="130" align="left">Kind</th><th width="380" align="left">Models</th><th width="380" align="left">Made for</th></tr>
<tr><td><b>Images</b></td><td>Qwen-Image 2.1 Turbo, Z-Image Turbo, FLUX.2 klein, and more from the search</td><td>8 GB graphics cards. Smaller cards work too, only slower</td></tr>
<tr><td><b>Video</b></td><td>MiniMax H3 Turbo, Wan 2.2 5B Turbo, and more from the search</td><td>8 GB graphics cards. MiniMax H3 makes sound as well</td></tr>
</table>

## Skills: Teach It Your Way Of Working

<p align="center"><img src="assets/screens/skills.png" width="100%" alt="Skills in LocalMaxxer: Code review and Frontend design are switched on for this chat"></p>

A skill is a text file that teaches the AI how to do something: review code like your team, write in your style, follow a checklist. Skills work with every model. Click the book under the message box, switch on the ones you want, and they apply to that chat. Bots can use them too.

<table>
<tr><th width="200" align="left">Where to get them</th><th width="690" align="left">How</th></tr>
<tr><td><b>Write your own</b></td><td>Put your instructions in a <code>.md</code> file and click <b>Import skill</b>, or drop it in.</td></tr>
<tr><td><b>OpenClaw skill library</b></td><td>Download any <code>SKILL.md</code> from <a href="https://clawhub.ai">ClawHub</a> and import it.</td></tr>
<tr><td><b>Claude skill library</b></td><td>Pick one from <a href="https://github.com/anthropics/skills">Anthropic's skills collection</a> and import its <code>SKILL.md</code>.</td></tr>
</table>

## How To Make It Faster

1. **Install on an internal NVMe drive.** The model is read straight from your drive. For DeepSeek this matters most.
2. **Free up RAM.** Close browsers with lots of tabs, games and video editors.
3. **Leave Tools off when you're just chatting.** Turn them on when it should work with files, the terminal or the web.
4. **Use a smaller context.** 32K is plenty for most chats. When a chat gets long, click the context ring and choose **Compact chat**.
5. **Give it 2 minutes after switching models.** The new one keeps loading in the background.
6. **Keep the chat going.** The first reply is the slowest. Replies get faster as the cache builds up.

## Built For 8 GB GPUs

<p align="center"><img src="assets/gpu-memory.png" width="100%" alt="35 percent of gaming PCs have an 8 GB graphics card, more than any other size"></p>

The AI world builds for 24 GB graphics cards that almost nobody owns. **LocalMaxxer is built for the card that's actually in your PC**, whether it says NVIDIA, AMD or Intel on it.

## How It Works

<p align="center"><img src="assets/how-it-works.png" width="100%" alt="A big model is made of many small experts. The GPU keeps the ones your chat uses most, and the CPU runs all the others at the same time."></p>

Qwen 4 has 35 billion parameters, but each token only needs about 3 billion of them. LocalMaxxer keeps the parts you use most on your GPU and runs the rest on your CPU at the same time. Its engine is written from scratch in Rust and Vulkan, so there's no CUDA, no ROCm, and no Python.

### The Full Architecture

<p align="center"><img src="assets/architecture.png" width="100%" alt="Your message goes to a small drafter that guesses 8 tokens, the big model checks them in one pass, and the answer comes out several tokens at once. The model runs on the GPU, the CPU with RAM, and the SSD."></p>

### From 1 To 100 tok/s, One Engine Change At A Time

<p align="center"><img src="assets/speed-history.png" width="100%" alt="Qwen 4 speed after each engine change, from 1 to 100 tokens per second"></p>

## How Is LocalMaxxer Different From Ollama Or LM Studio?

<p align="center"><img src="assets/compare.png" width="100%" alt="Ollama and LM Studio put whole layers on the GPU, and GPU and CPU take turns. LocalMaxxer keeps the most-used experts of every layer on the GPU, and GPU and CPU work at the same time."></p>

Ollama and LM Studio are great general-purpose apps. LocalMaxxer runs almost any model too, but its engine starts from a different question: how do you get a model that is much bigger than your graphics card to run fast? That's why big Mixture-of-Experts models are where it shines, on the 8 GB GPU most people own.

<table>
<tr><th width="200" align="left">What</th><th width="690" align="left">How</th></tr>
<tr><td><b>Expert cache</b></td><td>The most-used experts of every layer stay on the GPU, instead of whole layers.</td></tr>
<tr><td><b>Per-chat ranking</b></td><td>The cache re-ranks itself for each conversation.</td></tr>
<tr><td><b>GPU and CPU together</b></td><td>The CPU computes the other experts while the GPU works, so nobody waits.</td></tr>
<tr><td><b>PCIe streaming</b></td><td>Long prompts stream experts to the GPU, so prefill stays fast.</td></tr>
<tr><td><b>Turbo</b></td><td>A small drafter guesses tokens ahead, and the big model checks them all in one pass.</td></tr>
</table>

## AES-256 Encryption + Privacy

<p align="center"><img src="assets/screens/lock.png" width="100%" alt="LocalMaxxer asking for the PIN before it opens your chats"></p>

Everything runs on your computer. There's no account, no subscription, and no cloud, and once a model is downloaded it works fully offline.

<table>
<tr><th width="200" align="left">Feature</th><th width="690" align="left">What you get</th></tr>
<tr><td><b>PIN lock</b></td><td>Chats and bots are encrypted on disk with AES-256-GCM, using a key made from your PIN with scrypt.</td></tr>
<tr><td><b>In memory only</b></td><td>Your chats are only ever decrypted in memory.</td></tr>
<tr><td><b>Wipe</b></td><td>Three wrong PINs erase everything. A panic button in Settings does the same.</td></tr>
<tr><td><b>Checked downloads</b></td><td>Every model file is pinned to an exact version and checked with SHA-256.</td></tr>
</table>

## Everything LocalMaxxer Can Do

### Chat

<table>
<tr><th width="200" align="left">Feature</th><th width="690" align="left">What you get</th></tr>
<tr><td><b>Live stats</b></td><td>Tokens per second, time to first token and a context ring on every reply</td></tr>
<tr><td><b>Context</b></td><td>4K up to 1M tokens, as far as your memory allows</td></tr>
<tr><td><b>Thinking</b></td><td>Off, Low, High or Extra high, with a limit you choose</td></tr>
<tr><td><b>Vision</b></td><td>Drop in a screenshot or a photo and ask about it. Works with every model that has the eye icon</td></tr>
<tr><td><b>Code</b></td><td>Highlighted in C, C++, C#, Java, JavaScript, TypeScript, Rust, Go, Kotlin, Swift, PHP, Python, SQL, HTML, CSS and more</td></tr>
<tr><td><b>Copy, edit, retry</b></td><td>On any message, at any point in the chat</td></tr>
<tr><td><b>Attachments</b></td><td>PDF, Word, Excel, PowerPoint, OpenDocument and any text or code file</td></tr>
<tr><td><b>Search</b></td><td>Every chat, bot and command, one Ctrl+K (⌘K on a Mac) away</td></tr>
</table>

### Agent Tools

<table>
<tr><th width="200" align="left">Feature</th><th width="690" align="left">What you get</th></tr>
<tr><td><b>Plan</b></td><td>The big steps up front, ticked off while it works</td></tr>
<tr><td><b>Files</b></td><td>Read, write, edit, list and search inside a folder you choose</td></tr>
<tr><td><b>Terminal</b></td><td>Run commands, including long ones in the background, and read their output</td></tr>
<tr><td><b>Browser</b></td><td>Open pages, click through them and read them</td></tr>
<tr><td><b>Web search</b></td><td>Google, DuckDuckGo, Bing or Brave, or all four in turn, with sources. As long as you like, or with a time limit</td></tr>
<tr><td><b>Preview</b></td><td>Pages, games and 3D scenes it builds open right next to the chat</td></tr>
<tr><td><b>Permissions</b></td><td>Ask first to approve each action, or Bypass to let it work on its own</td></tr>
</table>

### Voice, Downloads And Updates

<table>
<tr><th width="200" align="left">Feature</th><th width="690" align="left">What you get</th></tr>
<tr><td><b>Voice typing</b></td><td>Offline Whisper: Base (148 MB), Small (488 MB) or Large v3 Turbo (574 MB)</td></tr>
<tr><td><b>Downloads</b></td><td>Pause, resume and retry, and move your models to any folder or drive</td></tr>
<tr><td><b>Updates</b></td><td>A new version shows up when you open the app. One click installs it</td></tr>
<tr><td><b>Look</b></td><td>Dark and light, a sidebar that folds away, and a side panel with Tasks, Terminal, Browser and Context</td></tr>
</table>

## The Right Model, Picked For You

<p align="center"><img src="assets/screens/onboarding-scan.png" width="100%" alt="LocalMaxxer showing what it measured on first launch: processor, memory and graphics card"></p>

On first launch, LocalMaxxer measures your processor, memory and graphics card, then tunes itself to them.

<p align="center"><img src="assets/screens/onboarding-models.png" width="100%" alt="Choosing a model: the best fit for this PC is marked"></p>

It marks the model that fits best, and you can switch any time.

## Speed You Can See

<p align="center"><img src="assets/screens/chat-code.png" width="100%" alt="Qwen 4 streaming Rust code at 100 tokens per second"></p>

Every reply shows its live speed and time to first token, and a context ring shows how much of the model's memory you've used.

## Use Your Own Agent With It

Already have a coding agent you like? Turn on **Settings > Tools > Local API** and point it at LocalMaxxer. Anything that speaks the OpenAI chat API works, with its own prompt and its own tools.

<table>
<tr><th width="200" align="left">Setting</th><th width="690" align="left">Value</th></tr>
<tr><td><b>Base URL</b></td><td><code>http://127.0.0.1:8317/v1</code></td></tr>
<tr><td><b>API key</b></td><td>Not needed. If your agent insists on one, type anything</td></tr>
<tr><td><b>Model</b></td><td>The one you loaded last in LocalMaxxer, with the same context length</td></tr>
<tr><td><b>Works with</b></td><td>Qwen 4, the model it was tested with. The other chat models should work too, except DeepSeek, which is not supported</td></tr>
<tr><td><b>Supported</b></td><td>Streaming, tool calls, <code>reasoning_effort</code> (thinking is off without it), <code>temperature</code>, <code>top_p</code>, <code>max_tokens</code> and <code>stop</code></td></tr>
</table>

Pick a context of 32K or more before you start: agents send long prompts. The API is off until you turn it on, only programs on your own computer can reach it, and it runs as long as LocalMaxxer is open. To use another port, close LocalMaxxer and set `"apiPort"` in its `settings.json`.

## See What It Built, Instantly

<p align="center"><img src="assets/screens/preview.png" width="100%" alt="Qwencraft, the Minecraft-style game Qwen 4 built, open next to the chat"></p>

Web pages, games and 3D scenes open in the side panel the moment they're written. You don't need to leave the app or start a server.

## FAQ

### Can I Run Qwen 4 On An 8 GB GPU?
Yes. LocalMaxxer runs **Qwen 4 35B-A3B on an 8 GB GPU at 100 tokens per second**. The model is a Mixture-of-Experts, so each token only uses about 3B of its 35B parameters. LocalMaxxer keeps the most-used experts in your 8 GB of VRAM and computes the rest on your CPU at the same time. This works on cards like the RTX 3060, RTX 4060, RX 6600 and RX 7600, including gaming laptops.

### Can I Run Other Models Than Qwen And DeepSeek?
Yes. Open **Models > Search Models**, type a name like Gemma, Llama, Mistral or GLM, and download it. You see the estimated speed before the download. You can also import a GGUF file you already have. A few rare designs don't run yet, and the app tells you before you download them.

### Can I Run A Model That Is Bigger Than My Memory?
Yes, as long as it fits on your SSD. LocalMaxxer fills your graphics card first, then your RAM, and streams the rest from the drive. The more has to come from the drive, the slower it gets.

### What Is MaxxBot?
Bots with a job. You write down what a bot should do, pick a model and a schedule, and it does the work on your computer and tells you when it's done. Several bots can work in a cycle, where each one hands its results to the next. [See an example](#maxxbot-tiny-bots-that-work-while-you-sleep).

### Does My Computer Have To Be On For The Bots?
Yes. They run on your computer, not in a cloud, so it has to be on with LocalMaxxer open. If a run was missed, it's done as soon as you're back.

### Can I Run DeepSeek V4.1 Flash At Home?
Yes. You need an 8 GB graphics card, 16 GB of RAM and 236 GB of free space on an SSD, best on an NVMe drive. With Turbo it writes at 15 to 20 tok/s and peaks at 30 tok/s. It runs on Windows, Linux and Macs with 16 GB of memory or more.

### Does LocalMaxxer Run On A Mac?
Yes, on every Mac with Apple Silicon (M1 or newer) and macOS 13 or newer. [Download the .dmg](https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-macos-arm64.dmg), or paste the [terminal command](#terminal-install). It runs on the graphics cores of your chip through Metal.

### How Fast Is It On A Mac?
A Mac mini M4 with 16 GB writes code with Qwen 4 at **40 tok/s** and works as an agent at 25 to 30 tok/s. Pro, Max and Ultra chips are faster, see [the speeds](#localmaxxer-speeds).

### How Much Memory Does My Mac Need?
8 GB runs LFM2.5 and other small models, 16 GB runs Qwen 4 in the Compact 2-bit version, and with 24 GB or more you can use Standard 4-bit. LocalMaxxer picks the right one for you.

### Why Does My Mac Say It Can't Verify LocalMaxxer?
macOS shows this for apps that don't come through Apple's store or its paid developer program. Click **Done**, open **System Settings > Privacy & Security**, scroll down and click **Open Anyway** next to LocalMaxxer. You only do this once. Installing with the [terminal command](#terminal-install) skips it.

### Does It Work On Intel Macs?
No. LocalMaxxer needs Apple Silicon.

### Does DeepSeek Run On A Mac?
Yes. You need Apple Silicon, 16 GB of memory or more and 236 GB of free space.

### How Do I Make LocalMaxxer Faster?
Put the app and the model on an internal NVMe drive, close apps you don't need, leave Tools off, and use a smaller context like 32K. After switching models, give it about 2 minutes to load. [All the tips](#how-to-make-it-faster).

### How Much RAM Do I Need To Run Qwen 4 Locally?
**16 GB is enough** for the Compact 2-bit version, and 24 GB runs the Standard 4-bit version, which is the recommended one. With 32 GB you can use the High 5-bit version, and with 64 GB the Near-lossless 8-bit version. With only 8 GB, start with LFM2.5 or Nemotron 3.5 Bolt.

### Can I Use A 24 GB GPU Like An RTX 3090 Or RTX 4090?
Yes. LocalMaxxer sizes its expert cache to whatever VRAM you have. A 12, 16 or 24 GB card keeps more of the model on the GPU and runs faster.

### How Big Are The Downloads?
- **The app:** 94 to 125 MB
- **Qwen 4:** 23.9 GB (2-bit), 32.9 or 36.6 GB (4-bit), 42.4 GB (5-bit) or 49 GB (8-bit), plus 790 MB for Turbo
- **DeepSeek V4.1 Flash:** 235.9 GB, Turbo included
- **Mistral 5 Nano:** 26.8 GB
- **Nemotron 3.5 Bolt:** 5.1 GB
- **LFM2.5:** 5.2 GB
- **Everything else:** the search shows you the size

### What Is Qwen 4 35B-A3B?
An open **Mixture-of-Experts (MoE)** language model with 35 billion parameters, about 3 billion of them active per token. It has 40 layers, each with 256 experts, of which every token uses 8 plus one shared expert. It's strong at code, chat and agent tasks.

### What Is A Mixture-of-Experts Model, And Why Does It Run Well On Small GPUs?
It splits each layer into many small "experts" and only runs a few of them for each token. So a 35B model only does the work of a ~3B model per token, but it needs room to store all 35B. LocalMaxxer solves the storage problem by keeping only the most-used experts on the GPU.

### What Is Turbo?
A small drafter model guesses several tokens ahead, and the big model checks them all in one pass, keeping the ones that are right. With Qwen 4 it lifts code to 100 tok/s. DeepSeek writes at 15 to 30 tok/s with it and at 1 to 3 tok/s without. You can switch it off with the lightning button.

### What Are Skills?
Text files that teach the AI how to do something. Write your own `.md` file, or download one from [ClawHub](https://clawhub.ai) or [Anthropic's skills collection](https://github.com/anthropics/skills), and click **Import skill**. A skill tells the AI what to do, so only import files from people you trust.

### Does LocalMaxxer Work With NVIDIA, AMD And Intel?
Yes, all three. The engine runs on **Vulkan**, so it doesn't need CUDA or ROCm. You need a GPU with Vulkan 1.3 drivers. On a Mac it runs through Metal.

### Is LocalMaxxer Free?
Yes. LocalMaxxer is **free and open source**. There's no account, no subscription and no usage limit.

### Does LocalMaxxer Send My Data Anywhere?
No. Chats, files and bots stay on your computer. LocalMaxxer only goes online in four cases:
- searching for and downloading a model;
- looking for a new version when it starts;
- using web tools you've turned on;
- loading anything a page you build pulls from the web.

### How Much Context Can I Use?
From 4K up to 1M tokens, as far as your memory allows. On an 8 GB GPU, Qwen 4 holds its pace at 256K tokens.

### Can I Use LocalMaxxer With OpenCode Or Another Agent?
Yes. Turn on the Local API and give your agent the address `http://127.0.0.1:8317/v1`. [How it works](#use-your-own-agent-with-it).

### Can I Use LocalMaxxer On A Gaming Laptop?
Yes. Gaming laptops with an 8 GB GPU, like the RTX 4060 Laptop, are exactly what LocalMaxxer is built for. Plug in for the best speed.

### Can A Local AI Search The Web And Do Research?
Yes. Turn on Tools and it searches Google, DuckDuckGo, Bing or Brave, opens the best results in a built-in browser, and answers with sources. The searches go straight from your computer to the search engine.

### Does PC Maxxer Take Screenshots Of My Screen?
No. The engine asks the system for the buttons, fields and text of the window you're using and gives Qwen 4 that list as text. Nothing is saved to disk. In voice mode, Whisper turns your speech into text on your computer, and the audio is dropped right after.

### How Do I Stop PC Maxxer?
Press **Esc** at any time, or hover the floating logo and click **Stop**.

### Does PC Maxxer Work On Linux And Mac?
Yes, with Qwen 4. On a Mac, allow LocalMaxxer once under **Accessibility** (and **Microphone** for voice); the app shows you where. On Linux it uses the accessibility bus that GNOME and KDE already run.

### Where Does LocalMaxxer Store Models And Chats?
<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="360" align="left">Models</th><th width="360" align="left">Chats and settings</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td><code>%LOCALAPPDATA%\LocalMaxxer\models</code></td><td><code>%APPDATA%\LocalMaxxer</code></td></tr>
<tr><td><img src="assets/icons/apple.svg" height="16" alt="">&nbsp;<b>macOS</b></td><td><code>~/Library/Application Support/LocalMaxxer/models</code></td><td><code>~/Library/Application Support/LocalMaxxer</code></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td><code>~/.local/share/LocalMaxxer/models</code></td><td><code>~/.config/LocalMaxxer</code></td></tr>
</table>

You can move the models to any folder or drive in Settings.

### How Do I Uninstall LocalMaxxer?
See [Uninstall](#uninstall). It asks before it deletes your downloaded models and chats, so you can keep them for a reinstall.

### How Do I Update LocalMaxxer?
When a new version is out, LocalMaxxer shows it when you open the app. Click **Update**. You can also look yourself under **Settings > Version & Updates**. It works the same on Windows, Mac and Linux, and your models, chats and settings are kept.

## Build From Source

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="720" align="left">How to build it</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td>1. Install <a href="https://rustup.rs">Rust</a>, <a href="https://nodejs.org">Node.js</a> and the <a href="https://vulkan.lunarg.com/sdk/home#windows">Vulkan SDK</a>.<br>2. <a href="https://github.com/LocalMaxxer/LocalMaxxer/archive/refs/heads/main.zip">Download the source</a>, unpack it and open PowerShell in that folder.<br>3. Run <code>powershell -ep bypass -file scripts\package-windows.ps1</code></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>Run <code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | LMX_FROM_SOURCE=1 sh</code></td></tr>
</table>

On Windows the finished app lands in the `release` folder. On Linux it gets installed right away.

## Watch: DeepSeek V4.1 At 30 tok/s On 16 GB Of RAM

<p align="center">
  <a href="https://www.youtube.com/watch?v=cpzVYqsDI-I"><img src="assets/video.png" width="100%" alt="Watch the video on YouTube: DeepSeek V4.1 at 30 tok/s on 16 GB of RAM"></a>
  <br>
  <b><a href="https://www.youtube.com/watch?v=cpzVYqsDI-I">▶ Watch the video (3:35)</a></b>
</p>

## LocalMaxxer On Social Media

<p align="center">
  <a href="https://localmaxxer.org"><img src="assets/social/website.svg" width="270" alt="Website: LocalMaxxer.org"></a>
  <a href="https://x.com/LocalMaxxer"><img src="assets/social/x.svg" width="270" alt="Follow @LocalMaxxer on X"></a>
  <a href="https://www.youtube.com/@LocalMaxxer"><img src="assets/social/youtube.svg" width="270" alt="LocalMaxxer on YouTube"></a>
</p>

New models, new speed records, and what's coming next.

To get in touch with the developer about feature suggestions or any questions, DM [@LocalMaxxer](https://x.com/LocalMaxxer) on X directly. DM's are open.
