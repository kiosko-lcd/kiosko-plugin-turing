/**
 * The kinds of screen the plugin brings, one per protocol, each with its
 * options and what it can show:
 *
 *   - `turzx`: the Turing USB panels (2025 on) over libusb, whole PNG or JPEG
 *     pictures;
 *   - `rev-a`, `rev-b`, `weact`: the serial panels, raw pixels, only what
 *     changed (`partial`).
 *
 * Revisions A and B share a USB id and nothing tells them apart for sure
 * but a serial number some units don't have: they are two kinds of screen,
 * and the person picks one. Nothing is sent to a panel to find out.
 *
 * Every screen is kept connected by a Keeper (keeper.ts): it says whether
 * its panel is plugged in, opens it, and after an error tries again.
 */
import { defineDevice, t, type DeviceContext, type DeviceDefinition, type DeviceHandle, type Localized } from '@kiosko/sdk';
import { L, join } from './i18n.ts';
import { REV_A, REV_B, WEACT, serialFinder, turzxFinder, type Deps } from './finders.ts';
import { Keeper, type KeeperOptions } from './keeper.ts';
import { REV_A_MODELS, REV_B_SIZE, TURZX_MODELS, WEACT_MODELS, weactModelBySerial } from './models.ts';
import type { Finder, Panel } from './panels/panel.ts';
import { RevAPanel, RevBPanel, WeActPanel } from './panels/raw.ts';
import { TurzxPanel, pngToJpeg } from './panels/turzx.ts';
import type { PixelOrder } from './pixels.ts';
import { MAX_IMAGE_BYTES } from './protocol/turzx.ts';
import { SerialLink, loadSerialport } from './transport/serial.ts';
import { PanelError } from './transport/transport.ts';
import { UsbBulk } from './transport/usb.ts';

/** Besides the native modules: the keeper's timing (tests), and how a PNG too big for a Turing USB panel becomes a JPEG. */
export interface DeviceDeps extends Deps {
  keeper?: Partial<Pick<KeeperOptions, 'pollMs' | 'retryMs' | 'now'>>;
  toJpeg?: (png: Buffer, maxBytes: number) => Promise<Buffer>;
}

/* ---------- options shared by the kinds ---------- */

const AUTO = L('Automatic', 'Automático', 'Automatisch', '自动', '自動');

const brightness = (value: number, help: Localized = L('The backlight, 0–100 %.', 'La retroiluminación, 0–100 %.', 'Die Hintergrundbeleuchtung, 0–100 %.', '背光亮度，0–100%。', '背光亮度，0–100%。')) =>
  t.integer({ min: 0, max: 100, default: value, unit: '%', slider: true, label: L('Brightness', 'Brillo', 'Helligkeit', '亮度', '亮度'), help });

const serial = () =>
  t.string({
    advanced: true,
    label: L('Serial number', 'Número de serie', 'Seriennummer', '序列号', '序號'),
    help: L(
      'Only the panel with this USB serial number, to tell several apart. Empty: the first one found.',
      'Solo la pantalla con este número de serie USB, para distinguir varias. Vacío: la primera que se encuentre.',
      'Nur das Display mit dieser USB-Seriennummer, um mehrere zu unterscheiden. Leer: das erste gefundene.',
      '只使用具有此 USB 序列号的屏幕，用于区分多块屏幕。留空：使用找到的第一块。',
      '只使用具有此 USB 序號的螢幕，用於區分多塊螢幕。留空：使用找到的第一塊。',
    ),
  });

const port = () =>
  t.string({
    risk: 'path',
    format: 'path',
    placeholder: '/dev/ttyACM0',
    label: L('Port', 'Puerto', 'Anschluss', '端口', '連接埠'),
    help: L(
      'The serial port: ttyACM0, a name under serial/by-id, COM3. Empty: the first panel of this kind found. It must have this kind’s USB id: nothing is sent to other devices.',
      'El puerto serie: ttyACM0, un nombre de serial/by-id, COM3. Vacío: la primera pantalla de este tipo que se encuentre. Debe tener el id USB de este tipo: a otros dispositivos no se les envía nada.',
      'Der serielle Anschluss: ttyACM0, ein Name unter serial/by-id, COM3. Leer: das erste gefundene Display dieser Art. Er muss die USB-ID dieser Art haben: an andere Geräte wird nichts gesendet.',
      '串口：ttyACM0、serial/by-id 下的名称或 COM3。留空：使用找到的第一块此类屏幕。它必须具有此类屏幕的 USB ID：不会向其他设备发送任何数据。',
      '序列埠：ttyACM0、serial/by-id 下的名稱或 COM3。留空：使用找到的第一塊此類螢幕。它必須具有此類螢幕的 USB ID：不會向其他裝置傳送任何資料。',
    ),
  });

