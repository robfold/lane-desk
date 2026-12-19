'use strict';
// Pure functions that turn Tally status into what the window draws. No files, no processes (tested).

const lr = require('./limitreset');
const ro = require('./runout');
const { t, getLang } = require('./i18n');

/** Weekly left (%) below which a 5-hour reset is not worth it: the weekly wall comes soon anyway (same rule as Tally). */
const RESET_WEEKLY_FLOOR = 20;

const PROVIDERS = [
  { id: 'claude', name: 'Claude', tray: 'C' },
  { id: 'codex', name: 'Codex', tray: 'X' },
];
const TRAY = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.tray]));

/** The folder each CLI uses when no env var points elsewhere. */
const DEFAULT_HOMES = { claude: '~/.claude', codex: '~/.codex' };
const HOME_ENV = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };

/**
 * How to start a session for each account Tally knows: { real path: lane }.
 * A lane is { label, cmd, env, provider }. `config.lanes` maps an account folder to a command on PATH
 * (for people who already have one wrapper per account). Otherwise the provider's own CLI runs with
 * CLAUDE_CONFIG_DIR / CODEX_HOME pointing at that folder. norm turns a path into its real path.
 */
function laneTable(status, config, norm) {
  const table = {};
  const custom = {};
  for (const [dir, cmd] of Object.entries((config && config.lanes) || {})) {
    if (typeof cmd === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(cmd)) custom[norm(dir)] = cmd;
  }
  for (const a of (status && Array.isArray(status.accounts) && status.accounts) || []) {
    if (!a || typeof a.launchHome !== 'string' || !a.launchHome || !HOME_ENV[a.provider]) continue;
    const home = norm(a.launchHome);
    if (custom[home]) {
      table[home] = { label: custom[home], cmd: custom[home], env: {}, provider: a.provider };
      continue;
    }
    const isDefault = home === norm(DEFAULT_HOMES[a.provider]);
    table[home] = {
      label: a.provider,
      cmd: a.provider,
      env: isDefault ? {} : { [HOME_ENV[a.provider]]: home },
      provider: a.provider,
    };
  }
  return table;
}

