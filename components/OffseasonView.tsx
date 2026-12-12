import React, { useMemo, useState } from 'react';
import { Check, Gavel, Handshake, RefreshCw, UserMinus } from 'lucide-react';
import {
  askFor, capSpace, capUsed, currentAsk, draftProspect, endResign, finishOffseason, onTheClock, OFFSEASON_TUNING, POSITIONS, readiness, releaseCost,
  releasePlayer, resignPlayer, runFreeAgencyWave, signFreeAgent, simDraft, startDraft, Setup, Step, trueOverall, yearsForAge
} from '../engine/offseason';
import { Player } from '../types';

/**
 * Offseason screen: re-sign, free agency, the draft, then roster and cap checks. It shows what the offseason engine
 * returns and sends each tap to it; no contract, cap or draft rules live here. Large tap targets, one column on a phone.
 */
interface OffseasonViewProps {
  step: Step;
  setup: Setup;
  teams: Record<string, any>;
  /** Runs an engine action. Returns an error message when the engine refuses it, otherwise null. */
  run: (action: (step: Step) => Step) => string | null;
  /** Ends the offseason and starts the next season. */
  onFinish: () => void;
}

const STAGES = [['resign', 'RE-SIGN'], ['freeAgency', 'FREE AGENCY'], ['draft', 'DRAFT'], ['ready', 'FINISH']] as const;
const BTN = 'min-h-[44px] px-4 text-[11px] font-mono font-bold uppercase tracking-wider border transition-colors disabled:opacity-40';
const PRIMARY = `${BTN} bg-cyan-600 border-cyan-500 text-white hover:bg-cyan-500`;
const SECONDARY = `${BTN} bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500`;
const money = (value: number) => `$${value.toFixed(1)}M`;

