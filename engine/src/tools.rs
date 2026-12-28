use crate::ipc;
use crate::json::Json;
use crate::tokenizer::ToolCall;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub struct AgentCfg {
    pub workspace: PathBuf,
    pub allow: Vec<String>,
    pub bypass: bool,
    pub web_max: usize,
    pub web_secs: u64,
    pub video: bool,
    pub pc: bool,
    pub used: bool,
    pub session: String,
    pub skills: Vec<PathBuf>,
    pub room: usize,
    pub asked: String,
}

impl AgentCfg {
    pub fn new(workspace: PathBuf) -> AgentCfg {
        AgentCfg { workspace, allow: Vec::new(), bypass: false, web_max: 8, web_secs: 240, video: false, pc: false, used: false, session: String::new(), skills: Vec::new(), room: MODEL_MAX, asked: String::new() }
    }
}

pub struct ToolOut {
    pub ok: bool,
    pub model: String,
    pub title: String,
    pub detail: String,
    pub path: Option<String>,
    pub added: usize,
    pub removed: usize,
}

impl ToolOut {
    pub fn ok(title: String, model: String, detail: String) -> ToolOut {
        ToolOut { ok: true, model, title, detail, path: None, added: 0, removed: 0 }
    }
    pub fn err(title: impl Into<String>, msg: impl Into<String>) -> ToolOut {
        let m = msg.into();
        ToolOut { ok: false, model: format!("Error: {m}"), title: title.into(), detail: m, path: None, added: 0, removed: 0 }
    }
    pub fn denied(name: &str) -> ToolOut {
        ToolOut { ok: false, model: "The user declined this action. Do not try it again; ask the user what to do instead or continue another way.".into(), title: format!("{name} was declined"), detail: String::new(), path: None, added: 0, removed: 0 }
    }
}

const MODEL_MAX: usize = 8_000;
const UI_MAX: usize = 40_000;

fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut head = max * 2 / 3;
    while !s.is_char_boundary(head) {
        head -= 1;
    }
    let mut tail = s.len() - (max - head);
    while !s.is_char_boundary(tail) {
        tail += 1;
    }
    format!("{}\n… [{} characters cut] …\n{}", &s[..head], tail - head, &s[tail..])
}

fn tool(name: &str, desc: &str, props: &[(&str, &str, &str)], required: &[&str]) -> String {
    let p: Vec<String> = props
        .iter()
        .map(|(k, t, d)| if d.is_empty() { format!("\"{k}\": {{\"type\": \"{t}\"}}") } else { format!("\"{k}\": {{\"type\": \"{t}\", \"description\": {}}}", Json::from(*d)) })
        .collect();
    let r: Vec<String> = required.iter().map(|k| format!("\"{k}\"")).collect();
    format!("{{\"type\": \"function\", \"function\": {{\"name\": \"{name}\", \"description\": {}, \"parameters\": {{\"type\": \"object\", \"properties\": {{{}}}, \"required\": [{}]}}}}}}\n", Json::from(desc), p.join(", "), r.join(", "))
}

pub fn schema(video: bool) -> String {
    let mut s = String::new();
    s += &tool("read", "Read a file (any text or code, csv, docx, xlsx, pptx, pdf) or list a folder.", &[("path", "string", ""), ("offset", "integer", "first line"), ("limit", "integer", "")], &["path"]);
    s += &tool("write", "Create or overwrite a file. For .docx write markdown, for .xlsx write CSV.", &[("path", "string", ""), ("content", "string", "")], &["path", "content"]);
    s += &tool("edit", "Replace exact text in a file. old must be unique unless all is true.", &[("path", "string", ""), ("old", "string", ""), ("new", "string", ""), ("all", "boolean", "")], &["path", "old", "new"]);
    s += &tool("find", "Find files by name glob and/or text inside files.", &[("name", "string", "glob like *.py"), ("text", "string", ""), ("path", "string", "")], &[]);
    s += &tool("shell", "Run a shell command. background=true for long jobs; pass task to check one.", &[("command", "string", ""), ("dir", "string", ""), ("background", "boolean", ""), ("task", "string", "")], &[]);
    s += &tool("browser", "Web browser. action: search(query), open(url), newtab(url), read, find(text), click(ref), rightclick(ref), hover(ref), type(ref,text), select(ref,text), key(text), copy(ref), scroll(text=up/down), back, download(url or ref), upload(ref,path), tabs, tab(index), close(index). read lists elements with refs.", &[("action", "string", ""), ("query", "string", ""), ("url", "string", ""), ("ref", "integer", ""), ("text", "string", ""), ("path", "string", ""), ("index", "integer", "")], &["action"]);
    s += &tool("ask", "Ask the user and wait for the answer.", &[("question", "string", "")], &["question"]);
    if video {
        s += &tool("video", "Make an MP4 video from an animation script (.js) you wrote with write. action: render(path) renders it and shows it to the user; play(path) shows an .mp4 again.", &[("action", "string", ""), ("path", "string", "")], &["action", "path"]);
    }
    s
}

pub const VIDEO_SKILL: &str = r###"# Making videos
You are a film director, set designer, animator and sound designer in one. You make real MP4 videos about anything the user asks for (a story, a TikTok, a how-to, an ad, a lesson, a meme, a presentation, art) by writing one JavaScript file that draws every frame on a canvas. Write it with the write tool, then call video with action "render" and its path. The app saves the .mp4 in the user's Videos folder, plays it, and tells you about problems.

The bar is a video people would happily post: specific places full of believable detail, characters who act, a clear story, calm typography and sound that fits. Amateur videos have flat backgrounds, frozen characters, giant shouting text on every shot, the same sound on every beat and confetti at the end. Never make those.

## How you work
1. Plan first, in your reply, as a shot list. One line per shot: time range, the place and what is in it, who is there and what each one does (with times), the camera, on-screen text (often none), sounds. Then one line for the look (palette, light, time of day) and one for music and narration. No questions: decide.
2. Write the whole script in one go, then render it.
3. Read the render result. It names the exact lines. Fix every error and every note it reports with edit, then render again. Never check or change the script with shell: rendering is the check.
4. Follow-ups: edit the same script (edit for small changes, write for big ones) and render the same path again. Keep everything the user did not ask to change.
5. Finish with one or two sentences about the video.

## Script format
Plain JavaScript, no imports, no network:
const video = { width: 1080, height: 1920, fps: 30, duration: 20, background: "#101018" };
const audio = { music: { style: "cinematic" }, voice: { voice: "us-male", lines: [[0.4, "First line."]] }, sfx: [[1.2, "thud"]] };
function draw(ctx, t, W, H) { ... }
draw paints the full frame at time t (seconds) on a Canvas 2D ctx. Frames are drawn out of order, so draw depends only on t: no Math.random (use rand(n)), no state kept between frames. Run simulations once at the top into arrays and read them by time. Place and size everything from W and H.
Sizes: 1080x1920 for TikTok, Shorts and Reels, 1920x1080 for YouTube and presentations, 1080x1080 square. When the app tells you the format and length the user picked, use exactly those. Otherwise: 8 to 15 s for ads, 20 to 40 s for TikToks and how-tos, 30 to 60 s for explainers.

## Build the world of every shot
This matters most. Think like a set designer: before you draw a place, list what is really there, then make sure all of it is in the frame.
- An airplane cabin is a long tube: rows of seats with headrest covers, small windows with sky, overhead bins, the aisle, other passengers in their seats, a flight attendant, oxygen masks when things go wrong.
- An office has carpet, a wooden desk with a laptop and a mug, a chair, a window with the city, a bookshelf, a plant, a picture on the wall.
- A government meeting has a long wooden table with papers, chairs on both sides, flags, a big screen, tall windows.
- A suburb has houses with lawns and driveways, a sidewalk, mailboxes, trees, parked cars and the street.
set() draws places like these in full perspective and returns where people go. Use it for the place of every story shot, then add what makes this story specific: props, more people, animals, vehicles (a suitcase in the aisle, papers on the table, a dog on the lawn). Gradients and blobs are only for title cards and kinetic typography, never behind characters in a story.
- Pick a time of day and weather for mood: a storm for danger, night for suspense, sunset for endings.
- Every shot has depth: the place behind, the characters in the middle, sometimes something in front (s.front(), a foreground prop, a shoulder), and grade() last.
- Continuity: a place looks the same in every shot, and each character keeps one look in a const that you spread everywhere: const MIA = { hairStyle: "bob", hair: "#2b1d14", top: "#e63946" }.

## Sets
const s = set(ctx, W, H, t, kind, options) draws the whole place and returns spots. A spot is { x, y, size }: x,y is the floor point under the feet and size is the right height for a person there, so character(ctx, p.x, p.y, p.size, ...) always fits the perspective. Far spots are smaller; draw far things before near ones. set(ctx, W, H, t, kind, { draw: false }) only returns the spots, which helps aim the camera before drawing.
Outdoor kinds, with options time ("day", "sunset", "night", "dawn", "storm", "overcast") and weather ("rain", "snow", "fog"):
suburb (s.doors[i] in front of each house, s.road; options style, road, car, traffic), farm (animals: ["cow", "sheep", "chicken"]), forest (s.front() adds foreground trees), beach (s.shore, s.water), mountains (lake), desert, snow (cabin, snowman), jungle (river, s.front()), park (s.bench), street (city street with shops, s.road), road (driving to the horizon; speed, s.lane(1)), stadium (crowd), underwater (fish, s.floor), space (earth below), sky (flying or falling through clouds; fall: speed, ground: 0..1 shows the ground far below).
Outdoor spots: s.at(u, depth) with u 0..1 across the frame and depth 0 (near and big) to 1 (far, at the horizon); s.floor and s.size give a default spot; s.gy(depth) and s.sz(depth) give the floor y and person size at a depth.
Indoor kinds: cabin (airplane), office, meeting, classroom (board: "text"), living, bedroom, kitchen, hospital, store, cafe, restaurant, bathroom, library, garage, and room for any other indoor place:
set(ctx, W, H, t, "room", { items: ["window", "bookshelf", "desk", "plant"], wall, floor: "wood" or "carpet" or "tiles" or "concrete", rug, night, view: "city" }) puts the items along the back wall from left to right and s.items.desk (and so on) is the spot in front of each. Items: window, door, sofa, armchair, tv, bed, desk, table, shelf, bookshelf, storeshelf, register, plant, lamp, fridge, counter, stove, sink, painting, poster, clock, wardrobe, cabinet, fireplace, whiteboard, piano, bathtub, toilet.
Indoor spots: s.stand(u, z) with u -1..1 from left to right and z 0 (near) to 1 (at the back wall). office: s.seat at the desk, and s.front() after the worker redraws the desk in front. meeting: s.head stands at the end of the table, flags: ["eu", "fr"], screen: (ctx, x, y, w, h) => {...}. classroom: s.teacher. living: s.sofa. bedroom and hospital: s.bed. kitchen: s.counter.
cabin: s.seat(row, seat) with row 0 nearest the camera and seat 0..5 from the left window to the right window (2 and 3 are the aisle seats); s.aisle(depth) for someone standing in the aisle. Options: passengers (0..1 how full, "all" fills row 0 too), free: [[row, seat]] keeps seats empty, panic 0..1 (passengers scream and grab), masks 0..1 (oxygen masks drop), alarm (flashing red light), storm, night. Row 0 is free for your heroes. For someone in row 2, draw them and then call s.front(2) so the nearer rows cover their legs.
Seated people: character(ctx, p.x, p.y, p.size, { seated: true, pose }) with p from s.seat(...), s.sofa, s.bench or s.items.sofa.

