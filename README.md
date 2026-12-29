<p align="center">
  <img src="assets/hero.webp" width="100%" alt="LocalMaxxer starting up, then Qwen 4 writing a lock-free queue in Rust at 100 tokens per second">
</p>

<h1 align="center">LocalMaxxer: Qwen 4 At 100 tok/s And DeepSeek V4.1 At 30 tok/s On An 8 GB GPU</h1>

<p align="center">
  <img src="assets/icons/qwen.svg" height="20" alt="Qwen"> <b>Qwen 4 at 100 tok/s</b> &nbsp;&nbsp; <img src="assets/icons/deepseek.svg" height="20" alt="DeepSeek"> <b>DeepSeek V4.1 Flash at 30 tok/s</b><br>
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
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td>110&nbsp;MB</td><td>Windows 10 or 11. Open it, pick a folder and click <b>Install</b>. No admin rights needed.</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-Win64-Setup.exe">Download</a></td></tr>
<tr><td><img src="assets/icons/apple.svg" height="16" alt="">&nbsp;<b>macOS</b></td><td>91&nbsp;MB</td><td>Apple Silicon only (M1 or newer), macOS 13 or newer. Open it and drag LocalMaxxer to <b>Applications</b>. The first time, allow it under <b>System Settings &gt; Privacy &amp; Security &gt; Open Anyway</b>.</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-macos-arm64.dmg">Download</a></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>120&nbsp;MB</td><td>Open a terminal in your Downloads folder and run <code>sh&nbsp;LocalMaxxer-linux-x64.run</code></td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-linux-x64.run">Download</a></td></tr>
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
<tr><td><b>Graphics</b></td><td>4 GB, NVIDIA or AMD. Ideal: 8 GB</td><td>Apple Silicon, M1 or newer</td></tr>
<tr><td><b>Memory</b></td><td>8 GB of RAM. Ideal: 32 GB</td><td>8 GB of unified memory</td></tr>
<tr><td><b>System</b></td><td>Windows 10 or 11, or Linux (Ubuntu 22.04+, Debian 12+, Fedora 36+ or similar)</td><td>macOS 13 or newer</td></tr>
<tr><td><b>CPU</b></td><td>With AVX2: Intel Core 4th gen or newer, or any AMD Ryzen</td><td>Included</td></tr>
<tr><td><b>Storage</b></td><td>An SSD with 5 to 49 GB for Qwen 4 or LFM2.5, 236 GB for DeepSeek</td><td>An SSD with 5 to 49 GB</td></tr>
<tr><td><b>For DeepSeek</b></td><td>8 GB graphics card, 16 GB of RAM, NVMe drive</td><td>Not on Mac yet</td></tr>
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

## Get 100 tok/s With Qwen 4 On An 8 GB GPU

<p align="center"><img src="assets/speed-qwen.webp" width="100%" alt="Qwen 4 writing a path tracer at 100 tokens per second in LocalMaxxer"></p>

That's what 100 tokens per second looks like. The last version did 70. Here's what each setup gets:

<table>
<tr><th width="130" align="left">Your RAM</th><th width="400" align="left">Model</th><th width="200" align="left">Speed</th><th width="160" align="left">Prefill</th></tr>
<tr><td><b>8 GB</b></td><td>LFM2.5 8B-A1B (5.2 GB)</td><td>150 tok/s</td><td>–</td></tr>
<tr><td><b>16 GB</b></td><td>Qwen 4 Compact 2-bit (23.4 GB)</td><td>100 tok/s</td><td>120 tok/s</td></tr>
<tr><td><b>24 GB</b></td><td>Qwen 4 Standard 4-bit (32.9 GB)</td><td>100 tok/s</td><td>240 tok/s</td></tr>
<tr><td><b>32 GB</b></td><td>Qwen 4 Standard 4-bit or High 5-bit (42.4 GB)</td><td>100 tok/s</td><td>240 tok/s</td></tr>
<tr><td><b>64 GB</b></td><td>Qwen 4, any version up to 8-bit (49 GB)</td><td>100 tok/s</td><td>240 tok/s</td></tr>
</table>

## DeepSeek V4.1 Flash: 700B+ Parameters On A Normal PC

<p align="center"><img src="assets/speed-deepseek.webp" width="100%" alt="DeepSeek V4.1 Flash writing a web page at 30 tokens per second in LocalMaxxer"></p>

**With 0.3.0, we're changing the world of local AI.** For the first time, you can run a model with more than **700 billion parameters** on **16 GB of RAM and an 8 GB graphics card**, at a speed you actually want to use: **up to 30 tok/s**.