const OffseasonView: React.FC<OffseasonViewProps> = ({ step, setup, teams, run, onFinish }) => {
  const { league, offseason: off } = step;
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState('ALL');
  const [years, setYears] = useState<Record<string, number>>({});
  const act = (action: (s: Step) => Step) => setError(run(action));

  const roster = useMemo(() => league.players.filter(p => p.teamId === setup.userTeamId).sort((a, b) => POSITIONS.indexOf(a.position as any) - POSITIONS.indexOf(b.position as any) || b.overall - a.overall), [league.players, setup.userTeamId]);
  const dead = off.deadCap[setup.userTeamId] ?? 0;
  const space = capSpace(roster, off.cap, dead);
  const problems = readiness(step, setup);
  const clock = onTheClock(step);
  const mineOnClock = clock?.currentTeamId === setup.userTeamId;
  const nameOf = (id: string) => teams[id] ? `${teams[id].city} ${teams[id].name}` : id;
  const yearsFor = (p: Player) => years[p.id] ?? yearsForAge(p.age);

  const YearsPicker = ({ p }: { p: Player }) => (
    <select aria-label="Contract years" value={yearsFor(p)} onChange={e => setYears({ ...years, [p.id]: Number(e.target.value) })} className="min-h-[44px] bg-slate-900 border border-slate-700 text-slate-200 text-xs font-mono px-2">
      {[1, 2, 3, 4, 5].map(y => <option key={y} value={y}>{y} yr</option>)}
    </select>
  );
  const Row = ({ p, children, note }: { p: Player; children: React.ReactNode; note?: string }) => (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 py-2">
      <div className="min-w-[160px] flex-1">
        <div className="text-sm font-bold text-white">{p.name}</div>
        <div className="text-[11px] font-mono text-slate-500">{p.position} · OVR {p.overall} · AGE {p.age}{note ? ` · ${note}` : ''}</div>
      </div>
      {children}
    </div>
  );
  const posFilter = (
    <select aria-label="Position filter" value={position} onChange={e => setPosition(e.target.value)} className="min-h-[44px] bg-slate-900 border border-slate-700 text-slate-200 text-xs font-mono px-2">
      <option value="ALL">ALL POSITIONS</option>
      {POSITIONS.map(pos => <option key={pos} value={pos}>{pos}</option>)}
    </select>
  );

  // ---- Stages -------------------------------------------------------------------------------------------------
  const expiring = off.expiring.map(id => league.players.find(p => p.id === id)).filter((p): p is Player => !!p);
  const resign = (
    <section className="space-y-2">
      <p className="text-xs text-slate-400">Contracts ended for {expiring.length} of your players. Re-sign at the asking price or let them walk. Unsigned players go to the market.</p>
      {expiring.map(p => (
        <Row key={p.id} p={p} note={`ASK ${money(askFor(p, off.cap, 0, true))} / YR`}>
          <YearsPicker p={p} />
          <button className={PRIMARY} onClick={() => act(s => resignPlayer(s, setup, p.id, yearsFor(p)))}><Handshake size={14} className="inline mr-1" />RE-SIGN</button>
        </Row>
      ))}
      <button className={PRIMARY} onClick={() => act(s => endResign(s, setup))}>CLOSE RE-SIGNING</button>
    </section>
  );

  const market = useMemo(() => league.players.filter(p => p.teamId === 'FA' && (position === 'ALL' || p.position === position)).sort((a, b) => b.overall - a.overall).slice(0, 40), [league.players, position]);
  const marketCount = league.players.filter(p => p.teamId === 'FA').length;
  const freeAgency = (
    <section className="space-y-2">
      <div className="flex flex-wrap gap-2 items-center">
        {posFilter}
        <button className={SECONDARY} disabled={off.faWave >= OFFSEASON_TUNING.faWaves} onClick={() => act(s => runFreeAgencyWave(s, setup))}><RefreshCw size={14} className="inline mr-1" />RUN WAVE {Math.min(off.faWave + 1, OFFSEASON_TUNING.faWaves)} OF {OFFSEASON_TUNING.faWaves}</button>
        <button className={PRIMARY} onClick={() => act(s => startDraft(s, setup))}>FINISH FREE AGENCY</button>
      </div>
      <p className="text-xs text-slate-400">{marketCount} free agents. CPU teams sign players each wave and asking prices fall {Math.round(OFFSEASON_TUNING.askDecayPerWave * 100)}% a wave. Showing the best 40.</p>
      {market.map(p => (
        <Row key={p.id} p={p} note={`ASK ${money(currentAsk(p, off))} / YR`}>
          <YearsPicker p={p} />
          <button className={PRIMARY} onClick={() => act(s => signFreeAgent(s, setup, p.id, yearsFor(p)))}>SIGN</button>
        </Row>
      ))}
    </section>
  );

  const board = useMemo(() => [...league.prospects].filter(p => position === 'ALL' || p.position === position).sort((a, b) => b.scoutingGrade - a.scoutingGrade).slice(0, 40), [league.prospects, position]);
  const draft = (
    <section className="space-y-2">
      <div className="text-sm font-bold text-white">
        {clock ? `Round ${clock.round}, pick ${clock.pickNumber}: ${mineOnClock ? 'YOU ARE ON THE CLOCK' : nameOf(clock.currentTeamId)}` : 'The draft is over'}
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        {posFilter}
        <button className={SECONDARY} disabled={mineOnClock} onClick={() => act(s => simDraft(s, setup, false))}>SIM TO MY PICK</button>
        <button className={SECONDARY} onClick={() => act(s => simDraft(s, setup, true))}>SIM WHOLE DRAFT</button>
      </div>
      {board.map(p => (
        <div key={p.id} className="flex flex-wrap items-center gap-2 border-b border-slate-800 py-2">
          <div className="min-w-[160px] flex-1">
            <div className="text-sm font-bold text-white">{p.name}</div>
            <div className="text-[11px] font-mono text-slate-500">{p.position} · GRADE {p.scoutingGrade} · AGE {p.age ?? '?'} · {p.school} · PROJ RD {p.projectedRound}</div>
          </div>
          <button className={PRIMARY} disabled={!mineOnClock} onClick={() => act(s => draftProspect(s, setup, p.id))}><Gavel size={14} className="inline mr-1" />DRAFT</button>
        </div>
      ))}
      <div className="pt-2 text-[11px] font-mono text-slate-500 uppercase tracking-widest">Latest picks</div>
      {[...(off.draft?.selections ?? [])].slice(-12).reverse().map(s => (
        <div key={s.pickId} className={`text-xs py-1 ${s.teamId === setup.userTeamId ? 'text-cyan-400 font-bold' : 'text-slate-400'}`}>
          RD {s.round} #{s.pickNumber} {s.teamId}: {s.name}, {s.position} {s.overall}
        </div>
      ))}
    </section>
  );

  const ready = (
    <section className="space-y-3">
      <div className={`border p-3 text-sm ${problems.length ? 'border-amber-500/40 text-amber-300' : 'border-emerald-500/40 text-emerald-300'}`}>
        {problems.length ? problems.map(m => <div key={m}>{m}</div>) : <div><Check size={14} className="inline mr-1" />Roster and cap are legal. Start the {off.draftYear} season when you are ready.</div>}
      </div>
      <button className={PRIMARY} disabled={problems.length > 0} onClick={() => { try { finishOffseason(step, setup); setError(null); onFinish(); } catch (e) { setError((e as Error).message); } }}>START {off.draftYear} SEASON</button>
    </section>
  );

  const rosterList = (
    <section className="space-y-1">
      <div className="text-[11px] font-mono text-slate-500 uppercase tracking-widest">Your roster ({roster.length} of {OFFSEASON_TUNING.rosterMax})</div>
      {roster.map(p => {
        const cost = p.contract.yearsLeft > 0 ? releaseCost(p.contract) : { deadCap: 0, savings: 0 };
        return (
          <Row key={p.id} p={p} note={`${money(p.contract.capHit)} · ${Math.max(0, p.contract.yearsLeft)} YR LEFT`}>
            <button className={SECONDARY} onClick={() => act(s => releasePlayer(s, setup, p.id))} title={`Dead cap ${money(cost.deadCap)}, saves ${money(cost.savings)}`}>
              <UserMinus size={14} className="inline mr-1" />RELEASE {cost.deadCap > 0 ? `(${money(cost.deadCap)} DEAD)` : ''}
            </button>
          </Row>
        );
      })}
    </section>
  );

  return (
    <div className="h-full overflow-y-auto p-4 md:p-6 space-y-4 pb-24">
      <header className="space-y-2">
        <h1 className="text-xl font-bold text-white">{off.year + 1} Offseason</h1>
        <div className="flex flex-wrap gap-2">
          {STAGES.map(([id, label]) => <span key={id} className={`px-3 py-2 text-[11px] font-mono font-bold border ${off.stage === id ? 'border-cyan-500 text-cyan-400' : 'border-slate-800 text-slate-600'}`}>{label}</span>)}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs font-mono">
          <div className="border border-slate-800 p-2">CAP {money(off.cap)}</div>
          <div className="border border-slate-800 p-2">USED {money(capUsed(roster, dead))}</div>
          <div className={`border p-2 ${space < 0 ? 'border-red-500/50 text-red-400' : 'border-slate-800'}`}>SPACE {money(space)}</div>
          <div className="border border-slate-800 p-2">DEAD CAP {money(dead)}</div>
        </div>
        {error && <div role="alert" className="border border-red-500/50 text-red-400 text-sm p-3">{error}</div>}
      </header>
      {off.stage === 'resign' && resign}
      {off.stage === 'freeAgency' && freeAgency}
      {off.stage === 'draft' && draft}
      {off.stage === 'ready' && ready}
      {off.stage !== 'draft' && rosterList}
      <section>
        <div className="text-[11px] font-mono text-slate-500 uppercase tracking-widest mb-1">League news</div>
        {[...off.events].slice(-25).reverse().map((e, i) => <div key={i} className="text-xs text-slate-400 py-0.5">{e.text}</div>)}
      </section>
    </div>
  );
};

export default OffseasonView;
