import { Game } from './game';
import { Hud } from './hud';
import { Input } from './input';
import { DynamicResolution } from './dynres';
import { SliceRenderer } from './render';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const fatal = document.getElementById('fatal')!;

function showFatal(text: string): void {
  fatal.style.display = 'block';
  fatal.textContent = text;
  console.error(text);
}

const game = new Game();
const input = new Input(canvas);
let renderer: SliceRenderer;
try {
  renderer = new SliceRenderer(canvas);
} catch (err) {
  showFatal(`Could not start the renderer:\n${err}`);
  throw err;
}
renderer.renderer.debug.onShaderError = (gl, program, vs, fs) => {
  const log = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs)]
    .filter(Boolean)
    .join('\n');
  showFatal(`Shader failed to compile:\n${log}`);
};
const hud = new Hud();
// Picking a level on the menu starts it right away (the click is a user gesture, so it can lock the pointer).
hud.onPickLevel = (index) => {
  game.loadLevel(index);
  canvas.requestPointerLock();
};
const help = document.getElementById('help')!;

const dynres = new DynamicResolution();
renderer.renderScale = dynres.scale;

function resize(): void {
  renderer.resize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

function changeMaxScale(delta: number): void {
  dynres.changeMax(delta);
  renderer.setRenderScale(dynres.scale);
}

// --- GPU context loss ---
// A GPU hang/reset (driver watchdog, Firefox's GPU process restarting) loses the WebGL context:
// the screen goes black. three.js rebuilds its GL objects on 'webglcontextrestored'; we restart
// the accumulation history, lower the render scale, and reload the page if the context never
// comes back. The last frames' timings are logged so the cause can be traced.
const recent: string[] = [];
let contextLost = false;
let reloadTimer = 0;
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault(); // without this the browser never restores the context
  contextLost = true;
  console.error(
    `WebGL context lost. Render scale ${renderer.renderScale.toFixed(2)}, ` +
      `${game.enemies.length} enemies, ${game.bullets.length} bullets. Last frames (ms @ scale):\n${recent.join('\n')}`,
  );
  showFatal('The GPU reset (WebGL context lost). Recovering…\nDetails in the browser console.');
  reloadTimer = window.setTimeout(() => location.reload(), 5000);
});
canvas.addEventListener('webglcontextrestored', () => {
  console.warn('WebGL context restored');
  window.clearTimeout(reloadTimer);
  contextLost = false;
  fatal.style.display = 'none';
  changeMaxScale(-0.1);
  resize(); // also restarts the accumulation history
});

let last = performance.now();
function frame(now: number): void {
  const rawDt = (now - last) / 1000;
  recent.push(`${(rawDt * 1000).toFixed(1)} @${renderer.renderScale.toFixed(2)}`);
  if (recent.length > 20) recent.shift();
  const dt = Math.min(0.05, rawDt);
  last = now;

  if (input.consumeChar('-', '_')) changeMaxScale(-0.1);
  if (input.consumeChar('+', '=')) changeMaxScale(0.1);
  const viewMoving = input.locked && game.state === 'playing' && game.timeScale > 0.1;
  if (dynres.update(rawDt, now / 1000, viewMoving)) renderer.setRenderScale(dynres.scale);
  if (input.consumeAction('help')) help.classList.toggle('hidden');
  if (input.consumeAction('ui')) hud.toggle();
  if (input.consumeAction('layout')) input.layout.toggle();
  if (input.consumeAction('controls')) input.toggleControls();

  // Freeze everything while the pointer isn't captured (menu / alt-tab).
  if (input.locked || game.state !== 'playing') game.update(input.locked ? dt : 0, input);
  else input.consumeMouse();

  if (!contextLost) renderer.render(game);
  hud.update(game, input, renderer.renderScale, dynres.maxScale);
  hud.updateHelp(input);
  input.endFrame();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
