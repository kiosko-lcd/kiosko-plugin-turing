/**
 * Turing Smart Screen panels and their look-alikes as Kiosko screens: the
 * Turing USB generation (TURZX, 2025 on) over libusb, and the older serial
 * ones (revision A, revision B, WeAct Display FS). A clean-room
 * implementation written from a protocol description (see NOTICE): none of
 * this has been tried on a real panel yet.
 *
 * The plugin brings screens only, no widgets: a screen whose device is
 * `turing/turzx`, `turing/rev-a`, `turing/rev-b` or `turing/weact` sends its
 * frames to the panel.
 */
import { definePlugin } from '@kiosko/sdk';
import { makeDevices } from './devices.ts';
import { L, LANGUAGES } from './i18n.ts';
import { VERSION } from './version.ts';

export { makeDevices, parseLed, revADevice, revBDevice, turzxDevice, weactDevice, type DeviceDeps } from './devices.ts';

export default definePlugin({
  id: 'turing',
  name: L('Turing screens', 'Pantallas Turing', 'Turing-Displays', 'Turing 屏幕', 'Turing 螢幕'),
  version: VERSION,
  description: L(
    'Turing Smart Screen panels and look-alikes as Kiosko screens: the Turing USB panels from 2025 on (2.8″ round to 12.3″, 1cbe), the Turing 3.5″ and UsbMonitor (revision A), the XuanFang 3.5″ (revision B) and WeAct Display FS (3.5″, 0.96″). Not tried on real panels yet.',
    'Pantallas Turing Smart Screen y parecidas como pantallas de Kiosko: las Turing USB desde 2025 (de 2,8″ redonda a 12,3″, 1cbe), la Turing 3.5″ y UsbMonitor (revisión A), la XuanFang 3.5″ (revisión B) y WeAct Display FS (3,5″, 0,96″). Aún sin probar en pantallas reales.',
    'Turing-Smart-Screen-Displays und Nachbauten als Kiosko-Bildschirme: die Turing-USB-Displays ab 2025 (2,8″ rund bis 12,3″, 1cbe), das Turing 3.5″ und UsbMonitor (Revision A), das XuanFang 3.5″ (Revision B) und WeAct Display FS (3,5″, 0,96″). Noch nicht an echten Displays erprobt.',
    '将 Turing Smart Screen 及同类屏幕用作 Kiosko 屏幕：2025 年起的 Turing USB 屏幕（2.8″ 圆屏到 12.3″，1cbe）、Turing 3.5″ 和 UsbMonitor（A 版）、XuanFang 3.5″（B 版）以及 WeAct Display FS（3.5″、0.96″）。尚未在真实屏幕上测试。',
    '將 Turing Smart Screen 及同類螢幕用作 Kiosko 螢幕：2025 年起的 Turing USB 螢幕（2.8″ 圓形到 12.3″，1cbe）、Turing 3.5″ 和 UsbMonitor（A 版）、XuanFang 3.5″（B 版）以及 WeAct Display FS（3.5″、0.96″）。尚未在真實螢幕上測試。',
  ),
  author: 'Loksly',
  license: 'MIT',
  homepage: 'https://github.com/kiosko-lcd/kiosko-plugin-turing#readme',
  repository: 'https://github.com/kiosko-lcd/kiosko-plugin-turing',
  icon: 'monitor',
  sdk: '^0.2.17',
  requires: ['devices'],
  platforms: ['linux', 'darwin', 'win32'],
  languages: LANGUAGES,
  category: 'system',
  // Its screens, and what they touch: USB devices through libusb, serial ports, and the two native addons that do it.
  permissions: { screens: ['turzx', 'rev-a', 'rev-b', 'weact'], devices: ['usb', 'serial', 'native'] },
  devices: makeDevices(),
});