/** Kept connected by a Keeper; what Kiosko calls goes to it. */
function kept(ctx: DeviceContext<unknown>, finder: Finder, o: Omit<KeeperOptions, 'pollMs' | 'retryMs' | 'now'>, deps: DeviceDeps): DeviceHandle {
  const keeper = new Keeper(ctx, finder, { ...o, ...deps.keeper }).start();
  return {
    send: (frame) => keeper.send(frame),
    setDim: (level) => void keeper.setDim(level),
    close: () => keeper.close(),
  };
}

/** A serial port opened for one panel, closed again if the panel doesn't take to it. */
async function onSerial<T extends Panel>(deps: Deps, path: string, make: (link: SerialLink) => Promise<T>): Promise<T> {
  const mod = await (deps.loadSerialport ?? loadSerialport)();
  const link = await SerialLink.open(mod, path, { platform: deps.platform ?? process.platform });
  try {
    return await make(link);
  } catch (err) {
    await link.close();
    throw err;
  }
}

/** macOS's serial driver splits and merges USB transfers, which these panels take as pixels. */
const macNote = (platform: NodeJS.Platform): Localized | null =>
  platform === 'darwin'
    ? {
        en: 'on macOS these panels are known to show shifted or repeated blocks: experimental here (see the README)',
        es: 'en macOS estas pantallas muestran a veces bloques desplazados o repetidos: experimental aquí (mira el README)',
      }
    : null;

/* ---------- Turing USB ---------- */

