import { it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

// Exercise the real IPC callbacks without a desktop or a terminal.
it('rejects every terminal action in the demo even when invoked directly', async () => {
  const require = createRequire(import.meta.url);
  const calls = vi.fn(async () => ({ ok: true }));
  const sources = {
    ...require('../lib/sources'), openLane: calls, attachInIterm: calls,
    readGrok: calls, readGrokSessions: calls, typeLimitReset: calls, readHerdr: calls, focusHerdr: calls,
  };
  const handlers = {};
  const electron = {
    app: { getPath: () => '/tmp', setPath() {}, on() {}, requestSingleInstanceLock: () => false, quit() {} },
    BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
    ipcMain: { handle: (key, fn) => { handlers[key] = fn; } },
  };
  const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  runInNewContext(main + '\nregisterIpc();', {
    process: { env: { LANE_DESK_DEMO: '1' }, argv: [] },
    __dirname: fileURLToPath(new URL('../', import.meta.url)),
    require: (id) => id === 'electron' ? electron : id === './lib/sources' ? sources : require(id.startsWith('./') ? '.' + id : id),
    setTimeout() {},
  });
  const event = { senderFrame: { url: new URL('../renderer/index.html', import.meta.url).href } };
  const view = await handlers['desk:get'](event);
  const id = view.providers[0].accounts[0].id;
  const pid = view.sessions[0].pid;
  for (const [name, arg] of [['new-session', id], ['attach', pid], ['limit-reset', pid], ['herdr-focus', 't1'], ['grok-new', null]]) {
    expect(await handlers['desk:' + name](event, arg)).toMatchObject({ ok: false });
  }
  expect(await handlers['desk:herdr-list'](event)).toBeNull();
  expect(view.demo).toBe(true);
  expect(view.grok.remaining).toBe(68);
  expect(calls).not.toHaveBeenCalled();
});
