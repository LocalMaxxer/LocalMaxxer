<p align="center">
  <img src="assets/hero.png" width="100%" alt="LocalMaxxer: Qwen 4 on your 8 GB GPU, with chat and code, PC Maxxer computer use, video generation and image generation">
</p>

<h1 align="center">LocalMaxxer: Run Qwen 4 On An 8 GB GPU At 70 tok/s</h1>

<p align="center">
  <b>Qwen 4 runs at 70 tok/s output and 240 tok/s prompt prefill on an 8 GB GPU, and faster on bigger ones.</b><br>
  Private, encrypted chats (optional), and 100% offline.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/engine-Rust-ff6a14?logo=rust" alt="Rust engine">
  <img src="https://img.shields.io/badge/output-70%20tok%2Fs-ff6a14" alt="70 tokens per second output on a used $150 GPU">
  <img src="https://img.shields.io/badge/prefill-240%20tok%2Fs-ff6a14" alt="240 tokens per second prompt prefill on a used $150 GPU">
  <img src="https://img.shields.io/badge/model-Qwen%204%2035B--A3B-ff6a14" alt="Model: Qwen 4 35B-A3B">
  <br>
  <a href="https://x.com/LocalMaxxer"><img src="assets/social/badge-x.svg" alt="Follow @LocalMaxxer on X"></a>
  <a href="https://www.youtube.com/@LocalMaxxer"><img src="assets/social/badge-youtube.svg" alt="LocalMaxxer on YouTube"></a>
  <a href="https://localmaxxer.org"><img src="assets/social/badge-site.svg" alt="LocalMaxxer website"></a>
</p>

<p align="center">
  <img src="assets/screens/home.png" width="100%" alt="LocalMaxxer, ready for a new chat">
</p>

## Install

### Ready Installers

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="90" align="left">Size</th><th width="520" align="left">Install Instructions</th><th width="110" align="left">Download</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td>108&nbsp;MB</td><td>Windows 10 or 11. Open it, pick a folder and click <b>Install</b>. No admin rights needed.</td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-Win64-Setup.exe">Download</a></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>120&nbsp;MB</td><td>Open a terminal in your Downloads folder and run <code>sh&nbsp;LocalMaxxer-linux-x64.run</code></td><td><a href="https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-linux-x64.run">Download</a></td></tr>
<tr><td><img src="assets/icons/apple.svg" height="16" alt="">&nbsp;<b>macOS</b></td><td>–</td><td>Not available yet. <a href="#build-on-macos">Build it from source</a> for now.</td><td>–</td></tr>
</table>

### Terminal Install

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="720" align="left">One-shot install: paste it in PowerShell (Windows) or a terminal (Linux)</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td><code>irm https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.ps1 | iex</code></td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td><code>curl -fsSL https://github.com/LocalMaxxer/LocalMaxxer/raw/main/install.sh | sh</code></td></tr>
</table>

### Uninstall

<table>
<tr><th width="170" align="left">Operating&nbsp;system</th><th width="720" align="left">Uninstall</th></tr>
<tr><td><img src="assets/icons/windows.svg" height="16" alt="">&nbsp;<b>Windows</b></td><td>Windows Settings &gt; Apps &gt; LocalMaxxer &gt; <b>Uninstall</b>. It asks before it deletes your downloaded models and chats, so you can keep them for later.</td></tr>
<tr><td><img src="assets/icons/linux.svg" height="16" alt="">&nbsp;<b>Linux</b></td><td>Run <code>sh ~/.local/share/LocalMaxxer/app/uninstall.sh</code> in a terminal.</td></tr>
</table>

### Minimum Requirements

<table>
<tr><th width="170" align="left">Requirement</th><th width="360" align="left">Minimum</th><th width="360" align="left">Ideal</th></tr>
<tr><td><b>Graphics card</b></td><td>4 GB, NVIDIA or AMD</td><td>8 GB, NVIDIA or AMD</td></tr>
<tr><td><b>RAM</b></td><td>8 GB</td><td>32 GB</td></tr>
<tr><td><b>Image generation</b></td><td colspan="2">8 GB graphics card</td></tr>
<tr><td><b>System</b></td><td colspan="2">64-bit Windows 10 or 11, or Linux (Ubuntu 22.04+, Debian 12+, Fedora 36+ or similar)</td></tr>
<tr><td><b>CPU</b></td><td colspan="2">With AVX2: Intel Core 4th gen or newer, or any AMD Ryzen</td></tr>
<tr><td><b>Storage</b></td><td colspan="2">An SSD with room for one model (5 to 49 GB)</td></tr>
</table>

## LocalMaxxer Speeds

<table>
<tr><th width="200" align="left">GPU</th><th width="120" align="left">VRAM</th><th width="160" align="left">Bandwidth</th><th width="140" align="left">Chat (tok/s)</th><th width="140" align="left">Agent (tok/s)</th><th width="140" align="left">Prefill (tok/s)</th></tr>
<tr><td><b>RTX 3050</b></td><td>8 GB</td><td>224 GB/s</td><td>70</td><td>50</td><td>240</td></tr>
<tr><td><b>RTX 4060</b></td><td>8 GB</td><td>272 GB/s</td><td>85</td><td>60</td><td>290</td></tr>
<tr><td><b>RX 7600</b></td><td>8 GB</td><td>288 GB/s</td><td>90</td><td>65</td><td>310</td></tr>
<tr><td><b>RTX 3060</b></td><td>12 GB</td><td>360 GB/s</td><td>115</td><td>80</td><td>390</td></tr>
<tr><td><b>RTX 5060 Ti</b></td><td>16 GB</td><td>448 GB/s</td><td>140</td><td>100</td><td>480</td></tr>
<tr><td><b>RX 7800 XT</b></td><td>16 GB</td><td>624 GB/s</td><td>195</td><td>140</td><td>670</td></tr>
<tr><td><b>RTX 5070 Ti</b></td><td>16 GB</td><td>896 GB/s</td><td>280</td><td>200</td><td>960</td></tr>
<tr><td><b>RTX 3090</b></td><td>24 GB</td><td>936 GB/s</td><td>295</td><td>210</td><td>1,000</td></tr>
<tr><td><b>RX 7900 XTX</b></td><td>24 GB</td><td>960 GB/s</td><td>300</td><td>215</td><td>1,030</td></tr>
<tr><td><b>RTX 4090</b></td><td>24 GB</td><td>1,008 GB/s</td><td>315</td><td>225</td><td>1,080</td></tr>
<tr><td><b>RTX 5090</b></td><td>32 GB</td><td>1,792 GB/s</td><td>560</td><td>400</td><td>1,920</td></tr>
</table>

