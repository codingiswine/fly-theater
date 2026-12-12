import OpenAI from 'openai';
import { Llm } from './types';

export function openaiLlm(model = process.env.AGENT_MODEL): Llm {
  if (!model) throw new Error('AGENT_MODEL이 설정되지 않았습니다.');
  const client = new OpenAI();
  return async (messages, tools) => {
    const res = await client.chat.completions.create({
      model,
      // 우리 Msg/ToolSpec 타입은 OpenAI 형식 그대로라 구조가 같다. SDK 버전별 타입 차이만 여기서 흡수한다.
      messages: messages as any,
      tools: tools as any,
      parallel_tool_calls: false,
    });
    const m = res.choices[0].message;
    const toolCalls = (m.tool_calls ?? [])
      .filter((c: any) => c.type === 'function')
      .map((c: any) => {
        let args: Record<string, any> = {};
        try {
          args = JSON.parse(c.function.arguments || '{}');
        } catch {
          args = { _invalidJson: c.function.arguments };
        }
        return { id: c.id, name: c.function.name, args };
      });
    return {
      text: m.content ?? null,
      toolCalls,
      usage: { input: res.usage?.prompt_tokens ?? 0, output: res.usage?.completion_tokens ?? 0 },
    };
  };
}
