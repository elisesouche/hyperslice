import { Action, Layout } from './layout';

/**
 * How you move through W.
 * - lean: no W keys. Hold right-click and move the mouse sideways to lean your slice into W
 *   (your right direction turns toward the normal, about yourself); sidestep while leaned to travel in W.
 * - classic: Q/E slide along the normal, R/F tilt forward into W about the aimed point.
 */
export type ControlScheme = 'lean' | 'classic';
const CONTROLS_KEY = 'hyperslice.controls';

export class Input {
  /** Letters currently held (lower-cased), keyed by the code that produced them. */
  private held = new Map<string, string>();
  /** Letters / characters pressed this frame. */
  private typed = new Set<string>();
  private codesPressed = new Set<string>();
  private mdx = 0;
  private mdy = 0;
  private clicked = false;
  /** Right mouse button held (while the pointer is locked): mouse x leans instead of turning. */
  leanHeld = false;
  controls: ControlScheme = loadControls();
  readonly layout = new Layout();

  constructor(private target: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (!e.repeat) {
        this.typed.add(k);
        this.codesPressed.add(e.code);
      }
      this.held.set(e.code, k);
      this.layout.observe(e.code, e.key);
      if (e.code === 'Space') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.held.delete(e.code));
    window.addEventListener('blur', () => {
      this.held.clear();
      this.leanHeld = false;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mdx += e.movementX;
      this.mdy += e.movementY;
    });
    target.addEventListener('mousedown', (e) => {
      if (e.button === 2) {
        if (this.locked) this.leanHeld = true;
        return;
      }
      if (e.button !== 0) return;
      if (!this.locked) {
        target.requestPointerLock();
        return;
      }
      this.clicked = true;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 2) this.leanHeld = false;
    });
    window.addEventListener('contextmenu', (e) => {
      if (this.locked || e.target === target) e.preventDefault();
    });
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked) this.leanHeld = false;
    });
  }

  toggleControls(): void {
    this.controls = this.controls === 'lean' ? 'classic' : 'lean';
    try {
      localStorage.setItem(CONTROLS_KEY, this.controls);
    } catch {
      /* storage can be disabled in hardened browsers */
    }
  }

  get locked(): boolean {
    return document.pointerLockElement === this.target;
  }

  /** Is the key bound to `action` (in the current layout) held? */
  down(action: Action): boolean {
    const letter = this.layout.letter(action);
    for (const k of this.held.values()) if (k === letter) return true;
    return false;
  }

  /** Was the key bound to `action` pressed this frame? */
  consumeAction(action: Action): boolean {
    return this.typed.delete(this.layout.letter(action));
  }

  /** Physical key pressed this frame (for layout-independent keys like Space). */
  consumeCode(code: string): boolean {
    return this.codesPressed.delete(code);
  }

  /** True if any of the given characters was typed this frame. */
  consumeChar(...cs: string[]): boolean {
    let hit = false;
    for (const c of cs) hit = this.typed.delete(c) || hit;
    return hit;
  }

  consumeClick(): boolean {
    const c = this.clicked;
    this.clicked = false;
    return c;
  }

  consumeMouse(): { dx: number; dy: number } {
    const r = { dx: this.mdx, dy: this.mdy };
    this.mdx = 0;
    this.mdy = 0;
    return r;
  }

  /** Call once per frame after everything has had a chance to consume edges. */
  endFrame(): void {
    this.typed.clear();
    this.codesPressed.clear();
  }
}

function loadControls(): ControlScheme {
  try {
    return localStorage.getItem(CONTROLS_KEY) === 'classic' ? 'classic' : 'lean';
  } catch {
    return 'lean';
  }
}