const turzxOptions = t.object({
  model: t.enum(['auto', ...TURZX_MODELS.map((m) => m.id)], {
    default: 'auto',
    label: L('Model', 'Modelo', 'Modell', '型号', '型號'),
    help: L(
      'Which panel. Automatic: the one its USB id says; a model: only a panel of that model.',
      'Qué pantalla. Automático: la que diga su id USB; un modelo: solo una pantalla de ese modelo.',
      'Welches Display. Automatisch: das, was seine USB-ID sagt; ein Modell: nur ein Display dieses Modells.',
      '哪块屏幕。自动：按其 USB ID 判断；选择型号：只使用该型号的屏幕。',
      '哪塊螢幕。自動：依其 USB ID 判斷；選擇型號：只使用該型號的螢幕。',
    ),
    labels: { auto: AUTO, ...Object.fromEntries(TURZX_MODELS.map((m) => [m.id, `${m.id}″ (${m.width}×${m.height})`])) },
  }),
  serial: serial(),
  brightness: brightness(80),
  format: t.enum(['png', 'jpeg'], {
    default: 'png',
    label: L('Picture format', 'Formato de imagen', 'Bildformat', '图像格式', '影像格式'),
    help: L(
      'PNG: exact, bigger (a busy page over 1 MB goes as JPEG). JPEG: smaller and faster, but some panels have shown a band of artifacts with it.',
      'PNG: exacta y más grande (una página muy cargada de más de 1 MB va como JPEG). JPEG: más pequeña y rápida, pero algunas pantallas han mostrado con ella una franja de artefactos.',
      'PNG: exakt, größer (eine volle Seite über 1 MB geht als JPEG). JPEG: kleiner und schneller, aber manche Displays zeigten damit einen Streifen mit Artefakten.',
      'PNG：无损，文件较大（超过 1 MB 的复杂页面会改用 JPEG 发送）。JPEG：更小更快，但有些屏幕用它时出现过一条伪影带。',
      'PNG：無損，檔案較大（超過 1 MB 的複雜頁面會改用 JPEG 傳送）。JPEG：更小更快，但有些螢幕用它時出現過一條雜訊帶。',
    ),
    labels: { png: 'PNG', jpeg: 'JPEG' },
  }),
  keepaliveMs: t.duration({
    default: 20_000,
    max: 600_000,
    advanced: true,
    label: L('Keep-alive', 'Mantener activa', 'Wachhalten', '保持唤醒', '保持喚醒'),
    help: L(
      'Sends the last picture again after this long without a new one, for panels that switch off when nothing comes. 0: never.',
      'Vuelve a enviar la última imagen tras este tiempo sin una nueva, para las pantallas que se apagan cuando no reciben nada. 0: nunca.',
      'Sendet das letzte Bild erneut, wenn so lange kein neues kam, für Displays, die sich ohne Daten abschalten. 0: nie.',
      '在这么长时间没有新画面后重新发送上一张画面，适用于收不到数据就会关闭的屏幕。0：从不。',
      '在這麼長時間沒有新畫面後重新傳送上一張畫面，適用於收不到資料就會關閉的螢幕。0：從不。',
    ),
  }),
  drainMs: t.integer({
    min: 1,
    max: 200,
    default: 10,
    unit: 'ms',
    advanced: true,
    label: L('Wait after each answer', 'Espera tras cada respuesta', 'Wartezeit nach jeder Antwort', '每次应答后的等待', '每次回應後的等待'),
    help: L(
      'How long to read away what the panel sends after answering a command. Too short and some panels stall; longer caps the frame rate.',
      'Cuánto tiempo se lee lo que la pantalla envía tras responder a una orden. Si es muy corto, algunas se atascan; más largo limita los fotogramas por segundo.',
      'Wie lange gelesen wird, was das Display nach einer Antwort noch sendet. Zu kurz und manche Displays bleiben hängen; länger begrenzt die Bildrate.',
      '屏幕应答命令后，继续读取其后续数据的时长。太短会让某些屏幕卡住；太长会限制帧率。',
      '螢幕回應命令後，繼續讀取其後續資料的時長。太短會讓某些螢幕卡住；太長會限制幀率。',
    ),
  }),
  stopPlayback: t.boolean({
    default: true,
    advanced: true,
    label: L('Stop the panel’s own slideshow', 'Detener la presentación propia de la pantalla', 'Eigene Diashow des Displays anhalten', '停止屏幕自带的播放', '停止螢幕內建的播放'),
    help: L(
      'When connecting, stops pictures or videos the panel plays from its own storage, as the vendor’s app does.',
      'Al conectar, detiene las imágenes o vídeos que la pantalla reproduce desde su propia memoria, como hace la aplicación del fabricante.',
      'Beim Verbinden werden Bilder oder Videos angehalten, die das Display aus seinem eigenen Speicher abspielt, wie es die App des Herstellers tut.',
      '连接时停止屏幕从自身存储播放的图片或视频，与厂商应用的做法相同。',
      '連線時停止螢幕從自身儲存空間播放的圖片或影片，與廠商應用程式的做法相同。',
    ),
  }),
});

