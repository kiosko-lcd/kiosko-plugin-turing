# kiosko-plugin-turing

Turing Smart Screen panels and their look-alikes as Kiosko screens: the Turing USB panels sold since 2025 (2.8″ round to 12.3″), the original Turing 3.5″ and the UsbMonitor clones, the XuanFang 3.5″ and WeAct Studio's Display FS. Kiosko paints the page; the plugin takes it to the panel.

A plugin for [Kiosko](https://github.com/kiosko-lcd/kiosko), the widget mosaic for small USB LCD panels. It brings screens, not widgets.

**Not tried on a real panel yet.** It is written from a description of the protocols (see [NOTICE](NOTICE)) and tested against fakes that follow that description. Everything below that a real panel could prove wrong is listed under [Not verified yet](#not-verified-yet).

## Panels

| Screen kind | Panels | USB id | Native size | What goes to the panel | Tested on hardware |
|---|---|---|---|---|---|
| `turing/turzx` | Turing 2.8″ round | 1cbe:0028 | 480×480 | Whole pictures, PNG or JPEG, up to 1 MB | no |
| | Turing 4.6″ | 1cbe:0046 | 320×960 | 〃 | no |
| | Turing 5.2″ | 1cbe:0050 | 720×1280 | 〃 | no |
| | Turing 8″ | 1cbe:0080 | 800×1280 | 〃 | no |
| | Turing 8.8″ (V1.1 and later, 2025 on) | 1cbe:0088 | 480×1920 | 〃 | no |
| | Turing 9.2″ | 1cbe:0092 | 462×1920 | 〃 | no |
| | Turing 12.3″ | 1cbe:0123 | 720×1920 | 〃 | no |
| `turing/rev-a` | Turing 3.5″ (serial number `USB35INCHIPS` or `USB35INCHIPSV2`), UsbMonitor 3.5″ | 1a86:5722 | 320×480 | Rectangles of what changed, RGB565 | no |
| | UsbMonitor 5″ | 1a86:5722 | 480×800 | 〃 | no |
| | UsbMonitor 7″ | 1a86:5722 | 600×1024 | 〃 | no |
| `turing/rev-b` | XuanFang 3.5″, revision B and "flagship" (serial number `2017-2-25`) | 1a86:5722 | 320×480 | 〃 | no |
| `turing/weact` | WeAct Display FS V1 3.5″ (serial number `AB…`) | 1a86:fe0c | 320×480 | 〃 | no |
| | WeAct Display FS V1 0.96″ (serial number `AD…`) | 1a86:fe0c | 80×160 | 〃 | no |

The native size is the panel's own, always portrait: a bar is a tall panel lying on its side.

**Not supported yet:**

- **Revision C**, the first Turing generation with a small Linux board inside: the 2.1″, the 2.8″ and 5″ of that time, and the **8.8″ V1.0** (2023–24), which looks like the current 8.8″ and comes with the same Windows software. It shows up as 1a86:ca21, ca50 or ca88 while asleep and as 0525:a4a7 or 1d6b:0106/0121 once awake. Its protocol is described, but with too many open questions (sleep and wake, re-enumeration, per-model pixel formats) to write it blind.
- **Revision D**, the Kipye Qiye 3.5″ (454d:4e41).
- What the panels do besides showing a picture: their own storage, videos and H.264 streams, the Turing USB panels' rotation and saved settings, WeAct's compressed bitmaps and its temperature sensor. The plugin never sends these commands.

## Install

Kiosko 0.2.17 or later (screens from plugins). In Kiosko, **Plugins → Install from npm** → `kiosko-plugin-turing`, then restart Kiosko. Or from a terminal:

```sh
npm install --prefix ~/.config/kiosko/plugins kiosko-plugin-turing
```

(macOS: `~/Library/Application Support/Kiosko/plugins`, Windows: `%APPDATA%\Kiosko\plugins`.)

It brings two native modules as optional dependencies, with prebuilt binaries for Linux, macOS and Windows: [`usb`](https://www.npmjs.com/package/usb) (libusb) for the Turing USB panels and [`serialport`](https://www.npmjs.com/package/serialport) for the others. Each is loaded only when a screen that needs it opens; if one is missing, that screen's card says so.

Then the setup for your system, below.

## Add a screen

**Screens → add a screen → Connection → From a plugin**, and the kind of panel. Or in config.json:

```json
"device": { "driver": "turing/turzx" }
```

**The screen's size must be the panel's**, the way you mount it: Kiosko turns every frame to the panel's native size. An 8.8″ bar lying on its side is a 1920×480 screen turned 90° (or 270°), a 3.5″ standing up is 320×480 not turned. When they don't match, the screen's card says so and gives the size; a serial panel shows the part that fits, a Turing USB panel nothing.

**Revision A or B?** Both are 1a86:5722, and nothing tells them apart for sure but the serial number, which some units don't have. Look at it:

```sh
ls /dev/serial/by-id/                 # usb-…_USB35INCHIPSV2-if00, usb-…_2017-2-25-if00
lsusb -v -d 1a86:5722 | grep iSerial
```

`USB35INCHIPS…` is revision A, `2017-2-25` revision B; a screen of the wrong kind leaves it alone and says which kind to use. With any other serial number, try revision A; if its card says the panel gave an unexpected answer, unplug the panel, plug it in again and use revision B. The plugin never sends anything to a panel to find out which it is: what one revision takes as a greeting, the other takes as garbage.

### Options

| Option | Kinds | |
|---|---|---|
| Model | turzx, rev-a, weact | Automatic: by the USB id (turzx), the panel's answer (rev-a) or the serial number (weact). |
| Port | rev-a, rev-b, weact | The serial port (`/dev/ttyACM0`, `/dev/serial/by-id/…`, `COM3`). Empty: the first panel of the kind. A port with another USB id is never written to. |
| Serial number | all | To pick one of several identical panels. |
| Brightness | all | 0–100 %. The original Turing 3.5″ gets hot above 50 %, so its default is 50. XuanFang units of the first variant only switch the backlight on or off. |
| Picture format | turzx | PNG (default) or JPEG. |
| Backplate light | rev-b | `#rrggbb` for the "flagship" model's LEDs; empty leaves them alone. |
| Keep-alive | turzx, advanced | Sends the last picture again after this long without a new one (20 s; 0: never). |
| Wait after each answer | turzx, advanced | How long to read away what the panel sends after answering (10 ms). |
| Stop the panel's own slideshow | turzx, advanced | When connecting (on). |
| Pixel format | weact, advanced | RGB565 (default) or BRG565, for a 0.96″ whose colours look wrong. |

## Setup

### Linux

**Turing USB panels** are opened through libusb, which needs permission for the device. A udev rule:

```sh
sudo tee /etc/udev/rules.d/60-kiosko-turing.rules <<'EOF'
SUBSYSTEM=="usb", ATTR{idVendor}=="1cbe", ATTR{idProduct}=="0028|0046|0050|0080|0088|0092|0123", MODE="0660", GROUP="plugdev", TAG+="uaccess"
EOF
sudo udevadm control --reload-rules && sudo udevadm trigger
```

then unplug the panel and plug it in again. `uaccess` gives it to whoever is logged in at the machine; for Kiosko running as a service with nobody logged in, add its user to `plugdev`. While the panel is in use the plugin detaches any kernel driver from it (normally there is none) and gives it back after.

**Serial panels** need your user in the `dialout` group (`uucp` on Arch), then logging in again:

```sh
sudo usermod -aG dialout "$USER"
```

On a Raspberry Pi 0 to 3, a full revision A picture takes about 30 s instead of 2 unless the USB bus is forced to full speed (`dwc_otg.speed=1` on the kernel command line).

### Windows

**Turing USB panels** need a WinUSB driver on the device. Whether Windows puts one on by itself, or the vendor's software does, is not known yet. If the screen's card says Windows has no WinUSB driver on it: get [Zadig](https://zadig.akeo.ie), **Options → List All Devices**, pick **TURZX1.0** (USB ID `1CBE 0088` or your model's), choose **WinUSB** and **Replace Driver** (or **Install Driver**). Leave the **USB-Daemon** (`1CBE F000`) alone. The vendor's app may not see the panel afterwards.

**Serial panels** are COM ports with the driver Windows 10 and 11 bring. Close the vendor's app first: it keeps the port, and the card says "another program has it open".

### macOS

**Turing USB panels**: libusb is reported to open this kind of device without root or a driver.

**Revisions A and B are experimental on macOS**: macOS's serial driver splits and merges USB transfers, and these panels take whatever comes as pixels, so pictures can show shifted or repeated blocks. The card says so. A way around it (writing to the panel's USB endpoint directly) is not in the plugin yet. WeAct panels have no such report either way.

## What it does on your machine

- **USB**: every 3 s it lists the USB devices (Turing USB) or the serial ports (the others) to see whether the panel is there, without opening anything. It opens only devices with its kinds' exact USB ids: 1cbe with one of the products above (never the 1cbe:f000 that comes with them), 1a86:5722 and 1a86:fe0c. Vendor 1a86 (WCH) is in countless other devices: no other id of it is touched, and a port named in the options that has another id is never written to.
- **Native code**: the `usb` and `serialport` modules.
- **Nothing else**: no network, no files.
- Kiosko runs screens from plugins in its own process, not in a process apart as it does other plugins: frames would cost a copy more on their way, and what isolation takes away (native modules, USB) is what this plugin is for. The Plugins page says so.

## How it works

**Turing USB.** Every command is a 500-byte header, encrypted with DES (the panel's own fixed key) and sent as 512 bytes; the panel answers each with 512 bytes, and whatever else it sends is read away before the next command. On connecting: hello (the firmware version goes on the screen's card), stop whatever the panel plays from its own storage, the backlight. Then whole pictures, as Kiosko paints them: PNG by default (Kiosko's are RGBA, which the 9.2″ needs), or JPEG. A PNG over the panel's 1 MB is sent as a JPEG that fits, and the card says so. The DES is the plugin's own, written from FIPS 46-3 and checked against NIST's published values: Node's OpenSSL no longer offers single DES.

**Serial panels.** They take rectangles of raw pixels. Kiosko gives the plugin RGBA frames and the box around what changed; the plugin keeps a copy of what the panel shows and cuts that box into bands of rows that really changed, so a clock in one corner and a number in the other are two small rectangles, not the whole screen. At about 0.16 MB/s a whole 3.5″ picture takes 2 s, a clock's digits a few milliseconds. Every command goes in a USB transfer of its own and its pixels follow in writes of 4 KB, each finished before the next: a command that arrives while the panel still counts pixels is taken as pixels, and everything after it goes wrong. After any error the plugin forgets what the panel shows, and the next frame goes whole.

**Plugged in and out.** The screen is paused while its panel isn't there. When it comes back it is opened again and gets the latest picture at once. After an error the panel is closed and opened again after 1 s, then 2, 4… up to 30 s, or at once when it is plugged in again.

## Not verified yet

Nothing has run on a real panel. These are the choices made where the description is unsure or silent, or where only a real panel can tell:

**Turing USB**

- The wait after each answer: 10 ms. Without it the panel stalls after a few frames; 100 ms kept one 8.8″ under 9 frames a second even with JPEG; 5 ms worked on that one.
- Keep-alive every 20 s: a similar 1920×462 panel of another brand switches off after about 60 s without traffic. Not seen on these.
- Stopping the panel's own slideshow on connecting, as the vendor's app does.
- An answer must echo the command, or the link is taken as out of step and opened again. A picture answered with anything but 200 counts as refused; the link stays. The status of other commands is not checked.
- Frames must be the panel's exact size: a smaller picture is drawn from the top and leaves the rest as it was, a bigger one nobody has described.
- The 1 MB limit, taken as 1,000,000 bytes.
- PNG by default: two people saw a band of artifacts with JPEG on the 8.8″ and 9.2″, a third saw none. Kiosko's PNG compression is not tuned for speed (the description suggests the lowest zlib level).
- The 9.2″ has an open report of noise along its right edge.
- A rumour of another encryption key on board revision V1.2, with no evidence; V1.5 uses the same.
- Whether Windows needs Zadig.

**Revision A**

- No reset command: the description's reference sends one by default, but it makes the panel re-enumerate under another port name, and on macOS left one unit ignoring pictures.
- Pixels in 4 KB writes.
- Brightness 0–100 % mapped onto the panel's inverted 255…0.
- The 5″ and 7″ UsbMonitor sizes come from the handshake answer alone; nobody has described a 7″.

**Revision B**

- Its framed answer to the greeting is required: without it nothing else is sent.
- A variant byte nobody has described: the backlight is left alone.
- The flagship's LED colour is sent twice (one report says once sometimes changes only one LED).
- 50 ms after every rectangle, as the reference does; whether it is needed is open, and it makes small updates dear.

**WeAct**

- The panel gives up on a bitmap whose pixels don't come within 500 ms, so rectangles over 32 KB go as strips, each a command of its own.
- 5 ms after each rectangle; a 300 ms fade when the backlight changes.
- The 0.96″'s pixel format is disputed between RGB565 (the vendor's app) and BRG565 (one other library): RGB565 by default, BRG565 as an option.
- Its version is read only to show it.

**All of them**

- Frames per second: at most 10 for Turing USB and WeAct, 5 for revision A, 3 for revision B.
- While the computer sleeps the panels keep showing the last picture; the plugin doesn't switch them off first.
- What happens when a panel is pulled out in the middle of a picture.

## Development

```sh
npm run check   # TypeScript
npm test        # node --test, no hardware and no native module needed
npm run build   # dist/index.js
```

The tests drive the panels through fakes of `usb` and `serialport` that act as each panel's firmware is described to: they decrypt the Turing USB commands and answer them, count the pixels a rectangle promised, refuse a command that shares a transfer with pixels, and keep the picture the panel would show, which is checked pixel for pixel. Two tests go through Kiosko itself: its device host with a Turing USB screen, and its runtime painting a page onto a revision A panel.

## License

MIT. See [NOTICE](NOTICE) for where the protocol facts come from.
