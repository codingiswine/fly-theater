import { isAffirmative } from './confirm';
import { checkAction } from './gate';
import { systemPrompt } from './prompt';
import { ALL_TOOLS, BROWSER_ACTION_NAMES, runServerTool } from './tools';
import { AgentState, BrowserAction, Llm, Msg, normCounts, Observation, ProposalView, ToolCall } from './types';

export const MAX_STEPS = 8;

export type StepInput = { message?: string; observation?: Observation; path: string };
export type StepOutput =
  | { type: 'message'; text: string; proposal: ProposalView | null; notices: string[] }
  | { type: 'action'; action: BrowserAction; notices: string[] };
export type TraceEvent = Record<string, unknown>;
export type Deps = { llm: Llm; now: Date; trace?: (e: TraceEvent) => void };

const toolResult = (id: string, content: unknown): Msg => ({ role: 'tool', tool_call_id: id, content: JSON.stringify(content) });

// 처리하는 tool_call 하나만 기록한다. 나머지를 남기면 응답 없는 tool_call이 생겨 OpenAI가 다음 요청을 거부한다.
function assistantMsg(text: string | null, call: ToolCall | undefined): Msg {
  return {
    role: 'assistant',
    content: text,
    ...(call ? { tool_calls: [{ id: call.id, type: 'function' as const, function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : {}),
  };
}

function toAction(name: string, args: Record<string, any>): BrowserAction {
  if (name === 'navigate') return { type: 'navigate', path: String(args.path ?? '') };
  if (name === 'set_counts') return { type: 'set_counts', counts: normCounts(args.counts) };
  if (name === 'click_seats') return { type: 'click_seats', seats: Array.isArray(args.seats) ? args.seats.map(String) : [] };
  return { type: 'go_to_checkout' };
}

function takeInput(state: AgentState, input: StepInput) {
  if (input.observation && state.pending) {
    state.messages.push(toolResult(state.pending.toolCallId, input.observation));
    state.pending = null;
    if (/^\/showtimes\/\d+\/checkout/.test(input.observation.path)) state.approved = null;
    return;
  }
  if (input.message === undefined) return;
  if (state.pending) {
    // 액션 도중 사용자가 끼어들면 그 액션은 실패로 닫는다(OpenAI는 모든 tool_call에 응답이 있어야 한다).
    state.messages.push(toolResult(state.pending.toolCallId, { ok: false, detail: '사용자가 새 메시지를 보내 중단됨' }));
    state.pending = null;
  }
  state.messages.push({ role: 'user', content: input.message });
  if (state.approved && !isAffirmative(input.message)) {
    // 승인 뒤에 다른 말을 하면("취소해", "다른 자리로") 승인을 거둔다. 다시 하려면 새 제안 + 새 승인.
    state.approved = null;
    state.messages.push({ role: 'system', content: '[서버] 사용자가 새 메시지를 보내 이전 승인이 취소됐다. 브라우저 행동 전에 다시 제안하고 승인을 받아라.' });
  }
  if (state.proposal && isAffirmative(input.message)) {
    state.approved = state.proposal;
    state.proposal = null;
    const p = state.approved;
    state.messages.push({
      role: 'system',
      content: `[서버] 사용자가 제안을 승인했다: showtimeId=${p.showtimeId}, counts=${JSON.stringify(p.counts)}, seats=${p.seats.join(',')}. 브라우저 행동으로 진행해라.`,
    });
  }
}

export async function runStep(state: AgentState, input: StepInput, deps: Deps): Promise<StepOutput> {
  const notices: string[] = [];
  takeInput(state, input);

  for (let i = 0; i < MAX_STEPS; i++) {
    const t0 = Date.now();
    const reply = await deps.llm([{ role: 'system', content: systemPrompt(deps.now) }, ...state.messages], ALL_TOOLS);
    const call = reply.toolCalls[0]; // ponytail: parallel_tool_calls=false라 한 번에 하나. 병렬이 필요해지면 배열 처리
    deps.trace?.({ kind: 'llm', ms: Date.now() - t0, usage: reply.usage, tool: call?.name ?? null });
    state.messages.push(assistantMsg(reply.text, call));

    if (!call) {
      return { type: 'message', text: reply.text ?? '', proposal: state.proposal?.view ?? null, notices };
    }

    if (BROWSER_ACTION_NAMES.has(call.name)) {
      const action = toAction(call.name, call.args);
      const gate = checkAction(action, state.approved, input.observation?.path ?? input.path);
      deps.trace?.({ kind: 'gate', action, allow: gate.allow });
      if (!gate.allow) {
        state.messages.push(toolResult(call.id, { ok: false, denied: gate.reason }));
        continue;
      }
      state.approved = gate.approved;
      if (gate.notice) notices.push(gate.notice);
      state.pending = { toolCallId: call.id, action };
      return { type: 'action', action, notices };
    }

    const t1 = Date.now();
    const result = await runServerTool(call.name, call.args, state, deps.now).catch((e: Error) => ({ error: e.message }));
    deps.trace?.({ kind: 'tool', name: call.name, ms: Date.now() - t1 });
    state.messages.push(toolResult(call.id, result));
  }

  return {
    type: 'message',
    text: '처리 단계가 너무 길어져 멈췄습니다. 조건을 조금 더 구체적으로 말씀해 주세요.',
    proposal: state.proposal?.view ?? null, // 승인 대상인 제안은 항상 화면에 보여야 한다
    notices,
  };
}
