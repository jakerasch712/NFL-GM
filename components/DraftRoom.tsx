import React, { useState } from 'react';
import { Setup, Step, onTheClock } from '../engine/offseason';
import type { Action } from '../store/franchiseStore';
import { DraftPick, DraftProspect } from '../types';
import DraftBoard from './offseason/DraftBoard';
import PickTrade from './offseason/PickTrade';
import { PRIMARY, SECONDARY } from './offseason/ui';

/**
 * Draft room: the real draft class, your picks and pick trades. The draft itself runs in the offseason (stage Draft);
 * outside it this screen is read only. Every action goes to the store, the engine decides.
 */
interface DraftRoomProps {
  userTeamId: string;
  teams: Record<string, any>;
  prospects: DraftProspect[];
  picks: DraftPick[];
  /** The offseason step while one is running, else null. */
  step: Step | null;
  setup: Setup;
  dispatch: React.Dispatch<Action>;
  error: string | null;
}

const DraftRoom: React.FC<DraftRoomProps> = ({ userTeamId, teams, prospects, picks, step, setup, dispatch, error }) => {
  const [tab, setTab] = useState<'board' | 'picks' | 'trade'>('board');
  const drafting = step?.offseason.stage === 'draft';
  const clock = step ? onTheClock(step) : undefined;
  const mineOnClock = !!clock && clock.currentTeamId === userTeamId;
  const used = new Set(step?.offseason.draft ? step.offseason.draft.order.slice(0, step.offseason.draft.index) : []);
  const mine = picks.filter(p => p.currentTeamId === userTeamId && !used.has(p.id)).sort((a, b) => a.year - b.year || a.pickNumber - b.pickNumber);
  const op = (o: any) => dispatch({ type: 'offseason', ...o });
  return (
    <div className="h-full overflow-y-auto p-4 md:p-6 space-y-4 pb-24">
      <h1 className="text-xl font-bold text-white">Draft Room</h1>
      <p className="text-xs text-slate-400">
        {drafting ? (clock ? `Round ${clock.round}, pick ${clock.pickNumber}: ${mineOnClock ? 'you are on the clock' : (teams[clock.currentTeamId]?.name ?? clock.currentTeamId)}` : 'The draft is over.')
          : step ? 'The draft opens after free agency.' : 'The draft opens after the Super Bowl. Scout prospects until then.'}
      </p>
      {error && <div role="alert" className="border border-red-500/50 text-red-400 text-sm p-3">{error}</div>}
      <div className="flex flex-wrap gap-2">
        {(['board', 'picks', 'trade'] as const).map(t => <button key={t} className={tab === t ? PRIMARY : SECONDARY} onClick={() => setTab(t)}>{t === 'board' ? 'BOARD' : t === 'picks' ? `MY PICKS (${mine.length})` : 'TRADE PICKS'}</button>)}
        {drafting && <button className={SECONDARY} disabled={mineOnClock} onClick={() => op({ op: 'simDraft', toEnd: false })}>SIM TO MY PICK</button>}
        {drafting && <button className={SECONDARY} onClick={() => op({ op: 'simDraft', toEnd: true })}>SIM WHOLE DRAFT</button>}
      </div>
      {tab === 'board' && <DraftBoard prospects={prospects} canDraft={drafting && mineOnClock} onDraft={id => op({ op: 'draft', prospectId: id })} />}
      {tab === 'picks' && (
        <section>{mine.length === 0 ? <p className="text-xs text-slate-500">No picks left.</p> : mine.map(p => (
          <div key={p.id} className="text-sm text-slate-300 py-2 border-b border-slate-800">{p.year} round {p.round}{p.pickNumber ? `, pick ${p.pickNumber}` : ''} (from {p.originalTeamId}), value {p.value}</div>
        ))}</section>
      )}
      {tab === 'trade' && (
        <PickTrade picks={picks} userTeamId={userTeamId} teams={teams} lockedIds={used} onTrade={(other, give, get) => step
          ? op({ op: 'tradePicks', otherTeamId: other, give, get }) : dispatch({ type: 'offseason', op: 'tradePicks', otherTeamId: other, give, get })} />
      )}
    </div>
  );
};

export default DraftRoom;
