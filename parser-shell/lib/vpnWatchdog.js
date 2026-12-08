/**
 * Watch a VPN parser's stdout. On product-page blocks, rotate Surfshark to
 * the next UK city. The spider already relaunches Chrome when the public IP
 * changes.
 *
 * Standalone (current run, without restarting Parser Shell):
 *   node lib/vpnWatchdog.js --tail ../parser-shell/data/runs/<id>/run.log
 */
const fs = require('fs');
const { reconnectNextUkCityIfDue } = require('./vpnReconnect');

const BLOCK_RE =
  /blocked ind=|Access Denied|\(VPN IP\) — pause|technical problem|some issues on the page|VPN refresh \+ Chrome/i;
const SAVE_RE = /saved ind=|warmup ok/;
const SETTLE_MS = 8000;
const COOLDOWN_MS = 120000;

function attachVpnWatchdog({ log, enabled = true } = {}) {
  const say = (msg) => {
    if (typeof log === 'function') log(msg);
    else console.log(`[vpn] ${msg}`);
  };

  if (!enabled) {
    return { ingest() {}, stop() {}, enabled: false };
  }
  if (process.platform !== 'darwin') {
    say('VPN auto-reconnect skipped (macOS / Surfshark only)');
    return { ingest() {}, stop() {}, enabled: false };
  }

  let partial = '';
  let timer = null;
  let blockedAt = 0;
  let lastSaveAt = 0;
  let lastReconnectAt = 0;
  let busy = false;
  let stopped = false;

  async function reconnect(reason) {
    if (stopped || busy) return;
    const sinceReconnect = Date.now() - lastReconnectAt;
    if (lastReconnectAt && sinceReconnect < COOLDOWN_MS) {
      say(
        `VPN auto-reconnect skipped (cooldown ${Math.ceil((COOLDOWN_MS - sinceReconnect) / 1000)}s)`
      );
      return;
    }
    if (lastSaveAt > blockedAt) return;
    busy = true;
    try {
      say(`VPN auto-reconnect: ${reason} — switching Surfshark to next UK city`);
      const result = await reconnectNextUkCityIfDue();
      lastReconnectAt = Date.now();
      if (result && result.skipped) {
        say(`VPN auto-reconnect skipped (${result.reason})`);
        return;
      }
      say(
        `VPN auto-reconnect: ${result.fromIp} -> ${result.toIp} (${result.city}). Chrome will refresh itself.`
      );
    } catch (e) {
      lastReconnectAt = Date.now();
      say(`VPN auto-reconnect failed: ${e.message}`);
    } finally {
      busy = false;
    }
  }

  function onLine(line) {
    if (stopped || !line) return;
    if (SAVE_RE.test(line)) {
      lastSaveAt = Date.now();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      return;
    }
    if (!BLOCK_RE.test(line)) return;
    blockedAt = Date.now();
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (lastSaveAt > blockedAt) return;
      reconnect('product pages blocked');
    }, SETTLE_MS);
  }

  function ingest(text) {
    if (stopped || !text) return;
    partial += text;
    const lines = partial.split(/\r?\n/);
    partial = lines.pop();
    for (const line of lines) onLine(line);
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return { ingest, stop, enabled: true };
}

function tailLogFile(file, ingest) {
  let pos = 0;
  try {
    pos = fs.statSync(file).size;
  } catch (e) {
    pos = 0;
  }
  const tick = () => {
    try {
      const st = fs.statSync(file);
      if (st.size < pos) pos = 0;
      if (st.size <= pos) return;
      const len = st.size - pos;
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(file, 'r');
      fs.readSync(fd, buf, 0, len, pos);
      fs.closeSync(fd);
      pos = st.size;
      ingest(buf.toString('utf8'));
    } catch (e) {
      /* file may rotate */
    }
  };
  return setInterval(tick, 1000);
}

async function main(argv) {
  const tailIdx = argv.indexOf('--tail');
  const file = tailIdx >= 0 ? argv[tailIdx + 1] : '';
  if (!file) {
    console.error('usage: node lib/vpnWatchdog.js --tail <run.log>');
    process.exit(2);
  }
  const log = (msg) => {
    const line = `[shell ${new Date().toISOString()}] ${msg}\n`;
    process.stdout.write(line);
    try {
      fs.appendFileSync(file, line);
    } catch (e) {
      /* ignore */
    }
  };
  const wd = attachVpnWatchdog({ log, enabled: true });
  log(`VPN auto-reconnect attached to ${file}`);
  tailLogFile(file, (text) => wd.ingest(text));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}

module.exports = {
  attachVpnWatchdog,
  tailLogFile,
};