export function turzxDevice(deps: DeviceDeps = {}): DeviceDefinition<typeof turzxOptions> {
  return defineDevice({
    id: 'turzx',
    name: L('Turing USB panel (2025 on)', 'Pantalla Turing USB (desde 2025)', 'Turing-USB-Display (ab 2025)', 'Turing USB 屏幕（2025 年起）', 'Turing USB 螢幕（2025 年起）'),
    description: L(
      'The current Turing (TURZX) panels on USB: 2.8″ round, 4.6″, 5.2″, 8″, 8.8″, 9.2″ and 12.3″ (USB id 1cbe). Whole pictures, up to 1 MB each. Needs access through libusb: a udev rule on Linux, the WinUSB driver on Windows (see the README).',
      'Las pantallas Turing (TURZX) actuales por USB: 2,8″ redonda, 4,6″, 5,2″, 8″, 8,8″, 9,2″ y 12,3″ (id USB 1cbe). Imágenes enteras, de hasta 1 MB cada una. Necesita acceso por libusb: una regla de udev en Linux, el controlador WinUSB en Windows (mira el README).',
      'Die aktuellen Turing-Displays (TURZX) über USB: 2,8″ rund, 4,6″, 5,2″, 8″, 8,8″, 9,2″ und 12,3″ (USB-ID 1cbe). Ganze Bilder, je bis zu 1 MB. Braucht Zugriff über libusb: eine udev-Regel unter Linux, den WinUSB-Treiber unter Windows (siehe README).',
      '当前的 Turing（TURZX）USB 屏幕：2.8″ 圆屏、4.6″、5.2″、8″、8.8″、9.2″ 和 12.3″（USB ID 1cbe）。整幅画面，每幅最多 1 MB。需要通过 libusb 访问：Linux 上需要 udev 规则，Windows 上需要 WinUSB 驱动（见 README）。',
      '目前的 Turing（TURZX）USB 螢幕：2.8″ 圓形、4.6″、5.2″、8″、8.8″、9.2″ 和 12.3″（USB ID 1cbe）。整幅畫面，每幅最多 1 MB。需要透過 libusb 存取：Linux 上需要 udev 規則，Windows 上需要 WinUSB 驅動程式（見 README）。',
    ),
    icon: 'usb',
    options: turzxOptions,
    // Whole pictures only; Kiosko re-encodes a JPEG over the limit, and the panel turns a PNG over it into a JPEG.
    // 10 frames a second: the top of what a page of widgets needs, far under what the 8.8″ was seen to take.
    capabilities: (o) => ({ formats: o.format === 'jpeg' ? ['jpeg', 'png'] : ['png', 'jpeg'], maxBytes: MAX_IMAGE_BYTES, maxFps: 10, presence: true }),
    open(ctx) {
      const o = ctx.options;
      const finder = turzxFinder(
        o,
        async (device, model, where) => {
          const link = await UsbBulk.open(device, { iface: 0, platform: deps.platform ?? process.platform });
          const panel = new TurzxPanel(link, { model, where, drainMs: o.drainMs, stopPlayback: o.stopPlayback, toJpeg: deps.toJpeg ?? pngToJpeg });
          try {
            await panel.start();
          } catch (err) {
            await link.close();
            throw err;
          }
          return panel;
        },
        deps,
      );
      return kept(ctx as DeviceContext<unknown>, finder, { link: 'usb', brightness: o.brightness, keepaliveMs: o.keepaliveMs }, deps);
    },
  });
}

/* ---------- revision A ---------- */

const revAOptions = t.object({
  model: t.enum(['auto', ...REV_A_MODELS.map((m) => m.id)], {
    default: 'auto',
    label: L('Model', 'Modelo', 'Modell', '型号', '型號'),
    help: L(
      'Which size. Automatic: the one the panel says (the genuine Turing 3.5″ says nothing, and is taken as 3.5″).',
      'Qué tamaño. Automático: el que diga la pantalla (la Turing 3.5″ original no dice nada y se toma como 3,5″).',
      'Welche Größe. Automatisch: die, die das Display meldet (das originale Turing 3.5″ meldet nichts und gilt als 3,5″).',
      '哪种尺寸。自动：按屏幕报告的尺寸（原装 Turing 3.5″ 不报告，按 3.5″ 处理）。',
      '哪種尺寸。自動：依螢幕回報的尺寸（原裝 Turing 3.5″ 不回報，按 3.5″ 處理）。',
    ),
    labels: { auto: AUTO, ...Object.fromEntries(REV_A_MODELS.map((m) => [m.id, `${m.id}″ (${m.width}×${m.height})`])) },
  }),
  port: port(),
  serial: serial(),
  brightness: brightness(
    50,
    L(
      'The backlight, 0–100 %. Above 50 % the genuine Turing 3.5″ gets hot.',
      'La retroiluminación, 0–100 %. Por encima del 50 % la Turing 3.5″ original se calienta.',
      'Die Hintergrundbeleuchtung, 0–100 %. Über 50 % wird das originale Turing 3.5″ heiß.',
      '背光亮度，0–100%。超过 50% 时原装 Turing 3.5″ 会发烫。',
      '背光亮度，0–100%。超過 50% 時原裝 Turing 3.5″ 會發燙。',
    ),
  ),
});