## PC Maxxer: Qwen 4 Uses Your Computer

<p align="center"><img src="assets/pc-maxxer.png" width="100%" alt="PC Maxxer: you ask out loud, and Qwen 4 opens Notepad and writes an article about making pizza dough at home while a small floating logo shows it's working"></p>

Inspired by ChatGPT Skydive, but local and free. Tell Qwen 4 what you want, and it opens apps, clicks, types and fills things in on your PC while you watch.

- **PC Maxxer (Text):** turn it on with the toggle next to Thinking in any chat, then type the task. The same small floating logo shows while it works, and the answer lands in your chat.
- **PC Maxxer (Voice):** click the button in the top bar and just talk. A small floating logo listens, lights up while it works, and answers in short captions on your screen. Voice sessions aren't saved anywhere.

**How it works.** LocalMaxxer's Rust engine reads the window you're using through the system's accessibility layer (UI Automation on Windows, AX on macOS, AT-SPI on Linux): every button, field, menu and its text, as a numbered list. Qwen 4 picks the next step (click a button, type, press Ctrl+S, open an app), the engine does it with native mouse and keyboard input, and then reads the window again. There are no screenshots and no vision model, so every step stays quick on an 8 GB GPU, and nothing is written to disk.

**Safety.** Press Esc at any time, or hover the floating logo and click Stop. Qwen 4 asks you first before anything that deletes, sends, posts, buys, installs or opens a command window, and it never types passwords.

**Needs:** Qwen 4 on Windows 10/11, Linux or macOS. On a Mac, macOS asks you once to allow LocalMaxxer under Accessibility, and the app shows you where. The voice version also needs a microphone and a Whisper voice model (Settings → Voice).

## Qwen 4 Makes Videos By Writing Code

<p align="center"><img src="assets/video-code.png" width="100%" alt="How Qwen 4 makes a video in LocalMaxxer: you describe it, Qwen 4 plans the shots and writes an animation program, LocalMaxxer renders every frame and synthesizes the music and sound effects, checks the layout, and saves an MP4"></p>

Most AI video tools run a video diffusion model. That needs a 24 to 80 GB GPU, takes minutes for every second of footage, and hands you a clip you can't really edit. LocalMaxxer does it differently, and as far as we know nothing else does: **Qwen 4 writes the video as a program, and LocalMaxxer films it.**

1. **You describe it.** *"A 30 second TikTok on how to survive a plane crash"*, *"a launch video for my app"*, *"a lesson on black holes for kids"*. Any topic works.
2. **Qwen 4 plans it like a director.** It picks the format, the look and every shot, then writes one JavaScript file that draws each frame: characters that act, places, props, camera moves, kinetic titles, captions and transitions.
3. **LocalMaxxer renders every frame** in a locked-down renderer on your GPU (Canvas 2D and WebGL shaders) and encodes an H.264 MP4 with WebCodecs: 1080×1920 for TikTok, Shorts and Reels, 1920×1080 for YouTube, or square, up to 5 minutes.
4. **The sound is code too.** The script asks for music in one of 16 styles and places sound effects on the timeline: whooshes on cuts, pops, impacts, typing, applause, rain and 40 more. LocalMaxxer synthesizes all of it on your PC and mixes it into the MP4. Pick a narrator in the Video tab (US or UK, male or female) and a built-in voice engine reads the script out loud, with captions that follow every spoken word and music that ducks under the voice.
5. **It checks its own work.** The renderer looks for text running off the frame, text over faces, overlapping text, cut-off heads and frozen shots, and sends notes back. Qwen 4 fixes them and renders again before it answers you.
6. **You edit by asking.** *"Make it 7 seconds"*, *"orange and black"*, *"add a VHS look"*, *"slow motion on the jump"*. Qwen 4 changes the script and renders again, keeping everything else.

### The Video Skill

When you open the **Video** tab, Qwen 4 loads the video skill: a director's playbook for turning any topic into shots, plus an animation kit of 113 functions made for it.

- **Characters with real rigs:** poses like walk, run, point, present, hold anything, brace, swim and dance, moods, talking mouths, blinking, outfits, hairstyles, glasses, hats, etc.
- **Places and props:** keynote stages, rooms, studios, cities, oceans and skies; laptops, phones, screens, planes and boats; icons; and `toon()` to draw anything else from SVG paths in the same style.
- **Explainer tools:** kinetic titles, word-by-word TikTok captions, numbered steps, callouts, self-drawing arrows, counters, charts, split screens, chat bubbles, and app windows with a typing cursor.
- **Camera and editing:** keyframes, push-ins, parallax and shake, shot lists with 17 transitions (whip, zoom, spin, glitch, wipe, dip to black…), slow motion, speed ramps, rewind and freeze frames, film grain and color grading.
- **Looks on demand:** ask for VHS, old film, CRT, glitch, black and white, duotone, bloom, light leaks, letterbox and 16 more, on one shot or the whole video.

<p align="center"><img src="assets/tables/table-video.svg" width="100%" alt="Video skill: YouTube, Shorts, TikTok, Reels and square formats; up to 5 minutes as an H.264 MP4 with sound; characters with poses and moods; stages, rooms, cities, oceans, props and icons; kinetic titles, TikTok captions, steps, callouts and charts; camera moves and transitions; music in 16 styles and 40 plus sound effects made on your PC; automatic layout checks; edits by asking"></p>