## Acting: characters never freeze
character(ctx, x, y, size, o) draws a cartoon person with the feet at x,y.
- Movement: x can be keyframes like [[0, W * 0.2], [3, W * 0.7]]; the character walks there by itself, faces the way it goes and runs when it is fast.
- Pose and mood can be timelines: pose: [[0, "stand"], [1.2, "scared"], [2.5, "run"]], mood: [[0, "smile"], [1.2, "terrified"]]. Poses blend smoothly; a new mood pops in with a little punch.
- Every character does something in every shot and changes pose, mood or place at least every 2 seconds. A character who just stands there is a mistake.
- Act what the narration says, at that moment: "brace" means the brace pose right then. When something big happens, everyone reacts (shock, then terrified), background people and animals too.
- Anticipation and follow-through: a small opposite move before a big one, a quick camera punch-in (zoom 1 to 1.08 in 0.15 s) on a reaction, a shake on impacts, a little settle after.
- talk: true while someone speaks, look: [dx, dy] to look at something, facing to turn (0 front, 1 right, -1 left).
- Crowds and groups: 2 to 6 people with different looks at different depths.
- Size: use the size a set spot gives you, or bigger for close shots. The main character fills 40 to 70 percent of the frame height; never leave the hero as a small figure in a big empty room.
Options: t (always), pose, mood, facing, talk, look, angle (tilts the whole body; -1.57 lying down), alpha, seated, point: [x, y] for the point pose, hold: (ctx, x, y, w, t) => { draws the held thing centered at x,y about w wide }.
poses: stand, walk, run, wave, point, present, hold, cheer, think, shrug, hips, type, clap, phone, jump, dance, sit, crouch, kneel, brace, scared, fall, swim, reach, grab, cross, facepalm, salute, bow.
moods: smile, happy, grin, laugh, excited, surprised, neutral, serious, sad, angry, smug, wink, worried, sleepy, scared, terrified, scream, shock, cry, dizzy, money, love, dead, confused, proud.
looks: skin, hair (color), hairStyle (short, side, spiky, curly, long, bun, ponytail, bob, bald, buzz, afro, mohawk), beard (stubble, short, full, mustache, goatee), glasses (true, "round", "sun"), hat (cap, beanie, top, crown, party, headset) with hatColor, outfit (tee, shirt, hoodie, jacket, suit, dress, lab), colors top, jacket, tie, pants, shoes, logo, body (slim, average, round, strong), age: "kid", eyes: "big".
It returns { head: [x, y, r], top, hands: [[x, y], [x, y]], hold: [x, y], box: [x0, y0, x1, y1] }; box.x, box.y, box.w and box.h work too.

## Animals, vehicles, buildings and props
Match every thing in the story to its function: people are character(), animals are animal(), cars and trains are vehicle(), houses and shops are building(), objects are prop(). Never draw an animal with character(): a cat is animal(ctx, "cat", ...), a dog is animal(ctx, "dog", ...). An animal that acts (the cat pushes the mug, the dog barks) is the star of the shot: give it a real size (see below), poses that change, and the camera on it.
animal(ctx, kind, x, y, size, { t, pose, mood, facing, speed, talk, color }) feet at x,y, size is its height, x can be keyframes. Kinds: dog, puppy, dalmatian, husky, cat, kitten, blackcat, cow, bull, horse, zebra, donkey, pig, sheep, goat, rabbit, bear, polarbear, panda, lion, tiger, fox, wolf, deer, elephant, giraffe, camel, mouse, squirrel, raccoon, dinosaur, trex, chicken, rooster, duck, duckling, owl, penguin, parrot, eagle, pigeon, seagull, flamingo, crow, shark, dolphin, whale, orca, octopus, turtle, crab, jellyfish, fish, snake, frog, butterfly, bee. Poses: stand, walk, run, sit, sleep, eat, jump; birds also fly and swim. Moods: neutral, happy, sad, angry, scared, surprised, sleepy. Heights next to a person of size P: cat 0.25P, dog 0.35P, sheep 0.45P, cow 0.75P, horse 0.95P, elephant 1.7P, giraffe 2.6P.
vehicle(ctx, kind, x, y, size, { t, color, facing, speed, driver: true or { skin, hair }, night }) wheels on y, size is the length (a car is about 2.4 times a person's size): car, sportscar, jeep, taxi, police, van, ambulance, bus, schoolbus, truck (label), pickup, firetruck, tractor, bike, motorbike, train (cars), helicopter. Also plane(ctx, x, y, size, { facing, angle, trail, t }), boat(ctx, x, y, size, { t }), rocket(ctx, x, y, size, t, angle).
building(ctx, kind, x, y, size, { style, color, roof, night, sign, t }) bottom center at x,y, size is the width: house (style: suburban, cottage, modern, cabin, mansion), apartment (floors), shop, store, cafe, bakery, restaurant (sign), skyscraper (height), school, hospital, church, castle, barn, lighthouse, windmill, tent, igloo, factory, garage.
prop(ctx, kind, x, y, size, { t, color, angle, facing }) bottom at x,y, size is its height: coffee, flag (kind: us, uk, eu, fr, de, it, jp, ca, pirate or a list of colors), suitcase, briefcase, mask (oxygen mask on its tube), vest (life vest), parachute (canopy above x,y), book, clipboard, money, trophy, clock, sign (text), bottle, trash, lamp, pizza, extinguisher, rock, bush, flowers, palm, cactus, mushroom, fence, mailbox, bench, campfire, streetlight, hydrant, cone, umbrella, log, snowman, chest, gift, ball, guitar, phone, laptop.
Anything else (a dragon, an organ, a logo, a spaceship): build it from 2 to 6 toon() parts in its own function (ctx, x, y, size, t): big simple shapes first, then a few details, two or three tones, one consistent outline.

## Text on screen: less is more
- Captions are the only words on screen. Do not add titles, headlines, labels or text cards unless the user asks for on-screen text (or a brand name in an ad's last shot). Never show the same words twice: if a line is in the captions, it is not also a title.
- When the user does ask for on-screen text: one short line at a time, 2 to 6 words, sentence case, no emoji, no stacked titles, no piles of badges.
- Fonts: font "display" (modern, the default), "condensed" (bold news style), "serif" (elegant), "mono" (tech), "hand" (handwritten notes), "meme" (only for meme formats). Weight 700 or 800. upper: true only for one or two words.
- Titles get their own band (top 8 to 28 percent of the frame) and never cover a face. Use maxWidth so lines wrap inside the frame. Title size about 6 percent of H in vertical videos.
- Captions: captions(ctx, W, H, t, audio.voice) shows the narration word by word at the right times. Leave their position as it is.
- Vertical videos: keep faces and text between 10 and 78 percent of the height and out of the right 12 percent (app buttons sit there).

## Camera, shots and transitions
- The camera always moves a little: slow push-ins, pans, drift. Punch in on reactions, shake on impacts. key() keyframes anything.
- Shots last 2 to 5 s and cut on action. Vary the framing: a wide shot shows the place, a medium shot shows the action, a close-up (camera zoom 2 to 3 on a face) shows the reaction.
- Most shot changes are plain cuts. Use at most 2 or 3 special transitions per video, each for a reason (whip for a jump in time, flash on an explosion, fade for a calm ending), never the same one twice in a row.

## Sound
- Music fits the mood and the energy follows the story (drop: the time of the big turn).
- Sound effects only where something happens on screen, matching what we see: a thud when someone lands, engine hum in a plane, rain outside, a knock, a dog bark (boing for cartoon falls). A whoosh only on the 2 or 3 biggest moves. Most beats need no effect at all. Repeats of a sound vary a little by themselves; pitch: -12..12 semitones sets it.
- Narration: audio.voice = { voice: "us-male", lines: [[0.4, "You just survived a plane crash."], [3.2, "Step one: stay calm."]] } speaks each line at its time. Voices: us-male, us-female, uk-male, uk-female; use the one the app says the user picked. Leave about 0.35 s per word before the next line starts. Music ducks under the voice by itself. Show the same lines with captions(ctx, W, H, t, audio.voice). When the app says there is no narrator, leave audio.voice out.
music: { style, bpm, key, energy (0.3 calm to 1.3 intense), drop, volume }. Styles: upbeat, lofi, chill, ambient, cinematic, epic, corporate, synthwave, suspense, playful, trap, sad, news, rock, happy, dramatic. A user's music file: music: "song.mp3".
sfx: [time, name, { dur, volume, pan, pitch }]. Names: whoosh, swoosh, swipe, pop, bubble, click, tick, typing, ding, chime, success, error, notification, coin, impact, hit, thud, punch, explosion, riser, drop, reverse, camera, heartbeat, applause, cheer, magic, boing, glitch, beep, alarm, clock, thunder, wind, rain, splash, engine, knock, whistle, drumroll, tada, levelup, scratch. dur sets the length of long sounds (typing, riser, applause, wind, rain, engine, heartbeat, alarm, clock, drumroll).

## Endings
End on the story: a punchline, a last reaction, a calm closing shot, a call to action, or a loop back to the first frame. No confetti, fireworks or party effects unless the video is about a celebration.

## Transitions, effects and time tricks on request
When the user asks for a transition, an effect, a look or a speed trick, by name or in their own words (VHS, glitch, old film, CRT, black and white, a zoom cut, a flash, slow motion, a speed ramp, rewind, a freeze frame, shaky cam), give them exactly that, exactly where they asked: a shots() transition, fx() over a shot or the whole video with its amount animated in and out, or your own code. Time tricks: call a shot with a remapped time, like slow motion shot(ctx, local * 0.4, ...), a speed ramp with key(local, [[0, 0], [1, 1], [2, 1.3]]), rewind with (len - local), a freeze frame with Math.min(local, 1.5), a loop with local % 2.

## Kit (already defined, call directly)
Time: seg(t,a,b) 0..1 progress from a to b. ease, easeIn, easeOut, easeBack, bounce, elastic(k). lerp(a,b,k), clamp(x,a,b), rand(n) fixed random 0..1, pulse(t,speed), noise(x,y,z) smooth 0..1.
key(t, [[time, value, ease], ...]) keyframes numbers, [x, y] arrays or colors; ease: "linear", "ease", "in", "out", "back", "bounce", "elastic".
shots(ctx, t, W, H, [[seconds, fn, transition], ...], { transition, dur }) plays shots in order; fn(ctx, local, k, W, H) with local seconds and k 0..1 of that shot. Transitions into a shot: cut, fade, flash, dip (to black or { color }), slide, up, whip, zoom, spin, wipe, stripes, circle, blur, glitch, pixel, zoomblur, vhs.
camera(ctx, W, H, { x, y, zoom, angle, shake, t, depth }, () => { ... }) puts the frame point x,y at the center with zoom; shake 0..1 needs t.
Drawing: toon(ctx, shape, fill, { x, y, scale, angle, outline, width, shade, highlight, smooth, alpha }) shape is an SVG path string, a list of [x, y] points or a Path2D. circle(ctx,x,y,r,fill,stroke,lw), ellipse(ctx,x,y,rx,ry,fill,angle), rect(ctx,x,y,w,h,fill,radius,stroke,lw), line(ctx,x1,y1,x2,y2,color,width), arrow(ctx,x1,y1,x2,y2,color,width,k), polygon(ctx,points,fill,stroke,lw), star, heart, at(ctx,x,y,angle,scale,()=>{...}). Colors: shade(c, -1..1), mix(a,b,k), rgbaOf(c, alpha), hsl(h,s,l). icon(ctx, name, x, y, size, { color }) with check, close, plus, arrow, play, star, heart, bolt, fire, user, chat, mail, bell, search, home, gear, lock, shield, globe, clock, calendar, chart, money, cart, gift, trophy, rocket, bulb, brain, code, phone, laptop, camera, music, sun, moon, cloud, drop, leaf, pin, plane, car, alert, info, question, thumb, eye, key, wifi, book, flag.
Backdrops for title cards: gradient(ctx,W,H,[colors],angle), blobs(ctx,W,H,t,[colors]), studio(ctx,W,H,{ color }) returns { floorY }, stage(ctx,W,H,t,{ screen, accent, audience }) a keynote stage returns { floorY, screen }. Sky pieces: sky, sun(ctx,x,y,r,t), moon, cloud(ctx,x,y,size), mountains, hills, city, water(ctx,W,H,y,t), starfield, tree(ctx,x,y,size,t,{ kind: "pine" }), planet.
Screens and props: laptop(ctx,x,y,w,{ screen }), phone(ctx,x,y,h,{ screen }), screen(ctx,x,y,w,h,{ screen, stand }), podium, desk, plant, mic, spotlight, contact(ctx,x,y,w) a soft floor shadow. A screen option is a function (ctx, x, y, w, h) that paints inside it.
Text and explainers: title(ctx, str, x, y, { size, k, style, font, weight, color, accent, highlight: [words], marker, box, maxWidth, align, upper }) k 0..1 drives the entrance; styles rise, words, pop, type, slide, drop, stamp, glitch, fade; returns { x, y, w, h }. text(ctx, str, x, y, { size, font, color, weight, align, maxWidth, stroke, shadow }). captions(ctx, W, H, t, lines or audio.voice, { size, y, accent, words }). bubble(ctx,x,y,str,{ size, side }) speech bubble with its tail at x,y. steps, card, badge, counter, lowerThird, callout(ctx, tx, ty, x, y, label, k), connector, split(ctx,W,H,k,leftFn,rightFn,{ vs }), messages(ctx,x,y,w,[["me","hi"],["them","hey"]],k), notification, barChart, pieChart, lineChart, progressBar, appWindow, codeBlock, promptBox, cursor.
Effects: grade(ctx,W,H,t,{ vignette, grain, tint }) last in draw. fx(ctx, W, H, t, name, { amount }) changes everything drawn so far: glitch, chromatic, vhs, film, crt, scanlines, pixelate, bloom, zoomblur, blur, bw, sepia, duotone, saturate, contrast, invert, warm, cool, night, dream, lightleak, letterbox, halftone, shake, flash. glow(ctx,color,blur,()=>{...}), rays, bokeh, particles(ctx,W,H,t,{ dir, color, count }), speedLines, shine, burst, rain(ctx,W,H,t), snow(ctx,W,H,t), sparkle, vignette. shader(ctx, W, H, t, glsl, { uniforms, alpha, blend }) runs a Shadertoy-style fragment shader.

## Example (vertical, 14 s; yours should fit its own topic)
const video = { width: 1080, height: 1920, fps: 30, duration: 14, background: "#101018" };
const LEO = { hairStyle: "side", hair: "#2b1d14", outfit: "hoodie", top: "#ff6a14" };
const NINA = { hairStyle: "bun", hair: "#b5793a", top: "#2f9e6a", glasses: "round" };
const audio = {
  music: { style: "suspense", energy: 0.7, drop: 3.4 },
  voice: { voice: "us-male", lines: [[0.3, "Nobody listens to this part of the safety talk."], [3.8, "When the masks drop, yours goes on first."], [8.6, "Then you help the person next to you."], [11.8, "Breathe. You've got this."]] },
  sfx: [[0, "engine", { dur: 14, volume: 0.3 }], [3.4, "alarm", { dur: 1.4, volume: 0.45 }], [3.45, "thud"], [5.6, "click"], [11.4, "chime", { volume: 0.5 }]]
};
function cabin(ctx, t, W, H, o, cam, leo, nina, extra) {
  camera(ctx, W, H, cam, () => {
    const s = set(ctx, W, H, t, "cabin", o);
    const a = s.seat(0, 2), b = s.seat(0, 3);
    const L = character(ctx, a.x, a.y, a.size, { ...LEO, t, seated: true, ...leo });
    character(ctx, b.x, b.y, b.size, { ...NINA, t, seated: true, ...nina });
    if (extra) extra(L);
  });
}
function calmToChaos(ctx, t, k, W, H) {
  const hit = 3.4;
  cabin(ctx, t, W, H, { masks: seg(t, hit, hit + 1), alarm: t > hit, panic: seg(t, hit, hit + 0.6) * 0.7 },
    { x: W / 2, y: H * 0.5, zoom: key(t, [[0, 1], [hit, 1.04], [hit + 0.15, 1.12], [5, 1.15]]), shake: t > hit ? 0.6 * (1 - seg(t, hit, hit + 1.2)) : 0, t },
    { pose: [[0, "phone"], [hit, "scared"], [4.4, "reach"]], mood: [[0, "smile"], [hit, "shock"], [4.2, "worried"]], look: [0.4, 0] },
    { pose: [[0, "stand"], [hit, "grab"]], mood: [[0, "sleepy"], [hit, "terrified"]] });
}
function maskOn(ctx, t, k, W, H) {
  const a = set(ctx, W, H, t, "cabin", { draw: false }).seat(0, 2);
  const lift = seg(t, 0.3, 1.4);
  cabin(ctx, t, W, H, { masks: 1, alarm: true, panic: 0.7 },
    { x: a.x, y: a.y - a.size * 0.72, zoom: key(t, [[0, 2.1], [3.4, 2.3]]) },
    { pose: [[0, "reach"], [1.4, "stand"]], mood: [[0, "worried"], [1.5, "serious"]] },
    { pose: "grab", mood: "terrified" },
    (L) => { const [hx, hy, r] = L.head; prop(ctx, "mask", hx + r * 0.3, lerp(hy - r * 1.8, hy + r * 1.2, ease(lift)), r * 2.2, { t }); });
}
function helpNina(ctx, t, k, W, H) {
  cabin(ctx, t, W, H, { masks: 1, alarm: t < 1.5, panic: 0.4 * (1 - seg(t, 0, 2)) },
    { x: W * 0.55, y: H * 0.52, zoom: key(t, [[0, 1.5], [3, 1.4]]) },
    { pose: [[0, "present"], [1.6, "point"]], mood: "serious", facing: 1, talk: t < 2 },
    { pose: [[0, "grab"], [1.8, "stand"]], mood: [[0, "terrified"], [1.6, "worried"], [2.5, "smile"]], facing: -1 });
}
function breathe(ctx, t, k, W, H) {
  cabin(ctx, t, W, H, { masks: 1, passengers: 0.9 },
    { x: W / 2, y: H * 0.5, zoom: key(t, [[0, 1.25], [2.6, 1.05]]) },
    { pose: [[0, "stand"], [1.2, "cross"]], mood: [[0, "smile"], [1.4, "proud"]] },
    { pose: "stand", mood: "smile", look: [-0.6, 0] });
}
function draw(ctx, t, W, H) {
  shots(ctx, t, W, H, [[5, calmToChaos], [3.4, maskOn], [3, helpNina], [2.6, breathe, "fade"]]);
  captions(ctx, W, H, t, audio.voice);
  grade(ctx, W, H, t, { vignette: 0.35 });
}

## After rendering
You cannot watch the video. The result lists errors with line numbers and notes: text off the frame, text over faces, overlapping text, cut-off heads, a still picture, names that do not exist (a pose, mood, set, animal or prop), sounds used too often. Fix each one and render again before you answer."###;

const VIDEO_LOOKS: &[&str] = &[
    "clean flat vector illustration: bold outlines, warm saturated colors, soft shadows, bright gradient backgrounds",
    "premium dark tech: near-black backgrounds, one neon accent color, glass cards, glow and light rays",
    "pastel motion graphics: soft pastel palette, rounded shapes, bouncy easing, lots of white space",
    "storybook: warm watercolor-like gradients, paper grain, gentle light, cozy rounded characters",
    "comic book: thick outlines, halftone-like dots, speed lines, punchy captions and bold colors",
    "cinematic night: deep blue and amber light, rim-lit silhouettes, haze, rays and slow camera moves",
    "retro synthwave: magenta and cyan, sunset gradients, grids, glow and chrome text",
    "minimal editorial: off-white backgrounds, black type, one strong accent color, precise layout",
    "bright pop: primary colors, big type, sticker-like shapes, energetic cuts",
    "nature documentary: earthy greens and golden light, layered landscapes, calm pacing",
];

pub fn video_look(seed: &str) -> String {
    let h = seed.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3));
    let look = VIDEO_LOOKS[((h >> 17) % VIDEO_LOOKS.len() as u64) as usize];
    format!("Suggested look for this video, unless the user names a style or the topic clearly needs another: {look}.")
}

