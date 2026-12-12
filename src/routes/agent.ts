import { Router, Request, Response, NextFunction } from 'express';
import { asyncHandler } from '../middleware/asyncHandler';
import { runStep } from '../agent/loop';
import { BROWSER_ACTION_NAMES } from '../agent/tools';
import { openaiLlm } from '../agent/llm';
import { writeTrace } from '../agent/trace';
import { AgentState, Llm, newState, normSnapshot } from '../agent/types';

declare module 'express-session' {
  interface SessionData {
    agent?: AgentState;
  }
}

export const agentRouter = Router();
// 테스트에서 가짜 LLM을 꽂는 자리. 비어 있으면 첫 요청 때 OpenAI 클라이언트를 만든다(키 없이도 앱은 뜬다).
export const agentConfig: { llm?: Llm } = {};

const MAX_MESSAGE = 500;
// 화면 조작형이라 행동마다 관찰 요청이 한 번씩 온다(예매 한 번에 수십 회). 메시지 수가 아니라 요청 수 기준.
const PER_MINUTE = 90;
const hits = new Map<number, number[]>();
// ponytail: 프로세스 메모리 기반 제한. 서버를 여러 대로 늘리면 Redis 등 공유 저장소로 옮긴다.
function limited(userId: number) {
  const now = Date.now();
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(userId, recent);
  return recent.length > PER_MINUTE;
}

function apiLogin(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId) return res.status(401).json({ error: '로그인이 필요합니다.' });
  next();
}

// 패널이 페이지를 옮길 때마다 다시 그리는 대화. 브라우저 행동은 note(진행 설명) 한 줄로 보여 준다.
function history(state?: AgentState) {
  if (!state) return [];
  return state.messages.flatMap((m) => {
    if (m.role === 'user') return [{ role: 'user', text: m.content }];
    if (m.role !== 'assistant') return [];
    const out = m.content ? [{ role: 'assistant', text: m.content }] : [];
    for (const c of m.tool_calls ?? []) {
      if (!BROWSER_ACTION_NAMES.has(c.function.name)) continue;
      const note = String((JSON.parse(c.function.arguments || '{}') as { note?: unknown }).note ?? '');
      if (note) out.push({ role: 'action', text: note });
    }
    return out;
  });
}

agentRouter.get('/api/agent/state', apiLogin, (req, res) => {
  res.json({ history: history(req.session.agent), proposal: req.session.agent?.proposal?.view ?? null });
});

agentRouter.post('/api/agent/reset', apiLogin, (req, res) => {
  delete req.session.agent;
  res.json({ ok: true });
});

agentRouter.post(
  '/api/agent/step',
  apiLogin,
  asyncHandler(async (req, res) => {
    const userId = req.session.userId!;
    if (limited(userId)) return res.status(429).json({ error: '요청이 많습니다. 잠시 후 다시 시도해 주세요.' });

    const { message, observation, path, snapshot } = req.body ?? {};
    if (typeof path !== 'string' || !path.startsWith('/')) return res.status(400).json({ error: 'path가 필요합니다.' });
    if (message !== undefined && (typeof message !== 'string' || message.length === 0 || message.length > MAX_MESSAGE)) {
      return res.status(400).json({ error: `메시지는 1~${MAX_MESSAGE}자여야 합니다.` });
    }
    const obs =
      observation && typeof observation === 'object'
        ? { ok: Boolean(observation.ok), detail: String(observation.detail ?? '').slice(0, 500), path: String(observation.path ?? path) }
        : undefined;
    if (message === undefined && !obs) return res.status(400).json({ error: 'message 또는 observation이 필요합니다.' });

    const state = (req.session.agent ??= newState());
    agentConfig.llm ??= openaiLlm();
    const out = await runStep(state, { message, observation: obs, path, snapshot: normSnapshot(snapshot) }, {
      llm: agentConfig.llm,
      now: new Date(),
      trace: (e) => writeTrace({ userId, ...e }),
    });
    res.json(out);
  })
);

// 앱 전역 에러 핸들러는 HTML 오류 화면을 렌더하므로, /api/agent 안에서 난 오류는 여기서 JSON으로 끝낸다.
agentRouter.use('/api/agent', (err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: '에이전트 처리 중 오류가 발생했습니다.' });
});