**Why code instead of a video model?**

- **It fits an 8 GB GPU.** Writing code is what Qwen 4 does best.
- **It's sharp.** Text is always spelled right, lines stay crisp, and nothing melts between frames.
- **It's editable.** A change is one line in a script, not a fresh roll of the dice, and the `.js` file is yours to keep.
- **It's repeatable.** Render the same script again and you get the same video.

## One Prompt. One 8 GB GPU. A Whole 3D World.

<p align="center">
  <img src="assets/voxel-world.gif" width="100%" alt="A Minecraft-style floating sky island that Qwen 4 built in three.js inside LocalMaxxer">
</p>

Qwen 4 built this Minecraft-style sky island from a single prompt, running locally in LocalMaxxer on an 8 GB GPU. It isn't edited or stitched together: it's straight from the model.

<p align="center"><img src="assets/tables/table-voxel.svg" width="100%" alt="Prompt: a Minecraft-style floating sky island with three.js. Output: 330 lines of HTML and JavaScript, written at 70 tok/s on a used $150 GPU."></p>

<details>
<summary><b>Show the full prompt</b></summary>

```text
Write one complete index.html that renders a beautiful Minecraft-style floating sky
island with three.js. Reply with only the code in a single html code block, no
explanation.

Setup: an import map
{"imports":{"three":"https://unpkg.com/three@0.160.0/build/three.module.js"}} and a
module script that does import * as THREE from 'three'. Use only three core: no addons,
no OrbitControls, no textures, no external files. Full-window WebGLRenderer with
antialias, setPixelRatio(Math.min(devicePixelRatio, 2)), ACESFilmicToneMapping,
outputColorSpace = SRGBColorSpace, shadowMap enabled with PCFSoftShadowMap, and a resize
handler.

World data: a Map of blocks keyed "x,y,z" with a block type. Write setBlock(x, y, z,
type). Generate everything into the map first, then build one InstancedMesh per block
type from a shared BoxGeometry(1,1,1) and MeshStandardMaterial({ color: 0xffffff,
flatShading: true, roughness: 0.9 }). Set each instance with Matrix4.makeTranslation and
give each instance its own color with setColorAt: the block's base color times a random
factor between 0.9 and 1.08. Skip blocks that are covered on all 6 sides. castShadow and
receiveShadow on every mesh. Only water uses its own transparent material with opacity
0.75.

Colors: grass 0x5fa83a, dirt 0x8a5a33, stone 0x7d7d7d, darkstone 0x5e5e5e, sand
0xe3cf8f, oak log 0x6b4a2b, oak leaves 0x3f8f2f, birch log 0xd8d4c8, birch leaves
0x7fbf4f, planks 0xb08550, roof 0x4a3324, cobblestone 0x8f8f8f, glass 0xa8d8ff, pumpkin
0xe0892a, red flower 0xe23b3b, yellow flower 0xf2d13a, water 0x3f8fd8, cloud 0xffffff.

Island: centered on the origin with radius 18. For every x, z with distance d < 18 (add
a little noise to the edge), top height h = 6 + round(3*sin(x*0.25)*cos(z*0.22) +
2*sin((x+z)*0.15)), scaled down toward the edge. Grass at y = h, dirt for the 3 blocks
below, stone below that. The underside is a hanging rock: bottom depth = round((18 - d)
* 1.2) + random 0 to 3, so it tapers to a point about 22 blocks below, with random
darkstone mixed in. Sand on the outer ring of the top.

Pond and waterfall: a 5x4 pond at x 8..12, z -2..1, one block deep, filled with water,
and from the pond's outer edge a 2-wide waterfall of water blocks running straight down
the side of the island for 24 blocks.

Trees: 6 oak trees (5-tall log trunk, leaves as a 5x5x2 layer with a 3x3x2 layer on top,
randomly skip 15% of leaf blocks) and 3 birch trees (6-tall trunk, smaller canopy), on
grass, at least 5 blocks apart, away from the cabin and the pond.

Cabin: on the ground at x -6..0, z -5..0: oak log corner posts, plank walls 4 high,
glass windows on two walls, a 1x2 door opening, a stepped roof that overhangs by 1, and
a cobblestone chimney rising 3 above the roof. Scatter 4 pumpkins and 12 flowers on the
grass.

Clouds: 7 clouds of white blocks (flat random blobs 6 to 10 wide) at y 18 to 24 within
radius 50, inside a group that rotates slowly around the y axis.

Light and sky: scene.background is a CanvasTexture vertical gradient from #3a7bd5 at the
top to #ffd9b0 at the bottom. scene.fog = new THREE.Fog(0xcfe3ff, 90, 220).
HemisphereLight(0xcfe8ff, 0x6b5a3a, 0.9). DirectionalLight(0xfff1d6, 2.2) at (40, 60,
25) with castShadow, shadow.mapSize 2048, shadow camera left/right/top/bottom of -40/40,
near 1, far 200, shadow.bias -0.0005.

Camera: PerspectiveCamera(40, aspect, 0.1, 1000). Every frame: angle = t * 0.15,
camera.position.set(cos(angle) * 72, 30, sin(angle) * 72), camera.lookAt(0, -4, 0), so
the whole island, the hanging rock and the waterfall are in view. Rotate the clouds
slowly. Make sure it runs with no errors.
```

</details>

## Get 70 tok/sec With Qwen On An 8GB GPU

<p align="center">
  <img src="assets/speed.svg" width="100%" alt="Qwen 4 writing code at about 60 tokens per second on an 8 GB GPU, replayed in real time">
</p>

That's a real recording, replayed at its original speed, on an 8 GB GPU. Qwen 4 writes code at **70 tok/s on a used $150 GPU**, and faster on bigger ones. Here's what each setup gets:

