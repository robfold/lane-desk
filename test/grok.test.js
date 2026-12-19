import { describe, it, expect, vi } from 'vitest';
import grok from '../lib/grok.js';
import model from '../lib/model.js';
import sources from '../lib/sources.js';

const now = new Date(2026, 11, 13, 19).getTime();
const sample = (used = 1, reset = 'December 19, 15:13') => grok.parseReading('Weekly\tSuperGrok Heavy\t' + used + '\t' + reset, now);

describe('Grok Build usage', () => {
  it('converts usage to a balance exactly once, including endpoints', () => {
    expect(sample()).toEqual({ plan: 'SuperGrok Heavy', period: 'Weekly', used: 1, remaining: 99, sampledAt: now,
      resetAt: new Date(2026, 11, 19, 15, 13).getTime() });
    expect(sample(0).remaining).toBe(100);
    expect(sample(100).remaining).toBe(0);
    expect(sample(12.7).remaining).toBe(87.3);
  });

  it('handles the new year in local time', () => {
    const t = new Date(2026, 11, 31, 22).getTime();
    expect(grok.parseReading('Weekly\tSuperGrok\t2\tJanuary 1, 01:02', t).resetAt).toBe(new Date(2027, 0, 1, 1, 2).getTime());
    expect(grok.parseReading('Monthly\tTeam\t39\tJanuary 23, 05:24', t).remaining).toBe(61);
  });

  it('rejects invalid percentages, expired readings, unexpected output and nonexistent dates', () => {
    for (const n of [-1, 101, 'unknown', 'NaN', '1%']) expect(sample(n)).toBeNull();
    for (const r of ['December 1, 04:55', 'December 17, 24:70', 'December 29, 01:00']) expect(sample(20, r)).toBeNull();
    expect(grok.parseReading('Weekly\tPlan\t2\tFebruary 30, 00:00', new Date(2026, 1, 27).getTime())).toBeNull();
    expect(grok.parseReading('Unknown\n' + 'Weekly\tPlan\t1\tDecember 19, 00:00', now)).toBeNull();
  });

  it('shares concurrent calls, expires a sample and never reuses an old number after failure', async () => {
    let clock = now;
    const probe = vi.fn().mockResolvedValueOnce(sample()).mockRejectedValueOnce(new Error('private text'));
    const read = grok.reader(probe, () => clock);
    const [a, b] = await Promise.all([read(), read(true)]);
    expect(a).toBe(b);
    clock += 1000;
    await read(true);
    clock += 12000;
    await read();
    expect(probe).toHaveBeenCalledTimes(1);
    clock += grok.FRESH_MS;
    expect(await read()).toEqual({ error: 'unavailable', sampledAt: clock });
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('refreshes early at the reset boundary', async () => {
    let clock = now;
    const probe = vi.fn().mockResolvedValue({ ...sample(), resetAt: now + 60000 });
    const read = grok.reader(probe, () => clock);
    await read();
    clock += 60000;
    await read();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('keeps Tally independent and makes failed readings unambiguous', () => {
    const view = { providers: [{ id: 'claude', remaining: 55 }, { id: 'codex', remaining: null, pools: [{ percent: 78.6 }, { percent: 100 }] }], sessions: [] };
    expect(model.trayTitle(view)).toBe('C55 X79/100');
    model.addGrok(view, sample(), [], '/home', now);
    expect(model.trayTitle(view)).toBe('C55 X79/100 G99');
    model.addGrok(view, { error: 'missing', sampledAt: now }, [], '/home', now);
    expect(view.grok.available).toBe(false);
    expect(model.trayTitle(view)).toBe('C55 X79/100 G-');
    model.addGrok(view, sample(), [], '/home', sample().resetAt);
    expect(view.grok.remaining).toBeNull();
  });

  it('supports Grok when Tally is offline, with no Claude reset action', () => {
    const view = model.buildView({ status: null });
    model.addGrok(view, sample(100), [{ name: 'Grok', pid: 81, cwd: '/home/dev', tmux: 'desk-grok', updatedAt: now }], '/home', now);
    expect(model.trayTitle(view)).toBe('C? X? G0');
    expect(view.sessions[0]).toMatchObject({ provider: 'grok', cwd: '~/dev', reset: null, tmux: 'desk-grok' });
  });

  it('uses the Grok executable and recognizes only supported Herdr names', () => {
    expect(sources.grokLane()).toMatchObject({ cmd: 'grok', provider: 'grok' });
    const terminals = ['grok', 'grok-build', 'grokbot'].map((agent, i) => ({ agent, state: 'live', address: 't' + i }));
    expect(sources.herdrRows({ terminals }).map((r) => r.agent)).toEqual(['Grok', 'Grok']);
  });
});
