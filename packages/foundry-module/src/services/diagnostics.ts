/**
 * What happens in this GM browser, by module: the errors and warnings that are logged, and a
 * measurement of database writes, socket messages, hook calls and redraws between a start and a
 * stop. Everything here is about this browser only; every other browser keeps its own log.
 *
 * The module a message or a write belongs to is read from the stack: the first frame in a file
 * under `modules/<id>/` or `systems/<id>/`. A hook listener belongs to the module whose code
 * registered it with `Hooks.on` or `Hooks.once`, which is recorded from the moment this file loads.
 */

import { MODULE_ID } from '../constants.js';

export interface DiagnosticsRequest {
  action: 'errors' | 'measure-start' | 'measure-stop' | 'measure-status';
  /** errors: only entries after this time (ISO string or milliseconds since 1970). */
  since?: string | number;
  /** errors: only entries of this source, such as "module:some-auras", "system:pf2e" or "core". */
  source?: string;
  /** errors: only errors, or only warnings. */
  level?: 'error' | 'warn';
  /** errors: how many entries at most (newest first). */
  limit?: number;
  /** errors: empty the log after reading it. */
  clear?: boolean;
  /** measure-start: a name for the measurement. */
  label?: string;
  /** measure-start: stop by itself after this long (default 15 minutes, at most 60). */
  maxMinutes?: number;
  /** measure-stop and measure-status: how many rows per table (default 25). */
  top?: number;
}

const OWN_FILE = /\/foundry-mcp-bridge\/dist\/services\/diagnostics\.js/;
const PACKAGE_FRAME = /\/(modules|systems)\/([^/]+)\//;
const MAX_ENTRIES = 500;
const MAX_MESSAGE = 500;

/**
 * The module or system a stack belongs to: the first frame in a module or system file,
 * otherwise "core" for Foundry's own code, otherwise "unknown". Frames of this file are skipped.
 * `skip` names package ids to look past. `from: 'initiator'` reads the stack from its other end,
 * which names the module that started a call instead of one that only wraps it on the way (such
 * as a module that patches the socket). libWrapper is always looked past.
 */
export function sourceOfStack(
  stack: string | undefined,
  skip: readonly string[] = [],
  from: 'nearest' | 'initiator' = 'nearest'
): string {
  if (!stack) return 'unknown';
  let core = false;
  let skipped: string | undefined;
  const lines = stack.split('\n').slice(1);
  if (from === 'initiator') lines.reverse();
  for (const line of lines) {
    if (OWN_FILE.test(line)) continue;
    // Forge serves modules as bazaar/modules/<id>/<version>/...; the id is still the first segment.
    const match = PACKAGE_FRAME.exec(line);
    // libWrapper sits between every caller and what it wraps; it is never the one that acts.
    if (match && match[2] === 'lib-wrapper') continue;
    if (match) {
      const source = `${match[1] === 'systems' ? 'system' : 'module'}:${match[2]}`;
      if (skip.includes(match[2])) {
        skipped ??= source;
        continue;
      }
      return source;
    }
    if (/\/(scripts|client|common)\/[^/]*\.m?js/.test(line) || /foundry\.mjs/.test(line))
      core = true;
  }
  return skipped ?? (core ? 'core' : 'unknown');
}

