import React, { useMemo, useState } from 'react';
import { POSITIONS, yearsForAge } from '../../engine/offseason';
import { Player } from '../../types';
import { PRIMARY, SELECT, money } from './ui';

/** The free agent pool: filter by position or name, see the asking price, pick the length and sign. Rules live in the engine. */
interface MarketListProps {
  players: Player[];
  /** Asking price per year for a player right now. */
  ask: (player: Player) => number;
  /** False closes the SIGN buttons (for example while re-signing is still open). */
  canSign: boolean;
  onSign: (playerId: string, years: number) => void;
  limit?: number;
}

const MarketList: React.FC<MarketListProps> = ({ players, ask, canSign, onSign, limit = 40 }) => {
  const [position, setPosition] = useState('ALL');
  const [search, setSearch] = useState('');
  const [years, setYears] = useState<Record<string, number>>({});
  const shown = useMemo(() => players
    .filter(p => (position === 'ALL' || p.position === position) && p.name.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => b.overall - a.overall).slice(0, limit), [players, position, search, limit]);
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <select aria-label="Position filter" value={position} onChange={e => setPosition(e.target.value)} className={SELECT}>
          <option value="ALL">ALL POSITIONS</option>
          {POSITIONS.map(pos => <option key={pos} value={pos}>{pos}</option>)}
        </select>
        <input aria-label="Search players" placeholder="Search name" value={search} onChange={e => setSearch(e.target.value)} className={`${SELECT} flex-1 min-w-[140px]`} />
      </div>
      <p className="text-xs text-slate-400">{players.length} free agents. Showing the best {shown.length}.</p>
      {shown.map(p => {
        const length = years[p.id] ?? yearsForAge(p.age);
        return (
          <div key={p.id} className="flex flex-wrap items-center gap-2 border-b border-slate-800 py-2">
            <div className="min-w-[160px] flex-1">
              <div className="text-sm font-bold text-white">{p.name}</div>
              <div className="text-[11px] font-mono text-slate-500">{p.position} · OVR {p.overall} · AGE {p.age} · ASK {money(ask(p))} / YR</div>
            </div>
            <select aria-label="Contract years" value={length} onChange={e => setYears({ ...years, [p.id]: Number(e.target.value) })} className={SELECT}>
              {[1, 2, 3, 4, 5].map(y => <option key={y} value={y}>{y} yr</option>)}
            </select>
            <button className={PRIMARY} disabled={!canSign} onClick={() => onSign(p.id, length)}>SIGN</button>
          </div>
        );
      })}
    </section>
  );
};

export default MarketList;
