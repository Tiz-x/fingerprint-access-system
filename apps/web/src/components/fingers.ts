export type Finger =
  | "rightThumb" | "rightIndex" | "rightMiddle" | "rightRing" | "rightPinky"
  | "leftThumb" | "leftIndex" | "leftMiddle" | "leftRing" | "leftPinky";

export type FingerStatus = "pending" | "active" | "done" | "error";

export const FINGER_ORDER: Finger[] = [
  "rightThumb", "rightIndex", "rightMiddle", "rightRing", "rightPinky",
  "leftThumb", "leftIndex", "leftMiddle", "leftRing", "leftPinky"
];

export const FINGER_LABELS: Record<Finger, string> = {
  rightThumb: "Right Thumb",
  rightIndex: "Right Index",
  rightMiddle: "Right Middle",
  rightRing: "Right Ring",
  rightPinky: "Right Pinky",
  leftThumb: "Left Thumb",
  leftIndex: "Left Index",
  leftMiddle: "Left Middle",
  leftRing: "Left Ring",
  leftPinky: "Left Pinky",
};