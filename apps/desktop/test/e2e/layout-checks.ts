/**
 * The narrow-window measurement of the end-to-end test, as a function of numbers alone, so that it can be tried on
 * recorded measurements in the unit tests before a container run depends on it.
 *
 * What is measured, and why these and not others: the reason for a problem sits in a row of its own under the bar.
 * The ROW must be as wide as the window (less its padding): that is the room the text has. The TEXT is as wide as
 * its words, so its own width says nothing about room; it only has to fit, whole, inside the row.
 */
export interface ReasonRowMeasurements {
  windowWidth: number;
  /** How many characters the folder label holds: the scenario needs a long one. */
  labelLength: number;
  /** The row is showing and its text has a box. */
  shown: boolean;
  /** How many characters the reason holds: the scenario needs a real sentence. */
  textLength: number;
  /** The row's width inside its padding. */
  rowRoom: number;
  /** The width of the text's own box. */
  textWidth: number;
  /** Part of the text does not fit its box. */
  textCut: boolean;
  /** Where the row ends, from the top of the window, and where it should: bar height plus row height. */
  rowBottom: number;
  expectedBottom: number;
}

/** The side padding of the row, both sides together, with a little slack. */
export const ROW_PADDING_ALLOWANCE = 40;

/** Everything wrong with the reason's row at the smallest window; empty when it is as it should be. */
export function reasonRowProblems(m: ReasonRowMeasurements): string[] {
  const problems: string[] = [];
  if (m.windowWidth > 640) problems.push(`the window is ${m.windowWidth} px wide, not at its smallest`);
  if (m.labelLength <= 100) problems.push(`the folder label has ${m.labelLength} characters, not a long one`);
  if (!m.shown) problems.push("the reason's row is not showing");
  if (m.textLength <= 60) problems.push(`the reason has ${m.textLength} characters, not a full sentence`);
  if (m.rowRoom < m.windowWidth - ROW_PADDING_ALLOWANCE) problems.push(`the row gives the reason ${m.rowRoom} px of a ${m.windowWidth} px window`);
  if (m.textWidth <= 0 || m.textWidth > m.rowRoom + 1) problems.push(`the text is ${m.textWidth} px wide in a row of ${m.rowRoom} px`);
  if (m.textCut) problems.push("part of the reason is cut off");
  if (m.rowBottom !== m.expectedBottom) problems.push(`the row ends at ${m.rowBottom} px, not at ${m.expectedBottom} px`);
  return problems;
}
