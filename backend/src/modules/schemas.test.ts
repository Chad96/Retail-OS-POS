import { describe, expect, it } from 'vitest';
import { createBranchBody, updateBranchBody } from './branches/branches.schema.js';
import { createBusinessBody, updateBusinessBody } from './businesses/businesses.schema.js';
import { inviteBody, updateMemberBody } from './employees/employees.schema.js';

const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('request schemas', () => {
  it('trim input and reject unknown keys (e.g. a smuggled businessId)', () => {
    const parsed = createBusinessBody.parse({
      name: '  Alpha Traders  ',
      branchName: ' Main ',
      branchCode: 'MAIN',
    });
    expect(parsed.name).toBe('Alpha Traders');
    expect(parsed.branchName).toBe('Main');

    expect(() =>
      createBusinessBody.parse({
        name: 'Alpha',
        branchName: 'Main',
        branchCode: 'MAIN',
        businessId: uuid,
      }),
    ).toThrow();
    expect(() =>
      createBranchBody.parse({ name: 'Main', code: 'MAIN', business_id: uuid }),
    ).toThrow();
  });

  it('require at least one field on updates', () => {
    expect(() => updateBusinessBody.parse({})).toThrow();
    expect(() => updateBranchBody.parse({})).toThrow();
    expect(() => updateMemberBody.parse({})).toThrow();
    expect(updateBusinessBody.parse({ vatNumber: null })).toEqual({ vatNumber: null });
  });

  it('validates branch codes', () => {
    for (const code of ['', 'A', 'has space', 'x'.repeat(13), "bad'code", 'ünï']) {
      expect(createBranchBody.safeParse({ name: 'Main', code }).success, code).toBe(false);
    }
    expect(createBranchBody.safeParse({ name: 'Main', code: 'JHB-01' }).success).toBe(true);
  });

  it('normalises invitation emails and applies safe defaults', () => {
    const parsed = inviteBody.parse({ email: '  New.Person@Example.COM ', roleId: uuid });
    expect(parsed).toEqual({
      email: 'new.person@example.com',
      roleId: uuid,
      allBranches: false,
      branchIds: [],
    });
    expect(inviteBody.safeParse({ email: 'not-an-email', roleId: uuid }).success).toBe(false);
    expect(inviteBody.safeParse({ email: 'a@b.test', roleId: 'not-a-uuid' }).success).toBe(false);
  });

  it('only accepts known member statuses', () => {
    expect(updateMemberBody.safeParse({ status: 'disabled' }).success).toBe(true);
    expect(updateMemberBody.safeParse({ status: 'deleted' }).success).toBe(false);
  });
});
