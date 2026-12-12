import React from 'react';

/** Shown instead of the gameday screen when there is nothing to play: a bye, an eliminated team, a game already played. */
const MatchGate: React.FC<{ title: string; detail: string; actionLabel?: string; onAction?: () => void }> = ({ title, detail, actionLabel, onAction }) => (
  <div className="h-full flex items-center justify-center p-6 bg-[#05070a]">
    <div className="max-w-md w-full border border-[#1a222e] bg-[#0a0e14] p-6 text-center space-y-4">
      <div className="text-[10px] font-mono uppercase tracking-[0.3em] text-cyan-500">Gameday</div>
      <h2 className="text-2xl font-bold text-white header-font uppercase italic">{title}</h2>
      <p className="text-sm text-slate-400">{detail}</p>
      {actionLabel && onAction && (
        <button onClick={onAction} className="w-full min-h-[48px] bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-mono font-bold uppercase tracking-widest">{actionLabel}</button>
      )}
    </div>
  </div>
);

export default MatchGate;
