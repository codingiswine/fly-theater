import request from 'supertest';
import { app } from '../src/app';
import { prisma } from '../src/db';
import { agentConfig } from '../src/routes/agent';

const username = `agr${Date.now()}`;

describe('/api/agent', () => {
  const agent = request.agent(app);

  beforeAll(async () => {
    agentConfig.llm = async () => ({ text: '안녕하세요. 어디서 보실 건가요?', toolCalls: [], usage: { input: 1, output: 1 } });
    await agent.post('/signup').send({ username, email: `${username}@t.com`, phone: `010-${1000 + Math.floor(Math.random() * 9000)}-${1000 + Math.floor(Math.random() * 9000)}`, password: 'Password1!', passwordConfirm: 'Password1!' });
    await agent.post('/login').send({ username, password: 'Password1!' });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username } });
    await prisma.$disconnect();
  });

  it('로그인 안 하면 401 JSON', async () => {
    const res = await request(app).post('/api/agent/step').send({ message: '안녕', path: '/movies' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBeDefined();
  });

  it('메시지를 보내면 응답과 대화 기록이 남는다', async () => {
    const res = await agent.post('/api/agent/step').send({ message: '안녕', path: '/movies' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ type: 'message', text: '안녕하세요. 어디서 보실 건가요?' });
    const st = await agent.get('/api/agent/state');
    expect(st.body.history).toEqual([
      { role: 'user', text: '안녕' },
      { role: 'assistant', text: '안녕하세요. 어디서 보실 건가요?' },
    ]);
  });

  it('너무 긴 메시지는 400', async () => {
    const res = await agent.post('/api/agent/step').send({ message: 'a'.repeat(501), path: '/movies' });
    expect(res.status).toBe(400);
  });

  it('reset 후 기록이 비어 있다', async () => {
    await agent.post('/api/agent/reset');
    const st = await agent.get('/api/agent/state');
    expect(st.body.history).toEqual([]);
  });

  it('스냅샷과 함께 보내면 행동을 내보내고, 기록에 진행 설명이 남는다', async () => {
    agentConfig.llm = async () => ({
      text: null,
      toolCalls: [{ id: 'n1', name: 'click', args: { ref: 1, note: '영화 목록으로 이동' } }],
      usage: { input: 1, output: 1 },
    });
    const snapshot = { snapshotId: 's', path: '/movies/3', title: 't', elements: [{ ref: 1, kind: 'link', text: '홈', href: '/movies' }], text: '' };
    const res = await agent.post('/api/agent/step').send({ message: '영화 목록 보여줘', path: '/movies/3', snapshot });
    expect(res.body).toMatchObject({ type: 'action', action: { type: 'click', ref: 1, note: '영화 목록으로 이동' } });
    const st = await agent.get('/api/agent/state');
    expect(st.body.history).toContainEqual({ role: 'action', text: '영화 목록으로 이동' });
  });
});
