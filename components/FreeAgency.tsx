import React from 'react';
import { capSpace, currentAsk, inSeasonAsk, Step } from '../engine/offseason';
import type { Action } from '../store/franchiseStore';
import { Player } from '../types';
import MarketList from './offseason/MarketList';
import { money } from './offseason/ui';

/**
 * Free agent market. During the offseason it uses the offseason price (it falls each wave); in season it signs at
 * the floor price. The roster limit and the cap are checked by the engine. This screen only shows and sends actions.
 */
interface FreeAgencyProps {
  userTeamId: string;
  allPlayers: Player[];
  cap: number;
  step: Step | null;
  dispatch: React.Dispatch<Action>;
  error: string | null;
}

const FreeAgency: React.FC<FreeAgencyProps> = ({ userTeamId, allPlayers, cap, step, dispatch, error }) => {
  const pool = allPlayers.filter(p => p.teamId === 'FA');
  const roster = allPlayers.filter(p => p.teamId === userTeamId);
  const off = step?.offseason;
  const open = !off || off.stage === 'freeAgency' || off.stage === 'ready';
  const space = capSpace(roster, cap, off?.deadCap[userTeamId] ?? 0);
  const ask = (p: Player) => off ? currentAsk(p, off) : inSeasonAsk(p, cap);
  const onSign = (playerId: string, years: number) => off ? dispatch({ type: 'offseason', op: 'sign', playerId, years }) : dispatch({ type: 'signFreeAgent', playerId, years });
  return (
    <div className="h-full overflow-y-auto p-4 md:p-6 space-y-4 pb-24">
      <h1 className="text-xl font-bold text-white">Free Agency</h1>
      <div className="grid grid-cols-3 gap-2 text-xs font-mono">
        <div className="border border-slate-800 p-2">CAP {money(cap)}</div>
        <div className={`border p-2 ${space < 0 ? 'border-red-500/50 text-red-400' : 'border-slate-800'}`}>SPACE {money(space)}</div>
        <div className="border border-slate-800 p-2">ROSTER {roster.length} OF 53</div>
      </div>
      {off && !open && <p className="text-xs text-amber-300">The market opens once re-signing closes (Offseason screen) and closes at the draft.</p>}
      {error && <div role="alert" className="border border-red-500/50 text-red-400 text-sm p-3">{error}</div>}
      <MarketList players={pool} ask={ask} canSign={open} onSign={onSign} />
    </div>
  );
};

export default FreeAgency;
