import { describe, expect, it } from 'vitest';
import { describeSync } from './sync-indicator.js';

const counts = (extra = {}) => ({
  unsynced: 0,
  waiting: 0,
  failed: 0,
  review: 0,
  syncing: 0,
  synced: 0,
  ...extra,
});

describe('describeSync', () => {
  it('shows nothing when everything has been sent', () => {
    expect(describeSync(counts({ synced: 3 }), false)).toBeNull();
  });

  it('says how many sales are waiting, in the singular and the plural', () => {
    expect(describeSync(counts({ unsynced: 1, waiting: 1 }), false)).toEqual({
      label: '1 offline sale waiting to send',
      tone: 'warning',
    });
    expect(describeSync(counts({ unsynced: 3, waiting: 2, failed: 1 }), false)?.label).toBe(
      '3 offline sales waiting to send',
    );
  });

  it('says it is sending while a send is under way', () => {
    expect(describeSync(counts({ unsynced: 2, waiting: 2 }), true)).toEqual({
      label: 'Sending offline sales…',
      tone: 'info',
    });
  });

  it('puts a sale that needs a person ahead of everything else', () => {
    expect(describeSync(counts({ unsynced: 3, waiting: 2, review: 1 }), true)).toEqual({
      label: '1 offline sale needs attention',
      tone: 'danger',
    });
    expect(describeSync(counts({ unsynced: 2, review: 2 }), false)?.label).toBe(
      '2 offline sales need attention',
    );
  });
});
