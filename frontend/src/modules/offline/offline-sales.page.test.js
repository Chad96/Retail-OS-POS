import { describe, expect, it } from 'vitest';
import { describeRecord } from './offline-sales.page.js';

const record = (extra = {}) => ({
  localId: 'a',
  localRef: 'OFF-TEST-0001',
  status: 'LOCAL_PENDING',
  lastError: null,
  result: null,
  ...extra,
});

describe('describeRecord', () => {
  it('describes each state in plain words', () => {
    expect(describeRecord(record()).label).toBe('Waiting to send');
    expect(describeRecord(record({ status: 'SYNCING' })).label).toBe('Sending…');
    expect(describeRecord(record({ status: 'SYNC_FAILED', lastError: 'busy' }))).toMatchObject({
      label: 'Will try again',
      detail: 'busy',
    });
    expect(
      describeRecord(record({ status: 'REQUIRES_REVIEW', lastError: 'Open your register' })),
    ).toMatchObject({ label: 'Needs attention', tone: 'danger', detail: 'Open your register' });
  });

  it('tells a clean sale from one the server flagged', () => {
    expect(
      describeRecord(record({ status: 'SYNCED', result: { status: 'synced', conflicts: [] } })),
    ).toMatchObject({ label: 'Sent', tone: 'success' });
    expect(
      describeRecord(
        record({
          status: 'SYNCED',
          result: { status: 'needs_review', conflicts: [{ kind: 'price_changed' }] },
        }),
      ),
    ).toMatchObject({ label: 'Sent, flagged for review', tone: 'warning' });
  });
});
