import React, { useMemo, useState } from 'react';
import { Gavel } from 'lucide-react';
import { POSITIONS } from '../../engine/offseason';
import { DraftProspect } from '../../types';
import { PRIMARY, SELECT } from './ui';

/** The prospect board: best displayed grade first. Drafting is enabled only while the user is on the clock. */
interface DraftBoardProps {
  prospects: DraftProspect[];
  canDraft: boolean;
  onDraft: (prospectId: string) => void;
  limit?: number;
}

const DraftBoard: React.FC<DraftBoardProps> = ({ prospects, canDraft, onDraft, limit = 40 }) => {
  const [position, setPosition] = useState('ALL');
  const [search, setSearch] = useState('');
  const board = useMemo(() => prospects
    .filter(p => (position === 'ALL' || p.position === position) && p.name.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => b.scoutingGrade - a.scoutingGrade).slice(0, limit), [prospects, position, search, limit]);
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <select aria-label="Position filter" value={position} onChange={e => setPosition(e.target.value)} className={SELECT}>
          <option value="ALL">ALL POSITIONS</option>
          {POSITIONS.map(pos => <option key={pos} value={pos}>{pos}</option>)}
        </select>
        <input aria-label="Search prospects" placeholder="Search name or school" value={search} onChange={e => setSearch(e.target.value)} className={`${SELECT} flex-1 min-w-[140px]`} />
      </div>
      <p className="text-xs text-slate-400">{prospects.length} prospects. Grades are scouting estimates, not true ratings.</p>
      {board.map(p => (
        <div key={p.id} className="flex flex-wrap items-center gap-2 border-b border-slate-800 py-2">
          <div className="min-w-[160px] flex-1">
            <div className="text-sm font-bold text-white">{p.name}</div>
            <div className="text-[11px] font-mono text-slate-500">{p.position} · GRADE {p.scoutingGrade} · AGE {p.age ?? '?'} · {p.school} · PROJ RD {p.projectedRound} · 40YD {p.combineStats.fortyYard}</div>
          </div>
          <button className={PRIMARY} disabled={!canDraft} onClick={() => onDraft(p.id)}><Gavel size={14} className="inline mr-1" />DRAFT</button>
        </div>
      ))}
    </section>
  );
};

export default DraftBoard;