**The kind of AI that fills a server room now runs on the PC under your desk.** LocalMaxxer keeps the hottest parts of the model on your GPU and streams the rest from your SSD while it writes, so 700 billion parameters answer you live, on hardware you already own. No server, no cloud, no bill. Just you and a frontier model.

**Turbo makes it possible.** It's the lightning button under the message box, and it's on by default. Turn it off when you want the untouched model and have time to wait.

## Qwen 4 vs DeepSeek V4.1 Flash (1214)

<p align="center"><img src="assets/qwen-vs-deepseek.webp" width="100%" alt="A camera flight through two Minecraft-style worlds side by side: Qwencraft by Qwen 4 on the left and DeepCraft by DeepSeek V4.1 Flash on the right"></p>

One prompt, two models, two playable Minecraft-style games. On the left is **[Qwencraft](https://localmaxxer.org/qwencraft)** by Qwen 4, on the right **[DeepCraft](https://localmaxxer.org/deepcraft)** by DeepSeek V4.1 Flash. Play both in your browser. You can walk around, break and place blocks, and blow things up with TNT.

**Qwen 4 showed impressive coding skills here.** Terrain, textures, collisions, water, TNT chain reactions and sound: a small model wrote all of it into one file, and it holds up next to a frontier model many times its size.

<table>
<tr><th width="200" align="left"></th><th width="345" align="left"><img src="assets/icons/qwen.svg" height="16" alt="">&nbsp;<b>Qwen 4 35B-A3B</b></th><th width="345" align="left"><img src="assets/icons/deepseek.svg" height="16" alt="">&nbsp;<b>DeepSeek V4.1 Flash (1214)</b></th></tr>
<tr><td><b>Peak speed</b></td><td>100 tok/s</td><td>30 tok/s</td></tr>
<tr><td><b>Download</b></td><td>23.4 to 49 GB</td><td>235.9 GB</td></tr>
<tr><td><b>Needs</b></td><td>16 GB of RAM</td><td>16 GB of RAM and an 8 GB graphics card</td></tr>
<tr><td><b>Runs on</b></td><td>Windows, Linux, Mac</td><td>Windows, Linux</td></tr>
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

## Skills: Teach It Your Way Of Working

<p align="center"><img src="assets/screens/skills.png" width="100%" alt="Skills in LocalMaxxer: Code review and Frontend design are switched on for this chat"></p>

A skill is a text file that teaches the AI how to do something: review code like your team, write in your style, follow a checklist. Skills work with every model. Click the book under the message box, switch on the ones you want, and they apply to that chat.

<table>
<tr><th width="200" align="left">Where to get them</th><th width="690" align="left">How</th></tr>
<tr><td><b>Write your own</b></td><td>Put your instructions in a <code>.md</code> file and click <b>Import skill</b>, or drop it in.</td></tr>
<tr><td><b>OpenClaw skill library</b></td><td>Download any <code>SKILL.md</code> from <a href="https://clawhub.ai">ClawHub</a> and import it.</td></tr>
<tr><td><b>Claude skill library</b></td><td>Pick one from <a href="https://github.com/anthropics/skills">Anthropic's skills collection</a> and import its <code>SKILL.md</code>.</td></tr>
</table>

## PC Maxxer: Qwen 4 Uses Your Computer

<p align="center"><img src="assets/pc-maxxer.png" width="100%" alt="PC Maxxer: you ask out loud, and Qwen 4 opens Notepad and writes down how to make pizza dough"></p>

Inspired by ChatGPT Skydive, but local and free. Tell Qwen 4 what you want, and it opens apps, clicks, types and fills things in on your PC or Mac while you watch.

- **PC Maxxer (Text):** switch it on under the message box in any chat, then type the task. The answer lands in your chat.
- **PC Maxxer (Voice):** click the button in the top bar and just talk. It answers in short captions on your screen. Voice sessions aren't saved anywhere.

**How it works.** The engine reads the window you're using as a list of buttons, fields and text. Qwen 4 picks the next step, the engine clicks or types it, and then it reads the window again. There are no screenshots and nothing is written to disk.

**Safety.** Press Esc at any time to stop it. Qwen 4 asks you first before anything that deletes, sends, posts, buys, installs or opens a command window, and it never types passwords.

**Needs:** Qwen 4 on Windows 10/11, Linux or macOS. On a Mac, allow LocalMaxxer once under Accessibility; the app shows you where. The voice version also needs a microphone and a Whisper voice model (Settings → Voice).

## Qwen 4 Makes Videos By Writing Code

<p align="center"><img src="assets/video-code.png" width="100%" alt="You ask for a video, Qwen 4 writes it as code, LocalMaxxer draws every frame and saves an MP4 with voice and music"></p>

Most AI video tools need a 24 to 80 GB GPU and hand you a clip you can't edit. Here **Qwen 4 writes the video as a program, and LocalMaxxer films it.** Open the **Video** tab, describe what you want, and change it by asking: *"make it 7 seconds"*, *"orange and black"*, *"slow motion on the jump"*.

<table>
<tr><th width="200" align="left">What</th><th width="690" align="left">Details</th></tr>
<tr><td><b>Formats</b></td><td>YouTube 1920×1080, Shorts, TikTok and Reels 1080×1920, square 1080×1080</td></tr>
<tr><td><b>Length</b></td><td>Up to 5 minutes, saved as an H.264 MP4 with sound</td></tr>
<tr><td><b>Characters</b></td><td>Poses, moods, talking and blinking, outfits, hairstyles, glasses, hats, etc.</td></tr>
<tr><td><b>Places and props</b></td><td>Stages, rooms, cities, oceans, skies, laptops, phones, planes, icons, etc.</td></tr>
<tr><td><b>Explainers</b></td><td>Titles, TikTok captions, numbered steps, callouts, charts, chat bubbles</td></tr>
<tr><td><b>Camera</b></td><td>Push-ins, parallax, shake, slow motion, whip, zoom, slide and wipe cuts</td></tr>
<tr><td><b>Sound</b></td><td>Music in 16 styles, sound effects and four narrator voices, all made on your PC</td></tr>
<tr><td><b>Self-checks</b></td><td>Finds text off the frame, text over faces and cut-off heads, then fixes them</td></tr>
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

The AI world builds for 24 GB graphics cards that almost nobody owns. **LocalMaxxer is built for the card that's actually in your PC**, whether it's AMD or NVIDIA.

## How It Works

<p align="center"><img src="assets/how-it-works.png" width="100%" alt="A big model is made of many small experts. The GPU keeps the ones your chat uses most, and the CPU runs all the others at the same time."></p>

Qwen 4 has 35 billion parameters, but each token only needs about 3 billion of them. LocalMaxxer keeps the parts you use most on your GPU and runs the rest on your CPU at the same time. Its engine is written from scratch in Rust and Vulkan, so there's no CUDA, no ROCm, and no Python.

### The Full Architecture

<p align="center"><img src="assets/architecture.png" width="100%" alt="Your message goes to a small drafter that guesses 8 tokens, the big model checks them in one pass, and the answer comes out several tokens at once. The model runs on the GPU, the CPU with RAM, and the SSD."></p>

### From 1 To 100 tok/s, One Engine Change At A Time

<p align="center"><img src="assets/speed-history.png" width="100%" alt="Qwen 4 speed after each engine change, from 1 to 100 tokens per second"></p>

## How Is LocalMaxxer Different From Ollama Or LM Studio?

<p align="center"><img src="assets/compare.png" width="100%" alt="Ollama and LM Studio put whole layers on the GPU, and GPU and CPU take turns. LocalMaxxer keeps the most-used experts of every layer on the GPU, and GPU and CPU work at the same time."></p>

Ollama and LM Studio are great general-purpose apps: they run almost any model on almost any hardware. LocalMaxxer is built for one job, which is running big Mixture-of-Experts models as fast as possible on the 8 GB GPU most people own.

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
<tr><td><b>PIN lock</b></td><td>Chats and jobs are encrypted on disk with AES-256-GCM, using a key made from your PIN with scrypt.</td></tr>
<tr><td><b>In memory only</b></td><td>Your chats are only ever decrypted in memory.</td></tr>
<tr><td><b>Wipe</b></td><td>Three wrong PINs erase everything. A panic button in Settings does the same.</td></tr>
<tr><td><b>Checked downloads</b></td><td>Every model file is pinned to an exact version and checked with SHA-256.</td></tr>
</table>

## Everything LocalMaxxer Can Do

### Models

<table>
<tr><th width="200" align="left">Model</th><th width="690" align="left">Versions</th></tr>
<tr><td><b><img src="assets/icons/qwen.svg" height="16" alt=""> Qwen 4 35B-A3B</b></td><td>Compact 2-bit (23.4 GB), Standard 4-bit (32.9 GB), High 5-bit (42.4 GB), Near-lossless 8-bit (49 GB)</td></tr>
<tr><td><b><img src="assets/icons/deepseek.svg" height="16" alt=""> DeepSeek V4.1 Flash (1214)</b></td><td>UD-IQ1_S (235.9 GB) with Turbo, for Windows and Linux</td></tr>
<tr><td><b>LFM2.5 8B-A1B</b></td><td>4-bit (5.2 GB), for computers with only 8 GB of memory</td></tr>
<tr><td><b>Qwen-Image-2.1 Turbo</b></td><td>4-bit (9.9 GB) for 8 GB graphics cards, 8-bit (13.3 GB) for 12 GB graphics cards</td></tr>
</table>

### Chat

<table>
<tr><th width="200" align="left">Feature</th><th width="690" align="left">What you get</th></tr>
<tr><td><b>Live stats</b></td><td>Tokens per second, time to first token and a context ring on every reply</td></tr>
<tr><td><b>Context</b></td><td>4K up to 1M tokens, as far as your memory allows</td></tr>
<tr><td><b>Thinking</b></td><td>Off, Low, High or Extra high, with a limit you choose</td></tr>
<tr><td><b>Code</b></td><td>Highlighted in C, C++, C#, Java, JavaScript, TypeScript, Rust, Go, Kotlin, Swift, PHP, Python, SQL, HTML, CSS and more</td></tr>
<tr><td><b>Copy, edit, retry</b></td><td>On any message, at any point in the chat</td></tr>
<tr><td><b>Attachments</b></td><td>PDF, Word, Excel, PowerPoint, OpenDocument and any text or code file</td></tr>
<tr><td><b>Search</b></td><td>Every chat and command, one Ctrl+K (⌘K on a Mac) away</td></tr>
</table>

### Agent Tools

<table>
<tr><th width="200" align="left">Feature</th><th width="690" align="left">What you get</th></tr>
<tr><td><b>Files</b></td><td>Read, write, edit, list and search inside a folder you choose</td></tr>
<tr><td><b>Terminal</b></td><td>Run commands, including long ones in the background, and read their output</td></tr>
<tr><td><b>Browser</b></td><td>Open pages, click through them and read them</td></tr>
<tr><td><b>Web search</b></td><td>DuckDuckGo, Bing or Brave, with sources. Quick, Balanced or Deep</td></tr>
<tr><td><b>Preview</b></td><td>Pages, games and 3D scenes it builds open right next to the chat</td></tr>
<tr><td><b>Permissions</b></td><td>Ask first to approve each action, or Bypass to let it work on its own</td></tr>
</table>

### Voice, Downloads And Updates

<table>
<tr><th width="200" align="left">Feature</th><th width="690" align="left">What you get</th></tr>
<tr><td><b>Voice typing</b></td><td>Offline Whisper: Base (148 MB), Small (488 MB) or Large v3 Turbo (574 MB)</td></tr>
<tr><td><b>Downloads</b></td><td>Pause, resume and retry, and move your models to any folder or drive</td></tr>
<tr><td><b>Updates</b></td><td>One click to check, one to install. Nothing runs in the background</td></tr>
<tr><td><b>Look</b></td><td>Dark and light, a sidebar that folds away, and a side panel with Tasks, Terminal, Browser and Context</td></tr>
</table>

## The Right Model, Picked For You

<p align="center"><img src="assets/screens/onboarding-scan.png" width="100%" alt="LocalMaxxer measuring the processor, memory and graphics card on first launch"></p>

On first launch, LocalMaxxer measures your processor, memory and graphics card, then tunes itself to them.

<p align="center"><img src="assets/screens/onboarding-models.png" width="100%" alt="Choosing a model: the best fit for this PC is marked"></p>

It marks the model that fits best, and you can switch any time. Every download comes straight from Hugging Face.

## Speed You Can See

<p align="center"><img src="assets/screens/chat-code.png" width="100%" alt="Qwen 4 streaming Rust code at 100 tokens per second"></p>

Every reply shows its live speed and time to first token, and a context ring shows how much of the model's memory you've used.

## An Agent That Builds, Runs And Checks Its Own Work

<p align="center"><img src="assets/screens/tools.png" width="100%" alt="Qwen 4 writing files, running the tests, finding the bug and fixing it"></p>

Turn on Tools and it stops just talking. It writes files, runs commands, opens pages, and fixes its own mistakes, all inside a folder you choose.

## See What It Built, Instantly

<p align="center"><img src="assets/screens/preview.png" width="100%" alt="Qwencraft, the Minecraft-style game Qwen 4 built, open next to the chat"></p>

Web pages, games and 3D scenes open in the side panel the moment they're written. You don't need to leave the app or start a server.

## Make Images On Your PC

<p align="center"><img src="assets/screens/image-retriever.png" width="70%" alt="A golden retriever puppy wearing tiny sunglasses on a beach at sunset, made by Qwen-Image-2.1 in LocalMaxxer"></p>

Open the **Image** tab, describe a picture and click **Make image**. **Qwen-Image-2.1 Turbo** runs right on your graphics card. Not quite right? Keep talking to it: *"make the background cartoon style too"*. **Small tweak** keeps the picture almost exactly, **New take** tries a fresh start.

## Jobs: AI That Works While You Sleep

<p align="center"><img src="assets/screens/jobs.png" width="100%" alt="Scheduled jobs in LocalMaxxer"></p>

Give LocalMaxxer a prompt and a schedule, and it does the work on time. A job can research and write, make a video, or make a picture.

<table>
<tr><th width="200" align="left">When</th><th width="690" align="left">What it does</th></tr>
<tr><td><b>Weekdays at 8:00</b></td><td>Summarize the new files in my Downloads folder</td></tr>
<tr><td><b>Every day at 18:00</b></td><td>Write a changelog from today's notes</td></tr>
<tr><td><b>Every 2 hours</b></td><td>Turn new CSV files into an HTML report with charts</td></tr>
<tr><td><b>Once, Friday at 9:00</b></td><td>Draft next week's blog post from my outline</td></tr>
</table>

## Updates On Your Terms

<p align="center"><img src="assets/screens/updates.png" width="100%" alt="Version and Updates in Settings"></p>

One button checks GitHub for a new version, and one more installs it. There are no pop-ups, no background downloads, and no forced restarts.

## Terminal (lmx)

`lmx` does from a terminal what the app does for models, settings and the local API. It works while the app is running, and without it.

The Windows and Linux installers add it. Open a new terminal after installing. On a Mac, [the terminal install](#terminal-install) adds it too and says where. If you used the `.dmg`, run this once and open a new terminal:

```sh
mkdir -p ~/.local/bin && ln -s /Applications/LocalMaxxer.app/Contents/Resources/bin/lmx ~/.local/bin/lmx && echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
```

| Command | What it does |
|---|---|
| `lmx launch` | Asks for a model, context size and port, downloads the model if needed and starts the [local API](#local-openai-compatible-api) |
| `lmx launch --model M --variant V --context 64k --port 9000` | The same without questions. `--idle MIN`, `--yes` (also download), `--no-tui` and `--plan` (only show what would happen) work too |
| `lmx launch --status`, `lmx launch --stop` | Show or stop the local API |
| `lmx connect` | List the programs it can set up |
| `lmx connect opencode` | Add LocalMaxxer to opencode. It shows what it will use and asks before it writes. `--write` writes without asking, `--check` sends the running API one test request |
| `lmx models` | List the models and versions. `*` marks the one in use |
| `lmx models use M [V]` | Choose the chat model |
| `lmx models download M [V]` | Download. Ctrl+C pauses, `--background` returns at once |
| `lmx models pause M [V]`, `lmx models remove M [V]` | Pause or delete. `remove` asks first, `--yes` skips the question |
| `lmx models import PATH`, `lmx models rename ID NAME` | Add a model file of your own, or rename it |
| `lmx downloads` | Unfinished downloads |
| `lmx settings`, `lmx settings get KEY`, `set KEY VALUE`, `reset KEY` | Read and change settings |
| `lmx status` | The app, the model, the API and the folders |
| `lmx doctor` | Check the engine, the models folder, the port and the graphics card |
| `lmx help [command]`, `lmx --version` | Help and version |

`M` is a model name and `V` a version, as `lmx models` shows them, in any case. Commands that show something take `--output json`. Exit codes: 0 done, 1 failed, 2 wrong usage, 130 interrupted.

```sh
lmx models download qwen4-35b-a3b q4_k_m
lmx settings set localApiPort 9000
lmx launch --model qwen4-35b-a3b --variant q4_k_m --context 64k
lmx connect opencode
lmx launch --status
lmx launch --stop
```

The port of the local API is the setting `localApiPort` (default `8787`), and `lmx launch --port N` overrides it for one start. `launch` uses your `context` and `idleMins` settings unless you pass `--context` or `--idle`.

Where the API runs depends on the app. If the app is running, `launch` starts the API inside the app, turns **Allow local API** on, and the API ends when you quit the app. If the app is not running, `lmx` starts the API on its own. It keeps running after `lmx` ends, also when you open and quit the app, until `lmx launch --stop`.

When `launch` asks its questions, the model you pick also becomes the chat model of the app.

The folder the agent works in (`agentWorkspace`) can be read with `lmx`, but only changed in the app.

An in-app update on a Mac, or of a Windows install from the zip, does not add `lmx` to your PATH. On a Mac, run the line above. On Windows, run the [terminal install](#terminal-install) again.

Without a terminal, for example in a script, `lmx` never asks: `launch` takes the options and your settings, and `models remove` needs `--yes`.

Not in `lmx`: chats, skills, the PIN and wipe, the agent's permission mode, Hugging Face search, app updates and the choice of microphone.

## Local OpenAI-Compatible API

Other programs on your computer can use your LocalMaxxer models through an OpenAI-style HTTP API.

**Base URL:** `http://127.0.0.1:8787/v1`. If port 8787 is taken, the app uses another one, see [Turn It On](#turn-it-on). It listens on localhost only, so other computers can't reach it. No API key is needed. Web pages can't use it (see [Limits](#limits)).

### Turn It On

Open **Settings > Model & memory** and switch on **Allow local API**. It is off by default. Once on, it starts with the app and stops when you quit or switch it off. It uses the same models folder and **Maximum speed** setting as the chat. A server that [`lmx`](#terminal-lmx) started while the app was closed keeps running when you quit the app; stop it with `lmx launch --stop`.

If another program already uses the port, the app picks a free one, keeps it for later starts and shows it in the settings row. After a port change, click **Add to opencode** again if you use it. The port is stored as `localApiPort` in `settings.json` in the [settings folder](#where-does-localmaxxer-store-models-and-chats); to choose your own, run `lmx settings set localApiPort 9000` (see [Terminal](#terminal-lmx)). Use the address shown in the settings row in place of the `8787` in the examples below. If you set `LMX_API_PORT`, the app uses only that port and shows an error when it is taken.

The API runs as its own process with its own copy of the model, so using it while chatting in the app can need twice the graphics memory and RAM.

You can also run the engine yourself from a terminal (don't do this while the switch is on, both want the same port). Set `LMX_MODELS` to your [models folder](#where-does-localmaxxer-store-models-and-chats). With the standard install on Linux:

```sh
LMX_MODELS="$HOME/.local/share/LocalMaxxer/models" \
  "$HOME/.local/share/LocalMaxxer/app/resources/engine/lmx-engine" api --port 8787
```

On Mac the engine is at `/Applications/LocalMaxxer.app/Contents/Resources/engine/lmx-engine`, and on Windows at `%LOCALAPPDATA%\Programs\LocalMaxxer\resources\engine\lmx-engine.exe`.

| Option | Environment variable | Default | What it does |
|---|---|---|---|
| `--port` | `LMX_API_PORT` | `8787` | Port to listen on. The app's switch honors the variable too. |
| `--model <id>` | `LMX_API_MODEL` | none | Model for requests that don't name one. It must be downloaded, or the API does not start. |
| `--variant <id>` | `LMX_API_VARIANT` | best one installed | Version of that model, such as `q4_k_m`. Needs `--model`. |
| `--context N` | | `32768` | Context length in tokens, from 2048 to 1048576 |
| `--idle-mins N` | `LMX_API_IDLE_MINS` | `15` | Unload the model after this many minutes without requests. `0` keeps it loaded. |

The app's switch also picks up these environment variables if the app is started with them. Without `--model`, a request that names no model uses the one already loaded, and gets an error if none is.

### Model IDs

`qwen4-35b-a3b`, `lfm2.5-8b-a1b` and `deepseek-v4.1-flash`. Download a model in the app before you ask for it. `GET /v1/models` lists all of them and marks which are downloaded.

### curl

```sh
curl http://127.0.0.1:8787/v1/models

curl http://127.0.0.1:8787/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model": "qwen4-35b-a3b", "messages": [{"role": "user", "content": "Say hello."}]}'
```

`Content-Type: application/json` is required. Add `"stream": true` to get the answer as it is written, and `"stream_options": {"include_usage": true}` to get token counts at the end of the stream.

### opencode

While the API is running, click **Add to opencode** next to the switch. It adds LocalMaxxer and your downloaded models to your global opencode config, `~/.config/opencode/opencode.json` or `opencode.jsonc` (on Windows too; `OPENCODE_CONFIG_DIR` and `XDG_CONFIG_HOME` are honored if the app sees them). If no model is downloaded yet, or the list cannot be read from the API, nothing is written. Your other settings and comments stay, and the old file is saved next to it with `.lmx-backup` in its name. Restart opencode, then pick the model with `/models`. If the port changes later, click the button again.

To do it by hand, add this to `opencode.json` in your project, or to `~/.config/opencode/opencode.json`, then pick the model with `/models`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "localmaxxer": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "LocalMaxxer",
      "options": {
        "baseURL": "http://127.0.0.1:8787/v1"
      },
      "models": {
        "qwen4-35b-a3b": {
          "name": "Qwen 4 35B-A3B",
          "tool_call": true,
          "modalities": { "input": ["text"], "output": ["text"] },
          "limit": { "context": 32768, "output": 8192 }
        }
      }
    }
  }
}
```

opencode reads and edits your files with its own tools. Qwen 4 is the better choice for that: LFM2.5 may answer with an error when a tool argument contains an apostrophe.

This is the `provider` format, which OpenCode 2 [still reads](https://opencode.ai/docs/migrate-v1/).

### Limits

- One answer at a time. Another request waits for up to 60 seconds, then gets HTTP 503.
- The first request loads the model, so it takes longer. The model is unloaded after 15 minutes without requests and loads again with the next one. The app's **Turn the model off when idle** setting applies to the chat only.
- With the app's switch the context is 32,768 tokens. A longer conversation gets HTTP 400 (`context_length_exceeded`). Use `--context` from a terminal for more. DeepSeek V4.1 Flash can get a smaller context than asked for, down to 16,384 tokens, depending on your graphics memory.
- Tool calls go back to your program, which runs them. The engine runs nothing itself. `tool_choice` can turn them off with `"none"`, but it cannot force a call.
- The API uses the version you chose for your chat model. After choosing another one, restart the API. For any other model with several downloaded versions, it picks one to suit your hardware.
- Text only. A request with an image is rejected, and thinking is turned off.
- Of the sampling settings, `temperature`, `top_p` and `max_tokens` (or `max_completion_tokens`) are used. `stop` is ignored. DeepSeek and LFM also ignore `temperature` and `top_p`. `n` above 1 and response formats other than text are rejected.
- With DeepSeek V4.1 Flash a streamed answer arrives in one piece at the end.
- There is no password, so any program on your computer can use it. Web pages can't use your models: a request with an `Origin` header, or one addressed to any host other than `127.0.0.1` or `localhost`, gets HTTP 403. Requests a page triggers without an `Origin` header, such as images and links, get 403 too.
- It keeps answering while the app is locked with your PIN. It has no access to your chats.

## FAQ

### Can I Run Qwen 4 On An 8 GB GPU?
Yes. LocalMaxxer runs **Qwen 4 35B-A3B on an 8 GB GPU at 100 tokens per second**. The model is a Mixture-of-Experts, so each token only uses about 3B of its 35B parameters. LocalMaxxer keeps the most-used experts in your 8 GB of VRAM and computes the rest on your CPU at the same time. This works on cards like the RTX 3060, RTX 4060, RX 6600 and RX 7600, including gaming laptops.

### Can I Run DeepSeek V4.1 Flash At Home?
Yes. You need an 8 GB graphics card, 16 GB of RAM and 236 GB of free space on an SSD, best on an NVMe drive. With Turbo it writes at 15 to 20 tok/s and peaks at 30 tok/s. It runs on Windows and Linux.

### Does LocalMaxxer Run On A Mac?
Yes, on every Mac with Apple Silicon (M1 or newer) and macOS 13 or newer. [Download the .dmg](https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-macos-arm64.dmg), or paste the [terminal command](#terminal-install). It runs on the graphics cores of your chip through Metal.

### How Fast Is It On A Mac?
A Mac mini M4 with 16 GB writes code with Qwen 4 at **40 tok/s** and works as an agent at 25 to 30 tok/s. Pro, Max and Ultra chips are faster, see [the speeds](#localmaxxer-speeds).

### How Much Memory Does My Mac Need?
8 GB runs LFM2.5, 16 GB runs Qwen 4 in the Compact 2-bit version, and with 24 GB or more you can use Standard 4-bit. LocalMaxxer picks the right one for you.

### Why Does My Mac Say It Can't Verify LocalMaxxer?
macOS shows this for apps that don't come through Apple's store or its paid developer program. Click **Done**, open **System Settings > Privacy & Security**, scroll down and click **Open Anyway** next to LocalMaxxer. You only do this once. Installing with the [terminal command](#terminal-install) skips it.

### Does It Work On Intel Macs?
No. LocalMaxxer needs Apple Silicon.

### Does DeepSeek Run On A Mac?
Not yet. On a Mac you can use Qwen 4 and LFM2.5.

### How Do I Make LocalMaxxer Faster?
Put the app and the model on an internal NVMe drive, close apps you don't need, leave Tools off, and use a smaller context like 32K. After switching models, give it about 2 minutes to load. [All the tips](#how-to-make-it-faster).

### How Much RAM Do I Need To Run Qwen 4 Locally?
**16 GB is enough** for the Compact 2-bit version, and 24 GB runs the Standard 4-bit version, which is the recommended one. With 32 GB you can use the High 5-bit version, and with 64 GB the Near-lossless 8-bit version. With only 8 GB, it uses LFM2.5 8B-A1B instead.

### Can I Use A 24 GB GPU Like An RTX 3090 Or RTX 4090?
Yes. LocalMaxxer sizes its expert cache to whatever VRAM you have. A 12, 16 or 24 GB card keeps more of the model on the GPU and runs faster.

### How Big Are The Downloads?
- **The app:** 91 to 120 MB
- **Qwen 4:** 23.4 GB (2-bit), 32.9 GB (4-bit), 42.4 GB (5-bit) or 49 GB (8-bit), plus 790 MB for Turbo
- **DeepSeek V4.1 Flash:** 235.9 GB, Turbo included
- **LFM2.5:** 5.2 GB

### What Is Qwen 4 35B-A3B?
An open **Mixture-of-Experts (MoE)** language model with 35 billion parameters, about 3 billion of them active per token. It has 40 layers, each with 256 experts, of which every token uses 8 plus one shared expert. It's strong at code, chat and agent tasks.

### What Is A Mixture-of-Experts Model, And Why Does It Run Well On Small GPUs?
It splits each layer into many small "experts" and only runs a few of them for each token. So a 35B model only does the work of a ~3B model per token, but it needs room to store all 35B. LocalMaxxer solves the storage problem by keeping only the most-used experts on the GPU.

### What Is Turbo?
A small drafter model guesses several tokens ahead, and the big model checks them all in one pass, keeping the ones that are right. With Qwen 4 it lifts code to 100 tok/s. DeepSeek writes at 15 to 30 tok/s with it and at 1 to 3 tok/s without. You can switch it off with the lightning button.

### What Are Skills?
Text files that teach the AI how to do something. Write your own `.md` file, or download one from [ClawHub](https://clawhub.ai) or [Anthropic's skills collection](https://github.com/anthropics/skills), and click **Import skill**. A skill tells the AI what to do, so only import files from people you trust.

### Does LocalMaxxer Work With NVIDIA And AMD?
Yes. The engine runs on **Vulkan**, so it doesn't need CUDA or ROCm. You need a GPU with Vulkan 1.3 drivers.

### Is LocalMaxxer Free?
Yes. LocalMaxxer is **free and open source**. There's no account, no subscription and no usage limit.

### Does LocalMaxxer Send My Data Anywhere?
No. Chats, files and jobs stay on your computer. LocalMaxxer only goes online in four cases:
- downloading a model;
- checking for updates when you click the button;
- using web tools you've turned on;
- loading anything a page you build pulls from the web.

### How Much Context Can I Use?
From 4K up to 1M tokens, as far as your memory allows. On an 8 GB GPU, Qwen 4 holds its pace at 256K tokens.

### Can I Use LocalMaxxer On A Gaming Laptop?
Yes. Gaming laptops with an 8 GB GPU, like the RTX 4060 Laptop, are exactly what LocalMaxxer is built for. Plug in for the best speed.

### Can A Local AI Search The Web And Do Research?
Yes. Turn on Tools and it searches DuckDuckGo, Bing or Brave, opens the best results in a built-in browser, and answers with sources. The searches go straight from your computer to the search engine.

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
Open **Settings > Version & Updates** and click *Check for updates*. It works the same on Windows, Mac and Linux. Your models, chats and settings are kept.

## Build From Source

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="720" align="left">How to build it</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td>1. Install <a href="https://rustup.rs">Rust</a>, <a href="https://nodejs.org">Node.js</a> and the <a href="https://vulkan.lunarg.com/sdk/home#windows">Vulkan SDK</a>.<br>2. <a href="https://github.com/LocalMaxxer/LocalMaxxer/archive/refs/heads/main.zip">Download the source</a>, unpack it and open PowerShell in that folder.<br>3. Run <code>powershell -ep bypass -file scripts\package-windows.ps1</code></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>Run <code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | LMX_FROM_SOURCE=1 sh</code></td></tr>
</table>

On Windows the finished app lands in the `release` folder. On Linux it gets installed right away.

## Watch LocalMaxxer In 69 Seconds

<p align="center">
  <a href="https://www.youtube.com/watch?v=gl0fQsKpvXM"><img src="assets/video.png" width="100%" alt="Watch the LocalMaxxer video on YouTube"></a>
  <br>
  <b><a href="https://www.youtube.com/watch?v=gl0fQsKpvXM">▶ Watch the video (1:09)</a></b>
</p>

## LocalMaxxer On Social Media

<p align="center">
  <a href="https://localmaxxer.org"><img src="assets/social/website.svg" width="270" alt="Website: LocalMaxxer.org"></a>
  <a href="https://x.com/LocalMaxxer"><img src="assets/social/x.svg" width="270" alt="Follow @LocalMaxxer on X"></a>
  <a href="https://www.youtube.com/@LocalMaxxer"><img src="assets/social/youtube.svg" width="270" alt="LocalMaxxer on YouTube"></a>
</p>

New models, new speed records, and what's coming next.

To get in touch with the developer about feature suggestions or any questions, DM [@LocalMaxxer](https://x.com/LocalMaxxer) on X directly. DM's are open.
