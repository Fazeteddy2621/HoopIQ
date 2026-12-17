import { LogoMark } from '../components/Logo.tsx';

export function AboutPage() {
  return (
    <div className="page about">
      <div className="page-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <LogoMark size={44} />
          <h1 style={{ margin: 0 }}>About HoopIQ</h1>
        </div>
      </div>

      <p>HoopIQ is an all-in-one basketball tracking and analysis platform built to help players, coaches, and teams better understand the game.</p>
      <p>Combining real-time game statistics, advanced video analysis, player development tools, and AI-powered insights, HoopIQ turns game footage and performance data into meaningful information.</p>
      <p>From tracking every possession to identifying strengths, recognizing areas for improvement, and following progress throughout a season, HoopIQ helps take basketball development to the next level.</p>

      <h2>About the Developer</h2>
      <p>HoopIQ was created by a student-athlete with a passion for basketball, technology, and innovation.</p>
      <p>As someone who enjoys playing and understanding the game, I saw an opportunity to bring basketball statistics, video analysis, and player development together into one platform.</p>
      <p>The goal behind HoopIQ is simple: create a tool that helps players, coaches, and teams see more than just the final score. Every statistic, possession, and moment can provide an opportunity to learn and improve.</p>
      <p>What started as an idea has grown into a project built around a genuine love for the game and a desire to make basketball development more accessible.</p>
      <p>HoopIQ is independently developed, with the vision of continually improving how basketball is tracked, analyzed, and understood.</p>

      <div className="about-tagline">
        <strong>TRACK. ANALYZE. IMPROVE.</strong>
        <span>Built from a love of the game. Designed to help others improve.</span>
      </div>
    </div>
  );
}