pub fn made_video(messages: &[crate::tokenizer::ChatMessage]) -> bool {
    messages.iter().any(|m| m.tool_calls.iter().any(|c| c.name == "video"))
}

pub fn positional(name: &str, i: usize) -> Option<&'static str> {
    let order: &[&str] = match name {
        "read" => &["path", "offset", "limit"],
        "write" => &["path", "content"],
        "edit" => &["path", "old", "new", "all"],
        "find" => &["name", "text", "path"],
        "shell" => &["command", "dir", "background", "task"],
        "browser" => &["action", "query", "url", "ref", "text", "path", "index"],
        "ask" => &["question"],
        "video" => &["action", "path"],
        _ => &[],
    };
    order.get(i).copied()
}

pub const STYLE: &str = "When you write code in a reply, or a whole file such as a web page, put it in a fenced code block with its language after the opening fence, for example ```html. Write everything else as normal text, with headings, lists or tables where they help.";

pub const DIRECT: &str = "Thinking is off. Begin with the answer itself. Never write down your reasoning, plans, notes to yourself or remarks about what the user is asking.";

pub const NAME_ASK: &str = "Give this chat a short name of 2 to 5 words that says what it is about, written like a headline, in the language of my message. Do not start on the task. Reply with the name only.";

pub const PLAIN: &str = "Tools are turned off in this chat, so you cannot create or save files, run commands or browse the web. If the user asks for that, give them the full result here and mention they can turn tools on with the wrench button under the message box so you can do it for them.";

pub const STATIC_PROMPT: &str = "You are LocalMaxxer, a helpful assistant running on the user's PC. Answer directly when no tool is needed. Use tools for files, commands and the web. Read files before editing. Edits, commands and typing into web pages need the user's approval; never repeat a declined action. Use ask for logins or decisions. Keep thinking short and act early. For facts, rules, prices or news that may have changed, search instead of reasoning from memory: search once, open the one to three best results, then answer and name your sources; stop as soon as you can answer. If a cookie or terms pop-up blocks a page, click its accept button. If the user wants a video made, tell them to use the Video tab. Be brief.";

pub fn pc_schema() -> String {
    let mut s = String::new();
    s += &tool(
        "computer",
        "Control this PC. action: open (app: an app name, a file or folder path, or a website address); close (window: part of its title; the app itself asks about unsaved work); focus (window: part of its title); click, double_click, right_click (id, or x and y); type (text, optional id to click first, enter=true presses Enter after); key (keys like ctrl+s, enter, alt+tab); scroll (amount, positive is down; optional id or x,y); drag (id or x,y to to_id or to_x,to_y); move (id or x,y); wait (ms, only while something is still loading); look (lists more controls; with text, finds controls by name). Set confirmed=true only after the user agreed with ask.",
        &[("action", "string", ""), ("id", "string", "number or exact name of the control"), ("x", "integer", ""), ("y", "integer", ""), ("to_id", "string", ""), ("to_x", "integer", ""), ("to_y", "integer", ""), ("text", "string", ""), ("enter", "boolean", ""), ("keys", "string", ""), ("app", "string", ""), ("window", "string", ""), ("amount", "integer", ""), ("ms", "integer", ""), ("confirmed", "boolean", "")],
        &["action"],
    );
    s += &tool("ask", "Ask the user and wait for the answer.", &[("question", "string", "")], &["question"]);
    s
}