function describeValue(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function sizeOf(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

function toTime(since: string | number | undefined): number | undefined {
  if (since === undefined) return undefined;
  const time = typeof since === 'number' ? since : Date.parse(since);
  if (!Number.isFinite(time)) throw new Error(`since is not a time: ${String(since)}`);
  return time;
}

export interface LogEntry {
  level: 'error' | 'warn';
  source: string;
  message: string;
  first: number;
  last: number;
  count: number;
  stack?: string;
}

/** Errors and warnings of this browser, the same message from the same source counted once. */
export class ErrorLog {
  private readonly entries = new Map<string, LogEntry>();
  private installed = false;
  private recording = false;
  private originals: { error?: (...args: any[]) => void; warn?: (...args: any[]) => void } = {};

  install(target: any = globalThis): void {
    if (this.installed) return;
    this.installed = true;
    const console_ = target.console;
    for (const level of ['error', 'warn'] as const) {
      const original = console_?.[level];
      if (typeof original !== 'function') continue;
      this.originals[level] = original;
      const record = (args: unknown[], stack: string | undefined) =>
        this.record(level, args, stack);
      console_[level] = function (this: unknown, ...args: any[]) {
        original.apply(this, args);
        record(args, new Error().stack);
      };
    }
    target.addEventListener?.('error', (event: any) => {
      const error = event?.error;
      this.record(
        'error',
        [error ?? event?.message ?? 'Uncaught error'],
        error?.stack ?? `\n    at ${event?.filename ?? ''}`
      );
    });
    target.addEventListener?.('unhandledrejection', (event: any) => {
      const reason = event?.reason;
      this.record('error', ['Unhandled promise rejection:', reason], reason?.stack);
    });
  }

  /** Puts console back as it was; for tests. */
  uninstall(target: any = globalThis): void {
    for (const level of ['error', 'warn'] as const) {
      if (this.originals[level]) target.console[level] = this.originals[level];
    }
    this.originals = {};
    this.installed = false;
  }

  record(level: 'error' | 'warn', args: unknown[], callStack?: string, now = Date.now()): void {
    if (this.recording) return;
    this.recording = true;
    try {
      const error = args.find(arg => arg instanceof Error);
      // Where the error was thrown says more than where it was logged.
      const fromError = error?.stack ? sourceOfStack(error.stack) : 'unknown';
      const fromStack =
        fromError !== 'unknown' && fromError !== 'core' ? fromError : sourceOfStack(callStack);
      // Foundry names the package itself when a hook listener fails, and then the stack is its own.
      const named = /\[Detected 1 package: (system:)?([\w-]+)\(/.exec(
        `${error?.message ?? ''}\n${error?.stack ?? ''}`
      );
      const source = named ? `${named[1] ? 'system' : 'module'}:${named[2]}` : fromStack;
      const message = args.map(describeValue).join(' ').slice(0, MAX_MESSAGE);
      const key = `${level}|${source}|${message}`;
      const existing = this.entries.get(key);
      if (existing) {
        existing.count += 1;
        existing.last = now;
        // Keep the newest at the end, so the oldest is dropped first.
        this.entries.delete(key);
        this.entries.set(key, existing);
        return;
      }
      const stack = (error?.stack ?? callStack ?? '').split('\n').slice(1, 6).join('\n').trim();
      this.entries.set(key, {
        level,
        source,
        message,
        first: now,
        last: now,
        count: 1,
        ...(stack ? { stack } : {}),
      });
      if (this.entries.size > MAX_ENTRIES) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
    } finally {
      this.recording = false;
    }
  }

  read(
    request: Pick<DiagnosticsRequest, 'since' | 'source' | 'level' | 'limit' | 'clear'> = {}
  ): any {
    const since = toTime(request.since);
    const all = [...this.entries.values()];
    const rows = all
      .filter(entry => since === undefined || entry.last > since)
      .filter(entry => !request.source || entry.source === request.source)
      .filter(entry => !request.level || entry.level === request.level)
      .sort((a, b) => b.last - a.last);
    const bySource: Record<string, { errors: number; warnings: number }> = {};
    for (const entry of rows) {
      const counts = (bySource[entry.source] ??= { errors: 0, warnings: 0 });
      if (entry.level === 'error') counts.errors += entry.count;
      else counts.warnings += entry.count;
    }
    const limit = Math.max(1, Math.floor(request.limit ?? 50));
    if (request.clear) this.entries.clear();
    return {
      bySource,
      total: rows.length,
      shown: Math.min(limit, rows.length),
      entries: rows.slice(0, limit).map(entry => ({
        ...entry,
        first: new Date(entry.first).toISOString(),
        last: new Date(entry.last).toISOString(),
      })),
      ...(request.clear ? { cleared: true } : {}),
      note: 'This GM browser only. Sources come from the stack: module:<id>, system:<id>, core, or unknown.',
    };
  }

  /** Counts per source since a time; for a measurement. */
  countsSince(since: number): Record<string, { errors: number; warnings: number }> {
    // Inclusive: an entry in the same millisecond as the start still counts.
    return this.read({ since: since - 1, limit: 1 }).bySource;
  }
}

/** Who registered each hook listener: recorded by wrapping Hooks.on and Hooks.once early. */
export class HookOrigins {
  private readonly origins = new WeakMap<object, string>();
  private installed = false;

  install(hooks: any = (globalThis as any).Hooks): void {
    if (this.installed || !hooks) return;
    this.installed = true;
    for (const method of ['on', 'once'] as const) {
      const original = hooks[method];
      if (typeof original !== 'function') continue;
      const origins = this.origins;
      hooks[method] = function (this: any, hook: string, fn: any, ...rest: any[]) {
        if (fn && (typeof fn === 'function' || typeof fn === 'object')) {
          origins.set(fn, sourceOfStack(new Error().stack));
        }
        return original.call(this, hook, fn, ...rest);
      };
    }
  }

  of(fn: unknown): string {
    if (!fn || (typeof fn !== 'function' && typeof fn !== 'object')) return 'unknown';
    return this.origins.get(fn) ?? 'unknown';
  }
}

interface Tally {
  count: number;
  bytes: number;
  ms: number;
}
const tally = (): Tally => ({ count: 0, bytes: 0, ms: 0 });

function add(table: Map<string, Tally>, key: string, bytes = 0, ms = 0, count = 1): void {
  const row = table.get(key) ?? tally();
  row.count += count;
  row.bytes += bytes;
  row.ms += ms;
  table.set(key, row);
}

function rows(table: Map<string, Tally>, top: number, by: keyof Tally = 'count'): any[] {
  return [...table.entries()]
    .sort((a, b) => b[1][by] - a[1][by])
    .slice(0, top)
    .map(([key, row]) => ({
      key,
      count: row.count,
      bytes: row.bytes,
      ms: Math.round(row.ms * 10) / 10,
    }));
}

/**
 * Counts what this browser does between start and stop: database writes by module and document
 * type, socket messages by event and module, hook calls with the time their listeners took by
 * module, redraws (render hooks), long tasks, and the errors logged meanwhile. Only the
 * synchronous part of a listener is timed. Everything is put back as it was on stop.
 */
interface RunningMeasurement {
  label?: string;
  started: number;
  startedPerf: number;
  restore: Array<() => void>;
  timer?: ReturnType<typeof setTimeout>;
  writes: Map<string, Tally>;
  writesByType: Map<string, Tally>;
  socket: Map<string, Tally>;
  hooks: Map<string, Tally>;
  listeners: Map<string, Tally>;
  renders: Map<string, Tally>;
  longTasks: { count: number; ms: number };
}

export class Measurement {
  private running: RunningMeasurement | undefined;
  private last: any;

  constructor(
    private readonly log: ErrorLog,
    private readonly origins: HookOrigins
  ) {}

  start(request: Pick<DiagnosticsRequest, 'label' | 'maxMinutes'> = {}): any {
    if (this.running)
      throw new Error('A measurement is already running. Stop it first with measure-stop.');
    const g = globalThis as any;
    const state: RunningMeasurement = {
      ...(request.label ? { label: request.label } : {}),
      started: Date.now(),
      startedPerf: performance.now(),
      restore: [],
      writes: new Map<string, Tally>(),
      writesByType: new Map<string, Tally>(),
      socket: new Map<string, Tally>(),
      hooks: new Map<string, Tally>(),
      listeners: new Map<string, Tally>(),
      renders: new Map<string, Tally>(),
      longTasks: { count: 0, ms: 0 },
    };

    // Database writes: every create, update and delete of this browser goes through the backend.
    const backend = g.CONFIG?.DatabaseBackend;
    for (const [method, field, label] of [
      ['_createDocuments', 'data', 'create'],
      ['_updateDocuments', 'updates', 'update'],
      ['_deleteDocuments', 'ids', 'delete'],
    ] as const) {
      const original = backend?.[method];
      if (typeof original !== 'function') continue;
      const hadOwn = Object.prototype.hasOwnProperty.call(backend, method);
      backend[method] = function (this: any, documentClass: any, operation: any, ...rest: any[]) {
        try {
          const list = operation?.[field];
          const count = Array.isArray(list) ? list.length : 1;
          const bytes = label === 'delete' ? 0 : sizeOf(list);
          const source = sourceOfStack(new Error().stack, [], 'initiator');
          const type = documentClass?.documentName ?? 'unknown';
          add(state.writes, `${source} ${label} ${type}`, bytes, 0, count);
          add(state.writesByType, `${label} ${type}`, bytes, 0, count);
        } catch {
          // A measurement must never break a write.
        }
        return original.call(this, documentClass, operation, ...rest);
      };
      state.restore.push(() => {
        if (hadOwn) backend[method] = original;
        else delete backend[method];
      });
    }

    // Socket messages this browser sends.
    const socket = g.game?.socket;
    const emit = socket?.emit;
    if (typeof emit === 'function') {
      const hadOwn = Object.prototype.hasOwnProperty.call(socket, 'emit');
      socket.emit = function (this: any, event: string, ...args: any[]) {
        try {
          const payload = args.filter(arg => typeof arg !== 'function');
          add(
            state.socket,
            `${sourceOfStack(new Error().stack, [], 'initiator')} ${String(event)}`,
            sizeOf(payload)
          );
        } catch {
          // ignore
        }
        return emit.call(this, event, ...args);
      };
      state.restore.push(() => {
        if (hadOwn) socket.emit = emit;
        else delete socket.emit;
      });
    }

    // Hook calls, and the time each module's listeners take.
    const hooks = g.Hooks;
    for (const method of ['call', 'callAll'] as const) {
      const original = hooks?.[method];
      if (typeof original !== 'function') continue;
      hooks[method] = function (this: any, hook: string, ...args: any[]) {
        const t0 = performance.now();
        try {
          return original.call(this, hook, ...args);
        } finally {
          const ms = performance.now() - t0;
          add(state.hooks, String(hook), 0, ms);
          if (String(hook).startsWith('render'))
            add(state.renders, String(hook).slice(6) || 'render', 0, ms);
        }
      };
      state.restore.push(() => {
        hooks[method] = original;
      });
    }
    const events = hooks?.events;
    if (events) {
      for (const hook of Reflect.ownKeys(events)) {
        const list = events[hook as any];
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          const fn = entry?.fn;
          if (typeof fn !== 'function') continue;
          const source = this.origins.of(fn);
          const timed = function (this: any, ...args: any[]) {
            const t0 = performance.now();
            try {
              return fn.apply(this, args);
            } finally {
              add(state.listeners, `${source} ${String(hook)}`, 0, performance.now() - t0);
            }
          };
          entry.fn = timed;
          state.restore.push(() => {
            if (entry.fn === timed) entry.fn = fn;
          });
        }
      }
    }

    // Long tasks: anything that blocked the page for 50 ms or more.
    const Observer = g.PerformanceObserver;
    if (typeof Observer === 'function') {
      try {
        const observer = new Observer((list: any) => {
          for (const task of list.getEntries()) {
            state.longTasks.count += 1;
            state.longTasks.ms += task.duration ?? 0;
          }
        });
        observer.observe({ type: 'longtask', buffered: false });
        state.restore.push(() => observer.disconnect());
      } catch {
        // Not every browser reports long tasks.
      }
    }

    const minutes = Math.min(60, Math.max(1, request.maxMinutes ?? 15));
    state.timer = setTimeout(() => {
      if (this.running === state) this.last = this.finish(25, true);
    }, minutes * 60_000);
    this.running = state;
    return {
      started: new Date(state.started).toISOString(),
      ...(request.label ? { label: request.label } : {}),
      stopsByItselfAfterMinutes: minutes,
      note: 'Counts this GM browser only. Hook listeners registered from now on are counted in hook calls, not by module.',
    };
  }

  status(top = 10): any {
    if (!this.running)
      return {
        running: false,
        ...(this.last ? { lastResult: 'measure-stop returns it once more' } : {}),
      };
    return { running: true, ...this.report(this.running, top) };
  }

  stop(top = 25): any {
    if (!this.running) {
      if (this.last) {
        const result = this.last;
        this.last = undefined;
        return result;
      }
      throw new Error('No measurement is running. Start one with measure-start.');
    }
    return this.finish(top, false);
  }

  private finish(top: number, timedOut: boolean): any {
    const state = this.running!;
    this.running = undefined;
    if (state.timer) clearTimeout(state.timer);
    for (const restore of state.restore.reverse()) {
      try {
        restore();
      } catch {
        // ignore
      }
    }
    return { ...this.report(state, top), ...(timedOut ? { stoppedByItself: true } : {}) };
  }

  private report(state: RunningMeasurement, top: number): any {
    const seconds = (performance.now() - state.startedPerf) / 1000;
    const sum = (table: Map<string, Tally>, key: keyof Tally) =>
      [...table.values()].reduce((total, row) => total + row[key], 0);
    const bySource = (table: Map<string, Tally>) => {
      const out = new Map<string, Tally>();
      for (const [key, row] of table) add(out, key.split(' ')[0], row.bytes, row.ms, row.count);
      return out;
    };
    return {
      ...(state.label ? { label: state.label } : {}),
      started: new Date(state.started).toISOString(),
      seconds: Math.round(seconds * 10) / 10,
      totals: {
        writes: sum(state.writes, 'count'),
        writeBytes: sum(state.writes, 'bytes'),
        socketMessages: sum(state.socket, 'count'),
        socketBytes: sum(state.socket, 'bytes'),
        hookCalls: sum(state.hooks, 'count'),
        hookMs: Math.round(sum(state.hooks, 'ms')),
        renders: sum(state.renders, 'count'),
        longTasks: state.longTasks.count,
        longTaskMs: Math.round(state.longTasks.ms),
      },
      writesBySource: rows(bySource(state.writes), top, 'bytes'),
      writes: rows(state.writes, top, 'count'),
      writesByType: rows(state.writesByType, top, 'count'),
      socketBySource: rows(bySource(state.socket), top, 'bytes'),
      socket: rows(state.socket, top, 'bytes'),
      listenerTimeBySource: rows(bySource(state.listeners), top, 'ms'),
      listenerTime: rows(state.listeners, top, 'ms'),
      hooks: rows(state.hooks, top, 'count'),
      renders: rows(state.renders, top, 'count'),
      errors: this.log.countsSince(state.started),
      note:
        'This GM browser only. writes and socket are what this browser sent; changes made by other browsers arrive as hook calls. ' +
        'Keys are "<source> <operation> <document type>", "<source> <socket event>" and "<source> <hook>". ' +
        'Hidden browser tabs slow their timers down, which stretches seconds but not counts.',
    };
  }
}

export const errorLog = new ErrorLog();
export const hookOrigins = new HookOrigins();
const measurement = new Measurement(errorLog, hookOrigins);

/** Starts recording errors and hook registrations. Called as early as the module loads. */
export function installDiagnostics(): void {
  try {
    errorLog.install();
    hookOrigins.install();
  } catch (error) {
    console.warn(`[${MODULE_ID}] Diagnostics could not start:`, error);
  }
}

export class DiagnosticsService {
  constructor(
    private readonly log: ErrorLog = errorLog,
    private readonly measure: Measurement = measurement
  ) {}

  run(request: DiagnosticsRequest): any {
    switch (request?.action) {
      case 'errors':
        return this.log.read(request);
      case 'measure-start':
        return this.measure.start(request);
      case 'measure-status':
        return this.measure.status(request.top);
      case 'measure-stop':
        return this.measure.stop(request.top);
      default:
        throw new Error(`Unknown diagnostics action: ${String((request as any)?.action)}`);
    }
  }
}
