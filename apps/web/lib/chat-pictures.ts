// Pictures in the chat's replies (added 31 Dec, Josh's ask: "show patterns or images from chart in chat
// for better comprehension"). The server only says what to show; the browser makes the picture, because
// only it has the chart on screen. Pure types and a parser, shared by both sides.

export interface CurvePoint {
  time: number;
  value: number;
}

export type ChatPicture =
  /** a snapshot of a chart pane, with the drawings on it, taken after this turn's chart changes */
  | { kind: "chart"; pane: number; caption: string }
  /** a backtest's account value over the tested days, against holding the same token */
  | { kind: "curve"; title: string; caption: string; rule: CurvePoint[]; hold: CurvePoint[] };

/** The most pictures one reply carries. */
export const MAX_PICTURES = 3;
