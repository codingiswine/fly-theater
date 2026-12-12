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

// reseated: 승인 좌석이 선점돼 한 번이라도 대체됐으면 true. 그 뒤로는 고르지 않은 승인 좌석을 다른 빈 좌석으로 바꿀 수 있다.
export type Proposal = { showtimeId: number; counts: Counts; seats: string[]; view: ProposalView; reseated?: boolean };

// 패널이 현재 페이지를 읽어 보낸 화면 요약(src/public/agent-snapshot.js가 만든다).
// 게이트는 LLM의 설명이 아니라 여기 저장된 요소(kind·href·label·category)로 판정한다.
export const ELEMENT_KINDS = ['link', 'showtime', 'date_tab', 'seat', 'counter', 'modal_confirm', 'reset', 'checkout'] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];
export type PageElement = {
  ref: number;
  kind: ElementKind;
  text: string;
  href?: string;
  label?: string;
  category?: keyof Counts;
  delta?: number;
  selected?: boolean;
};
export type SeatPage = {
  showtimeId: number;
  totalSeats: number;
  cols: number;
  booked: string[];
  selected: string[];
  counts: Counts;
  error: string;
};
export type Snapshot = { snapshotId: string; path: string; title: string; elements: PageElement[]; seatPage?: SeatPage; text: string };

export type BrowserAction = { type: 'click'; ref: number; note: string } | { type: 'navigate'; path: string; note: string };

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
  snapshot: Snapshot | null; // 패널이 마지막으로 보낸 화면
};

export const newState = (): AgentState => ({ messages: [], proposal: null, approved: null, pending: null, snapshot: null });

export const ZERO_COUNTS: Counts = { ADULT: 0, TEEN: 0, SENIOR: 0, DISABLED: 0 };
export const totalOf = (c: Counts) => c.ADULT + c.TEEN + c.SENIOR + c.DISABLED;
export function normCounts(raw: unknown): Counts {
  const r = (raw ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
  return { ADULT: n(r.ADULT), TEEN: n(r.TEEN), SENIOR: n(r.SENIOR), DISABLED: n(r.DISABLED) };
}

const CATS = ['ADULT', 'TEEN', 'SENIOR', 'DISABLED'];
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const strs = (v: unknown) => (Array.isArray(v) ? v.slice(0, 400).map((x) => str(x, 8)) : []);

// 브라우저가 보낸 스냅샷은 모양과 크기만 정리한다. 내용의 진위는 게이트·DB가 따로 본다.
export function normSnapshot(raw: unknown): Snapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;
  if (typeof r.path !== 'string' || !r.path.startsWith('/')) return null;
  const elements: PageElement[] = (Array.isArray(r.elements) ? r.elements.slice(0, 400) : [])
    .filter((e: any) => e && Number.isInteger(e.ref) && ELEMENT_KINDS.includes(e.kind))
    .map((e: any) => ({
      ref: e.ref,
      kind: e.kind,
      text: str(e.text, 120),
      ...(typeof e.href === 'string' ? { href: str(e.href, 200) } : {}),
      ...(typeof e.label === 'string' ? { label: str(e.label, 8) } : {}),
      ...(CATS.includes(e.category) ? { category: e.category } : {}),
      ...(e.delta === 1 || e.delta === -1 ? { delta: e.delta } : {}),
      ...(e.selected === true ? { selected: true } : {}),
    }));
  const sp = r.seatPage;
  const seatPage: SeatPage | undefined =
    sp && typeof sp === 'object' && Number.isInteger(sp.showtimeId)
      ? {
          showtimeId: sp.showtimeId,
          totalSeats: Number(sp.totalSeats) || 0,
          cols: Number(sp.cols) || 0,
          booked: strs(sp.booked),
          selected: strs(sp.selected),
          counts: normCounts(sp.counts),
          error: str(sp.error, 200),
        }
      : undefined;
  return {
    snapshotId: str(r.snapshotId, 40),
    path: str(r.path, 200),
    title: str(r.title, 100),
    elements,
    ...(seatPage ? { seatPage } : {}),
    text: str(r.text, 2000),
  };
}
