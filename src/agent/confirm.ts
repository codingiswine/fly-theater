// 승인은 LLM이 아니라 이 화이트리스트로만 판정한다. 애매하면 긍정이 아니다.
const AFFIRMATIVE =
  /^(응|웅|네|넹|넵|예|좋아|좋아요|그래|그래요|ㅇㅇ|ok|오케이|예매해|예매해줘|예매해 줘|그걸로|그걸로 해줘|진행해|진행해줘)[.!~\s]*$/i;

export const isAffirmative = (text: string) => AFFIRMATIVE.test(text.trim());