/** Time left as "1d 20h", "5h 10m", "12m". "passed" when over, null when unknown. */
function fmtLeft(at, now) {
  if (at === null || at === undefined || at === '') return null;
  const ms = typeof at === 'number' ? at : Date.parse(at);
  if (Number.isNaN(ms)) return null;
  const mins = Math.floor((ms - now) / 60000);
  if (mins <= 0) return t('time.past');
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (getLang() === 'ko') return d > 0 ? `${d}일 ${h}시간` : h > 0 ? `${h}시간 ${m}분` : `${m}분`;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** Time since as "just now", "3m ago", "2h ago", "1d ago". */
function fmtAgo(at, now) {
  if (!at) return null;
  const mins = Math.floor((now - at) / 60000);
  if (mins < 1) return t('time.now');
  if (mins < 60) return t('time.minAgo', { n: mins });
  if (mins < 1440) return t('time.hourAgo', { n: Math.floor(mins / 60) });
  return t('time.dayAgo', { n: Math.floor(mins / 1440) });
}

function shortPath(p, home) {
  if (!p) return '';
  if (!home) return p;
  if (p === home) return '~';
  return p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

/** Menu bar title: "C51 X75", only for providers that have accounts ("X40" with Codex alone). A side with no value shows "-". */
function trayTitle(view) {
  if (!view) return 'C? X?';
  const base = view.error ? 'C? X?' : view.providers.map((p) => {
    const split = p.pools?.map((row) => row.percent === null ? '–' : Math.round(row.percent)).join('/');
    return TRAY[p.id] + (p.remaining ?? (split || '-'));
  }).join(' ');
  if (!view.grok) return base;
  return base + ' G' + (view.grok.remaining == null ? '-' : Math.round(view.grok.remaining));
}

function addGrok(view, reading, sessions, home, now) {
  const available = reading.error !== 'missing';
  const valid = !reading.error && reading.resetAt > now;
  view.grok = {
    available,
    remaining: valid ? reading.remaining : null,
    plan: valid ? reading.plan : 'Grok Build',
    period: valid ? t(reading.period === 'Monthly' ? 'grok.monthly' : 'ui.weekly') : '',
    used: valid ? reading.used : null,
    reset: valid ? fmtDate(reading.resetAt) : null,
    checked: new Date(reading.sampledAt).toLocaleTimeString(getLang() === 'ko' ? 'ko-KR' : 'en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    error: valid ? null : t(available ? 'grok.unavailable' : 'grok.missing'),
    live: sessions.length,
  };
  for (const s of sessions) {
    view.sessions.push({
      provider: 'grok', pid: s.pid, name: s.name, cwd: shortPath(s.cwd, home),
      account: 'Grok Build', lane: 'grok', status: 'running', tmux: s.tmux, reset: null,
      updatedAt: s.updatedAt, ago: s.updatedAt ? t('grok.started', { when: fmtAgo(s.updatedAt, now) }) : '',
    });
  }
}

// Different plans are not interchangeable. Never invent a weight for a missing provider total.
function planPools(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((row, index) => {
    const { plan, remaining, capacity, sustainable } = row || {};
    const valid = Number.isFinite(capacity) && capacity > 0 && Number.isFinite(remaining) && remaining >= 0 && remaining <= capacity;
    return {
      plan: typeof plan === 'string' && plan.trim() ? plan.trim() : t('ui.pool', { n: index + 1 }),
      percent: valid ? Math.round((remaining / capacity) * 1000) / 10 : null,
      sustainable: valid && typeof sustainable === 'boolean' ? sustainable : null,
    };
  });
}

function advisorText(headline) {
  if (typeof headline !== 'string') return null;
  if (getLang() !== 'ko') return headline;
  if (/^current accounts are sufficient[.]?$/i.test(headline.trim())) return '현재 계정으로 충분합니다';
  return /[가-힣]/.test(headline) ? headline : null;
}

/**
 * The card's verdict. Tally's `sustainable` is for all of a provider's accounts together, so the label says so,
 * and the accounts Lane Desk expects to run out before their reset are counted next to it.
 */
function verdictOf(sustainable, accounts) {
  if (sustainable === null) return null;
  const n = accounts.filter((a) => a.runout && a.runout.state === 'before').length;
  const fleet = sustainable ? t('verdict.lasts') : t('verdict.short');
  return {
    tone: !sustainable ? 'low' : n ? 'mixed' : 'ok',
    label: n ? `${fleet} · ${t(n === 1 ? 'verdict.runoutOne' : 'verdict.runoutMany', { n })}` : fleet,
    title: t('verdict.title'),
  };
}

/** "Lane Desk 0.2.1", with " (demo)" for the demo: the version line at the top of the menu bar's right-click menu. */
function appLabel(version, demo = false) {
  return `Lane Desk ${version}${demo ? ' (demo)' : ''}`;
}

/** A date and time as "Dec 12, 22:41" (or "12월 12일 22:41"). Without timeZone, this Mac's zone. */
function fmtDate(ms, timeZone) {
  const ko = getLang() === 'ko';
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone, month: ko ? 'numeric' : 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return ko ? `${p.month}월 ${p.day}일 ${p.hour}:${p.minute}` : `${p.month} ${p.day}, ${p.hour}:${p.minute}`;
}

/**
 * The banked-reset tag of one Codex account, from Tally's status fields. In Tally's source
 * (Tally/Providers/ProviderModels.swift:155-177) `resetCreditsAvailable` is how many banked rate-limit resets the
 * account can still redeem, `resetCreditsNextExpiry` is when the soonest spendable one expires (null does NOT mean
 * "never"), and `resetCreditsExpiryUnknown` is true when at least one has no reported expiry. A redeem refills the
 * weekly window (Tally/Core/CodexAutoRedeem.swift:3,35). Like Tally's own row ("2 resets available",
 * Tally/Views/UsageLayoutParts.swift:106), only a count above 0 is drawn. Lane Desk never redeems.
 */
function codexResets(a, now, timeZone) {
  const n = a.resetCreditsAvailable;
  if (!Number.isInteger(n) || n <= 0) return null;
  const title = [t(n === 1 ? 'codexReset.titleOne' : 'codexReset.titleMany', { n })];
  const expiry = typeof a.resetCreditsNextExpiry === 'string' ? Date.parse(a.resetCreditsNextExpiry) : NaN;
  if (!Number.isNaN(expiry)) title.push(t('codexReset.expires', { when: fmtDate(expiry, timeZone), left: fmtLeft(expiry, now) }));
  if (a.resetCreditsExpiryUnknown === true) title.push(t('codexReset.expiryUnknown'));
  title.push(t('codexReset.source'));
  return { label: t(n === 1 ? 'codexReset.one' : 'codexReset.many', { n }), title: title.join(' ') };
}

/** Hover text for New session on an account whose weekly limit is used up: when it resets, if known. */
function outNote(weekly, resetsAt, now) {
  if (weekly === null || weekly > 0) return null;
  const left = fmtLeft(resetsAt, now);
  return left && left !== t('time.past') ? t('ui.newSession.out', { left }) : t('ui.newSession.outNoDate');
}

/**
 * Tally's `resetState` (from `tally status --json`) -> the tag state. Anything else says nothing.
 * `notSupported` is left out on purpose. For Claude, Tally reports it without seeing "Unknown command":
 * Tally/Core/ResetOffer.swift:117 is `observed == .unknown && flagsOff == true ? .notEnabled : observed`,
 * so it only means "nothing observed and the cached rollout flags (tengu_nifty_lemur and others) are off".
 * Those flags flip on and off within an hour (one account went notSupported -> unknown in 5 minutes,
 * another unknown -> notSupported), so treating it as "No reset" hid the Reset button for no reason.
 */
const TALLY_RESET = { used: 'used', available: 'available' };

/**
 * The reset tag of one Claude account. flag: the rollout value cached in the profile (true/false/null),
 * record: what the transcripts showed (limitreset.fold result or null),
 * tallyState: Tally's `resetState` for the account (available | used | notSupported | unknown).
 * What Lane Desk saw in the transcripts wins. Tally's used / available fill in only when Lane Desk saw nothing
 * ("No reset" comes only from a real "Unknown command" answer in the transcripts; see TALLY_RESET).
 * With neither, the state is "unknown" and the label is null, so no tag is drawn (Tally draws nothing either).
 */
function resetInfo(flag, record, now, tallyState = null) {
  const eff = lr.effective(record, now);
  // "No reset" from the transcripts only when Claude Code itself answered "Unknown command". The cached
  // rollout value was seen flipping on and off within an hour, so it only goes into the hint text.
  const flagNote = flag === false ? t('reset.flagOff') : '';
  const seen = t('reset.basis.seen');
  if (eff.state === 'notEnabled') {
    return { state: 'off', label: t('reset.off.label'), title: `${t('reset.off.title')}${seen}` };
  }
  if (eff.state === 'used') {
    const left = fmtLeft(eff.nextAt, now);
    return {
      state: 'used',
      label: left ? t('reset.usedLeft.label', { left }) : t('reset.used.label'),
      title: `${left ? t('reset.usedLeft.title') : t('reset.usedNoDate.title')}${seen}`,
    };
  }
  if (eff.state === 'available') {
    return { state: 'available', label: t('reset.available.label'), title: `${t('reset.available.title')}${seen}` };
  }
  const fromTally = Object.hasOwn(TALLY_RESET, tallyState) ? TALLY_RESET[tallyState] : null;
  const byTally = t('reset.basis.tally');
  if (fromTally === 'used') return { state: 'used', label: t('reset.used.label'), title: `${t('reset.tally.used.title')}${byTally}` };
  if (fromTally === 'available') {
    return { state: 'available', label: t('reset.available.label'), title: `${t('reset.tally.available.title')}${byTally}` };
  }
  return { state: 'unknown', label: null, title: `${t('reset.unknown.title')}${flagNote}` };
}

/** The Reset button on a session row. Only for sessions at their 5-hour limit; `why` says what blocks it. */
function sessionReset(s, acc) {
  if (s.wall !== 'session' || !acc || !acc.limitReset || acc.limitReset.state === 'off' || !s.tmux) return null;
  let why = null;
  if (acc.failed || acc.stale) why = t('reset.why.refresh');
  else if (acc.limitReset.state === 'used') why = t('reset.why.used');
  else if (s.status !== 'idle') why = t('reset.why.notIdle');
  else if (typeof acc.weekly.remaining !== 'number' || acc.weekly.remaining < RESET_WEEKLY_FLOOR) {
    why = t('reset.why.weeklyLow', { floor: RESET_WEEKLY_FLOOR });
  }
  return { can: !why, why };
}

const WALL_KEY = { session: 'wall.session', weekly: 'wall.weekly', model: 'wall.model' };

/** Where to get Tally, and how to look at Lane Desk without it. Shown on the first-run screen. */
const TALLY_URL = 'https://github.com/jettoai/tally';
const DEMO_COMMAND = 'LANE_DESK_DEMO=1 npx lane-desk --window';

/**
 * The first-run screen for a Tally problem from sources.readTally: { kind: 'missing' } or
 * { kind: 'failed', command, detail }, or { kind: 'noAccounts' } when Tally has no Claude or Codex account.
 * Without a problem (status just unusable) it is a failure with no detail.
 */
function setupView(problem) {
  const kind = problem && problem.kind;
  if (kind === 'missing' || kind === 'noAccounts') {
    return {
      error: t(`setup.${kind}.title`),
      setup: { kind, tallyUrl: TALLY_URL, demoCommand: DEMO_COMMAND },
      providers: [],
      sessions: [],
    };
  }
  return {
    error: t('setup.failed.title'),
    setup: {
      kind: 'failed',
      command: (problem && problem.command) || null,
      detail: (problem && problem.detail) || t('tally.noAccounts'),
    },
    providers: [],
    sessions: [],
  };
}

/**
 * status: `tally status --json`, lanes: laneTable result,
 * sessions: live Claude sessions ({ pid, home, name, cwd, status, tmux, updatedAt }),
 * norm: path normalizer, home: the user's home folder, now: current time (ms),
 * resets: { profile real path: { flag, record } } (what /limit-reset showed; Tally's own resetState fills the gaps),
 * history: runout.parseHistory result (Tally usage history); without it the forecast is left out,
 * timeZone: time zone for forecast times (default: this Mac's),
 * problem: why status is missing (sources.readTally); it picks the first-run screen.
 */
function buildView({ status, problem = null, lanes = {}, sessions = [], norm = (p) => p, home = '', now = Date.now(), resets = {}, history = null, timeZone }) {
  if (!status || typeof status !== 'object' || !Array.isArray(status.accounts)) return setupView(problem);

  const liveByHome = {};
  for (const s of sessions) liveByHome[s.home] = (liveByHome[s.home] || 0) + 1;

  const accountsById = {};
  const providers = PROVIDERS.map(({ id, name }) => {
    const accounts = status.accounts
      .filter((a) => a && a.provider === id)
      .map((a) => {
        const key = typeof a.launchHome === 'string' && a.launchHome ? norm(a.launchHome) : null;
        const lane = key ? lanes[key] : null;
        const weekly = typeof a.weeklyRemaining === 'number' ? a.weeklyRemaining : null;
        const account = {
          id: a.id || `${id}:${key || a.label}`,
          provider: id,
          label: a.label || t('view.unnamed'),
          home: key,
          lane: lane && lane.provider === id ? lane.label : null,
          laneHome: key ? shortPath(key, home) : null,
          weekly: { remaining: weekly, left: fmtLeft(a.weeklyResetsAt, now) },
          model:
            typeof a.modelRemaining === 'number'
              ? { name: a.modelWindowName || t('view.model'), remaining: a.modelRemaining, left: fmtLeft(a.modelResetsAt, now) }
              : null,
          best: Boolean(a.best),
          exhausted: weekly !== null && weekly <= 0,
          outNote: outNote(weekly, a.weeklyResetsAt, now),
          stale: Boolean(a.isStale || status.stale),
          failed: Boolean(a.lastRefreshFailed),
          retrying: Boolean(a.lastRefreshFailed && typeof a.error === 'string' && /다시 시도 중|retrying/i.test(a.error)),
          live: key ? liveByHome[key] || 0 : 0,
          limitReset: null,
          runout: history && !status.stale && !a.isStale && !a.lastRefreshFailed
            ? ro.forecast({ remaining: weekly, resetsAt: a.weeklyResetsAt, pace: ro.weeklyPace(history.rows[a.id], history.firstAt, now), now, timeZone })
            : null,
        };
        if (id === 'claude') {
          const r = (key && resets[key]) || {};
          account.limitReset = resetInfo(r.flag ?? null, r.record || null, now, a.resetState ?? null);
        }
        account.codexResets = id === 'codex' ? codexResets(a, now, timeZone) : null;
        accountsById[account.id] = account;
        return account;
      });
    const fw = status.fleetWeighted && status.fleetWeighted[id];
    const fleet = status.fleet && status.fleet[id];
    const advisor = status.advisor && status.advisor[id];
    const total = fw?.remainingPercent;
    const remaining = Number.isFinite(total) && total >= 0 && total <= 100 ? total : null;
    const pools = remaining === null ? planPools(status.fleetPools?.[id]) : [];
    const incomplete = accounts.filter((a) => a.failed || a.stale || a.weekly.remaining === null).length;
    const sustainable = typeof fleet?.sustainable === 'boolean' && !pools.length && !incomplete ? fleet.sustainable : null;
    return {
      id,
      name,
      remaining, pools, incomplete,
      sustainable,
      verdict: verdictOf(sustainable, accounts),
      headline: pools.length || incomplete ? null : advisorText(advisor?.headline),
      accounts,
    };
  }).filter((p) => p.accounts.length > 0); // a provider with no accounts gets no card and no menu bar number
  if (providers.length === 0) return setupView({ kind: 'noAccounts' });

  const accountByHome = {};
  for (const a of Object.values(accountsById)) if (a.home) accountByHome[a.home] = a;

  const sessionRows = sessions
    .map((s) => {
      const acc = accountByHome[s.home];
      const lane = lanes[s.home];
      const wall = s.wall || null;
      return {
        wall,
        wallLabel: wall && WALL_KEY[wall] ? t(WALL_KEY[wall]) : null,
        reset: sessionReset({ ...s, wall }, acc),
        pid: s.pid,
        name: s.name || `pid ${s.pid}`,
        cwd: shortPath(s.cwd, home),
        status: s.status || 'unknown',
        ago: fmtAgo(s.updatedAt, now),
        updatedAt: s.updatedAt || 0,
        account: acc ? acc.label : shortPath(s.home, home),
        lane: lane ? lane.label : null,
        tmux: s.tmux ? String(s.tmux).split(':')[0] : null,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    generatedAt: status.generatedAt || null,
    stale: Boolean(status.stale),
    providers,
    sessions: sessionRows,
  };
}

/** Real paths of the Claude account folders Tally knows (where sessions and transcripts live). */
function claudeHomes(status, norm) {
  const out = new Set();
  for (const a of (status && Array.isArray(status.accounts) && status.accounts) || []) {
    if (a && a.provider === 'claude' && typeof a.launchHome === 'string' && a.launchHome) out.add(norm(a.launchHome));
  }
  return [...out];
}

module.exports = {
  laneTable,
  claudeHomes,
  fmtLeft,
  fmtAgo,
  shortPath,
  trayTitle,
  addGrok,
  buildView,
  resetInfo,
  RESET_WEEKLY_FLOOR,
  verdictOf,
  appLabel,
  TALLY_URL,
  DEMO_COMMAND,
};
