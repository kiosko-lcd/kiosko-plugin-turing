/**
 * A panel once its link is open and it said hello: what the connection
 * keeper (keeper.ts) drives, whatever the protocol.
 */
import type { DeviceFrame, Localized } from '@kiosko/sdk';

export interface Panel {
  /** Its native size: what frames should be (Kiosko turns them to it). */
  readonly width: number;
  readonly height: number;
  /** One line for the screen's card: model, where, firmware. */
  readonly description: string;
  /** Something the person should know while it is connected (the model it says it is differs from the one chosen). */
  readonly note?: Localized | null;
  /**
   * Shows a frame. Resolves with a note when it had to do something the
   * person should know about (a frame of another size, cut to fit; a PNG
   * too big for the panel, sent as JPEG). Rejects with a `PanelError`.
   */
  show(frame: DeviceFrame): Promise<Localized | null>;
  /** Backlight, 0–100 %. */
  brightness(percent: number): Promise<void>;
  /** Shows what it shows again, for a panel that may forget it. */
  refresh?(): Promise<void>;
  close(): Promise<void>;
}

/** A panel that can be opened: one per matching device plugged in. */
export interface Found {
  /** Stays the same while it stays plugged in (`bus-address`, a port's path). */
  key: string;
  /** For the card: `1cbe:0088 on 3-4`, `/dev/ttyACM0`. */
  where: string;
  open(): Promise<Panel>;
}

/** Looks for the panels of one kind of screen, as its options say. */
export interface Finder {
  /** The ones plugged in, the best match first. Rejects (a `PanelError`) when it can't look (the native module is missing). */
  find(): Promise<Found[]>;
  /** What to say when none is: "no Turing USB panel plugged in". */
  readonly lookingFor: Localized;
  /** A matching device that can't be used, and why (another revision's serial number): said while none is found. */
  readonly aside?: Localized | null;
}
