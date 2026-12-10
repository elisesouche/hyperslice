/**
 * Dynamic resolution: lowers the raymarch resolution when frames take too long and
 * raises it again when there's headroom, never above the player's chosen maximum.
 *
 * We can only see frame times (GPU timer queries are usually unavailable, especially in
 * hardened browsers), and those are capped by vsync — so "fast enough" means "hitting
 * ~60 fps". To avoid bouncing between two levels, every drop blocks raising for a
 * while, and that delay doubles each time it happens.
 */

const STEP = 0.05;
export const MIN_SCALE = 0.3;
const SLOW = 1 / 48; // drop resolution above ~21 ms per frame
const FAST = 1 / 57; // allow raising below ~17.5 ms per frame
const STORAGE_KEY = 'hyperslice.maxRenderScale';

export class DynamicResolution {
  scale: number;
  maxScale: number;
  private ema = 1 / 60;
  private cooldown = 0;
  private raiseBlockedUntil = 0;
  private blockDuration = 4;

  constructor() {
    this.maxScale = load() ?? 1;
    this.scale = Math.min(0.5, this.maxScale);
  }

  /**
   * Feed the raw frame time. Only adjusts while `active` (the view is changing): when you
   * stand still the image is being supersampled, and a resize would restart that.
   * Returns true when `scale` changed.
   */
  update(dt: number, now: number, active: boolean): boolean {
    if (dt > 0.1) return false; // a hitch or a tab switch, not representative
    this.ema += (dt - this.ema) * 0.1;
    this.cooldown -= dt;
    if (!active || this.cooldown > 0) return false;

    if (this.ema > SLOW && this.scale > MIN_SCALE + 1e-6) {
      this.scale = Math.max(MIN_SCALE, this.scale - STEP);
      this.raiseBlockedUntil = now + this.blockDuration;
      this.blockDuration = Math.min(60, this.blockDuration * 2);
      this.cooldown = 0.75;
      this.ema = 1 / 60;
      return true;
    }
    if (this.ema < FAST && this.scale + STEP <= this.maxScale + 1e-6 && now > this.raiseBlockedUntil) {
      this.scale += STEP;
      this.cooldown = 1.5;
      return true;
    }
    return false;
  }

  /** Player-set ceiling (the - / + keys). */
  changeMax(delta: number): void {
    this.maxScale = Math.max(MIN_SCALE, Math.min(1, Math.round((this.maxScale + delta) * 100) / 100));
    this.scale = Math.min(this.scale, this.maxScale);
    this.blockDuration = 4;
    this.raiseBlockedUntil = 0;
    try {
      localStorage.setItem(STORAGE_KEY, String(this.maxScale));
    } catch {
      /* storage disabled */
    }
  }
}

function load(): number | null {
  try {
    const v = Number(localStorage.getItem(STORAGE_KEY));
    return v >= MIN_SCALE && v <= 1 ? v : null;
  } catch {
    return null;
  }
}
