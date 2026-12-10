<p align="center">
  <img src="assets/icon.png" alt="Levande PTZ" width="128" height="128" />
</p>

<h1 align="center">Levande PTZ</h1>

<p align="center">
  Levande Video's PTZ camera control, based on <a href="https://github.com/josephdadams/ptz-pilot">PTZ Pilot</a> by Joseph Adams.
</p>

<p align="center">
  <strong>Fly your PTZ cameras with a game controller.</strong><br />
  Proportional pan, tilt, zoom and focus over VISCA — push further, move faster.
</p>

<p align="center">
  <img alt="Platform: macOS" src="https://img.shields.io/badge/platform-macOS-lightgrey?logo=apple" />
  <img alt="Protocol: VISCA" src="https://img.shields.io/badge/protocol-VISCA-3a8dff" />
  <img alt="Electron" src="https://img.shields.io/badge/electron-44-47848f?logo=electron&logoColor=white" />
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green" />
</p>

---

<p align="center">
  <img src="docs/controller.png" alt="A controller in Levande PTZ: live stick view, output speeds and stick assignments" width="820" />
</p>

## ✨ Highlights

- 🎮 **Any controller** — Xbox, PlayStation, Switch Pro, 8BitDo and most other gamepads, over USB or Bluetooth. Even a spare **DJI drone remote** or a **SpaceMouse**.
- 🎚️ **Truly proportional** — a gentle nudge creeps, full stick flies. Deadzone, response curve and top speed are tunable per axis.
- 👥 **Several operators at once** — every controller drives its own camera, with its own stick and button assignments.
- 🔀 **Switch cameras from the controller** — bumpers and D-pad step through cameras; face buttons recall presets.
- 🛟 **Built to fail safe** — a camera stops the moment its controller goes quiet, and every stop is sent twice.
- 🧭 **Lives in the menu bar** — close the window and keep flying; reassign controllers right from the menu.
- 🔌 **Remote control** — a WebSocket API and a Companion module for status, telemetry and control.
- ⬆️ **Tells you about new versions** — published on Planen's Nedladdningar, with what changed.

---

## 🎮 Controllers

| Controller                   | Connection                        | Sticks | Buttons |
| ---------------------------- | --------------------------------- | :----: | :-----: |
| **Gamepads** (any brand)     | USB or Bluetooth, via Gamepad API |   ✅   |   ✅    |
| **Xbox controllers**         | USB or Bluetooth, direct HID      |   ✅   |   ✅    |
| **DJI RC-N1** (model RC231)  | USB-C port on the bottom          |   ✅   |    —    |
| **DJI RC Pro** (model RM510) | USB-C port, switched on           |   ✅   |    —    |
| **Magicsee R1** ring         | Bluetooth, in game mode (@ + B)   |   ✅   |   ✅    |
| **3Dconnexion SpaceMouse**   | USB, or its wireless receiver     |   ✅   |   ✅    |

- Gamepads show up once you press one of their buttons — a privacy rule of the Gamepad API.
- Xbox controllers are read directly over HID, independent of the app window. When HID has a controller, the Gamepad API's view of it is ignored, so it never drives a camera twice.
- The DJI remote reports its sticks and gimbal wheel on its bottom port, but not its buttons.
- The DJI RC Pro reports its sticks and both wheels (left wheel as `Wheel`, right wheel free to assign) on its USB-C port while it is switched on, but not its buttons. It is read straight over USB, not as a serial port.
- The Magicsee R1 connects as a keyboard, so macOS asks for **Input Monitoring** the first time; allow it, then reopen Levande PTZ. Its stick is only on or off, so movement eases in: tap to nudge, hold to build to full speed. While Levande PTZ has it, its letters don't type into other apps.
- A SpaceMouse (Compact, Wireless, Pro, Pro Wireless, SpaceNavigator, SpaceExplorer) is read directly over HID. Out of the box, tilting the cap pans and tilts, lifting or pressing it zooms, and twisting it focuses; sliding and twisting layouts are a click away. Its side buttons (Menu and Fit on a Pro) switch cameras, and a Pro's 1–4 recall presets. If 3Dconnexion's own driver (3DxWare) is running, it may still pass the SpaceMouse on to other apps; quit it if something else moves too.

