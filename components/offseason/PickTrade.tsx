import React, { useState } from 'react';
import { DraftPick } from '../../types';
import { PRIMARY, SELECT } from './ui';

/** Pick trade with one CPU team. The engine decides; this only collects the two sides and shows the values. */
interface PickTradeProps {
  picks: DraftPick[];
  userTeamId: string;
  teams: Record<string, any>;
  /** Picks already used in the draft: shown but not selectable. */
  lockedIds: ReadonlySet<string>;
  onTrade: (otherTeamId: string, give: string[], get: string[]) => void;
}

const label = (p: DraftPick) => `${p.year} RD ${p.round}${p.pickNumber ? ` #${p.pickNumber}` : ''} (${p.originalTeamId}) · ${p.value}`;

const PickTrade: React.FC<PickTradeProps> = ({ picks, userTeamId, teams, lockedIds, onTrade }) => {
  const [other, setOther] = useState('');
  const [give, setGive] = useState<string[]>([]);
  const [get, setGet] = useState<string[]>([]);
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
  const mine = picks.filter(p => p.currentTeamId === userTeamId && !lockedIds.has(p.id)).sort((a, b) => a.year - b.year || a.pickNumber - b.pickNumber);
  const theirs = picks.filter(p => p.currentTeamId === other && !lockedIds.has(p.id)).sort((a, b) => a.year - b.year || a.pickNumber - b.pickNumber);
  const total = (ids: string[]) => ids.reduce((s, id) => s + (picks.find(p => p.id === id)?.value ?? 0), 0);
  const Check = ({ p, list, set }: { p: DraftPick; list: string[]; set: (v: string[]) => void }) => (
    <label className="flex items-center gap-2 min-h-[44px] text-xs font-mono text-slate-300">
      <input type="checkbox" className="w-5 h-5" checked={list.includes(p.id)} onChange={() => toggle(list, set, p.id)} />{label(p)}
    </label>
  );
  return (
    <section className="space-y-3">
      <select aria-label="Trade partner" value={other} onChange={e => { setOther(e.target.value); setGet([]); }} className={SELECT}>
        <option value="">CHOOSE A TEAM</option>
        {Object.values(teams).filter((t: any) => t.id !== userTeamId).map((t: any) => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
      </select>
      <div className="grid md:grid-cols-2 gap-4">
        <div><div className="text-[11px] font-mono text-slate-500 uppercase mb-1">You give ({total(give)})</div>{mine.map(p => <Check key={p.id} p={p} list={give} set={setGive} />)}</div>
        <div><div className="text-[11px] font-mono text-slate-500 uppercase mb-1">You get ({total(get)})</div>{other ? theirs.map(p => <Check key={p.id} p={p} list={get} set={setGet} />) : <p className="text-xs text-slate-500">Choose a team.</p>}</div>
      </div>
      <button className={PRIMARY} disabled={!other || give.length + get.length === 0} onClick={() => { onTrade(other, give, get); setGive([]); setGet([]); }}>PROPOSE TRADE</button>
    </section>
  );
};

export default PickTrade;
