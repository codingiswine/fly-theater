import { seatLabels, priorityDisabledSeats } from '../routes/bookings';

export type SeatPreference = 'center' | 'front' | 'back';
export type SeatOption = { seats: string[]; score: number }; // score가 낮을수록 좋다

// 같은 줄에서 붙어 있는 빈 좌석 count개 묶음을 모두 만들고, 목표 줄과의 거리(가중 2)와
// 가운데 열과의 거리로 점수를 매긴다. 우대 전용석은 후보에서 뺀다.
export function rankSeats(
  totalSeats: number,
  cols: number,
  booked: Set<string>,
  count: number,
  preference: SeatPreference,
  limit = 3
): SeatOption[] {
  const rows = Math.ceil(totalSeats / cols);
  const targetRow = preference === 'front' ? 0 : preference === 'back' ? rows - 1 : (rows - 1) / 2;
  const centerCol = (cols + 1) / 2;
  const blocked = new Set([...booked, ...priorityDisabledSeats(cols)]);
  const labels = seatLabels(totalSeats, cols);

  const options: SeatOption[] = [];
  for (let r = 0; r < rows; r++) {
    const row = labels.slice(r * cols, r * cols + cols);
    for (let start = 0; start + count <= row.length; start++) {
      const block = row.slice(start, start + count);
      if (block.some((l) => blocked.has(l))) continue;
      const blockCenter = start + 1 + (count - 1) / 2;
      options.push({ seats: block, score: Math.abs(r - targetRow) * 2 + Math.abs(blockCenter - centerCol) });
    }
  }
  return options.sort((a, b) => a.score - b.score).slice(0, limit);
}
