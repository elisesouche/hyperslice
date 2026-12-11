/**
 * Keyboard layout handling.
 *
 * Controls are bound to *letters* for a chosen layout rather than to physical key
 * codes, because hardened Firefox (privacy.resistFingerprinting) rewrites key events
 * to look like a US QWERTY keyboard, which breaks physical-position bindings.
 *
 * The layout is detected when the browser reports real physical codes (e.g. the key in
 * the W position types "z"), can be toggled with L (same place on both layouts), and is
 * remembered between sessions.
 *
 * `ui` (U, same place on both layouts) toggles the debug overlay (HUD, compass, help),
 * which is hidden by default; `help` (H) only hides the help panel inside that overlay.
 * `controls` (C, same place on both layouts) switches between the lean and classic schemes.
 */

export type Action =
  | 'forward' | 'back' | 'left' | 'right' | 'kata' | 'ana' | 'tiltUp' | 'tiltDown' | 'help' | 'layout' | 'ui'
  | 'controls';
export type LayoutName = 'qwerty' | 'azerty';

const BINDINGS: Record<LayoutName, Record<Action, string>> = {
  qwerty: { forward: 'w', back: 's', left: 'a', right: 'd', kata: 'q', ana: 'e', tiltUp: 'r', tiltDown: 'f', help: 'h', layout: 'l', ui: 'u', controls: 'c' },
  azerty: { forward: 'z', back: 's', left: 'q', right: 'd', kata: 'a', ana: 'e', tiltUp: 'r', tiltDown: 'f', help: 'h', layout: 'l', ui: 'u', controls: 'c' },
};

/** Physical positions whose letter differs between the two layouts: code → letter on AZERTY. */
const AZERTY_TELLS: Record<string, string> = { KeyW: 'z', KeyA: 'q', KeyQ: 'a', KeyZ: 'w', Semicolon: 'm' };
const QWERTY_TELLS: Record<string, string> = { KeyW: 'w', KeyA: 'a', KeyQ: 'q', KeyZ: 'z', Semicolon: ';' };

const STORAGE_KEY = 'hyperslice.layout';

export class Layout {
  name: LayoutName;
  /** Bumped whenever the layout changes (for the help text). */
  version = 0;

  constructor() {
    this.name = load() ?? 'qwerty';
  }

  letter(action: Action): string {
    return BINDINGS[this.name][action];
  }

  /** Feed every keydown; switches layout when the event proves which one it is. */
  observe(code: string, key: string): void {
    const k = key.toLowerCase();
    if (AZERTY_TELLS[code] === k && QWERTY_TELLS[code] !== k) this.set('azerty');
    // A QWERTY "tell" is not proof: spoofed events always look like QWERTY. Only trust it
    // once we've seen a non-spoofed mismatch somewhere, i.e. never auto-switch back.
  }

  toggle(): void {
    this.set(this.name === 'qwerty' ? 'azerty' : 'qwerty');
  }

  private set(name: LayoutName): void {
    if (name === this.name) return;
    this.name = name;
    this.version++;
    try {
      localStorage.setItem(STORAGE_KEY, name);
    } catch {
      /* storage can be disabled in hardened browsers */
    }
  }
}

function load(): LayoutName | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'azerty' || v === 'qwerty' ? v : null;
  } catch {
    return null;
  }
}