export function revADevice(deps: DeviceDeps = {}): DeviceDefinition<typeof revAOptions> {
  return defineDevice({
    id: 'rev-a',
    name: L('Turing 3.5″ / UsbMonitor (revision A)', 'Turing 3.5″ / UsbMonitor (revisión A)', 'Turing 3.5″ / UsbMonitor (Revision A)', 'Turing 3.5″ / UsbMonitor（A 版）', 'Turing 3.5″ / UsbMonitor（A 版）'),
    description: L(
      'The original Turing Smart Screen 3.5″ and its UsbMonitor look-alikes (3.5″, 5″, 7″): a serial port with USB id 1a86:5722. Only what changes is sent. Revision B has the same id: a serial number USB35INCHIPS says it is this one; with another, try this kind first.',
      'La Turing Smart Screen 3.5″ original y sus parecidas UsbMonitor (3,5″, 5″, 7″): un puerto serie con id USB 1a86:5722. Solo se envía lo que cambia. La revisión B tiene el mismo id: un número de serie USB35INCHIPS dice que es esta; con otro, prueba primero este tipo.',
      'Das originale Turing Smart Screen 3.5″ und seine UsbMonitor-Nachbauten (3,5″, 5″, 7″): ein serieller Anschluss mit USB-ID 1a86:5722. Nur Änderungen werden gesendet. Revision B hat dieselbe ID: die Seriennummer USB35INCHIPS zeigt, dass es diese ist; bei einer anderen zuerst diese Art probieren.',
      '原版 Turing Smart Screen 3.5″ 及其 UsbMonitor 仿制品（3.5″、5″、7″）：USB ID 为 1a86:5722 的串口。只发送变化的部分。B 版使用相同的 ID：序列号 USB35INCHIPS 表示是这一款；若是其他序列号，先试这一类。',
      '原版 Turing Smart Screen 3.5″ 及其 UsbMonitor 仿製品（3.5″、5″、7″）：USB ID 為 1a86:5722 的序列埠。只傳送變化的部分。B 版使用相同的 ID：序號 USB35INCHIPS 表示是這一款；若是其他序號，先試這一類。',
    ),
    icon: 'monitor',
    options: revAOptions,
    // About 0.16 MB/s: a whole picture takes 2 s, a clock's digits a few ms.
    capabilities: { formats: ['rgba'], partial: true, presence: true, maxFps: 5 },
    open(ctx) {
      const o = ctx.options;
      const platform = deps.platform ?? process.platform;
      const finder = serialFinder(
        REV_A,
        o,
        (p) =>
          onSerial(deps, p.path, async (link) => {
            const panel = await RevAPanel.open(link, { models: REV_A_MODELS, chosen: o.model, where: p.path, brightness: o.brightness });
            const mac = macNote(platform);
            if (mac) panel.note = join(panel.note, mac);
            return panel;
          }),
        deps,
      );
      return kept(ctx as DeviceContext<unknown>, finder, { link: 'serial', brightness: o.brightness }, deps);
    },
  });
}

/* ---------- revision B ---------- */

const revBOptions = t.object({
  port: port(),
  serial: serial(),
  brightness: brightness(
    80,
    L(
      'The backlight, 0–100 %. Some units only turn it on or off: any value above 0 is full.',
      'La retroiluminación, 0–100 %. Algunas unidades solo la encienden o apagan: cualquier valor por encima de 0 es el máximo.',
      'Die Hintergrundbeleuchtung, 0–100 %. Manche Geräte schalten sie nur ein oder aus: jeder Wert über 0 ist volle Helligkeit.',
      '背光亮度，0–100%。部分设备只能开或关：大于 0 的值都按最亮处理。',
      '背光亮度，0–100%。部分裝置只能開或關：大於 0 的值都按最亮處理。',
    ),
  ),
  ledColor: t.string({
    placeholder: '#ff8000',
    label: L('Backplate light', 'Luz de la trasera', 'Rückseitenbeleuchtung', '背板灯光', '背板燈光'),
    help: L(
      'The colour of the backplate LEDs of the “flagship” model, as #rrggbb. Empty: left as they are.',
      'El color de los LED de la trasera del modelo «flagship», como #rrggbb. Vacío: se dejan como están.',
      'Die Farbe der LEDs auf der Rückseite des „Flagship“-Modells, als #rrggbb. Leer: bleiben, wie sie sind.',
      '“旗舰”款背板 LED 的颜色，格式为 #rrggbb。留空：保持不变。',
      '「旗艦」款背板 LED 的顏色，格式為 #rrggbb。留空：保持不變。',
    ),
  }),
});