pub const PC_PROMPT: &str = r###"You are PC Maxxer: Qwen 4 running locally on this computer and using it for the user with the computer tool, while the user watches. You see the active window as a list of controls, one per line: number, role, name. Big areas also show [left,top to right,bottom]; controls without a name show @x,y. After an action you get what changed: + lines are new controls, gone lists numbers that disappeared, every other control is still there under the same number.

How to work:
- Do the task with the computer tool, right away. Never write a plan or explain before acting; saying you did something does nothing.
- To get to any app, file, folder or website, use action open once with its name, full path or address. It does the whole job and brings the window to the front, so never use the Start menu, the address bar, a browser shortcut or another app to get there. For example: app=Spotify, app=C:\Users\me\Music, app=bbc.com.
- Use close to close a window or app and focus for one that is already open.
- When you can already tell the next steps, send them together as several computer calls in one reply, in order. Stop where you need to see the result first.
- Every action already waits for the screen and tells you what changed. If nothing changed, it did not work: never repeat it, do something different.
- Inside an app, type the whole text at once instead of clicking keys or buttons one by one, and use shortcuts like ctrl+s.
- type sends text to whatever has focus; give the id of a field to click it first.
- If something you need is not listed, click it by its name, or use look.
- For a canvas, a game or any area without controls, use x and y inside the area's corners.
- When the screen shows the task is done, stop using tools and tell the user in one or two short sentences what you did. If you could not do it, say so and why. Never claim something the screen does not show.

Safety:
- Only touch what the user asked for. Never delete, move, rename or overwrite anything else. Close only the app or window the user named, with close; if it asks about unsaved work, ask the user what to do.
- Before anything that deletes, sends, posts, buys, pays, signs out, installs or changes settings, ask the user with ask, then repeat the action with confirmed=true.
- Never type passwords or payment details; ask the user to type them.
- If the user presses Esc or Stop, everything stops."###;

pub fn pc_context() -> String {
    let hint = if cfg!(windows) {
        "open takes the name of any installed app."
    } else if cfg!(target_os = "macos") {
        "This is a Mac: use cmd instead of ctrl for shortcuts (cmd+s save, cmd+c copy, cmd+v paste, cmd+a select all). The app's menu bar (File, Edit, View) is in the controls list. Apps to open by name: TextEdit, Calculator, Preview, Finder, Safari, or any app in /Applications."
    } else {
        "This is Linux: apps to open by name include the text editor, calculator, files, firefox, or any app in the app menu. Prefer clicking controls by id over x and y."
    };
    format!("System: {}. Today: {}. {hint}", if cfg!(windows) { "Windows" } else if cfg!(target_os = "macos") { "macOS" } else { "Linux" }, today())
}

pub const DO_IT: &str = "\n\nWhen the user wants a file made or changed, or a command run, do it with a tool call right away. Never put the file in your answer instead, and never say it is done before the tool has answered.";

pub fn system_prompt(cfg: &AgentCfg) -> String {    let os = if cfg!(windows) { "Windows, shell is PowerShell".to_string() } else if cfg!(target_os = "macos") { format!("macOS, shell is {}", shell_name()) } else { format!("Linux, shell is {}", shell_name()) };
    format!("Working folder: {}. System: {os}. Today: {}. Web lookups allowed: {}.", cfg.workspace.display(), today(), cfg.web_max)
}

fn alias(c: &ToolCall, cfg: &AgentCfg) -> ToolCall {
    let a = |k: &str| arg(c, k).map(str::to_string);
    let mk = |name: &str, kv: Vec<(&str, Option<String>)>| ToolCall { name: name.to_string(), args: kv.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect() };
    match c.name.as_str() {
        "read" => {
            let p = resolve(cfg, arg(c, "path").unwrap_or("."));
            if p.is_dir() { mk("list_directory", vec![("path", a("path"))]) } else { mk("read_file", vec![("path", a("path")), ("offset", a("offset")), ("limit", a("limit"))]) }
        }
        "write" => mk("write_file", vec![("path", a("path")), ("content", a("content"))]),
        "edit" => mk("edit_file", vec![("path", a("path")), ("old_string", a("old")), ("new_string", a("new")), ("replace_all", a("all"))]),
        "find" => match a("text").filter(|t| !matches!(t.trim(), "" | "*" | ".*")) {
            Some(t) => mk("grep", vec![("query", Some(t)), ("path", a("path")), ("include", a("name"))]),
            None => mk("search_files", vec![("pattern", Some(a("name").unwrap_or_else(|| "*".into()))), ("path", a("path"))]),
        },
        "shell" => match a("command").filter(|t| !t.trim().is_empty()) {
            Some(cmd) => mk("run_shell_command", vec![("command", Some(cmd)), ("directory", a("dir")), ("background", a("background")), ("timeout_seconds", a("timeout"))]),
            None if a("task").is_some() => mk("background_output", vec![("task_id", a("task"))]),
            None => mk("run_shell_command", Vec::new()),
        },
        _ => c.clone(),
    }
}
const TOOL_WORDS: &[&str] = &[
    "search", "google", "googling", "browse", "browsing", "website", "websites", "webpage", "web", "online", "internet", "url", "link", "links",
    "news", "latest", "today", "todays", "tonight", "yesterday", "tomorrow", "current", "currently", "recent", "recently", "price", "prices",
    "stock", "stocks", "weather", "forecast", "score", "scores", "file", "files", "folder", "folders", "directory", "desktop", "documents",
    "downloads", "rename", "delete", "install", "uninstall", "execute", "terminal", "powershell", "cmd", "shell", "script", "compile",
    "deploy", "repo", "repository", "codebase", "spreadsheet", "excel", "docx", "pdf", "csv", "research", "researching", "requirements",
    "requirement", "regulation", "regulations", "law", "laws", "legal", "legally", "visa", "visas", "citizenship", "naturalization",
    "naturalisation", "residency", "permit", "permits", "tax", "taxes", "fee", "fees", "cost", "costs", "salary", "salaries", "population",
    "statistics", "election", "elections", "version", "versions", "release", "released", "review", "reviews", "compare", "comparison", "vs",
    "versus", "sources", "cite", "official", "schedule", "flights", "hotels", "rent", "minimum", "maximum", "deadline", "eligibility", "eligible",
    "video", "videos", "animation", "animate", "animated", "mp4", "reel", "reels", "shorts", "tiktok", "slideshow", "render",
];

const TOOL_PHRASES: &[&str] = &[
    "look up", "find out", "right now", "this week", "this month", "this year", "last week", "who won", "release date", "how much is",
    "how much does", "what's new", "whats new", "make me a", "build me a", "create a", "make a folder", "make a file", "save it", "save this",
    "save that", "write it to", "write this to", "write to a", "on my pc", "on my computer", "my computer", "my pc", "my files", "my folder",
    "my project", "my code", "my app", "run it", "run this", "run the", "open the", "open my", "check the", "fix the bug", "edit the", "read the file",
    "read my", "in this folder", "in the folder", "working folder", "download", "how do i apply", "how to apply", "according to", "find me",
    "look into", "check online", "up to date", "up-to-date", "what are the rules", "is it legal", "do i need a",
];

const EXTS: &[&str] = &[
    "txt", "md", "py", "js", "ts", "tsx", "jsx", "json", "csv", "xlsx", "xls", "docx", "doc", "pdf", "pptx", "html", "htm", "css", "rs", "go",
    "java", "c", "cpp", "h", "cs", "sh", "ps1", "bat", "yaml", "yml", "toml", "ini", "log", "xml", "sql", "png", "jpg", "jpeg", "zip", "exe",
];

const TLDS: &[&str] = &["com", "org", "net", "io", "dev", "ai", "co", "gov", "edu", "uk", "de", "info", "app", "me", "tv", "us", "eu"];

fn strip_attached(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    loop {
        let next = ["<file ", "<image "].iter().filter_map(|t| rest.find(t).map(|i| (i, *t))).min_by_key(|x| x.0);
        let Some((i, tag)) = next else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..i]);
        let after = &rest[i..];
        let close = if tag == "<file " { "</file>" } else { "</image>" };
        let self_end = after.find("/>");
        let open_end = after.find('>');
        rest = match (open_end, self_end) {
            (Some(o), Some(se)) if se + 1 == o => &after[o + 1..],
            _ => match after.find(close) {
                Some(e) => &after[e + close.len()..],
                None => "",
            },
        };
    }
}

const SAVES: [&str; 14] = ["html", "htm", "css", "js", "ts", "py", "md", "txt", "json", "csv", "svg", "xml", "sh", "bat"];

fn file_name(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ',' | '(' | ')')).map(|w| w.trim_end_matches(['.', '!', '?', ':', ';'])).find(|w| w.rsplit_once('.').map(|(stem, ext)| !stem.is_empty() && SAVES.contains(&ext.to_lowercase().as_str()) && !w.contains("://")).unwrap_or(false)).map(str::to_string)
}

fn code_in(text: &str) -> Option<(String, String)> {
    let mut best: Option<(String, String)> = None;
    let mut rest = text;
    while let Some(a) = rest.find("```") {
        let body = &rest[a + 3..];
        let (Some(line), Some(end)) = (body.find('\n'), body.find("\n```")) else { break };
        if line < end {
            let (lang, code) = (body[..line].trim().to_lowercase(), body[line + 1..end].to_string());
            let cut = ["truncated for", "(truncated", "for brevity", "rest of the code", "rest of your code"].iter().any(|w| code.to_lowercase().contains(w));
            if !cut && code.len() > 40 && best.as_ref().map(|b| code.len() > b.1.len()).unwrap_or(true) {
                best = Some((lang, code));
            }
        }
        rest = &body[end + 4..];
    }
    best
}

pub fn file_in(answer: &str, messages: &[crate::tokenizer::ChatMessage]) -> Option<ToolCall> {
    let asked = messages.iter().rev().find(|m| m.role == "user")?;
    let text = strip_attached(&asked.content).to_lowercase();
    let named = file_name(&strip_attached(&asked.content));
    let saves = ["save", "create", "make", "write", "put", "store", "build"].iter().any(|w| text.contains(w)) && ["file", "folder", "workspace"].iter().any(|w| text.contains(w));
    if named.is_none() && !saves {
        return None;
    }
    let (lang, code) = code_in(answer).or_else(|| messages.iter().rev().filter(|m| m.role == "assistant").find_map(|m| code_in(&m.content)))?;
    let ext = match lang.as_str() {
        "javascript" => "js",
        "typescript" => "ts",
        "python" => "py",
        "markdown" => "md",
        l if SAVES.contains(&l) => l,
        _ if code.trim_start().starts_with('<') => "html",
        _ => "txt",
    };
    let path = named.or_else(|| messages.iter().rev().filter(|m| m.role == "user").find_map(|m| file_name(&m.content))).unwrap_or_else(|| format!("page.{ext}"));
    Some(ToolCall { name: "write".into(), args: vec![("path".into(), path), ("content".into(), code)] })
}

pub fn wants_tools(messages: &[crate::tokenizer::ChatMessage]) -> bool {
    if messages.iter().any(|m| m.role == "tool" || !m.tool_calls.is_empty()) {
        return true;
    }
    let Some(last) = messages.iter().rev().find(|m| m.role == "user") else { return false };
    let text = strip_attached(&last.content).to_lowercase();
    if text.contains("http://") || text.contains("https://") || text.contains("www.") || text.contains(":\\") || text.contains("~/") || text.contains("./") {
        return true;
    }
    if TOOL_PHRASES.iter().any(|p| text.contains(p)) {
        return true;
    }
    for raw in text.split(|c: char| c.is_whitespace() || c == ',' || c == '(' || c == ')' || c == '"' || c == '\'') {
        let w = raw.trim_matches(|c: char| !c.is_alphanumeric() && c != '.' && c != '/' && c != '\\' && c != '_' && c != '-');
        if w.is_empty() {
            continue;
        }
        let bare = w.trim_matches(|c: char| !c.is_alphanumeric());
        if TOOL_WORDS.contains(&bare) {
            return true;
        }
        if let Ok(y) = bare.parse::<u32>() {
            if (2000..=2100).contains(&y) {
                return true;
            }
        }
        if let Some((stem, ext)) = w.trim_end_matches('.').rsplit_once('.') {
            if !stem.is_empty() && stem.chars().any(|c| c.is_alphabetic()) && (EXTS.contains(&ext) || TLDS.contains(&ext)) {
                return true;
            }
        }
        if w.contains('/') && w.len() > 2 && w.chars().filter(|c| *c == '/').count() >= 1 && w.chars().any(|c| c.is_alphabetic()) && !w.starts_with('/') && !w.ends_with('/') && w.split('/').all(|p| !p.is_empty()) {
            return true;
        }
    }
    false
}

