import { describe, expect, it, vi } from 'vitest';
import { appEvents } from '../../core/events/event-bus.js';
import { CONNECTIVITY_CHANGED } from '../../core/events/connectivity.js';
import { createSystemStatus, describeSystemStatus } from './system-status.js';

describe('system status store', () => {
  it('reports ok with uptime when /health succeeds', async () => {
    const status = createSystemStatus({
      getHealth: async () => ({ uptimeSeconds: 42 }),
      initialOnline: true,
    });
    await status.refresh();
    expect(status.getState()).toMatchObject({ network: 'online', api: 'ok', uptimeSeconds: 42 });
    expect(describeSystemStatus(status.getState()).label).toBe('Online');
    status.destroy();
  });

  it('reports the server as unreachable when /health fails', async () => {
    const status = createSystemStatus({
      getHealth: () => Promise.reject(new Error('ECONNREFUSED')),
      initialOnline: true,
    });
    await status.refresh();
    expect(status.getState().api).toBe('down');
    expect(describeSystemStatus(status.getState())).toMatchObject({
      label: 'Server unreachable',
      tone: 'danger',
    });
    status.destroy();
  });

  it('does not call the server while offline and re-checks when back online', async () => {
    const getHealth = vi.fn(async () => ({ uptimeSeconds: 1 }));
    const status = createSystemStatus({ getHealth, initialOnline: false });
    await status.refresh();
    expect(getHealth).not.toHaveBeenCalled();
    expect(describeSystemStatus(status.getState()).label).toBe('Offline');

    appEvents.emit(CONNECTIVITY_CHANGED, true);
    await vi.waitFor(() => expect(status.getState().api).toBe('ok'));
    expect(getHealth).toHaveBeenCalledOnce();
    status.destroy();
  });

  it('deduplicates concurrent refreshes', async () => {
    const getHealth = vi.fn(async () => ({ uptimeSeconds: 1 }));
    const status = createSystemStatus({ getHealth, initialOnline: true });
    await Promise.all([status.refresh(), status.refresh(), status.refresh()]);
    expect(getHealth).toHaveBeenCalledOnce();
    status.destroy();
  });
});