Two controllers on the same camera share it: for each movement, whichever pushes harder wins.

---

## 📷 Cameras

| Protocol                      | Typical cameras                                        | Default port |
| ----------------------------- | ------------------------------------------------------ | :----------: |
| **Sony VISCA over IP** (UDP)  | Sony SRG / BRC / FR7, BirdDog, Lumens, Canon, Marshall |    52381     |
| **VISCA over UDP**, no header | PTZOptics, AVer and most generic cameras               |     1259     |
| **VISCA over TCP**            | PTZOptics and many generic cameras                     |     5678     |
| **Serial** RS-232 / RS-422    | Up to 7 cameras on a daisy chain                       |      —       |
| **Canon XC protocol** (HTTP)  | Canon CR-N / CR-X, XF605                               |      80      |
| **Hikvision ISAPI** (HTTP)    | Hikvision PTZ domes                                    |      80      |
| **Panasonic AW** (HTTP)       | Panasonic AW-HE / AW-UE                                |      80      |
| **Hanwha SUNAPI** (HTTP)      | Hanwha Vision Wisenet PTZ (XNP, QNP, PNM)              |      80      |
| **ONVIF** (HTTP)              | Hikvision, Dahua, Axis and most IP PTZ cameras         |      80      |
| **KXWell** serial or TCP      | KXWell heads, through a KT-RP8910 / KT-RP88810U panel  |      23      |

Speed profiles match each camera family's ranges, and every limit can be set by hand.

Canon's own XC protocol gives finer speed control than VISCA: pan and tilt run from 0.1°/s to 100°/s, and zoom has 128 speeds. If the camera doesn't allow guest access, enter its user name and password. Canon cameras keep presets 1–100.

Hikvision cameras always need a user name and password. Hikvision locks an account after a few failed logins, so if the camera rejects the password Levande PTZ waits before trying again (from a minute, doubling up to half an hour); saving the camera's settings tries again straight away. Presets run from 1 up to the camera's own limit (usually 256 or 300); some numbers are reserved for built-in functions on many domes, so the camera may refuse to save them. Levande PTZ talks to channel 1, so it drives a camera directly rather than through an NVR.

Panasonic AW-HE and AW-UE cameras are driven over Panasonic's own HTTP commands, with 49 speeds each way on every axis and presets 1–100. Panasonic asks for 130 ms between commands on its older models, so that is the starting send interval; newer models such as the AW-UE80 and AW-UE160 take a shorter one. A user name and password are only needed if the camera asks for them.

Hanwha Vision (Wisenet) PTZ cameras are driven over Hanwha's own SUNAPI and need a user name and password. Like Hikvision, they block logins after a few failures, so a rejected password makes Levande PTZ wait before trying again. Speeds are percent of the camera's top speed; focus moves near or far at the camera's own speed. Presets run from 1 up to the camera's limit (usually 300), and saved ones are named "Preset1", "Preset2" and so on.

ONVIF cameras need a user name and password; **Find cameras** in the camera form lists the ones that answer on the local network. Speeds are percent of the camera's top speed, and preset _N_ is the camera's preset with token _N_ (or one named _N_ or "Preset _N_"). ONVIF has no one-push focus, so Levande PTZ turns autofocus on for two seconds and then back to manual. Hikvision cameras ship with ONVIF switched off: in the camera's web page, turn on **Open Network Video Interface** under Configuration › Network › Advanced Settings › Integration Protocol, and add an ONVIF user there — the web admin login won't do.

KXWell robotic heads are driven through their control panel, from its REMOTE1 RS-232 port (9600 baud) or over IP. Give each head the address the panel knows it by, 1–255. There are 49 speeds each way on every axis and presets 1–100, but no home position or auto focus. The panel never answers, so a KXWell camera shows **No replies yet** even while it works; over IP, a closed connection still shows. Levande PTZ powers the head on when it connects, and leaves it on when it quits.

