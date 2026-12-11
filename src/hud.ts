import { Game } from './game';
import { Action } from './layout';
import { Input } from './input';
import { LEVELS } from './level';
import { dist4, sliceAngle } from './math4d';
import { BODY } from './sdf';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * On-screen UI. By default the player sees only the world, the crosshair and (when not
 * playing) the full menu / death / win screen. The debug overlay — status line, time bar,
 * slice compass, controls help — is toggled with the `ui` key (U).
 *
 * Slice compass: where every enemy sits relative to *your* hyperplane.
 *   x axis — signed offset along your normal (kata −W … ana +W)
 *   y axis — angle between their slice and yours (bottom: aligned, top: 90°)
 * Bottom-centre means "right here, fully visible".
 */
export class Hud {
  private info = $<HTMLDivElement>('info');
  private timeFill = $<HTMLDivElement>('time-fill');
  private message = $<HTMLDivElement>('message');
  private compass = $<HTMLCanvasElement>('compass');
  private ctx = this.compass.getContext('2d')!;
  private help = $<HTMLDivElement>('help');
  private helpVersion = ''; // forces the first render
  /** Debug overlay shown? Hidden by default (CSS hides `.debug-ui` unless body has `ui-on`). */
  visible = false;

  setVisible(on: boolean): void {
    this.visible = on;
    document.body.classList.toggle('ui-on', on);
  }

  toggle(): void {
    this.setVisible(!this.visible);
  }

  /** Called when the player picks a level on the menu. */
  onPickLevel: (index: number) => void = () => {};

