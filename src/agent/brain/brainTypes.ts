/**
 * Brain 3.0 type contracts (spec brain_core_v3 §4-§9, §16-§17). A focused,
 * computable subset: the Brain produces a structured PLAN, not raw text — the
 * reply is composed from the plan, then critiqued, then delivered by the
 * Humanizer. Every stage is pure/testable and reuses the existing MVP-v2 modules.
 */

export type BrainStage =
  | 'greeting'
  | 'qualification'
  | 'needs_analysis'
  | 'service_recommendation'
  | 'brief_collection'
  | 'estimate_draft'
  | 'payment_offer'
  | 'payment_pending'
  | 'receipt_review'
  | 'handoff';

export type BrainReadiness = 'cold' | 'warm' | 'hot' | 'ready_to_pay';
export type BrainSegment = 'cold' | 'warm' | 'hot' | 'ready_to_pay' | 'vip' | 'risky' | 'spam';

export interface ExtractedSignals {
  intents: string[];
  serviceHints: string[];
  projectFacts: {
    niche?: string;
    task?: string;
    deadline?: string;
    budget?: string;
  };
  buyerSignals: {
    urgency: 'low' | 'medium' | 'high' | 'critical';
    readiness: BrainReadiness;
    priceSensitivity: 'unknown' | 'low' | 'medium' | 'high';
    complexity: 'simple' | 'medium' | 'complex' | 'unclear';
  };
  emotion: {
    sentiment: 'negative' | 'neutral' | 'positive';
    tone: 'calm' | 'rushed' | 'skeptical' | 'friendly' | 'angry' | 'confused';
  };
  explicitQuestions: string[];
  objections: string[];
  riskFlags: string[];
  missingFields: string[];
  confidence: number;
}

export interface LeadDossier {
  facts: {
    niche?: string;
    task?: string;
    serviceType?: string;
    deadline?: string;
    budget?: string;
  };
  missing: string[];
  objections: string[];
  questionsAlreadyAsked: string[];
  doNotRepeat: string[];
}

export interface LeadScore {
  readiness: number; // 0-100
  urgency: number; // 0-100
  fit: number; // 0-100
  value: number; // 0-100
  risk: number; // 0-100
  confidence: number;
  segment: BrainSegment;
  reasons: string[];
}

export type BrainGoal =
  | 'acknowledge_and_clarify'
  | 'collect_key_fact'
  | 'recommend_service'
  | 'show_relevant_case'
  | 'give_price_range'
  | 'prepare_estimate'
  | 'send_brief'
  | 'analyze_brief'
  | 'handle_objection'
  | 'offer_payment_method'
  | 'send_payment_link'
  | 'review_receipt'
  | 'schedule_call_or_handoff'
  | 'recover_silent_lead'
  | 'close_unqualified'
  | 'smalltalk_bridge_back';

export type BrainNextActionType =
  | 'reply_only'
  | 'ask_question'
  | 'send_brief'
  | 'analyze_brief'
  | 'create_estimate'
  | 'send_estimate'
  | 'send_payment_options'
  | 'create_payment_link'
  | 'notify_admin'
  | 'request_admin_approval'
  | 'handoff'
  | 'do_nothing';

export interface BrainPlan {
  planId: string;
  leadId: string;
  stageBefore: string;
  stageAfterSuggested: BrainStage;
  primaryGoal: BrainGoal;
  nextBestAction: { type: BrainNextActionType; reason: string; confidence: number };
  responseStrategy: {
    tone: 'friendly' | 'confident' | 'calm' | 'supportive' | 'direct';
    length: 'short' | 'medium' | 'detailed';
    structure: Array<'ack' | 'answer' | 'reasoning' | 'case' | 'price' | 'question' | 'next_step' | 'handoff'>;
    mustSay: string[];
    mustNotSay: string[];
    questionToAsk?: string;
  };
  score: LeadScore;
  safety: {
    confidence: number;
    riskLevel: 'low' | 'medium' | 'high' | 'critical';
    requiresApproval: boolean;
    approvalReason?: string;
  };
  humanizerHints: {
    scenario: 'quick' | 'normal' | 'complex' | 'brief_docx' | 'payment' | 'offtopic' | 'handoff';
    chunkStyle: 'single' | 'two_step' | 'multi_step';
    firstChunkType?: 'ack' | 'answer' | 'question' | 'payment' | 'handoff';
  };
  adminNotes: string[];
}

export interface DraftReply {
  text: string;
  usedFacts: string[];
}

export interface BrainCriticIssue {
  type: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  message: string;
}

export interface BrainCriticResult {
  ok: boolean;
  score: number;
  issues: BrainCriticIssue[];
  repairedText?: string;
  requiresApproval: boolean;
  safeText: string;
}
