import { Action, Layout } from './layout';

export class Input {
  /** Letters currently held (lower-cased), keyed by the code that produced them. */
  private held = new Map<string, string>();
  /** Letters / characters pressed this frame. */
  private typed = new Set<string>();
  private codesPressed = new Set<string>();
  private mdx = 0;
  private mdy = 0;
  private clicked = false;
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
    window.addEventListener('blur', () => this.held.clear());
    window.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mdx += e.movementX;
      this.mdy += e.movementY;
    });
    target.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (!this.locked) {
        target.requestPointerLock();
        return;
      }
      this.clicked = true;
    });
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