  constructor() {
    // The level buttons are rebuilt with the menu's HTML, so listen on the container.
    this.message.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('[data-level]');
      if (button) this.onPickLevel(Number(button.dataset.level));
    });
  }

  update(game: Game, input: Input, renderScale: number, maxScale: number): void {
    const next = LEVELS[(game.levelIndex + 1) % LEVELS.length].name;
    if (game.state === 'dead') this.show('SLICED', `${game.levelName} · click to retry`);
    else if (game.state === 'won') this.show('CLEARED', `every slice is empty · click for ${next}`);
    else if (!input.locked)
      this.show(
        'HYPERSLICE',
        '4d prototype · click to play',
        this.levelList(game.levelIndex) + this.controlsLine(input),
      );
    else this.message.style.display = 'none';

    if (!this.visible) return;
    const p = game.player;
    const alive = game.enemies.filter((e) => e.alive).length;
    this.info.textContent =
      `${game.levelName}   w ${p.pos.w.toFixed(2)}   tilt ${game.tiltDegrees().toFixed(0)}°   ` +
      `enemies ${alive}/${game.enemies.length}   res ${Math.round(renderScale * 100)}% (max ${Math.round(maxScale * 100)}%)`;
    this.timeFill.style.width = `${(game.timeScale * 100).toFixed(1)}%`;
    this.drawCompass(game);
  }

  /** Re-render the controls help using the keys printed on the player's keyboard. */
  updateHelp(input: Input): void {
    const layout = input.layout;
    const version = `${layout.version}/${input.controls}`;
    if (version === this.helpVersion) return;
    this.helpVersion = version;
    const k = (a: Action) => `<b>${layout.letter(a).toUpperCase()}</b>`;
    const w =
      input.controls === 'lean'
        ? [
            `<b>right-click</b> + mouse left / right: lean your slice into W`,
            `lean, sidestep, lean back: travel through W`,
          ]
        : [`${k('kata')} / ${k('ana')} slide through W (kata / ana)`, `${k('tiltUp')} / ${k('tiltDown')} tilt your slice into W`];
    this.help.innerHTML = [
      `${k('forward')}${k('left')}${k('back')}${k('right')} move · <b>mouse</b> look · <b>click</b> shoot`,
      ...w,
      `${k('controls')} controls: <b>${input.controls.toUpperCase()}</b> (press to switch)`,
      `time only moves when you do`,
      `<b>-</b> / <b>+</b> max resolution · ${k('help')} hide help · ${k('ui')} hide all UI`,
      `${k('layout')} keyboard: <b>${layout.name.toUpperCase()}</b> (press to switch)`,
    ].join('<br />');
  }

  /** Pause menu reminder of how W movement works in the current scheme (the help is in the hidden debug overlay). */
  private controlsLine(input: Input): string {
    const c = `<b>${input.layout.letter('controls').toUpperCase()}</b>`;
    const how =
      input.controls === 'lean'
        ? 'right-click + mouse sideways: lean into W · sidestep while leaned to travel'
        : `${input.layout.letter('kata').toUpperCase()} / ${input.layout.letter('ana').toUpperCase()} slide through W · R / F tilt`;
    return `<p class="controls">${how}<br />${c} controls: ${input.controls} (press to switch)</p>`;
  }

  /** Level switcher on the pause menu: one button per level, the current one highlighted. */
  private levelList(current: number): string {
    const buttons = LEVELS.map(
      (l, i) => `<button data-level="${i}"${i === current ? ' class="current"' : ''}>${l.name}</button>`,
    );
    return `<nav id="levels">${buttons.join('')}</nav>`;
  }

  /** Menu / death / win screen: title + subtitle (+ extra HTML) on a dimmed view. */
  private show(title: string, sub: string, extra = ''): void {
    this.message.style.display = 'flex';
    const html = `<h1>${title}</h1><p>${sub}</p>${extra}`;
    if (this.message.innerHTML !== html) this.message.innerHTML = html;
  }

  private drawCompass(game: Game): void {
    const c = this.ctx;
    const W = this.compass.width, H = this.compass.height;
    const pad = 18;
    const range = 4; // W units shown on each side
    const xOf = (off: number) => W / 2 + (Math.max(-range, Math.min(range, off)) / range) * (W / 2 - pad);
    const yOf = (ang: number) => H - pad - (ang / (Math.PI / 2)) * (H - 2 * pad);

    c.clearRect(0, 0, W, H);
    c.fillStyle = 'rgba(20, 18, 28, 0.55)';
    c.fillRect(0, 0, W, H);

    // Your slice band (bodies have thickness, so "in slice" is a band, not a line).
    const band = xOf(BODY.thick) - W / 2;
    c.fillStyle = 'rgba(255,255,255,0.08)';
    c.fillRect(W / 2 - band, pad, band * 2, H - 2 * pad);
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.beginPath();
    c.moveTo(W / 2, pad);
    c.lineTo(W / 2, H - pad);
    c.stroke();

    c.font = '10px ui-monospace, monospace';
    c.fillStyle = 'rgba(120,200,255,0.9)';
    c.fillText('kata −w', 4, H - 4);
    c.fillStyle = 'rgba(255,110,170,0.9)';
    c.textAlign = 'right';
    c.fillText('ana +w', W - 4, H - 4);
    c.textAlign = 'center';
    c.fillStyle = 'rgba(255,255,255,0.6)';
    c.fillText('you', W / 2, H - 4);
    c.textAlign = 'left';
    c.fillText('90°', 4, pad + 3);

    const p = game.player;
    for (const e of game.enemies) {
      if (!e.alive) continue;
      const off = game.sliceOffset(e.pos);
      const ang = sliceAngle(e.normal, p.normal);
      const dist = dist4(e.pos, p.pos);
      const r = 3 + 5 * Math.max(0, 1 - dist / 20);
      let color = 'rgba(160,160,170,0.8)'; // dormant
      if (e.active) color = off >= 0 ? 'rgb(255,110,170)' : 'rgb(120,200,255)';
      if (e.seesPlayer) color = Math.sin(game.realTime * 14) > 0 ? 'rgb(255,150,40)' : 'rgb(255,230,120)';
      c.fillStyle = color;
      c.beginPath();
      c.arc(xOf(off), yOf(ang), r, 0, Math.PI * 2);
      c.fill();
      if (Math.abs(off) > range) {
        // Off the chart: draw an arrow hint.
        c.fillText(off > 0 ? '›' : '‹', xOf(off) + (off > 0 ? -12 : 6), yOf(ang) + 3);
      }
    }
  }
}
