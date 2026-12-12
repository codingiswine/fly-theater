export type Counts = { ADULT: number; TEEN: number; SENIOR: number; DISABLED: number };

export type ProposalView = {
  movie: string;
  theater: string;
  start: string; // "12/13 19:45"
  seats: string[];
  counts: Counts;
  totalPrice: number;
  totalSeats: number;
  cols: number;
  booked: string[];
};

export type Proposal = { showtimeId: number; counts: Counts; seats: string[]; view: ProposalView };

export type BrowserAction =
  | { type: 'navigate'; path: string }
  | { type: 'set_counts'; counts: Counts }
  | { type: 'click_seats'; seats: string[] }
  | { type: 'go_to_checkout' };

export type Observation = { ok: boolean; detail: string; path: string };

// OpenAI chat 메시지 형식을 그대로 쓴다(변환 계층을 두지 않는다).
export type Msg =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export type ToolSpec = {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type ToolCall = { id: string; name: string; args: Record<string, any> };
export type LlmReply = { text: string | null; toolCalls: ToolCall[]; usage: { input: number; output: number } };
export type Llm = (messages: Msg[], tools: ToolSpec[]) => Promise<LlmReply>;

export type AgentState = {
  messages: Msg[];
  proposal: Proposal | null; // 화면에 띄운, 아직 승인 안 된 제안
  approved: Proposal | null; // 사용자가 승인한 제안 (게이트 기준)
  pending: { toolCallId: string; action: BrowserAction } | null; // 관찰을 기다리는 액션
};

export const newState = (): AgentState => ({ messages: [], proposal: null, approved: null, pending: null });

export const ZERO_COUNTS: Counts = { ADULT: 0, TEEN: 0, SENIOR: 0, DISABLED: 0 };
export const totalOf = (c: Counts) => c.ADULT + c.TEEN + c.SENIOR + c.DISABLED;
export function normCounts(raw: unknown): Counts {
  const r = (raw ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
  return { ADULT: n(r.ADULT), TEEN: n(r.TEEN), SENIOR: n(r.SENIOR), DISABLED: n(r.DISABLED) };
}