> [!NOTE]
> Sony cameras send their replies to port **52381** on the controlling computer, so Levande PTZ listens there. If another program already holds that port, cameras still move, but their status can't be shown.

<p align="center">
  <img src="docs/camera.png" alt="A camera in Levande PTZ: status, presets and connection settings" width="820" />
</p>

---

## 🕹️ Using it

1. **Add a camera** — pick its protocol, enter its address, choose a speed profile.
2. **Connect a controller** — it appears in the sidebar and starts on the camera you're looking at.
3. **Fly** — the speed tiles show exactly what's being sent.

### Stick assignments

Choose what each axis does — **pan, tilt, zoom, focus** or nothing — or pick a ready-made layout. Each axis has its own invert, deadzone, response curve and top speed.

### Buttons

| Out of the box     | Does                   |
| ------------------ | ---------------------- |
| Bumpers, D-pad ◀ ▶ | Previous / next camera |
| A · B · X · Y      | Recall presets 1–4     |
| Menu               | Home                   |
| View               | One-push autofocus     |

Any button can instead switch to a specific camera, recall any of presets 1–16, or change the focus mode.

### While live

With tally from an ATEM, the camera on program is marked **Live**. Under **Settings › While live** it can be locked while it is on program, kept from presets and Home (small moves still work), or slowed down to a top speed of your choice. Any camera can also be locked by hand with **Lock** in its view, a controller button or the API.

### Presets, scenes and pictures

A preset stored in Levande PTZ keeps a still of what the camera saw, shown on its button. The picture comes from the camera itself where its protocol has one (Panasonic, Canon, Hikvision, Hanwha, Sony's `oneshotimage.jpg`), from the address under **Picture address**, or else from the capture card while it shows that camera. **Scenes** send several cameras to their presets at once; **Multiview** shows every camera's still, a few a second, with the live one framed in red.

**Exposure and colour** in the camera view sets iris, gain, shutter, exposure mode and white balance (VISCA; Panasonic iris).

### Finding cameras and the network

**Find cameras** searches every network the Mac is on: Sony's own search (the BRC-H800's IP card and newer Sony cameras) and ONVIF, and adds a camera with its protocol picked in one click. **Network check** shows the Mac's networks, which one reaches each camera, and warns of cameras on no network, the same address twice, a panel address the Mac doesn't have, or Wi-Fi.

**Check connection** in each camera's view finds out why a camera doesn't answer: no route, macOS's Local Network permission (with a button to the setting), another program on port 52381, or a camera that doesn't answer its protocol. It checks by itself while a camera isn't responding.

### Profiles and language

**Settings › Profiles** keeps the whole setup for a place or production under a name (Rådman, Konserthuset …): cameras, panel addresses, tally inputs, scenes, pictures, the live settings and each controller's camera. The window is in Swedish or English (**Settings › Language**).

### Updates

Levande PTZ checks Planen's Nedladdningar (`planen.levandevideo.se/download/levande-ptz-mac.txt`) for a new version when it starts and every few hours, or whenever you choose **Check for Updates…** from the menu bar. A new version opens a window saying what changed; **Download** opens the DMG in the browser, and the new app is dragged to Program as the first time. **Skip This Version** stops it asking about that one.

---

## 🔌 Remote control

