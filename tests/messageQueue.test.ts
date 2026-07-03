import { describe, expect, it } from 'vitest';
import { buildOutboundJobId } from '../src/queues/messageQueue';

/**
 * Regression: BullMQ raises "Custom Id cannot contain :" for any custom job id
 * containing a colon, so scheduling silently fails and no reply is ever sent.
 * The job id must be colon-free and unique per message.
 */
describe('buildOutboundJobId', () => {
  it('never contains a colon (BullMQ forbids it in custom ids)', () => {
    const id = buildOutboundJobId('id0bM8YNKUpdGQAALRTb_Ga6RbE', '123456789', 'cmr3rj1z0001abcd');
    expect(id).not.toContain(':');
    expect(id).toBe('outbound_id0bM8YNKUpdGQAALRTb_Ga6RbE_123456789_cmr3rj1z0001abcd');
  });

  it('strips colons even if a component contains one', () => {
    const id = buildOutboundJobId('biz:1', 'chat:2', 'sfx:3');
    expect(id).not.toContain(':');
  });

  it('is unique per uniqueSuffix (distinct messages → distinct ids)', () => {
    const a = buildOutboundJobId('biz', '1', 'msg_a');
    const b = buildOutboundJobId('biz', '1', 'msg_b');
    expect(a).not.toBe(b);
  });
});