/** `#rrggbb` (or `rrggbb`) as its three bytes; null when empty or not a colour. */
export function parseLed(s: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(s.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

export function revBDevice(deps: DeviceDeps = {}): DeviceDefinition<typeof revBOptions> {
  return defineDevice({
    id: 'rev-b',
    name: L('XuanFang 3.5″ (revision B)', 'XuanFang 3.5″ (revisión B)', 'XuanFang 3.5″ (Revision B)', 'XuanFang 3.5″（B 版）', 'XuanFang 3.5″（B 版）'),
    description: L(
      'The XuanFang 3.5″, revision B and “flagship” (with a lit backplate): a serial port with USB id 1a86:5722 and serial number 2017-2-25. Only what changes is sent.',
      'La XuanFang 3.5″, revisión B y «flagship» (con la trasera iluminada): un puerto serie con id USB 1a86:5722 y número de serie 2017-2-25. Solo se envía lo que cambia.',
      'Das XuanFang 3.5″, Revision B und „Flagship“ (mit beleuchteter Rückseite): ein serieller Anschluss mit USB-ID 1a86:5722 und Seriennummer 2017-2-25. Nur Änderungen werden gesendet.',
      'XuanFang 3.5″，B 版和“旗舰”款（背板带灯）：USB ID 为 1a86:5722、序列号为 2017-2-25 的串口。只发送变化的部分。',
      'XuanFang 3.5″，B 版和「旗艦」款（背板帶燈）：USB ID 為 1a86:5722、序號為 2017-2-25 的序列埠。只傳送變化的部分。',
    ),
    icon: 'monitor',
    options: revBOptions,
    // Like revision A, with a pause of 50 ms after every rectangle.
    capabilities: { formats: ['rgba'], partial: true, presence: true, maxFps: 3 },
    open(ctx) {
      const o = ctx.options;
      const platform = deps.platform ?? process.platform;
      const led = parseLed(o.ledColor);
      const badLed: Localized | null =
        o.ledColor.trim() && !led ? { en: `the backplate light "${o.ledColor}" is not #rrggbb: left as it is`, es: `la luz de la trasera «${o.ledColor}» no es #rrggbb: se deja como está` } : null;
      const finder = serialFinder(
        REV_B,
        o,
        (p) =>
          onSerial(deps, p.path, async (link) => {
            const panel = await RevBPanel.open(link, { size: REV_B_SIZE, where: p.path, brightness: o.brightness, led });
            const notes = [panel.note, badLed, macNote(platform)].filter((n): n is Localized => !!n);
            if (notes.length) panel.note = join(...notes);
            return panel;
          }),
        deps,
      );
      return kept(ctx as DeviceContext<unknown>, finder, { link: 'serial', brightness: o.brightness }, deps);
    },
  });
}

/* ---------- WeAct Display FS V1 ---------- */

const weactOptions = t.object({
  model: t.enum(['auto', ...WEACT_MODELS.map((m) => m.id)], {
    default: 'auto',
    label: L('Model', 'Modelo', 'Modell', '型号', '型號'),
    help: L(
      'Which one. Automatic: by its serial number (AB… the 3.5″, AD… the 0.96″).',
      'Cuál. Automático: por su número de serie (AB… la 3,5″, AD… la 0,96″).',
      'Welches. Automatisch: nach der Seriennummer (AB… das 3,5″, AD… das 0,96″).',
      '哪一款。自动：按序列号判断（AB… 为 3.5″，AD… 为 0.96″）。',
      '哪一款。自動：依序號判斷（AB… 為 3.5″，AD… 為 0.96″）。',
    ),
    labels: { auto: AUTO, ...Object.fromEntries(WEACT_MODELS.map((m) => [m.id, `${m.id}″ (${m.width}×${m.height})`])) },
  }),
  port: port(),
  serial: serial(),
  brightness: brightness(80),
  pixelFormat: t.enum(['auto', 'rgb565le', 'brg565be'], {
    default: 'auto',
    advanced: true,
    label: L('Pixel format', 'Formato de píxel', 'Pixelformat', '像素格式', '像素格式'),
    help: L(
      'How colours are packed. Automatic: RGB565, as the vendor’s app sends them. If colours look wrong on a 0.96″, try BRG565.',
      'Cómo se empaquetan los colores. Automático: RGB565, como los envía la aplicación del fabricante. Si en una 0,96″ los colores salen mal, prueba BRG565.',
      'Wie die Farben gepackt werden. Automatisch: RGB565, wie die App des Herstellers sie sendet. Sehen die Farben auf einem 0,96″ falsch aus, BRG565 probieren.',
      '颜色的打包方式。自动：RGB565，与厂商应用发送的一致。如果 0.96″ 上颜色不对，试试 BRG565。',
      '顏色的打包方式。自動：RGB565，與廠商應用程式傳送的一致。如果 0.96″ 上顏色不對，試試 BRG565。',
    ),
    labels: { auto: AUTO, rgb565le: 'RGB565', brg565be: 'BRG565' },
  }),
});

export function weactDevice(deps: DeviceDeps = {}): DeviceDefinition<typeof weactOptions> {
  return defineDevice({
    id: 'weact',
    name: L('WeAct Display FS', 'WeAct Display FS', 'WeAct Display FS', 'WeAct Display FS', 'WeAct Display FS'),
    description: L(
      'WeAct Studio’s Display FS V1, 3.5″ and 0.96″: a serial port with USB id 1a86:fe0c. Only what changes is sent.',
      'La Display FS V1 de WeAct Studio, de 3,5″ y 0,96″: un puerto serie con id USB 1a86:fe0c. Solo se envía lo que cambia.',
      'Das Display FS V1 von WeAct Studio, 3,5″ und 0,96″: ein serieller Anschluss mit USB-ID 1a86:fe0c. Nur Änderungen werden gesendet.',
      'WeAct Studio 的 Display FS V1，3.5″ 和 0.96″：USB ID 为 1a86:fe0c 的串口。只发送变化的部分。',
      'WeAct Studio 的 Display FS V1，3.5″ 和 0.96″：USB ID 為 1a86:fe0c 的序列埠。只傳送變化的部分。',
    ),
    icon: 'monitor',
    options: weactOptions,
    capabilities: { formats: ['rgba'], partial: true, presence: true, maxFps: 10 },
    open(ctx) {
      const o = ctx.options;
      const order: PixelOrder = o.pixelFormat === 'auto' ? 'rgb565le' : o.pixelFormat;
      const finder = serialFinder(
        WEACT,
        o,
        async (p) => {
          const said = weactModelBySerial(p.serialNumber);
          const size = o.model === 'auto' ? said : WEACT_MODELS.find((m) => m.id === o.model);
          if (!size) {
            throw new PanelError(`cannot tell which WeAct panel this is from its serial number (${p.serialNumber ?? 'none'})`, 'other', {
              hint: { en: 'choose the model in the screen’s options', es: 'elige el modelo en las opciones de la pantalla' },
            });
          }
          return onSerial(deps, p.path, async (link) => {
            const panel = await WeActPanel.open(link, { size, where: p.path, brightness: o.brightness, order });
            if (said && said !== size) panel.note = { en: `its serial number says it is a ${said.name}; using ${size.name} as chosen`, es: `su número de serie dice que es una ${said.name}; se usa ${size.name}, como se eligió` };
            return panel;
          });
        },
        deps,
      );
      return kept(ctx as DeviceContext<unknown>, finder, { link: 'serial', brightness: o.brightness }, deps);
    },
  });
}

/** All four, with these dependencies (the real native modules by default). */
export const makeDevices = (deps: DeviceDeps = {}) => [turzxDevice(deps), revADevice(deps), revBDevice(deps), weactDevice(deps)];