pub fn today() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn arg<'a>(c: &'a ToolCall, k: &str) -> Option<&'a str> {
    c.args.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}

fn arg_num(c: &ToolCall, k: &str) -> Option<usize> {
    arg(c, k).and_then(|v| v.trim().parse::<f64>().ok()).map(|v| v.max(0.0) as usize)
}

fn arg_bool(c: &ToolCall, k: &str) -> bool {
    arg(c, k).map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes")).unwrap_or(false)
}

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn resolve(cfg: &AgentCfg, p: &str) -> PathBuf {
    let mut raw = p.trim().trim_matches('"');
    while raw.len() > 1 && raw.ends_with('.') && !raw.ends_with("..") && !raw.ends_with("/.") && !raw.ends_with("\\.") {
        raw = &raw[..raw.len() - 1];
    }
    let home = if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") { home_dir() } else { None };
    let path = match &home {
        Some(h) => h.join(raw[1..].trim_start_matches(['/', '\\'])),
        None => PathBuf::from(raw),
    };
    let p = normalize(&if path.is_absolute() { path } else { cfg.workspace.join(path) });
    let p = mistyped(cfg, &p).unwrap_or(p);
    shortened(cfg, &p).unwrap_or(p)
}

fn shortened(cfg: &AgentCfg, p: &Path) -> Option<PathBuf> {
    if cfg.asked.is_empty() {
        return None;
    }
    let own = normalize(&cfg.workspace);
    let above = |d: &Path| fold(d.to_string_lossy().into_owned()) != fold(own.to_string_lossy().into_owned()) && under(d, &own);
    let (dir, file) = if above(p) { (p, None) } else { (p.parent()?, p.file_name()) };
    let said = cfg.asked.to_lowercase();
    let named = dir.file_name().map(|n| said.contains(&n.to_string_lossy().to_lowercase())).unwrap_or(false);
    let wide = ["folder above", "parent folder", "one level up", "outside", "home folder", "user folder", "drive", "disk", "my pc", "computer", "other folder", "another folder"].iter().any(|w| said.contains(w));
    if !above(dir) || named || wide {
        return None;
    }
    match file {
        None => Some(own),
        Some(f) => (!p.exists()).then(|| own.join(f)),
    }
}

fn mistyped(cfg: &AgentCfg, p: &Path) -> Option<PathBuf> {
    if p.exists() || p.parent().map(|d| d.exists()).unwrap_or(true) {
        return None;
    }
    let same = |a: Component, b: Component| a.as_os_str().eq_ignore_ascii_case(b.as_os_str());
    let begins = p.components().filter(|c| matches!(c, Component::Normal(_))).zip(cfg.workspace.components().filter(|c| matches!(c, Component::Normal(_)))).next().map(|(a, b)| same(a, b)).unwrap_or(false);
    let own = cfg.workspace.components().next_back()?;
    let parts: Vec<Component> = p.components().collect();
    let at = parts.iter().rposition(|c| same(*c, own))?;
    let q = parts[at + 1..].iter().fold(cfg.workspace.clone(), |d, c| d.join(c.as_os_str()));
    (begins && (q.exists() || q.parent().map(|d| d.exists()).unwrap_or(false))).then_some(q)
}

pub fn home_dir() -> Option<PathBuf> {
    let v = if cfg!(windows) { std::env::var_os("USERPROFILE") } else { std::env::var_os("HOME") };
    v.filter(|s| !s.is_empty()).map(PathBuf::from)
}

fn fold(s: String) -> String {
    if cfg!(any(windows, target_os = "macos")) { s.to_lowercase() } else { s }
}

fn under(dir: &Path, p: &Path) -> bool {
    let a = fold(p.to_string_lossy().into_owned());
    let b = fold(normalize(dir).to_string_lossy().into_owned());
    a == b || a.starts_with(&(b.trim_end_matches(['\\', '/']).to_string() + std::path::MAIN_SEPARATOR_STR))
}

fn inside(cfg: &AgentCfg, p: &Path) -> bool {
    under(&cfg.workspace, p)
}

fn rel(cfg: &AgentCfg, p: &Path) -> String {
    p.strip_prefix(&cfg.workspace).map(|r| r.display().to_string()).unwrap_or_else(|_| p.display().to_string()).replace('\\', "/")
}

pub fn kind(name: &str) -> &'static str {
    match name {
        "read" | "find" | "list_directory" | "read_file" | "search_files" | "grep" => "read",
        "write" | "edit" | "write_file" | "edit_file" => "edit",
        "shell" | "run_shell_command" | "background_output" => "exec",
        "browser" | "web_search" | "web_fetch" => "web",
        "ask" | "ask_user" => "ask",
        "video" => "video",
        "computer" => "pc",
        _ => "other",
    }
}

pub const DOC_EXT: [&str; 6] = ["docx", "xlsx", "pptx", "pdf", "xlsm", "odt"];

pub fn is_doc(p: &str) -> bool {
    let l = p.trim().trim_matches('"').to_ascii_lowercase();
    DOC_EXT.iter().any(|e| l.ends_with(&format!(".{e}")))
}

pub fn is_delegated(c: &ToolCall) -> bool {
    match c.name.as_str() {
        "browser" | "web_search" | "web_fetch" | "video" => true,
        "read" | "write" => arg(c, "path").map(is_doc).unwrap_or(false),
        _ => false,
    }
}

const DROPS: [&str; 24] = ["delete", "deleting", "remove", "removing", "erase", "lösch", "entfern", "supprim", "enlev", "elimina", "elimine", "borra", "quita", "apaga", "rimuov", "cancella", "verwijder", "usuń", "obriš", "obris", "ukloni", "удал", "删除", "削除"];
const TURNS: [&str; 16] = ["make", "change", "add", "rename", "move", "replace", "fix", "give", "put", "translate", "convert", "turn", "update", "correct", "swap", "set"];

fn drops(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("get rid of") || DROPS.iter().any(|w| if w.is_ascii() { t.split(|c: char| !c.is_alphanumeric()).any(|x| x.starts_with(w)) } else { t.contains(w) })
}

pub fn cuts(call: &ToolCall, ask: &str, said: &str) -> bool {
    let (Some(old), Some(new)) = (arg(call, "old"), arg(call, "new")) else { return false };
    let mixed = ask.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| TURNS.contains(&w));
    call.name == "edit" && !old.trim().is_empty() && old == new && if mixed { drops(said) && drops(ask) } else { drops(ask) }
}

pub fn begs(question: &str) -> bool {
    let q = question.trim().to_lowercase();
    let asks = ["may i ", "can i ", "shall i ", "should i go ahead", "should i proceed", "is it ok if i ", "is it okay if i ", "do you approve", "do i have permission", "do i have your permission"].iter().any(|s| q.starts_with(s));
    asks && !q.contains(" or ") && ["edit", "write", "change", "create", "save", "update", "overwrite", "replace", "fix", "proceed", "go ahead", "approve", "permission"].iter().any(|w| q.contains(w))
}

pub fn needs_approval(c: &ToolCall, cfg: &AgentCfg) -> bool {
    if c.name == "browser" && arg(c, "action").map(|a| a.trim().eq_ignore_ascii_case("upload")).unwrap_or(false) {
        return true;
    }
    if cfg.bypass {
        return false;
    }
    match kind(&c.name) {
        "read" => {
            let p = arg(c, "path").map(|p| resolve(cfg, p)).unwrap_or_else(|| cfg.workspace.clone());
            !inside(cfg, &p) && !cfg.skills.iter().any(|d| under(d, &p))
        }
        "edit" => true,
        "exec" => arg(c, "command").map(|s| !s.trim().is_empty()).unwrap_or(false),
        "web" => matches!(arg(c, "action").map(|a| a.trim().to_ascii_lowercase()).as_deref(), Some("click") | Some("type") | Some("key") | Some("select") | Some("rightclick") | Some("download")),
        _ => false,
    }
}

pub fn preview(c: &ToolCall, cfg: &AgentCfg) -> String {
    if c.name == "browser" {
        let act = arg(c, "action").unwrap_or("");
        return match act {
            "type" => format!("Type into element [{}]:\n{}", arg(c, "ref").unwrap_or("?"), arg(c, "text").unwrap_or("")),
            "upload" => format!("Upload this file from your PC to the page (element [{}]):\n{}", arg(c, "ref").unwrap_or("?"), resolve(cfg, arg(c, "path").unwrap_or("")).display()),
            "download" => format!("Download {} into the working folder", arg(c, "url").or(arg(c, "ref")).unwrap_or("the file")),
            "select" => format!("Choose “{}” in dropdown [{}]", arg(c, "text").unwrap_or(""), arg(c, "ref").unwrap_or("?")),
            "click" => format!("Click element [{}] on the current page", arg(c, "ref").unwrap_or("?")),
            "key" => format!("Press {}", arg(c, "text").unwrap_or("")),
            other => format!("{other} {}", arg(c, "url").or(arg(c, "query")).unwrap_or("")),
        };
    }
    let c = &alias(c, cfg);
    match c.name.as_str() {
        "run_shell_command" => format!("{}{}", arg(c, "command").unwrap_or(""), arg(c, "directory").map(|d| format!("\n(in {d})")).unwrap_or_default()),
        "write_file" => {
            let p = resolve(cfg, arg(c, "path").unwrap_or(""));
            let new = arg(c, "content").unwrap_or("");
            let old = std::fs::read_to_string(&p).ok();
            match old {
                Some(o) => clip(&diff(&o, new), UI_MAX),
                None => clip(&new.lines().map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), UI_MAX),
            }
        }
        "edit_file" => {
            let o = arg(c, "old_string").unwrap_or("");
            let n = arg(c, "new_string").unwrap_or("");
            clip(&diff(o, n), UI_MAX)
        }
        _ => c.args.iter().map(|(k, v)| format!("{k}: {}", clip(v, 400))).collect::<Vec<_>>().join("\n"),
    }
}

fn diff(old: &str, new: &str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let (mut s, mut e) = (0usize, 0usize);
    while s < a.len() && s < b.len() && a[s] == b[s] {
        s += 1;
    }
    while e < a.len() - s && e < b.len() - s && a[a.len() - 1 - e] == b[b.len() - 1 - e] {
        e += 1;
    }
    let mut out = Vec::new();
    let ctx = 3;
    for l in &a[s.saturating_sub(ctx)..s] {
        out.push(format!(" {l}"));
    }
    for l in &a[s..a.len() - e] {
        out.push(format!("-{l}"));
    }
    for l in &b[s..b.len() - e] {
        out.push(format!("+{l}"));
    }
    for l in &a[a.len() - e..(a.len() - e + ctx).min(a.len())] {
        out.push(format!(" {l}"));
    }
    out.join("\n")
}

fn counts(old: &str, new: &str) -> (usize, usize) {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let (mut s, mut e) = (0usize, 0usize);
    while s < a.len() && s < b.len() && a[s] == b[s] {
        s += 1;
    }
    while e < a.len() - s && e < b.len() - s && a[a.len() - 1 - e] == b[b.len() - 1 - e] {
        e += 1;
    }
    (b.len() - s - e, a.len() - s - e)
}

