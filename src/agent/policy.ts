import { LeadStatus } from '@prisma/client';
import { env } from '../config/env';

export interface AutoreplyPolicyContext {
  chatType: string;
  businessConnectionId?: string | null;
  leadStatus?: LeadStatus | string | null;
  text?: string | null;
  recentInboundCount?: number;
  accountConnection?: {
    canReply?: boolean | null;
    isEnabled?: boolean | null;
    autopilotEnabled?: boolean | null;
  } | null;
}

export interface AutoreplyPolicyResult {
  allowed: boolean;
  reason?: string;
}

const PERSONAL_NON_WORK_PATTERNS = [
  /как дела/i,
  /что делаешь/i,
  /пойд[её]м гулять/i,
  /личн(о|ые|ая)/i,
  /встретимся/i,
  /отношени/i,
  /девушк/i,
];

const BUSINESS_PATTERNS = [
  /сайт|лендинг|crm|срм|бот|автоматизац|интеграц|mini app|мини-?апп|saas|маркетинг|упаковк|воронк|заявк|проект|разработ/i,
];

function looksPersonalNonWork(text: string): boolean {
  return (
    PERSONAL_NON_WORK_PATTERNS.some((pattern) => pattern.test(text)) &&
    !BUSINESS_PATTERNS.some((pattern) => pattern.test(text))
  );
}

export function canAutoreply(context: AutoreplyPolicyContext): AutoreplyPolicyResult {
  if (!env.BOT_AUTOPILOT_ENABLED) {
    return { allowed: false, reason: 'global_autopilot_disabled' };
  }

  if (env.BOT_DEFAULT_MODE === 'manual') {
    return { allowed: false, reason: 'default_mode_manual' };
  }

  if (context.chatType !== 'private') {
    return { allowed: false, reason: 'chat_not_private' };
  }

  if (!context.businessConnectionId) {
    return { allowed: false, reason: 'missing_business_connection_id' };
  }

  if (context.accountConnection) {
    if (context.accountConnection.isEnabled === false) {
      return { allowed: false, reason: 'business_connection_disabled' };
    }
    if (context.accountConnection.canReply === false) {
      return { allowed: false, reason: 'business_connection_cannot_reply' };
    }
    if (context.accountConnection.autopilotEnabled === false) {
      return { allowed: false, reason: 'connection_autopilot_disabled' };
    }
  }

  if (
    context.leadStatus === LeadStatus.human_takeover ||
    context.leadStatus === LeadStatus.blocked ||
    context.leadStatus === LeadStatus.paid
  ) {
    return { allowed: false, reason: `lead_status_${context.leadStatus}` };
  }

  if ((context.recentInboundCount ?? 0) > 8) {
    return { allowed: false, reason: 'too_many_messages' };
  }

  if (context.text && looksPersonalNonWork(context.text)) {
    return { allowed: false, reason: 'personal_non_work_dialog' };
  }

  return { allowed: true };
}
