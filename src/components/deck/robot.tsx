export type RobotMood = "wave" | "think" | "celebrate" | "shrug";

export function Robot({ mood }: { mood: RobotMood }) {
  return (
    <div className="deck-robot" data-mood={mood} aria-hidden="true">
      <div className="robot">
        <div className="antenna" />
        <div className="robot-head">
          <div className="robot-eyes"><span /><span /></div>
          <div className="robot-mouth" />
        </div>
        <div className="robot-body">
          <div className="robot-arm left" /><div className="robot-arm right" />
          <div className="robot-panel"><span /><span /><span /></div>
        </div>
        <div className="robot-feet"><span /><span /></div>
      </div>
      {mood === "celebrate" && <span className="robot-spark">✧</span>}
    </div>
  );
}