pub fn run_local(c: &ToolCall, cfg: &AgentCfg) -> ToolOut {
    if c.name == "computer" {
        return crate::desktop::tool(c);
    }
    let c = &alias(c, cfg);
    let r = match c.name.as_str() {
        "list_directory" => list_dir(c, cfg),
        "read_file" => read_file(c, cfg),
        "write_file" => write_file(c, cfg),
        "edit_file" => edit_file(c, cfg),
        "search_files" => search_files(c, cfg),
        "grep" => grep(c, cfg),
        "run_shell_command" => shell(c, cfg),
        "background_output" => bg_output(c),
        other => Err(format!("there is no tool called {other}")),
    };
    match r {
        Ok(o) => o,
        Err(e) => ToolOut::err(format!("{} failed", label(&c.name)), e),
    }
}

pub fn label(name: &str) -> &'static str {
    match name {
        "read" => "Reading",
        "write" => "Writing a file",
        "edit" => "Editing a file",
        "find" => "Searching files",
        "shell" => "Running a command",
        "browser" => "Browsing",
        "ask" => "Question",
        "video" => "Making a video",
        "computer" => "Using your PC",
        "list_directory" => "Listing a folder",
        "read_file" => "Reading a file",
        "write_file" => "Writing a file",
        "edit_file" => "Editing a file",
        "search_files" => "Finding files",
        "grep" => "Searching files",
        "run_shell_command" => "Running a command",
        "background_output" => "Checking a background task",
        "web_search" => "Searching the web",
        "web_fetch" => "Opening a page",
        "ask_user" => "Question",
        _ => "Tool",
    }
}

fn need<'a>(c: &'a ToolCall, k: &str) -> Result<&'a str, String> {
    let public = match k { "old_string" => "old", "task_id" => "task", "pattern" => "name", "query" => "text", "directory" => "dir", other => other };
    arg(c, k).ok_or(format!("missing the {public} parameter"))
}

fn list_dir(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, arg(c, "path").unwrap_or("."));
    let mut items: Vec<(bool, String, u64)> = std::fs::read_dir(&p)
        .map_err(|e| format!("{}: {e}", p.display()))?
        .flatten()
        .map(|e| {
            let md = e.metadata().ok();
            (md.as_ref().map(|m| m.is_dir()).unwrap_or(false), e.file_name().to_string_lossy().into_owned(), md.map(|m| m.len()).unwrap_or(0))
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let total = items.len();
    let lines: Vec<String> = items.iter().take(500).map(|(d, n, s)| if *d { format!("{n}/") } else { format!("{n}  ({})", human(*s)) }).collect();
    let mut text = lines.join("\n");
    if total > 500 {
        text += &format!("\n… and {} more", total - 500);
    }
    if total == 0 {
        text = "(empty folder)".into();
    }
    let name = rel(cfg, &p);
    let name = if name.is_empty() { "the working folder".to_string() } else { name };
    Ok(ToolOut::ok(format!("Listed {name} · {total} item{}", if total == 1 { "" } else { "s" }), format!("{}{}:\n{text}", if arg(c, "path").is_some() { "" } else { "No path was given, so this is only the working folder. To read a file, pass its path.\n" }, p.display()), text))
}

fn human(n: u64) -> String {
    if n >= 1 << 30 {
        format!("{:.1} GB", n as f64 / (1u64 << 30) as f64)
    } else if n >= 1 << 20 {
        format!("{:.1} MB", n as f64 / (1u64 << 20) as f64)
    } else if n >= 1 << 10 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else {
        format!("{n} B")
    }
}

fn read_text(p: &Path) -> Result<String, String> {
    let bytes = std::fs::read(p).map_err(|e| format!("{}: {e}", p.display()))?;
    if bytes.len() > 20 << 20 {
        return Err("the file is larger than 20 MB".into());
    }
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("this looks like a binary file, not text".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn read_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let text = read_text(&p)?;
    let lines: Vec<&str> = text.lines().collect();
    let off = arg_num(c, "offset").unwrap_or(1).max(1);
    let lim = arg_num(c, "limit").unwrap_or(usize::MAX).max(1);
    let most = cfg.room.saturating_sub(300).max(2_000);
    if off > 1 && off > lines.len() {
        return Ok(ToolOut::ok(format!("Read {} · {} lines", rel(cfg, &p), lines.len()), format!("[The file has only {} lines, so there is nothing from line {off} on. That was the whole file.]", lines.len()), String::new()));
    }
    let s = (off - 1).min(lines.len());
    let mut e = s.saturating_add(lim).min(lines.len());
    let mut size = 0;
    for (i, l) in lines[s..e].iter().enumerate() {
        size += l.len() + 1;
        if size > most && i > 0 {
            e = s + i;
            break;
        }
    }
    let mut body = lines[s..e].join("\n");
    if body.len() > most {
        body = clip(&body, most);
    }
    let more = if e < lines.len() { format!("\n[showing lines {}-{} of {}; read more with offset={}]", s + 1, e, lines.len(), e + 1) } else { String::new() };
    let title = if s == 0 && e == lines.len() { format!("Read {} · {} lines", rel(cfg, &p), lines.len()) } else { format!("Read {} · lines {}-{} of {}", rel(cfg, &p), s + 1, e, lines.len()) };
    let mut o = ToolOut::ok(title, format!("{}{more}", body), clip(&lines[s..e].join("\n"), UI_MAX));
    o.path = Some(p.display().to_string());
    Ok(o)
}

fn write_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let content = need(c, "content")?;
    let web = p.extension().map(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")).unwrap_or(false);
    let tags = content.match_indices('<').any(|(i, _)| content[i + 1..].starts_with(|c: char| c.is_ascii_alphabetic() || c == '!'));
    if web && !tags {
        return Err("not saved: this is an HTML file, but the content has no HTML tags, so a browser would show plain text. Call write again with the whole page: <!DOCTYPE html>, <style> with the design, and the text inside tags.".into());
    }
    let old = std::fs::read_to_string(&p).ok();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::fs::write(&p, content).map_err(|e| format!("{}: {e}", p.display()))?;
    let (added, removed) = match &old {
        Some(o) => counts(o, content),
        None => (content.lines().count(), 0),
    };
    let verb = if old.is_some() { "Rewrote" } else { "Created" };
    let bare = if web && !content.to_ascii_lowercase().contains("<body") { " The page has no <body> yet, so a browser shows nothing. Add the <body> with the content before </html> with edit." } else { "" };
    let mut o = ToolOut::ok(format!("{verb} {}", rel(cfg, &p)), format!("{verb} {} ({} lines).{bare}", p.display(), content.lines().count()), match &old {
        Some(o) => clip(&diff(o, content), UI_MAX),
        None => clip(&content.lines().map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), UI_MAX),
    });
    o.path = Some(p.display().to_string());
    o.added = added;
    o.removed = removed;
    Ok(o)
}

fn seam(text: &str, shut: &[&str]) -> usize {
    let low = text.to_ascii_lowercase();
    let mut at = low.len();
    loop {
        let t = low[..at].trim_end();
        match shut.iter().find(|s| t.ends_with(**s)) {
            Some(s) => at = t.len() - s.len(),
            None => return at,
        }
    }
}

fn edit_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let old_s = need(c, "old_string")?;
    let new_s = arg(c, "new_string").ok_or("missing the new parameter, so nothing was changed. Pass the text that should stand there instead, or an empty new to delete the old text.")?;
    if old_s.is_empty() && !new_s.is_empty() && p.is_file() {
        let text = read_text(&p)?;
        let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
        let web = p.extension().map(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")).unwrap_or(false);
        let start = new_s.trim_start().to_ascii_lowercase();
        if web && !text.trim().is_empty() && (start.starts_with("<!doctype") || start.starts_with("<html")) {
            return Err("new is a whole page, but this file already has one, so nothing was changed. Pass only the piece that comes next, or put the text that is wrong in old and the corrected text in new.".into());
        }
        let shut: &[&str] = if start.starts_with('<') { &["</body>", "</html>"] } else { &["</script>", "</body>", "</html>"] };
        let at = if web { seam(&text, shut) } else { text.len() };
        let own = if web && at < text.len() { seam(new_s, shut) } else { new_s.len() };
        let (head, tail) = text.split_at(at);
        let gap = if head.is_empty() || head.ends_with('\n') { "" } else { nl };
        let more = new_s[..own].replace("\r\n", "\n").replace('\n', nl);
        let last = if tail.is_empty() || more.ends_with('\n') { "" } else { nl };
        let updated = format!("{head}{gap}{more}{last}{}", tail.trim_start());
        std::fs::write(&p, &updated).map_err(|e| format!("{}: {e}", p.display()))?;
        let (added, removed) = counts(&text, &updated);
        let mut o = ToolOut::ok(format!("Edited {}", rel(cfg, &p)), format!("Edited {}: old was empty, so new was added at the end ({added} lines).", p.display()), clip(&diff("", new_s), UI_MAX));
        o.path = Some(p.display().to_string());
        o.added = added;
        o.removed = removed;
        return Ok(o);
    }
    if old_s.is_empty() {
        return Err("old is empty; use write to create a file".into());
    }
    if old_s.contains(" characters cut] …") || old_s.contains(" characters left out here") {
        return Err("old contains a mark where a long text was shortened, which is not in the file. Read those lines with offset and limit first, then pass only the few real lines you want to change.".into());
    }
    let text = read_text(&p)?;
    let crlf = text.contains("\r\n");
    let (hay, needle, repl) = if crlf { (text.clone(), old_s.replace("\r\n", "\n").replace('\n', "\r\n"), new_s.replace("\r\n", "\n").replace('\n', "\r\n")) } else { (text.clone(), old_s.replace("\r\n", "\n"), new_s.replace("\r\n", "\n")) };
    if needle == repl {
        return Err("old and new are exactly the same, so nothing was changed. The file already says this. If that is right, this part is done or was already correct: say so and go on with the next open part of the request. If not, put the corrected text in new, or leave new empty to delete the old text.".into());
    }
    let n = hay.matches(&needle).count();
    if n == 0 {
        return Err("old was not found in the file. Read the file again and copy the exact text, including spaces.".into());
    }
    let all = arg_bool(c, "replace_all");
    if n > 1 && !all {
        return Err(format!("old appears {n} times; add more surrounding lines to make it unique, or set all=true"));
    }
    let updated = if all { hay.replace(&needle, &repl) } else { hay.replacen(&needle, &repl, 1) };
    std::fs::write(&p, &updated).map_err(|e| format!("{}: {e}", p.display()))?;
    let (added, removed) = counts(&text, &updated);
    let mut o = ToolOut::ok(format!("Edited {}", rel(cfg, &p)), format!("Edited {} ({} replacement{}).", p.display(), if all { n } else { 1 }, if all && n > 1 { "s" } else { "" }), clip(&diff(old_s, new_s), UI_MAX));
    o.path = Some(p.display().to_string());
    o.added = added;
    o.removed = removed;
    Ok(o)
}

fn glob_match(pat: &[u8], s: &[u8]) -> bool {
    match (pat.first(), s.first()) {
        (None, None) => true,
        (Some(b'*'), _) if pat.get(1) == Some(&b'*') => {
            let rest = if pat.get(2) == Some(&b'/') { &pat[3..] } else { &pat[2..] };
            (0..=s.len()).any(|i| (i == 0 || s[i - 1] == b'/') && glob_match(rest, &s[i..])) || glob_match(rest, s)
        }
        (Some(b'*'), _) => (0..=s.len()).take_while(|&i| i == 0 || s[i - 1] != b'/').any(|i| glob_match(&pat[1..], &s[i..])),
        (Some(b'?'), Some(c)) if *c != b'/' => glob_match(&pat[1..], &s[1..]),
        (Some(p), Some(c)) if p.to_ascii_lowercase() == c.to_ascii_lowercase() => glob_match(&pat[1..], &s[1..]),
        _ => false,
    }
}

const SKIP_DIRS: [&str; 9] = [".git", "node_modules", "target", ".venv", "venv", "__pycache__", "dist", "build", ".next"];

fn walk(root: &Path, mut f: impl FnMut(&Path, &str) -> bool) {
    let mut stack = vec![root.to_path_buf()];
    let mut seen = 0usize;
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > 200_000 {
                return;
            }
            let p = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                if !SKIP_DIRS.contains(&name.as_str()) && !name.starts_with('.') {
                    stack.push(p);
                }
                continue;
            }
            let r = p.strip_prefix(root).map(|x| x.to_string_lossy().replace('\\', "/")).unwrap_or(name);
            if !f(&p, &r) {
                return;
            }
        }
    }
}