<p align="center"><img src="assets/tables/table-speed.svg" width="100%" alt="Speed by RAM: 8 GB LFM2.5 about 80 tok/s; 16 GB Compact 2-bit 40 tok/s; 24 GB Standard 4-bit 70 tok/s output and 240 tok/s prefill; 32 GB Standard 4-bit or High 5-bit 70 tok/s output and 240 tok/s prefill; 64 GB any version up to 8-bit, 70 tok/s output and 240 tok/s prefill"></p>

**Turbo mode** pushes coding even faster. A small drafter guesses several tokens ahead, and Qwen 4 checks them all in a single pass: **70 tok/s** on code on a used $150 GPU.

## How To Make It Faster

LocalMaxxer reads a big model from your drive and your RAM, so the rest of your PC matters too. These six things help the most:

<p align="center"><img src="assets/speed-tips.svg" width="100%" alt="How to make LocalMaxxer faster: 1. install the app and the model on an internal NVMe drive, not an external or USB SSD; 2. close apps you don't need to free up RAM, and keep free space on the drive; 3. leave Tools off for the fastest replies; 4. use a smaller context like 32K and compact the chat when it fills up; 5. after switching models, wait about 2 minutes for the new one to finish loading; 6. keep the chat going: the first reply is always the slowest, and replies get faster as the cache builds up"></p>

1. **Install on an internal NVMe drive.** LocalMaxxer reads the model straight from your drive, so drive speed matters, most of all right after you open the app or switch models. An internal NVMe drive is much faster than an external or USB SSD, and a hard drive is too slow. Install the app there, and point **Settings > Storage > Model files folder** at a folder on the same drive.
2. **Free up RAM and drive space.** The model lives in your RAM while it runs. Browsers with lots of tabs, games, video editors and other heavy apps take memory the model needs, so close what you aren't using. Keep some free space on the drive too, rather than filling it to the brim.
3. **Leave Tools off when you're just chatting.** With Tools on, the model reads tool instructions and tool results along with your messages, which makes every reply slower. Turn Tools on when you want it to work with files, the terminal or the web, and off again when you're done.
4. **Use a smaller context.** The context is how much of the conversation the model can see at once. **32K** is plenty for most chats, and a smaller context leaves more of your GPU's memory for the model itself. Pick it in the context chip under the message box. When a chat gets long, click the context ring and choose **Compact chat**: older messages turn into a short summary, and you keep going.
5. **Give it 2 minutes after switching models.** A new model keeps loading from your drive in the background for a minute or two after you pick it, and replies in that time are slower. Wait about 2 minutes before you judge its speed.
6. **Keep the chat going.** The first reply is always the slowest, because LocalMaxxer is still working out which parts of the model your chat uses and moving them onto your GPU. Each reply after that is faster as the cache builds up.

## Built For 8GB GPUs (Rust Engine + Electron Interface = 70 Tok On Qwen 4)

<p align="center">
  <img src="assets/vram-share.svg" width="100%" alt="35 percent of gaming PCs run on an 8 GB GPU, the most common size">
</p>

The AI world builds for 24 GB graphics cards that almost nobody owns. **LocalMaxxer is built for the card that's actually in your PC**, whether it's AMD or NVIDIA.

## How It Works

<p align="center">
  <img src="assets/how-it-works.svg" width="100%" alt="How LocalMaxxer fits a 35B model on an 8 GB GPU">
</p>

Qwen 4 has 35 billion parameters, but each token only needs about 3 billion of them. LocalMaxxer keeps the parts you use most on your GPU and runs the rest on your CPU at the same time. Its engine is written from scratch in Rust and Vulkan, so there's no CUDA, no ROCm, and no Python.

### The Full Architecture

<p align="center"><img src="assets/architecture.svg" width="100%" alt="LocalMaxxer architecture diagram"></p>

### From 1 To 70 tok/s, One Engine Change At A Time

<p align="center"><img src="assets/speed-history.svg" width="100%" alt="Decode speed after each engine change, from 0.99 to 70 tokens per second"></p>

## How Is LocalMaxxer Different From Ollama Or LM Studio?

<p align="center"><img src="assets/compare.svg" width="100%" alt="Layer offloading puts whole layers on the GPU and the rest on the CPU, and they take turns. LocalMaxxer keeps every layer's hottest experts in VRAM and runs the cold ones on the CPU at the same time."></p>

Ollama and LM Studio are great general-purpose apps: they run almost any model on almost any hardware. LocalMaxxer is built for one job, which is running big Mixture-of-Experts models as fast as possible on the 8 GB GPU most people own. That's why it has its own inference engine, written from scratch in Rust and Vulkan:

- **Expert cache in VRAM:** it keeps the most-used experts of every layer on the GPU, instead of whole layers.
- **Per-chat re-ranking:** the cache re-ranks itself for each conversation, so the experts your chat needs stay on the GPU.
- **GPU and CPU in parallel:** the CPU computes the cold experts while the GPU works, instead of taking turns.
- **PCIe streaming:** long prompts stream experts over PCIe, so prefill stays fast.
- **Turbo drafting:** a small drafter guesses tokens ahead, and Qwen 4 checks them all in one pass.

On top of the engine, it's a complete desktop app, with agent tools, scheduled jobs, offline voice typing and an encrypted PIN lock built in.

## AES-256 Encryption + Privacy

<p align="center">
  <img src="assets/pin-lock.svg" width="100%" alt="Setting a PIN: chats on disk become AES-256-GCM ciphertext, and a wrong PIN is rejected">
</p>

Everything runs on your PC. There's no account, no subscription, and no cloud, and once a model is downloaded it works fully offline.

- **PIN lock:** chats and jobs are encrypted on disk with AES-256-GCM, using a key derived from your PIN with scrypt.
- **Decrypted only in memory:** nothing readable is ever written to disk.
- **Three wrong PINs erase everything.** A panic button in Settings does the same instantly.
- **Verified downloads:** every model file is checked against a pinned SHA-256 hash.

