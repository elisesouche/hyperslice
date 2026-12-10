// Relay between an agent's CLI (tools/play.sh) and the game page (tools/harness/remote.html)
// running in headless Firefox. No dependencies.
//
//   CLI  → GET  /cmd?op=step&hold=forward&secs=0.5…   waits for the page's result, replies with text
//   page → GET  /poll                                  long-poll: next command as JSON (204 if none)
//   page → POST /result {id, text, png}                png = data URL, saved to OUT_DIR/NNN.png
//
// Env: PORT (5198), OUT_DIR (screenshots).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PORT = +(process.env.PORT || 5198);
const OUT = process.env.OUT_DIR || '/tmp/hyperslice-play';
fs.mkdirSync(OUT, { recursive: true });

let nextId = 1;
const queue = []; // commands waiting for the page
const waiting = new Map(); // id → CLI response
let poller = null; // page's pending /poll response
let lastPoll = 0;

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
}

function deliver() {
  if (poller && queue.length) {
    const cmd = queue.shift();
    poller.writeHead(200, { 'Content-Type': 'application/json' });
    poller.end(JSON.stringify(cmd));
    poller = null;
  }
}

http
  .createServer((req, res) => {
    cors(res);
    const url = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') return res.end();

    if (url.pathname === '/poll') {
      lastPoll = Date.now();
      if (poller) poller.writeHead(204).end();
      poller = res;
      req.on('close', () => { if (poller === res) poller = null; });
      setTimeout(() => { if (poller === res) { poller = null; res.writeHead(204).end(); } }, 20000);
      return deliver();
    }

    if (url.pathname === '/result' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const r = JSON.parse(body);
        let text = r.text;
        if (r.png) {
          const file = path.join(OUT, `${String(r.id).padStart(4, '0')}.png`);
          fs.writeFileSync(file, Buffer.from(r.png.split(',')[1], 'base64'));
          fs.copyFileSync(file, path.join(OUT, 'latest.png'));
          text += `\nscreenshot: ${file}`;
        }
        const cli = waiting.get(r.id);
        waiting.delete(r.id);
        cli?.writeHead(200, { 'Content-Type': 'text/plain' }).end(text + '\n');
        res.end('ok');
      });
      return;
    }

    if (url.pathname === '/cmd') {
      const cmd = Object.fromEntries(url.searchParams);
      cmd.id = nextId++;
      if (Date.now() - lastPoll > 25000) {
        return res.writeHead(503).end('game page is not connected (run tools/play.sh start)\n');
      }
      waiting.set(cmd.id, res);
      queue.push(cmd);
      setTimeout(() => {
        if (waiting.delete(cmd.id)) res.writeHead(504).end('timed out waiting for the game page\n');
      }, 180000);
      return deliver();
    }

    if (url.pathname === '/status') return res.end(`page connected: ${Date.now() - lastPoll < 25000}\nout: ${OUT}\n`);
    res.writeHead(404).end();
  })
  .listen(PORT, '127.0.0.1', () => console.log(`play relay on :${PORT}, screenshots in ${OUT}`));