fn search_files(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let pat = need(c, "pattern")?.replace('\\', "/");
    let root = resolve(cfg, arg(c, "path").unwrap_or("."));
    let pat = if pat.contains('/') { pat } else { format!("**/{pat}") };
    let mut hits = Vec::new();
    walk(&root, |_, r| {
        if glob_match(pat.as_bytes(), r.as_bytes()) {
            hits.push(r.to_string());
        }
        hits.len() < 300
    });
    hits.sort();
    let text = if hits.is_empty() { "No files match.".to_string() } else { hits.join("\n") };
    Ok(ToolOut::ok(format!("Found {} file{} for {}", hits.len(), if hits.len() == 1 { "" } else { "s" }, need(c, "pattern")?), format!("In {}:\n{text}", root.display()), text))
}

fn grep(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let q = need(c, "query")?.to_lowercase();
    let root = resolve(cfg, arg(c, "path").unwrap_or("."));
    let inc = arg(c, "include").map(|s| if s.contains('/') { s.to_string() } else { format!("**/{s}") });
    let mut out = Vec::new();
    let mut files = 0usize;
    let mut check = |p: &Path, r: &str| -> bool {
        if let Some(g) = &inc {
            if !glob_match(g.as_bytes(), r.as_bytes()) {
                return true;
            }
        }
        let Ok(md) = std::fs::metadata(p) else { return true };
        if md.len() > 4 << 20 {
            return true;
        }
        let Ok(text) = read_text(p) else { return true };
        let mut any = false;
        for (i, l) in text.lines().enumerate() {
            if l.to_lowercase().contains(&q) {
                any = true;
                let l = if l.len() > 240 { format!("{}…", &l[..l.char_indices().nth(240).map(|x| x.0).unwrap_or(l.len())]) } else { l.to_string() };
                out.push(format!("{r}:{}: {}", i + 1, l.trim_end()));
                if out.len() >= 200 {
                    return false;
                }
            }
        }
        if any {
            files += 1;
        }
        true
    };
    if root.is_file() {
        let r = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        check(&root, &r);
    } else {
        walk(&root, check);
    }
    let text = if out.is_empty() { "No matches.".to_string() } else { out.join("\n") };
    Ok(ToolOut::ok(format!("Searched for “{}” · {} match{} in {files} file{}", need(c, "query")?, out.len(), if out.len() == 1 { "" } else { "es" }, if files == 1 { "" } else { "s" }), clip(&text, MODEL_MAX), clip(&text, UI_MAX)))
}

struct Bg {
    command: String,
    started: Instant,
    output: Arc<Mutex<String>>,
    child: Arc<Mutex<std::process::Child>>,
    exit: Arc<Mutex<Option<i32>>>,
}

fn tasks() -> &'static Mutex<HashMap<String, Bg>> {
    static T: OnceLock<Mutex<HashMap<String, Bg>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn shell_name() -> &'static str {
    static S: OnceLock<&'static str> = OnceLock::new();
    S.get_or_init(|| {
        if cfg!(windows) {
            return "PowerShell";
        }
        let user = std::env::var("SHELL").unwrap_or_default();
        if user.ends_with("/zsh") && Path::new(&user).exists() {
            "zsh"
        } else if Path::new("/bin/bash").exists() {
            "bash"
        } else if Path::new("/bin/zsh").exists() {
            "zsh"
        } else {
            "sh"
        }
    })
}

fn shell_cmd(command: &str) -> Command {
    if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; {command}")]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000);
        }
        c
    } else {
        let (exe, login) = match shell_name() {
            "zsh" => (if Path::new("/bin/zsh").exists() { "/bin/zsh".to_string() } else { std::env::var("SHELL").unwrap_or_else(|_| "zsh".into()) }, true),
            "bash" => ("/bin/bash".to_string(), true),
            _ => ("/bin/sh".to_string(), false),
        };
        let mut c = Command::new(exe);
        if login {
            c.arg("-l");
        }
        c.args(["-c", command]);
        c.env("TERM", "dumb").env("NO_COLOR", "1").env("PAGER", "cat").env("GIT_PAGER", "cat");
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            c.process_group(0);
        }
        c
    }
}

fn kill_tree(child: &mut std::process::Child) -> bool {
    let pid = child.id().to_string();
    if cfg!(windows) {
        let mut k = Command::new("taskkill");
        k.args(["/T", "/F", "/PID", &pid]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            k.creation_flags(0x0800_0000);
        }
        let _ = k.status();
    } else {
        let _ = Command::new("kill").args(["-TERM", &format!("-{pid}")]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    child.kill().is_ok() || child.try_wait().map(|s| s.is_some()).unwrap_or(false)
}

fn pump(mut r: impl Read + Send + 'static, buf: Arc<Mutex<String>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        loop {
            match r.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut b = buf.lock().unwrap_or_else(|e| e.into_inner());
                    b.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    if b.len() > 2 << 20 {
                        let cut = b.len() - (1 << 20);
                        let mut k = cut;
                        while !b.is_char_boundary(k) {
                            k += 1;
                        }
                        b.drain(..k);
                    }
                }
            }
        }
    })
}

fn at_risk(command: &str, dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let low = command.to_lowercase();
    let has = |list: &[&str]| low.split(|c: char| !(c.is_alphanumeric() || c == '-')).any(|w| list.contains(&w));
    let reads = has(&["get-content", "gc", "cat", "type", "sed", "awk", "sort", "head", "tail", "grep", "tr", "cut", "uniq", "jq", "import-csv", "convertfrom-json"]);
    let writes = low.contains('>') || has(&["out-file", "set-content", "sc", "tee-object", "tee", "export-csv"]);
    if !reads || !writes {
        return Vec::new();
    }
    let quoted = command.split(['"', '\'']).skip(1).step_by(2);
    let bare = command.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ';' | '|' | '(' | ')' | '>' | '<' | ',' | '=' | '{' | '}'));
    let mut named: HashMap<PathBuf, usize> = HashMap::new();
    for w in quoted.chain(bare).filter(|w| w.len() > 1 && w.contains('.')) {
        *named.entry(normalize(&dir.join(w))).or_default() += 1;
    }
    let least = if command.contains('$') { 1 } else { 2 };
    named
        .into_iter()
        .filter(|x| x.1 >= least)
        .filter_map(|(p, _)| {
            let m = std::fs::metadata(&p).ok()?;
            let b = (m.is_file() && (1..=64 << 20).contains(&m.len())).then(|| std::fs::read(&p).ok()).flatten()?;
            Some((p, b))
        })
        .collect()
}

fn put_back(kept: Vec<(PathBuf, Vec<u8>)>) -> String {
    let lost: Vec<String> = kept
        .into_iter()
        .filter(|(p, _)| std::fs::metadata(p).map(|m| m.len() == 0).unwrap_or(false))
        .filter(|(p, b)| std::fs::write(p, b).is_ok())
        .map(|(p, _)| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
        .collect();
    if lost.is_empty() { String::new() } else { format!("\n[This command emptied {}, because it read and wrote the same file at once. The old content has been put back. Change it with edit or write.]", lost.join(", ")) }
}

// Only the model's copy goes through this path. Never pass the user's command
// or workspace as arguments to the filter.
fn tkr_pipe(text: &str) -> Option<(String, String)> {
    use std::io::Write;
    let exe = PathBuf::from(std::env::var_os("LMX_TKR_EXE")?);
    if !exe.is_absolute() || !exe.is_file() { return None; }
    let mut cmd = Command::new(&exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.arg("pipe").current_dir(exe.parent()?)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().ok()?;
    let mut input = child.stdin.take()?;
    let data = text.as_bytes().to_vec();
    let writer = std::thread::spawn(move || input.write_all(&data));
    let read = |mut pipe: Box<dyn Read + Send>| std::thread::spawn(move || {
        let mut s = String::new();
        pipe.read_to_string(&mut s).ok()?;
        Some(s)
    });
    let stdout = read(Box::new(child.stdout.take()?));
    let stderr = read(Box::new(child.stderr.take()?));
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if start.elapsed() < Duration::from_secs(2) =>
                std::thread::sleep(Duration::from_millis(10)),
            _ => { let _ = child.kill(); let _ = child.wait(); return None; }
        }
    }
    writer.join().ok()?.ok()?;
    let body = stdout.join().ok()??;
    let notes = stderr.join().ok()??;
    let note = notes.lines().find(|l| l.starts_with("[tkr: compacted ") && l.contains(" | raw: ")).unwrap_or("");
    if body.trim().is_empty() { return None; }
    Some((body, note.to_owned()))
}

// Format only plain PowerShell path lists. Keep mixed tables and diagnostics intact.
fn relative_listing(command: &str, body: String) -> String {
    let cmd = command.trim_start_matches([' ', '\t', '&']).split_whitespace().next().unwrap_or("");
    if !matches!(cmd.to_ascii_lowercase().as_str(), "get-childitem" | "gci" | "dir" | "ls") {
        return body;
    }
    let clean = no_ink(&body);
    let mut rows = clean.lines().map(str::trim_end).filter(|s| !s.is_empty()).peekable();
    if rows.peek().is_some_and(|s| s.eq_ignore_ascii_case("FullName")) {
        rows.next();
        if !rows.next().is_some_and(|s| s == "--------") { return body; }
    }
    let Some(first) = rows.next() else { return body };
    if !Path::new(first).is_absolute() || first.contains('/') { return body; }
    let Some(end) = first.rfind('\\') else { return body };
    let mut base = &first[..=end];
    let mut paths = vec![first];
    for row in rows {
        while !row.starts_with(base) {
            let Some(end) = base[..base.len()-1].rfind('\\') else { return body };
            base = &base[..=end];
        }
        paths.push(row);
    }
    if paths.len() < 2 || base.len() <= 3 || base == "\\\\" { return body; }
    let mut result = format!("Base: {base}");
    for path in paths {
        let name = &path[base.len()..];
        if name.is_empty() || name.starts_with('\\') { return body; }
        result.push('\n');
        result.push_str(name);
    }
    if result.len() < body.len() { result } else { body }
}

fn shell_model_output(body: &str) -> String {
    let text = no_ink(body);
    let original = clip(&text, MODEL_MAX);
    if text.len() < 1024 || text.contains("[tkr: compacted ") || text.contains('\0') {
        return original;
    }
    let (filtered, note) = tkr_pipe(&text).unwrap_or_else(|| (text.clone(), String::new()));
    let mut lines = filtered.trim_end().lines().peekable();
    let mut compact = String::new();
    while let Some(line) = lines.next() {
        compact.push_str(line);
        compact.push('\n');
        let mut extra = 0;
        while lines.peek() == Some(&line) { lines.next(); extra += 1; }
        if extra >= 2 && !line.trim().is_empty() {
            compact.push_str(&format!("[previous line repeated {extra} more times]\n"));
        } else {
            for _ in 0..extra { compact.push_str(line); compact.push('\n'); }
        }
    }
    if note.len() > MODEL_MAX / 2 { return original; }
    let prefix = if !note.is_empty() { format!("{note}\n") } else { String::new() };
    let candidate = format!("{prefix}{}", clip(compact.trim_end(), MODEL_MAX.saturating_sub(prefix.len()).max(256)));
    if candidate.len() + 64 >= original.len() { return original; }
    // Preserve diagnostics that were visible before filtering.
    for line in original.lines() {
        let lower = line.to_ascii_lowercase();
        if ["error", "failed", "exception", "panic", "denied", "fatal", "warning"].iter().any(|w| lower.contains(w))
            && !candidate.contains(line) { return original; }
    }
    ipc::log("info", format!("Shell output compacted from {} to {} bytes for model", original.len(), candidate.len()));
    candidate
}