## Everything LocalMaxxer Can Do

### Models And Speed

<p align="center"><img src="assets/tables/table-feat-models.svg" width="100%" alt="Qwen 4 35B-A3B in Compact 2-bit 23.4 GB, Standard 4-bit 32.9 GB, High 5-bit 42.4 GB and Near-lossless 8-bit 49 GB; LFM2.5 8B-A1B 5.2 GB for 8 GB of RAM; 70 tok/s output and 240 tok/s prefill on a used $150 GPU; 4K to 1M tokens of context; thinking levels with a thinking limit; maximum speed mode; idle auto-off"></p>

### Chat

<p align="center"><img src="assets/tables/table-feat-chat.svg" width="100%" alt="Live stats on every reply; code highlighting for C, C++, C#, Java, JavaScript, TypeScript, Rust, Go, Kotlin, Swift, PHP, Python, shell, PowerShell, SQL, HTML, CSS, JSON, YAML and TOML; copy, edit and retry; compact and continue; PDF, Word, Excel, PowerPoint, OpenDocument and text attachments read in full; Ctrl+K search"></p>

### Agent Tools

<p align="center"><img src="assets/tables/table-feat-agent.svg" width="100%" alt="Files, terminal, built-in browser, web search through DuckDuckGo, Bing or Brave with sources, automatic cookie pop-up handling, Quick, Balanced or Deep research limits, live preview, and Ask first or Bypass permissions"></p>

### Images And Video

<p align="center"><img src="assets/tables/table-image-models.svg" width="100%" alt="Image model versions: 4-bit, 9.9 GB download, for 8 GB graphics cards; 8-bit, 13.3 GB download, for 12 GB graphics cards"></p>

<p align="center"><img src="assets/tables/table-video.svg" width="100%" alt="Video skill: YouTube, Shorts, TikTok, Reels and square formats; up to 5 minutes as an H.264 MP4; a built-in animation kit; edits by asking"></p>

### Jobs

<p align="center"><img src="assets/tables/table-feat-jobs.svg" width="100%" alt="Scheduled jobs: daily, every N minutes, hours or days, monthly or once; every run saved as a chat; missed runs catch up within 6 hours; jobs can use files, the terminal and the web"></p>

### Privacy And Security

<p align="center"><img src="assets/tables/table-feat-privacy.svg" width="100%" alt="Fully local with no account and no subscription; 4 to 8 digit PIN lock with AES-256-GCM encryption and scrypt; three wrong PINs or the panic button erase everything; every model file pinned to a Hugging Face commit and checked with SHA-256"></p>

### Voice, Downloads And Updates

<p align="center"><img src="assets/tables/table-feat-more.svg" width="100%" alt="Offline Whisper voice typing in Base, Small or Large v3 Turbo; pausable, resumable downloads to any folder; one-click updates; dark and light themes, collapsible sidebar and a side panel with Tasks, Terminal, Browser and Context"></p>

## Scans Your Hardware For Compatibility

<p align="center"><img src="assets/screens/onboarding-scan.png" width="100%" alt="LocalMaxxer checking which models a PC can run"></p>

On first launch, LocalMaxxer runs a quick check of your CPU, RAM and graphics card to see which models will run well, then tunes itself to your hardware.

<p align="center"><img src="assets/tables/table-scan.svg" width="100%" alt="What the scan measures and why"></p>

## The Right Model, Picked For You

<p align="center"><img src="assets/screens/onboarding-models.png" width="100%" alt="Choosing a Qwen 4 version by RAM"></p>

Every Qwen 4 version is sorted by the RAM it needs. LocalMaxxer marks the one that fits your PC best, and you can switch any time. Every download comes straight from Hugging Face, pinned to an exact version and checked with SHA-256.

<p align="center"><img src="assets/tables/table-models.svg" width="100%" alt="Model version and download size by RAM"></p>

## Speed You Can See

<p align="center"><img src="assets/screens/chat-streaming.png" width="100%" alt="Qwen 4 streaming code at over 50 tokens per second"></p>

Every reply shows its live speed and time to first token, and a context ring shows how much of the model's memory you've used. Code arrives highlighted and ready to copy. That's over 50 tok/s, captured mid-stream.

## An Agent That Builds, Runs And Checks Its Own Work

<p align="center"><img src="assets/screens/tools.png" width="100%" alt="Qwen 4 writing a file, running commands and checking its work"></p>

Turn on Tools and Qwen 4 stops just talking. It writes files, runs commands, opens pages, and fixes its own mistakes, all inside a folder you choose. Choose **Ask first** to approve each action, or **Bypass** to let it work on its own.

<p align="center"><img src="assets/tables/table-tools.svg" width="100%" alt="Agent tools: files, terminal, browser, web search, preview"></p>

## See What It Built, Instantly

<p align="center"><img src="assets/screens/voxel-app.png" width="100%" alt="The 3D world Qwen 4 built, previewed next to the chat"></p>

Web pages, games and 3D scenes open in the side panel the moment they're written. You don't need to leave the app, start a server, or touch a terminal.

## Make Images On Your PC

<p align="center"><img src="assets/screens/image-retriever.png" width="70%" alt="A golden retriever puppy wearing tiny sunglasses on a beach at sunset, made by Qwen-Image-2.1 in LocalMaxxer"></p>

Open the **Image** tab, describe a picture, pick a size and click **Make image**. LocalMaxxer runs **Qwen-Image-2.1 Turbo**, one of the best open image models, right on your graphics card. Nothing is uploaded and there's no queue.

Not quite right? Keep talking to it. Every picture is a conversation: describe a change, like *"make the background cartoon style too"*, and LocalMaxxer redraws it from the same starting point, so the picture stays close while your change goes in. **Small tweak** keeps it almost exactly and runs faster, and **New take** tries a fresh start.