Levande PTZ runs a **WebSocket API** at `ws://127.0.0.1:8765`, for camera and controller status,
live movement telemetry, and control: switch cameras, reassign controllers, recall and store
presets, and move cameras. The [Companion module](https://github.com/bitfocus/companion-module-josephadams-ptzpilot)
uses it.

The port, and whether other computers may connect, are under **Settings**. See the
**[API reference](docs/api.md)**.

---

## 📺 Video to controller

Levande PTZ can send the picture from a capture card, such as an **Elgato Cam Link 4K**, to a controller with a screen, so the operator sees what they frame. Turn it on under **Settings → Video to controller**, pick the device, size, frame rate and bitrate, and open the address it shows, `rtsp://<this computer>:8554/live`, in an RTSP player such as VLC on the controller (a DJI RC Pro, a tablet).

With less delay, open `http://<this computer>:8554/` in a browser on the controller instead. Browsers offer WebCodecs only on HTTPS or localhost; where it is missing (over the network, an older browser such as the RC Pro's Firefox) the page has two modes, switched by tapping its bottom right corner: **least delay**, the default, gets each frame as a JPEG (at most 960 wide) and draws it as it arrives, which takes 10–25 Mbit/s; **less data** plays the H.264 stream as fragmented MP4 through Media Source Extensions with a small buffer that grows only if the network stutters. Where WebCodecs is there it decodes the H.264 frames itself. Tap the picture to fill the screen; `/stats` shows how playback goes in each viewer.

- The picture is encoded as H.264 in the Mac's hardware encoder and served over RTP, by UDP or within the RTSP connection (TCP). A key frame every second lets a player join or recover quickly.
- The controller has to be on a network that reaches this computer, e.g. over Wi-Fi.
- With more than one network (cameras on a cable, the controller on Wi-Fi), pick the controller's under **Network**: the stream is offered only there, and players on other networks are turned away. Each camera shows which network reaches it, beside its address in the list and under it in the camera form; that follows from its address, so a camera on no connected network says so.
- macOS asks for **Camera** access the first time, and for **Local Network** access to reach the cameras. Both belong to the app that macOS sees as responsible: started from source by a terminal or editor, that one; started with `open`, Electron itself, whose bundle carries no Local Network text, so macOS 27 blocks it without asking (`send EHOSTUNREACH`). For video from source, build a local app instead: `npm run pack:local` makes `release/mac*/Levande PTZ.app`, signed ad hoc under its own bundle id so its permissions are its own.

---

## 🛟 Safety

- A camera stops within **250 ms** of its controller going quiet: unplugged, out of range or asleep.
- Every stop is sent **twice**, and a held movement is re-sent every **500 ms**, so a dropped UDP packet can't leave a camera turning.
- Quitting stops every camera before the app exits, and so does the Mac going to sleep.
- A hardware panel that has said nothing for **10 s** while moving a camera has its camera stopped.
- Everything is written to a log (`~/Library/Application Support/Levande PTZ/logs`); **Settings › Support and backup** saves an error report (logs, settings without passwords, every camera's state) and exports, imports and restores the settings, which are backed up daily (14 days kept). A settings file that can't be read is set aside and the newest backup loaded.

---

## 🛠️ Development

```bash
npm install
npm start          # build and run
npm test           # unit and loopback tests
npm run pack:local # release/mac-arm64/Levande PTZ.app, signed ad hoc for this Mac
npm run icons      # re-render assets/*.png from the SVGs
scripts/version.sh       # the next version, yy.m.N: 26.12.1 = the first release in December 2026
scripts/publish-mac.sh   # build Levande-PTZ.dmg, publish it on Planen's Nedladdningar, tag v<version>
```

Versions follow every Levande Video project: `yy.m.N`, a git tag `v26.12.1` per release (`scripts/version.sh`). `scripts/publish-mac.sh` (commit first) builds the app with that version, puts `Levande-PTZ.dmg` on the Pi as `https://planen.levandevideo.se/download/Levande-PTZ.dmg` with `levande-ptz-mac.txt` (the version) and `levande-ptz-notes.txt` (commit subjects since the last release) beside it, then tags and pushes the tag. The app isn't signed with Apple: the first time, right-click it and choose Open.

Set `LEVANDE_PTZ_USER_DATA` to run against a separate settings folder; settings from PTZ Pilot are copied over on first start. To try the update window from source, start with `LEVANDE_PTZ_UPDATE_TEST=1 npx electron .`.

---

## 📄 License

MIT © Joseph Adams (PTZ Pilot), see [LICENSE](LICENSE). Changes for Levande Video under the same license.
