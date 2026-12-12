import React, { useMemo } from 'react';
import { Check, Handshake, RefreshCw, UserMinus } from 'lucide-react';
import {
  askFor, capSpace, capUsed, currentAsk, onTheClock, OFFSEASON_TUNING, POSITIONS, readiness, releaseCost, Setup, Step, yearsForAge
} from '../engine/offseason';
import type { OffseasonOp } from '../store/franchiseStore';
import { Player } from '../types';
import DraftBoard from './offseason/DraftBoard';
import MarketList from './offseason/MarketList';
import PickTrade from './offseason/PickTrade';
import { BTN, PRIMARY, SECONDARY, SELECT, money } from './offseason/ui';

/**
 * Offseason screen: re-sign, free agency, the draft, then roster and cap checks. It shows what the offseason engine
 * returns and sends each tap to the store as an action; no contract, cap or draft rules live here.
 */
interface OffseasonViewProps {
  step: Step;
  setup: Setup;
  teams: Record<string, any>;
  /** Message of the last action the engine refused. */
  error: string | null;
  onOp: (op: OffseasonOp) => void;
  /** Ends the offseason and starts the next season. */
  onFinish: () => void;
}

const STAGES = [['resign', 'RE-SIGN'], ['freeAgency', 'FREE AGENCY'], ['draft', 'DRAFT'], ['ready', 'FINISH']] as const;

const OffseasonView: React.FC<OffseasonViewProps> = ({ step, setup, teams, error, onOp, onFinish }) => {
  const { league, offseason: off } = step;
  const [years, setYears] = React.useState<Record<string, number>>({});

  const roster = useMemo(() => league.players.filter(p => p.teamId === setup.userTeamId).sort((a, b) => POSITIONS.indexOf(a.position as any) - POSITIONS.indexOf(b.position as any) || b.overall - a.overall), [league.players, setup.userTeamId]);
  const dead = off.deadCap[setup.userTeamId] ?? 0;
  const space = capSpace(roster, off.cap, dead);
  const problems = readiness(step, setup);
  const clock = onTheClock(step);
  const mineOnClock = clock?.currentTeamId === setup.userTeamId;
  const nameOf = (id: string) => teams[id] ? `${teams[id].city} ${teams[id].name}` : id;
  const yearsFor = (p: Player) => years[p.id] ?? yearsForAge(p.age);

  const YearsPicker = ({ p }: { p: Player }) => (
    <select aria-label="Contract years" value={yearsFor(p)} onChange={e => setYears({ ...years, [p.id]: Number(e.target.value) })} className={SELECT}>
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
  // ---- Stages -------------------------------------------------------------------------------------------------
  const expiring = off.expiring.map(id => league.players.find(p => p.id === id)).filter((p): p is Player => !!p);
  const resign = (
    <section className="space-y-2">
      <p className="text-xs text-slate-400">Contracts ended for {expiring.length} of your players. Re-sign at the asking price or let them walk. Unsigned players go to the market.</p>
      {expiring.map(p => (
        <Row key={p.id} p={p} note={`ASK ${money(askFor(p, off.cap, 0, true))} / YR`}>
          <YearsPicker p={p} />
          <button className={PRIMARY} onClick={() => onOp({ op: 'resign', playerId: p.id, years: yearsFor(p) })}><Handshake size={14} className="inline mr-1" />RE-SIGN</button>
        </Row>
      ))}
      <button className={PRIMARY} onClick={() => onOp({ op: 'endResign' })}>CLOSE RE-SIGNING</button>
    </section>
  );

  const pool = useMemo(() => league.players.filter(p => p.teamId === 'FA'), [league.players]);
  const freeAgency = (
    <section className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button className={SECONDARY} disabled={off.faWave >= OFFSEASON_TUNING.faWaves} onClick={() => onOp({ op: 'wave' })}><RefreshCw size={14} className="inline mr-1" />RUN WAVE {Math.min(off.faWave + 1, OFFSEASON_TUNING.faWaves)} OF {OFFSEASON_TUNING.faWaves}</button>
        <button className={PRIMARY} onClick={() => onOp({ op: 'startDraft' })}>FINISH FREE AGENCY</button>
      </div>
      <p className="text-xs text-slate-400">CPU teams sign players each wave and asking prices fall {Math.round(OFFSEASON_TUNING.askDecayPerWave * 100)}% a wave.</p>
      <MarketList players={pool} ask={p => currentAsk(p, off)} canSign onSign={(id, y) => onOp({ op: 'sign', playerId: id, years: y })} />
    </section>
  );

  const used = new Set(off.draft ? off.draft.order.slice(0, off.draft.index) : []);
  const draft = (
    <section className="space-y-3">
      <div className="text-sm font-bold text-white">
        {clock ? `Round ${clock.round}, pick ${clock.pickNumber}: ${mineOnClock ? 'YOU ARE ON THE CLOCK' : nameOf(clock.currentTeamId)}` : 'The draft is over'}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={SECONDARY} disabled={mineOnClock} onClick={() => onOp({ op: 'simDraft', toEnd: false })}>SIM TO MY PICK</button>
        <button className={SECONDARY} onClick={() => onOp({ op: 'simDraft', toEnd: true })}>SIM WHOLE DRAFT</button>
      </div>
      <DraftBoard prospects={league.prospects} canDraft={mineOnClock} onDraft={id => onOp({ op: 'draft', prospectId: id })} />
      <details>
        <summary className={`${BTN} inline-flex items-center cursor-pointer border-slate-700 text-slate-300`}>TRADE PICKS</summary>
        <PickTrade picks={league.picks} userTeamId={setup.userTeamId} teams={teams} lockedIds={used} onTrade={(other, give, get) => onOp({ op: 'tradePicks', otherTeamId: other, give, get })} />
      </details>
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
      <button className={PRIMARY} disabled={problems.length > 0} onClick={onFinish}>START {off.draftYear} SEASON</button>
    </section>
  );

  const rosterList = (
    <section className="space-y-1">
      <div className="text-[11px] font-mono text-slate-500 uppercase tracking-widest">Your roster ({roster.length} of {OFFSEASON_TUNING.rosterMax})</div>
      {roster.map(p => {
        const cost = p.contract.yearsLeft > 0 ? releaseCost(p.contract) : { deadCap: 0, savings: 0 };
        return (
          <Row key={p.id} p={p} note={`${money(p.contract.capHit)} · ${Math.max(0, p.contract.yearsLeft)} YR LEFT`}>
            <button className={SECONDARY} onClick={() => onOp({ op: 'release', playerId: p.id })} title={`Dead cap ${money(cost.deadCap)}, saves ${money(cost.savings)}`}>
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