The image engine is written from scratch in Rust and Vulkan, like the chat engine. It reads your prompt with Qwen3-VL, draws in 8 steps, and decodes the result into a PNG in your **Images** folder. Only one model runs at a time, so the chat model steps aside while an image is made and comes back on your next message.

<p align="center"><img src="assets/tables/table-image-models.svg" width="100%" alt="Image model versions: 4-bit, 9.9 GB download, for 8 GB graphics cards; 8-bit, 13.3 GB download, sharper, for 12 GB graphics cards"></p>

## Make Videos With Qwen 4

Open the **Video** tab and describe the video you want, like *"a 20 second YouTube Short about black holes"*. Qwen 4 writes it as code, LocalMaxxer renders every frame with music and sound effects and saves an MP4 in your **Videos** folder, and it plays right away in the side panel, where you can step through it frame by frame. Ask for changes in plain words and it renders again. [How it works](#qwen-4-makes-videos-by-writing-code).

## Jobs: AI That Works While You Sleep

<p align="center"><img src="assets/screens/jobs.png" width="100%" alt="Scheduled jobs in LocalMaxxer"></p>

Give LocalMaxxer a prompt and a schedule, and it does the work on time, every time, on your own machine. Every job is one of three kinds: an **Agent** job that researches and writes, a **Video** job that makes an MP4, or an **Image** job that makes a picture. LocalMaxxer loads the right model for each one by itself.

<p align="center"><img src="assets/tables/table-jobs.svg" width="100%" alt="Example jobs and schedules"></p>

## Talk Instead Of Type

Voice typing runs fully offline, with a local speech model. Pick the size that fits your PC.

<p align="center"><img src="assets/tables/table-voice.svg" width="100%" alt="Voice models: Whisper Base 148 MB, Small 488 MB, Large v3 Turbo 574 MB"></p>

## Updates On Your Terms

<p align="center"><img src="assets/screens/settings-about.png" width="100%" alt="About and updates in Settings"></p>

One button checks GitHub for a new version, and one more installs it. There are no pop-ups, no background downloads, and no forced restarts.

## FAQ

### Can I Run Qwen 4 On An 8GB GPU?
Yes. LocalMaxxer runs **Qwen 4 35B-A3B on an 8 GB GPU at 70 tokens per second**, measured on a used $150 card, and bigger GPUs run it faster. The model is a Mixture-of-Experts, so each token only uses about 3B of its 35B parameters. LocalMaxxer keeps the most-used experts in your 8 GB of VRAM and computes the rest on your CPU at the same time. This works on 8 GB cards like the RTX 4060, RTX 3060 Ti, RTX 5060 and Radeon RX 7600, including gaming laptops.

### How Fast Is Qwen 4 On An 8GB GPU?
With the Standard 4-bit version on an 8 GB GPU, LocalMaxxer generates **70 tokens per second** and reads prompts at **240 tokens per second** (prefill) on a used $150 card, and faster on bigger GPUs. The first token of a short prompt arrives in about one second. It holds its pace even at a 256K-token context.

### How Do I Make LocalMaxxer Faster?
Put the app and the model on an internal NVMe drive, close apps you don't need, leave Tools off, and use a smaller context like 32K. After switching models, give it about 2 minutes to load. The first reply is always the slowest, and replies get faster as you keep chatting. [All the tips](#how-to-make-it-faster).

### How Much RAM Do I Need To Run Qwen 4 Locally?
**16 GB is enough** for the Compact 2-bit version, and 24 GB runs the Standard 4-bit version, which is the recommended one. With 32 GB you can use the High 5-bit version, and with 64 GB the Near-lossless 8-bit version. LocalMaxxer measures your RAM on first launch and picks the right version for you. With only 8 GB of RAM, it uses LFM2.5 8B-A1B instead.

### Can I Run Qwen 4 With 16GB Of RAM?
Yes. The **Compact 2-bit version (23.4 GB download)** is made for 16 GB PCs and runs at 40 tok/s on an 8 GB GPU. It's the most common PC setup, and LocalMaxxer is tuned for it.

### Can I Run Qwen 4 On A 24GB GPU Like An RTX 3090 Or RTX 4090?
Yes. LocalMaxxer sizes its expert cache to whatever VRAM you have. A 12, 16 or 24 GB card keeps more of the model on the GPU and runs faster than an 8 GB one. It's optimized for 8 GB and scales up from there.

### How Big Is The Qwen 4 Download?
- **Compact 2-bit:** 23.4 GB, for 16 GB of RAM
- **Standard 4-bit:** 32.9 GB, for 24 GB of RAM (recommended)
- **High 5-bit:** 42.4 GB, for 32 GB of RAM
- **Near-lossless 8-bit:** 49 GB, for 64 GB of RAM

The LocalMaxxer app itself is about a 152 MB download, and the optional Turbo drafter is 790 MB. On a 100 Mbit/s connection, the Standard 4-bit version takes about 45 minutes.

### How Much VRAM Does Qwen 4 35B Need?
Running the 4-bit model entirely on a GPU would take more than 33 GB of VRAM, which almost nobody has. LocalMaxxer needs **only 8 GB**: the dense layers and the hottest experts live in VRAM, and every other expert stays in system RAM, where your CPU computes it.

### What Is Qwen 4 35B-A3B?
Qwen 4 35B-A3B is an open **Mixture-of-Experts (MoE)** language model with 35 billion parameters, about 3 billion of them active per token ("A3B"). It has 40 layers, each with 256 experts, of which every token uses 8 plus one shared expert. 30 of those layers use Gated DeltaNet and 10 use full attention, which keeps long contexts cheap. It's strong at code, chat and agent tasks.

### What Is A Mixture-of-Experts Model, And Why Does It Run Well On Small GPUs?
A Mixture-of-Experts model splits each layer into many small "experts" and only runs a few of them for each token. So a 35B model only does the work of a ~3B model per token, but it needs room to store all 35B. LocalMaxxer solves the storage problem by keeping only the most-used experts on the GPU. That's why a 35B MoE runs well on an 8 GB card.

### Is Qwen 4 Good For Coding?
Yes. In LocalMaxxer, Qwen 4 wrote a complete **330-line three.js Minecraft-style world from a single prompt** on an 8 GB GPU, writing code at 70 tok/s on a used $150 GPU. Turn on Tools and it can also write files, run them, read the errors and fix them.

### Does LocalMaxxer Work With NVIDIA, AMD And Intel GPUs?
LocalMaxxer runs on **Vulkan**, so it doesn't need CUDA or ROCm. It's built and benchmarked on AMD Radeon, and NVIDIA GeForce cards run through the same Vulkan path. You need a GPU with Vulkan 1.3 drivers.

### What Are The Minimum Requirements?
- **Minimum:** a 4 GB GPU and 8 GB of RAM.
- **Ideal:** an 8 GB GPU and 32 GB of RAM.

You also need 64-bit Windows 10 or 11 or Linux (Ubuntu 22.04+, Debian 12+, Fedora 36+ or similar); a CPU with AVX2 (Intel Core 4th gen or newer, or any AMD Ryzen), and an SSD with room for one model (5–49 GB). On a Mac, LocalMaxxer can only be [built from source](#build-on-macos) for now.

### Is LocalMaxxer Free?
Yes. LocalMaxxer is **free and open source**. There's no account, no subscription and no usage limit.

### Does LocalMaxxer Send My Data Anywhere?
No. Chats, files and jobs stay on your PC, and there's no subscription. LocalMaxxer only goes online in four cases:
- downloading a model from Hugging Face;
- checking for updates when you click the button;
- using web tools you've turned on;
- loading anything a page you build pulls from the web.

### Does Qwen 4 Work Offline In LocalMaxxer?
Yes. Once the model is downloaded, LocalMaxxer runs completely offline.

### What Is Turbo Mode?
Turbo is speculative decoding. A small drafter model guesses several tokens ahead, and Qwen 4 checks them all in one pass, keeping the ones that are right. On code, that lifts speed to 70 tok/s on a used $150 GPU. Turbo is an optional 790 MB download (the DFlash2 drafter from RadixArk on Hugging Face), and you can switch it on or off for each model.

### How Much Context Can I Use?
You can set the context from 4K up to 1M tokens, as far as your RAM allows. On an 8 GB GPU, LocalMaxxer holds its pace at 256K tokens and reads long prompts at over 150 tok/s.

### Can I Use LocalMaxxer On A Gaming Laptop?
Yes. Gaming laptops with an 8 GB GPU, like the RTX 4060 Laptop, one of the most common GPUs on Steam, are exactly what LocalMaxxer is built for. Plug in for the best speed.

### Does LocalMaxxer Run On macOS Or Linux?
**Linux: yes.** One terminal command installs it, and it runs the same Rust + Vulkan engine as on Windows. **macOS: not available yet.** There's no Mac installer, so the only way is to [build it from source](#build-on-macos). Intel Macs build with a few Terminal commands. On Apple Silicon the engine's CPU kernels have to be ported from AVX2 first, and the [macOS build steps](#build-on-macos) include a Claude Code prompt that does it.

### Which File Types Can I Attach?
- **Documents:** PDF, Word (.docx), Excel (.xlsx, .xlsm), PowerPoint (.pptx) and OpenDocument (.odt).
- **Text:** any text or code file.

### Can A Local AI Search The Web And Do Research?
Yes. Turn on Tools and Qwen 4 searches DuckDuckGo, Bing or Brave, opens the best results in a built-in browser, and answers with sources. Choose how far it digs in Settings: **Quick** (up to 4 lookups), **Balanced** (8) or **Deep** (16). A simple fact usually takes under a minute on an 8 GB GPU. The searches go straight from your PC to the search engine, with no middleman.

### Does LocalMaxxer Support MCP Servers?
Yes, servers that run on your PC (stdio). Open Settings > Tools > **Add server** and paste the server's `mcpServers` JSON or its start command. The AI asks before every action of a server until you turn on **Run without asking** for it. Servers behind a web address are not supported yet. A server is a separate program: what it sends over the internet is up to that server.

### What Is PC Maxxer?
PC Maxxer is computer use built into LocalMaxxer, inspired by ChatGPT Skydive. Tell Qwen 4 what you want by voice or text, and it opens apps, clicks, types and fills things in on your PC while you watch. Turn on **PC Maxxer (Text)** in any chat, or click **PC Maxxer (Voice)** in the top bar and just talk. It runs fully on your PC, with no account and no usage limit.

### Does PC Maxxer Take Screenshots Of My Screen?
No. Its Rust engine asks the system's accessibility layer for the buttons, fields and text of the window you're using and gives Qwen 4 that list as text. Nothing is saved to disk. In voice mode, Whisper turns your speech into text on your PC, and the audio is dropped right after.

### How Do I Stop PC Maxxer?
Press **Esc** at any time, or hover the floating logo and click **Stop**. In voice mode, Stop also unloads the model to free your memory. PC Maxxer asks you first before anything that deletes, sends, posts, buys, installs or opens a command window, and it never types passwords.

### Does PC Maxxer Work On Linux Or macOS?
Yes. PC Maxxer works on Windows 10/11, Linux and macOS with Qwen 4. On a Mac, macOS asks you once to allow LocalMaxxer under **Accessibility** (and **Microphone** for voice), and LocalMaxxer shows you where to switch it on. On Linux it uses the accessibility bus that GNOME and KDE already run. On Wayland it clicks controls through accessibility, so it works best with buttons, menus and text fields. The voice version also needs a Whisper voice model (Settings → Voice).

### Can LocalMaxxer Run Tasks On A Schedule?
Yes. **Jobs** run a prompt on a schedule: daily at set times on chosen days, every N minutes, hours or days, monthly, or once. Each run is saved as a chat, and jobs can use tools inside a folder you choose.

### Where Does LocalMaxxer Store Models And Chats?
Models go in `%LOCALAPPDATA%\LocalMaxxer\models` by default, and you can move them to any folder or drive in Settings. Chats and settings are in `%APPDATA%\LocalMaxxer`, encrypted if you set a PIN. On Linux, models go in `~/.local/share/LocalMaxxer/models` and chats and settings in `~/.config/LocalMaxxer`. On a Mac source build, models go in the `models` folder inside `LocalMaxxer-main`, and chats and settings in `~/Library/Application Support/LocalMaxxer`.

### How Do I Install LocalMaxxer?
- **Windows 10/11:** download and run [LocalMaxxer-Win64-Setup.exe](https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-Win64-Setup.exe), or open PowerShell and paste `irm https://raw.githubusercontent.com/LocalMaxxer/LocalMaxxer/main/install.ps1 | iex`. Neither needs admin rights.
- **Linux:** open a terminal and paste `curl -fsSL https://raw.githubusercontent.com/LocalMaxxer/LocalMaxxer/main/install.sh | sh`. You don't need root. On Ubuntu 23.10 and newer it asks for your password once, to add the AppArmor rule the app's sandbox needs.
- **Linux installer:** download [LocalMaxxer-linux-x64.run](https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-linux-x64.run) and run `sh LocalMaxxer-linux-x64.run` in a terminal ([steps](#install)).
- **macOS:** there's no Mac installer yet. [Build it from source](#build-on-macos).

LocalMaxxer then opens, scans your PC, and offers you the right model to download.

### How Do I Uninstall LocalMaxxer?
- **Windows:** open **Windows Settings > Apps**, find LocalMaxxer and click *Uninstall*.
- **Linux:** run `sh ~/.local/share/LocalMaxxer/app/uninstall.sh` in a terminal.
- **macOS (source build):** delete the `LocalMaxxer-main` folder in your home folder (your models are inside it), and `~/Library/Application Support/LocalMaxxer` for chats and settings.

The uninstaller asks before it deletes your downloaded models and chats, so you can keep them for a reinstall.

### How Do I Update LocalMaxxer?
On Windows, open **Settings > About & updates** and click *Check for updates*. On Linux, run the install command again. On a Mac, paste the step 2 commands from the [macOS build steps](#build-on-macos) again. Your models, chats and settings are kept.

## Get LocalMaxxer

**Windows (installer):** [LocalMaxxer-Win64-Setup.exe](https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-Win64-Setup.exe)

**Windows (PowerShell)**

```powershell
irm https://raw.githubusercontent.com/LocalMaxxer/LocalMaxxer/main/install.ps1 | iex
```

**Linux (installer):** [LocalMaxxer-linux-x64.run](https://github.com/LocalMaxxer/LocalMaxxer/releases/latest/download/LocalMaxxer-linux-x64.run)

**Linux (Terminal)**

```bash
curl -fsSL https://raw.githubusercontent.com/LocalMaxxer/LocalMaxxer/main/install.sh | sh
```

**macOS:** no installer yet. [Build it from source](#build-on-macos).

**Minimum:** 4 GB GPU + 8 GB RAM &nbsp;·&nbsp; **Ideal:** 8 GB GPU + 32 GB RAM

Paste it into PowerShell or a terminal. LocalMaxxer opens, scans your PC, and hands you the right model to download.

## Build From Source

### <img src="assets/icons/windows.svg" height="20" alt=""> Build On Windows

Install [Rust](https://rustup.rs), [Node.js](https://nodejs.org) and the [Vulkan SDK](https://vulkan.lunarg.com/sdk/home#windows), then paste this into PowerShell.

```powershell
Invoke-WebRequest https://github.com/LocalMaxxer/LocalMaxxer/archive/refs/heads/main.zip -OutFile LocalMaxxer.zip
Expand-Archive LocalMaxxer.zip .
cd LocalMaxxer-main\engine
$env:LMX_GLSLANG = "C:\VulkanSDK\<version>\Bin\glslangValidator.exe"
cargo build --release
cd ..\app
npm ci
npm run build
npx electron@45.4.1 .
```

### <img src="assets/icons/apple.svg" height="20" alt=""> Build On macOS

**Intel Mac (Terminal)**

1. Install [Homebrew](https://brew.sh), which also installs Apple's command line tools. Then paste this to get the build tools:

```bash
brew install node glslang molten-vk
curl -fsSL https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"
```

2. Paste this to download and build LocalMaxxer. It takes a few minutes, and the last line opens the app.

```bash
cd ~
curl -fsSL -o LocalMaxxer.zip https://github.com/LocalMaxxer/LocalMaxxer/archive/refs/heads/main.zip
unzip -qo LocalMaxxer.zip
cd LocalMaxxer-main/engine
LMX_GLSLANG="$(command -v glslang)" cargo build --release
cd ../app
npm ci
npm run build
npx electron@45.4.1 .
```

3. To open LocalMaxxer again later, paste this:

```bash
cd ~/LocalMaxxer-main/app && npx electron@45.4.1 .
```

**Apple Silicon (M1 to M5): let Claude Code build it**

The engine's CPU code is x86-only for now (AVX2), so the steps above don't build on Apple Silicon yet. Claude Code can port it and build it for you: open [Claude Code](https://claude.com/claude-code), paste this and press Enter.

```text
Build LocalMaxxer on this Mac from https://github.com/LocalMaxxer/LocalMaxxer (download the source zip, don't use git).
Follow the macOS build steps in its README and install any tools that are missing.
Port the engine's x86 AVX2 kernels to Apple Silicon (NEON) so it builds, then open the app.
```

### <img src="assets/icons/linux.svg" height="20" alt=""> Build On Linux

Open a terminal, paste this and press Enter. It gets the build tools it needs, builds LocalMaxxer and installs it.

```bash
curl -fsSL https://raw.githubusercontent.com/LocalMaxxer/LocalMaxxer/main/install.sh | LMX_FROM_SOURCE=1 sh
```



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
