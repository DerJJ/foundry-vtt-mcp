import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DiagnosticsService,
  ErrorLog,
  HookOrigins,
  Measurement,
  sourceOfStack,
} from './diagnostics.js';

const frame = (path: string) => `    at fn (https://vtt.example/${path}:10:5)`;
const stack = (...paths: string[]) => ['Error', ...paths.map(frame)].join('\n');

describe('sourceOfStack', () => {
  it('names the first module or system frame', () => {
    expect(sourceOfStack(stack('scripts/foundry.mjs', 'modules/some-auras/scripts/a.js'))).toBe(
      'module:some-auras'
    );
    expect(sourceOfStack(stack('systems/pf2e/pf2e.mjs', 'modules/x/y.js'))).toBe('system:pf2e');
  });

  it('reads module ids from The Forge', () => {
    expect(sourceOfStack(stack('bazaar/modules/sequencer/4.3.3/dist/s.js'))).toBe(
      'module:sequencer'
    );
  });

  it('skips its own frames and the ids it is told to', () => {
    const s = stack(
      'modules/foundry-mcp-bridge/dist/services/diagnostics.js',
      'modules/foundry-mcp-bridge/dist/services/documents.js',
      'modules/dice-so-nice/main.js'
    );
    expect(sourceOfStack(s)).toBe('module:foundry-mcp-bridge');
    expect(sourceOfStack(s, ['foundry-mcp-bridge'])).toBe('module:dice-so-nice');
    expect(
      sourceOfStack(stack('modules/foundry-mcp-bridge/dist/x.js'), ['foundry-mcp-bridge'])
    ).toBe('module:foundry-mcp-bridge');
  });

  it('names the module that started a call, past libWrapper and wrappers on the way', () => {
    const s = stack(
      'modules/lib-wrapper/lib-wrapper.js',
      'modules/stairways/stairways.js',
      'scripts/foundry.mjs',
      'modules/some-auras/scripts/aura.js',
      'scripts/foundry.mjs'
    );
    expect(sourceOfStack(s)).toBe('module:stairways');
    expect(sourceOfStack(s, [], 'initiator')).toBe('module:some-auras');
  });

  it('falls back to core, then unknown', () => {
    expect(sourceOfStack(stack('scripts/foundry.mjs'))).toBe('core');
    expect(sourceOfStack('Error\n    at <anonymous>:1:1')).toBe('unknown');
    expect(sourceOfStack(undefined)).toBe('unknown');
  });
});

describe('ErrorLog', () => {
  it('records console errors and warnings by source and counts repeats', () => {
    const target: any = { console: { error: vi.fn(), warn: vi.fn() }, addEventListener: vi.fn() };
    const original = target.console.error;
    const log = new ErrorLog();
    log.install(target);
    const thrown = new Error('boom');
    thrown.stack = stack('modules/some-auras/scripts/aura.js');
    target.console.error('[Auras]', thrown);
    target.console.error('[Auras]', thrown);
    target.console.warn('careful');
    expect(original).toHaveBeenCalledTimes(2);

    const read = log.read();
    expect(read.bySource['module:some-auras']).toEqual({ errors: 2, warnings: 0 });
    const entry = read.entries.find((e: any) => e.level === 'error');
    expect(entry).toMatchObject({
      source: 'module:some-auras',
      message: '[Auras] boom',
      count: 2,
    });
    expect(read.entries.some((e: any) => e.level === 'warn' && e.message === 'careful')).toBe(true);
    log.uninstall(target);
    expect(target.console.error).toBe(original);
  });

  it('believes Foundry when it names the package of a failed hook listener', () => {
    const log = new ErrorLog();
    const fail = (name: string) => {
      const error = new Error('no combatants');
      error.stack = `[Detected 1 package: ${name}]\n${stack('scripts/foundry.mjs', 'modules/lib-wrapper/l.js', 'modules/foundry-mcp-bridge/dist/x.js')}`;
      log.record('error', [error], undefined);
    };
    fail('pf2e-kineticists-companion(2.1.3)');
    fail('system:pf2e(8.7.2)');
    expect(Object.keys(log.read().bySource).sort()).toEqual([
      'module:pf2e-kineticists-companion',
      'system:pf2e',
    ]);
  });

  it('records uncaught errors and rejections', () => {
    const listeners: Record<string, (event: any) => void> = {};
    const target: any = {
      console: {},
      addEventListener: (name: string, fn: any) => (listeners[name] = fn),
    };
    const log = new ErrorLog();
    log.install(target);
    const error = new Error('uncaught');
    error.stack = stack('modules/pf2e-hud/main.js');
    listeners['error']?.({ error });
    listeners['unhandledrejection']?.({ reason: 'nope' });
    const read = log.read();
    expect(read.bySource['module:pf2e-hud']).toEqual({ errors: 1, warnings: 0 });
    expect(read.entries.map((e: any) => e.message)).toContain('Unhandled promise rejection: nope');
  });

  it('filters by time, source and level, limits, and clears', () => {
    const log = new ErrorLog();
    log.record('error', ['old'], stack('modules/a/a.js'), 1_000);
    log.record('warn', ['new'], stack('modules/b/b.js'), 5_000);
    expect(log.read({ since: 2_000 }).entries.map((e: any) => e.message)).toEqual(['new']);
    expect(log.read({ source: 'module:a' }).total).toBe(1);
    expect(log.read({ level: 'warn' }).total).toBe(1);
    expect(log.read({ limit: 1 }).entries).toHaveLength(1);
    expect(log.read({ clear: true }).cleared).toBe(true);
    expect(log.read().total).toBe(0);
    expect(() => log.read({ since: 'not a date' })).toThrow('since is not a time');
  });

  it('keeps at most 500 different messages', () => {
    const log = new ErrorLog();
    for (let i = 0; i < 520; i++) log.record('error', [`m${i}`], undefined, i);
    expect(log.read({ limit: 1000 }).total).toBe(500);
  });
});

