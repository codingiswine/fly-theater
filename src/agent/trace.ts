import fs from 'fs';
import path from 'path';

const DIR = path.join(process.cwd(), 'logs');

// 요청 하나의 LLM 호출·도구·게이트 판정을 한 줄씩 남긴다. 평가와 같은 형식이라 운영 로그로 지표를 다시 계산할 수 있다.
export function writeTrace(event: Record<string, unknown>) {
  const d = new Date();
  const file = path.join(DIR, `agent-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.jsonl`);
  fs.mkdirSync(DIR, { recursive: true });
  fs.appendFileSync(file, JSON.stringify({ ts: d.toISOString(), ...event }) + '\n');
}