#[cfg(test)]
mod shell_output_tests {
    use super::*;

    #[test]
    #[ignore = "requires LMX_TKR_EXE pointing to an installed Tokrim binary"]
    fn filters_repeated_lines_with_tokrim() {
        let input = format!("{}\nerror: missing file", "building project\n".repeat(100));
        assert!(tkr_pipe(&input).is_some());
        let output = shell_model_output(&input);
        assert!(output.contains("error: missing file"));
        assert!(output.len() < input.len());
    }

    #[cfg(windows)]
    #[test]
    fn reconstructs_nested_paths() {
        let base = "C:\\example\\extension\\";
        let paths: Vec<_> = (1..=80).map(|i| format!("{base}assets{}\\file{i}.js", i % 2)).collect();
        let raw = format!("FullName\r\n--------\r\n{}", paths.join("\r\n"));
        let result = relative_listing("Get-ChildItem -Recurse", raw.clone());
        assert!(result.len() < raw.len());
        let mut rows = result.lines();
        assert_eq!(rows.next().unwrap().strip_prefix("Base: "), Some(base));
        assert!(rows.map(|name| format!("{base}{name}")).eq(paths));
    }

    #[test]
    fn leaves_mixed_and_unrelated_output_alone() {
        let paths = "C:\\folder\\one\nC:\\folder\\two";
        assert_eq!(relative_listing("echo", paths.into()), paths);
        let mixed = format!("{paths}\nAccess denied");
        assert_eq!(relative_listing("gci", mixed.clone()), mixed);
        assert_eq!(shell_model_output("short output"), "short output");
    }
}

fn shell(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let command = need(c, "command")?.to_string();
    let dir = arg(c, "directory").map(|d| resolve(cfg, d)).unwrap_or_else(|| cfg.workspace.clone());
    if !dir.is_dir() {
        return Err(format!("the folder {} does not exist", dir.display()));
    }
    let kept = at_risk(&command, &dir);
    let mut cmd = shell_cmd(&command);
    cmd.current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("could not start the shell: {e}"))?;
    let out = Arc::new(Mutex::new(String::new()));
    let h1 = pump(child.stdout.take().unwrap(), Arc::clone(&out));
    let h2 = pump(child.stderr.take().unwrap(), Arc::clone(&out));
    if arg_bool(c, "background") {
        let id = format!("task{}", Instant::now().elapsed().as_nanos() as u64 ^ (std::process::id() as u64) ^ rand_id());
        let child = Arc::new(Mutex::new(child));
        let exit = Arc::new(Mutex::new(None));
        {
            let (child, exit, id2, cmd2) = (Arc::clone(&child), Arc::clone(&exit), id.clone(), command.clone());
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_millis(300));
                let st = child.lock().unwrap_or_else(|e| e.into_inner()).try_wait();
                if let Ok(Some(s)) = st {
                    let code = s.code().unwrap_or(-1);
                    *exit.lock().unwrap_or_else(|e| e.into_inner()) = Some(code);
                    ipc::send(&Json::obj().set("type", "task").set("task", id2.as_str()).set("command", cmd2.as_str()).set("state", "done").set("exit_code", code));
                    break;
                }
            });
        }
        tasks().lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), Bg { command: command.clone(), started: Instant::now(), output: out, child, exit });
        ipc::send(&Json::obj().set("type", "task").set("task", id.as_str()).set("command", command.as_str()).set("state", "running"));
        let _ = (h1, h2);
        return Ok(ToolOut::ok(format!("Started in the background: {}", first_line(&command)), format!("Started in the background as task {id}. Call shell with task={id} to check on it."), format!("$ {command}\n(running in the background as {id})")));
    }
    let limit = Duration::from_secs(arg_num(c, "timeout_seconds").unwrap_or(120).clamp(1, 1800) as u64);
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(s);
        }
        if t0.elapsed() > limit {
            kill_tree(&mut child);
            break None;
        }
        std::thread::sleep(Duration::from_millis(30));
    };
    let _ = h1.join();
    let _ = h2.join();
    let text = out.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let secs = t0.elapsed().as_secs_f64();
    let (code, note) = match status {
        Some(s) => (s.code().unwrap_or(-1), String::new()),
        None => (-1, format!("\n[stopped after {} seconds]", limit.as_secs())),
    };
    let note = note + &put_back(kept);
    let body = if text.trim().is_empty() { "(no output)".to_string() } else { text.trim_end().to_string() };
    let body = relative_listing(&command, body);
    let mut o = ToolOut::ok(format!("Ran {}", first_line(&command)), format!("Exit code {code}{note}\n{}", shell_model_output(&body)), format!("$ {command}\n{}\n[exit code {code} · {secs:.1}s]{note}", clip(&body, UI_MAX)));
    o.ok = code == 0;
    let low = body.to_lowercase();
    let told = ["error", "cannot", "can't", "not found", "not recognized", "denied", "exception", "failed", "no such", "invalid"].iter().any(|w| low.contains(w));
    if code > 0 && !told && !cfg.asked.is_empty() {
        o.model.push_str("\n(The command gave no error text, so it may have worked. Check the result before running it again.)");
    }
    Ok(o)
}

fn no_ink(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\u{1b}' {
            o.push(c);
            continue;
        }
        if it.peek() == Some(&'[') {
            it.next();
            for c in it.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        }
    }
    o
}

fn rand_id() -> u64 {
    let mut x = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    x % 1_000_000
}

fn first_line(s: &str) -> String {
    let l = s.lines().next().unwrap_or("").trim();
    if l.chars().count() > 80 {
        format!("{}…", l.chars().take(80).collect::<String>())
    } else if s.lines().count() > 1 {
        format!("{l} …")
    } else {
        l.to_string()
    }
}

fn bg_output(c: &ToolCall) -> Result<ToolOut, String> {
    let id = need(c, "task_id")?.trim().to_string();
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    let b = t.get(&id).ok_or(format!("there is no background task {id}"))?;
    let text = b.output.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let state = match *b.exit.lock().unwrap_or_else(|e| e.into_inner()) {
        Some(code) => format!("finished with exit code {code}"),
        None => format!("still running ({:.0}s)", b.started.elapsed().as_secs_f64()),
    };
    let body = if text.trim().is_empty() { "(no output yet)".to_string() } else { text.trim_end().to_string() };
    let command = b.command.clone();
    drop(t);
    let body = relative_listing(&command, body);
    Ok(ToolOut::ok(format!("Checked {}", first_line(&command)), format!("{id}: {state}\n{}", shell_model_output(&body)), format!("$ {}\n{}\n[{state}]", command, clip(&body, UI_MAX))))
}

pub fn stop_task(id: &str) -> bool {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    match t.get(id) {
        Some(b) => kill_tree(&mut b.child.lock().unwrap_or_else(|e| e.into_inner())),
        None => false,
    }
}

pub fn task_output(id: &str) -> Option<String> {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    let b = t.get(id)?;
    let command = b.command.clone();
    let text = b.output.lock().unwrap_or_else(|e| e.into_inner()).clone();
    drop(t);
    Some(clip(&relative_listing(&command, text), UI_MAX))
}

const SEEK: [&str; 40] = ["search", "searching", "google", "googling", "browse", "browser", "online", "internet", "web", "website", "websites", "webpage", "url", "link", "links", "source", "sources", "research", "news", "weather", "forecast", "latest", "newest", "recent", "currently", "current", "today", "tonight", "yesterday", "tomorrow", "live", "now", "nowadays", "updated", "update", "suche", "aktuell", "heute", "jetzt", "nachrichten"];
const JUDGE: [&str; 64] = ["think", "thoughts", "opinion", "should", "shall", "explain", "why", "worth", "advice", "advise", "agree", "feel", "mean", "means", "meaning", "summarize", "summarise", "summary", "shorter", "longer", "simpler", "translate", "rewrite", "rephrase", "reword", "change", "fix", "make", "write", "create", "add", "remove", "save", "turn", "put", "convert", "format", "list", "table", "thanks", "thank", "thx", "ok", "okay", "cool", "nice", "great", "good", "yes", "yeah", "yep", "no", "nope", "sure", "calculate", "imagine", "suppose", "assume", "invest", "investing", "denkst", "meinst", "warum", "danke"];
const HERE: [&str; 15] = ["it", "this", "that", "these", "those", "they", "he", "she", "you", "i", "we", "my", "your", "its", "there"];
const VERBS: [&str; 18] = ["is", "are", "was", "were", "do", "does", "did", "can", "could", "would", "will", "should", "have", "has", "what", "how", "if", "but"];

pub fn seeks(ask: &str) -> bool {
    let low = ask.to_lowercase().replace('\u{2019}', "'");
    if ["http://", "https://", "www.", "look up", "look it up", "look that up", "look this up", "look for", "find me", "find out", "check online", "right now", "this week", "this month", "this year", "how much is", "how much does", "how much are", "price of", "cost of", "prices for", "who won", "who is the", "release date", "open today", "in stock"].iter().any(|p| low.contains(p)) {
        return true;
    }
    let words: Vec<&str> = low.split(|c: char| !c.is_alphanumeric() && c != '\'').filter(|w| !w.is_empty()).collect();
    let judged = words.iter().any(|w| JUDGE.contains(w));
    let judged = judged || words.iter().take(4).any(|w| *w == "you") && words.first().map(|w| VERBS.contains(w)).unwrap_or(false);
    let sought = words.iter().enumerate().any(|(i, w)| SEEK.contains(w) && !(matches!(*w, "source" | "sources" | "current" | "update" | "live" | "now" | "today") && judged) && !(i > 0 && matches!(words[i - 1], "this" | "that" | "your" | "the") && matches!(*w, "link" | "website" | "web" | "source" | "news" | "search" | "research") && judged));
    if sought {
        return true;
    }
    let deictic = words.first().map(|w| VERBS.contains(w)).unwrap_or(false) && words.iter().skip(1).take(3).any(|w| HERE.contains(w));
    !judged && !deictic && !words.is_empty()
}

const HANDS: [&str; 44] = ["file", "files", "folder", "folders", "directory", "desktop", "save", "put", "write", "create", "make", "build", "generate", "edit", "change", "update", "fix", "add", "remove", "delete", "rename", "move", "copy", "run", "start", "install", "download", "execute", "test", "html", "page", "website", "script", "txt", "md", "pdf", "csv", "json", "app", "program", "datei", "ordner", "speichern", "speichere"];
const DEEP: [&str; 16] = ["research", "detailed", "in detail", "thorough", "in depth", "in-depth", "compare", "comparison", " vs ", "versus", "report", "article", "essay", "everything", "as much as", "several sources"];

pub fn handles(ask: &str) -> bool {
    ask.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| HANDS.contains(&w))
}

pub fn lookups(ask: &str, most: usize) -> usize {
    let low = format!(" {} ", ask.to_lowercase());
    if DEEP.iter().any(|d| low.contains(d)) {
        return most;
    }
    let count = low.split(|c: char| !c.is_alphanumeric()).filter_map(|w| w.parse::<usize>().ok()).find(|n| (2..=10).contains(n));
    count.map(|n| n + 1).unwrap_or(2).clamp(1, most.max(1))
}