describe('Measurement', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function world() {
    const update = vi.fn(async () => []);
    const emit = vi.fn();
    const listener = vi.fn();
    const call = vi.fn((hook: string, ...args: any[]) => {
      for (const entry of events[hook] ?? []) entry.fn(...args);
      return true;
    });
    const events: Record<string, any[]> = {};
    const hooks: any = {
      call,
      callAll: call,
      events,
      on: (hook: string, fn: any) => (events[hook] ??= []).push({ hook, fn }),
    };
    const backend: any = { _updateDocuments: update };
    vi.stubGlobal('CONFIG', { DatabaseBackend: backend });
    vi.stubGlobal('game', { socket: { emit } });
    vi.stubGlobal('Hooks', hooks);
    return { backend, update, emit, hooks, listener };
  }

  it('counts writes, messages, hooks, listener time and renders, and puts everything back', async () => {
    const { backend, update, emit, hooks, listener } = world();
    const origins = new HookOrigins();
    origins.install(hooks);
    hooks.on('updateCombat', listener);
    const log = new ErrorLog();
    const measurement = new Measurement(log, origins);
    measurement.start({ label: 'test' });
    expect(() => measurement.start()).toThrow('already running');

    await (globalThis as any).CONFIG.DatabaseBackend._updateDocuments(
      { documentName: 'Combat' },
      { updates: [{ _id: 'c1', round: 2 }] }
    );
    (globalThis as any).game.socket.emit('module.x', { a: 1 }, () => undefined);
    hooks.call('updateCombat', {});
    hooks.callAll('renderChatLog', {});
    log.record('error', ['during'], stack('modules/z/z.js'));

    const status = measurement.status(5);
    expect(status.running).toBe(true);
    const result = measurement.stop();
    expect(result.label).toBe('test');
    expect(result.totals).toMatchObject({ writes: 1, socketMessages: 1, hookCalls: 2, renders: 1 });
    expect(result.writesByType[0]).toMatchObject({ key: 'update Combat', count: 1 });
    expect(result.writeBytes ?? result.totals.writeBytes).toBeGreaterThan(0);
    expect(result.listenerTime.some((row: any) => row.key.endsWith(' updateCombat'))).toBe(true);
    expect(result.renders[0]).toMatchObject({ key: 'ChatLog', count: 1 });
    expect(result.errors['module:z']).toEqual({ errors: 1, warnings: 0 });

    expect(backend._updateDocuments).toBe(update);
    expect((globalThis as any).game.socket.emit).toBe(emit);
    expect(hooks.events['updateCombat'][0].fn).toBe(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(() => measurement.stop()).toThrow('No measurement is running');
  });

  it('stops by itself and keeps the result for one more stop', () => {
    vi.useFakeTimers();
    try {
      world();
      const measurement = new Measurement(new ErrorLog(), new HookOrigins());
      measurement.start({ maxMinutes: 1 });
      vi.advanceTimersByTime(61_000);
      expect(measurement.status().running).toBe(false);
      expect(measurement.stop().stoppedByItself).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DiagnosticsService', () => {
  it('runs the actions and refuses unknown ones', () => {
    const log = new ErrorLog();
    const service = new DiagnosticsService(log, new Measurement(log, new HookOrigins()));
    expect(service.run({ action: 'errors' }).total).toBe(0);
    expect(service.run({ action: 'measure-status' }).running).toBe(false);
    expect(() => service.run({ action: 'nope' } as any)).toThrow('Unknown diagnostics action');
  });
});
