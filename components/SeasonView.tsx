import React, { useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Play, Trophy } from 'lucide-react';
import {
  computeStandings, FINAL_WEEK, gameFor, PLAYOFF_WEEK, recordText, SeasonGame, SeasonState, SeasonSummary, seasonTeams, StandingsRow, winnerOf
} from '../engine/season';

/**
 * Season screen: the user's schedule with results, every game of a week, standings with the playoff picture, and
 * the playoff bracket. It only shows what the season engine computed; no rules live here.
 */
interface SeasonViewProps {
  selectedTeamId: string;
  teams: Record<string, any>;
  season: SeasonState;
  seasonHistory: SeasonSummary[];
  currentWeek: number;
  /** Opens the gameday screen. */
  onPlayGame: () => void;
}

type Tab = 'schedule' | 'scoreboard' | 'standings' | 'playoffs';

const ROUND_LABEL: Record<number, string> = {
  [PLAYOFF_WEEK.wildcard]: 'WILD CARD', [PLAYOFF_WEEK.divisional]: 'DIVISIONAL', [PLAYOFF_WEEK.conference]: 'CONFERENCE FINAL', [PLAYOFF_WEEK.superbowl]: 'SUPER BOWL'
};
const weekLabel = (week: number) => ROUND_LABEL[week] ?? `WEEK ${week}`;

const TAB_BUTTON = 'min-h-[44px] px-4 text-[11px] font-mono font-bold uppercase tracking-widest border transition-colors';

const SeasonView: React.FC<SeasonViewProps> = ({ selectedTeamId, teams, season, seasonHistory, currentWeek, onPlayGame }) => {
  const [tab, setTab] = useState<Tab>('schedule');
  const [scoreboardWeek, setScoreboardWeek] = useState(Math.min(currentWeek, FINAL_WEEK));
  const [standingsMode, setStandingsMode] = useState<'division' | 'conference'>('division');

  const standings = useMemo(() => computeStandings(season.games, seasonTeams(teams), season.year), [season.games, season.year, teams]);
  const row = (id: string) => standings.find(r => r.id === id);
  const nameOf = (id: string) => (teams[id] ? `${teams[id].city} ${teams[id].name}` : id);
  const mine = row(selectedTeamId);
  const weeksWithGames = useMemo(() => [...new Set(season.games.map(g => g.week))].sort((a, b) => a - b), [season.games]);

  const result = (game: SeasonGame) => {
    if (!game.played) return null;
    const isHome = game.homeId === selectedTeamId;
    const own = isHome ? game.homeScore! : game.awayScore!;
    const other = isHome ? game.awayScore! : game.homeScore!;
    return { own, other, letter: own > other ? 'W' : own < other ? 'L' : 'T' };
  };

  // ---- My schedule --------------------------------------------------------------------------------------------
  const myGames = season.games.filter(g => g.homeId === selectedTeamId || g.awayId === selectedTeamId);
  const scheduleRows: React.ReactNode[] = [];
  for (let week = 1; week <= 18; week++) {
    const game = myGames.find(g => g.week === week);
    scheduleRows.push(<ScheduleRow key={week} week={week} label={weekLabel(week)} game={game} current={week === currentWeek} />);
  }
  for (const game of myGames.filter(g => g.kind !== 'regular')) {
    scheduleRows.push(<ScheduleRow key={game.id} week={game.week} label={weekLabel(game.week)} game={game} current={game.week === currentWeek} />);
  }

  function ScheduleRow({ week, label, game, current }: { week: number; label: string; game?: SeasonGame; current: boolean }) {
    const base = `flex items-center gap-3 px-4 min-h-[52px] border-b border-[#1a222e] ${current ? 'bg-cyan-500/5 border-l-2 border-l-cyan-400' : ''}`;
    if (!game) {
      const outOfPlayoffs = week > 18;
      if (outOfPlayoffs) return null;
      return <div className={base}><span className="w-24 text-[10px] font-mono text-slate-500">{label}</span><span className="text-xs font-mono text-slate-500 italic">BYE WEEK</span></div>;
    }
    const isHome = game.homeId === selectedTeamId;
    const oppId = isHome ? game.awayId : game.homeId;
    const opp = row(oppId);
    const r = result(game);
    return (
      <div className={base}>
        <span className="w-24 text-[10px] font-mono text-slate-500 shrink-0">{label}</span>
        <span className="text-[10px] font-mono text-slate-500 w-6 shrink-0">{game.neutral ? 'N' : isHome ? 'vs' : '@'}</span>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-bold text-white truncate">{nameOf(oppId)}</div>
          {opp && game.kind === 'regular' && <div className="text-[10px] font-mono text-slate-500">{recordText(opp)}</div>}
        </div>
        {r ? (
          <div className="text-right shrink-0">
            <span className={`text-sm font-mono font-bold ${r.letter === 'W' ? 'text-emerald-400' : r.letter === 'L' ? 'text-red-400' : 'text-slate-300'}`}>{r.letter} {r.own}-{r.other}</span>
            <div className="text-[9px] font-mono text-slate-600">{game.source === 'coached' ? 'COACHED' : 'SIMULATED'}</div>
          </div>
        ) : current ? (
          <button onClick={onPlayGame} className="min-h-[44px] px-4 bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-mono font-bold uppercase tracking-widest flex items-center gap-2 shrink-0">
            <Play size={14} /> Gameday
          </button>
        ) : <span className="text-[10px] font-mono text-slate-600 shrink-0">UPCOMING</span>}
      </div>
    );
  }

  // ---- Scoreboard ---------------------------------------------------------------------------------------------
  const weekGames = season.games.filter(g => g.week === scoreboardWeek);
  const stepWeek = (delta: number) => {
    const index = weeksWithGames.indexOf(scoreboardWeek);
    const next = weeksWithGames[Math.min(weeksWithGames.length - 1, Math.max(0, index + delta))];
    if (next !== undefined) setScoreboardWeek(next);
  };

  // ---- Standings ----------------------------------------------------------------------------------------------
  const standingsTable = (rows: StandingsRow[], showSeed: boolean) => (
    <div className="overflow-x-auto">
      <table className="w-full text-xs font-mono min-w-[460px]">
        <thead>
          <tr className="text-slate-500 text-[10px] uppercase tracking-widest border-b border-[#1a222e]">
            {showSeed && <th className="text-left py-2 pl-3 w-8">#</th>}
            <th className="text-left py-2 pl-3">Team</th>
            <th className="text-right py-2">W-L-T</th><th className="text-right py-2">PCT</th><th className="text-right py-2">PF</th>
            <th className="text-right py-2">PA</th><th className="text-right py-2">DIFF</th><th className="text-right py-2 pr-3">STRK</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <React.Fragment key={r.id}>
              <tr className={`border-b border-[#1a222e] min-h-[44px] ${r.id === selectedTeamId ? 'bg-cyan-500/10 text-white' : 'text-slate-300'}`}>
                {showSeed && <td className="py-3 pl-3 text-cyan-400 font-bold">{r.seed ?? ''}</td>}
                <td className="py-3 pl-3 font-bold whitespace-nowrap">{r.id}<span className="ml-2 text-slate-500 font-normal hidden sm:inline">{teams[r.id]?.name}</span></td>
                <td className="py-3 text-right">{recordText(r)}</td>
                <td className="py-3 text-right">{r.pct.toFixed(3).replace(/^0/, '')}</td>
                <td className="py-3 text-right">{r.pf}</td><td className="py-3 text-right">{r.pa}</td>
                <td className={`py-3 text-right ${r.diff > 0 ? 'text-emerald-400' : r.diff < 0 ? 'text-red-400' : ''}`}>{r.diff > 0 ? `+${r.diff}` : r.diff}</td>
                <td className="py-3 pr-3 text-right">{r.streak}</td>
              </tr>
              {showSeed && i === 6 && <tr><td colSpan={8} className="text-[9px] text-center text-slate-600 py-1 border-b border-dashed border-slate-700">PLAYOFF LINE</td></tr>}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
  const byDivisionRank = (a: StandingsRow, b: StandingsRow) => a.divisionRank - b.divisionRank;
  const divisions = [...new Set(standings.map(r => r.division))].sort();
  /** Seeded teams first (1 to 7), then the rest ordered by record, for the conference table. */
  const conferenceRows = (conf: 'AFC' | 'NFC') => {
    const all = standings.filter(r => r.conference === conf);
    const seeded = all.filter(r => r.seed !== undefined).sort((a, b) => a.seed! - b.seed!);
    const rest = all.filter(r => r.seed === undefined).sort((a, b) => b.pct - a.pct || b.diff - a.diff);
    return [...seeded, ...rest];
  };

  // ---- Playoffs -----------------------------------------------------------------------------------------------
  const playoffRounds = [PLAYOFF_WEEK.wildcard, PLAYOFF_WEEK.divisional, PLAYOFF_WEEK.conference, PLAYOFF_WEEK.superbowl];

  return (
    <div className="h-full overflow-y-auto bg-[#05070a] text-slate-200">
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-[0.3em] text-cyan-500 flex items-center gap-2"><Calendar size={12} /> Season {season.year}</div>
            <h2 className="text-2xl font-bold text-white header-font uppercase italic tracking-wider">
              {season.status === 'complete' ? 'Season complete' : weekLabel(currentWeek)}
            </h2>
          </div>
          {mine && (
            <div className="text-right font-mono">
              <div className="text-xl font-bold text-white">{recordText(mine)}</div>
              <div className="text-[10px] text-slate-500 uppercase tracking-widest">{mine.division} #{mine.divisionRank}{mine.seed && mine.w + mine.l + mine.t > 0 ? ` // SEED ${mine.seed}` : ''}</div>
            </div>
          )}
        </div>

        {season.status === 'complete' && season.champion && (
          <div className="border border-amber-500/40 bg-amber-500/10 p-4 flex items-center gap-3">
            <Trophy className="text-amber-400 shrink-0" />
            <div className="text-sm"><strong className="text-amber-300">{nameOf(season.champion)}</strong> won Super Bowl {season.year}. Press the start button in the top bar to begin {season.year + 1}.</div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {(['schedule', 'scoreboard', 'standings', 'playoffs'] as Tab[]).map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`${TAB_BUTTON} ${tab === t ? 'bg-cyan-500 text-black border-cyan-400' : 'text-slate-400 border-[#1a222e] hover:text-white'}`}>
              {t === 'schedule' ? 'My schedule' : t}
            </button>
          ))}
        </div>

        {tab === 'schedule' && (
          <div className="space-y-4">
            <div className="border border-[#1a222e] bg-[#0a0e14]">{scheduleRows}</div>
            {seasonHistory.length > 0 && (
              <div className="border border-[#1a222e] bg-[#0a0e14]">
                <div className="px-4 py-2 text-[10px] font-mono uppercase tracking-widest text-slate-500 border-b border-[#1a222e]">Franchise history</div>
                {[...seasonHistory].reverse().map(h => (
                  <div key={h.year} className="px-4 min-h-[44px] flex items-center justify-between gap-3 border-b border-[#1a222e] text-xs font-mono">
                    <span className="text-white font-bold">{h.year}</span>
                    <span className="text-slate-400 flex-1">{h.userRecord} // {h.userOutcome}</span>
                    <span className="text-amber-400">Champion {h.champion}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'scoreboard' && (
          <div className="border border-[#1a222e] bg-[#0a0e14]">
            <div className="flex items-center justify-between px-2 border-b border-[#1a222e]">
              <button aria-label="Previous week" onClick={() => stepWeek(-1)} className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-white"><ChevronLeft /></button>
              <span className="text-xs font-mono font-bold uppercase tracking-widest text-white">{weekLabel(scoreboardWeek)}</span>
              <button aria-label="Next week" onClick={() => stepWeek(1)} className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-white"><ChevronRight /></button>
            </div>
            {weekGames.length === 0 && <div className="p-4 text-xs font-mono text-slate-500">No games scheduled.</div>}
            {weekGames.map(g => <ScoreRow key={g.id} game={g} />)}
          </div>
        )}

        {tab === 'standings' && (
          <div className="space-y-4">
            <div className="flex gap-2">
              {(['division', 'conference'] as const).map(m => (
                <button key={m} onClick={() => setStandingsMode(m)}
                  className={`${TAB_BUTTON} ${standingsMode === m ? 'bg-slate-200 text-black border-slate-200' : 'text-slate-400 border-[#1a222e]'}`}>{m}</button>
              ))}
            </div>
            {season.status === 'regular' && <div className="text-[10px] font-mono text-slate-500">Seeds shown are the picture if the season ended today.</div>}
            {standingsMode === 'division'
              ? divisions.map(d => (
                <div key={d} className="border border-[#1a222e] bg-[#0a0e14]">
                  <div className="px-3 py-2 text-[10px] font-mono uppercase tracking-widest text-cyan-500 border-b border-[#1a222e]">{d}</div>
                  {standingsTable(standings.filter(r => r.division === d).sort(byDivisionRank), false)}
                </div>
              ))
              : (['AFC', 'NFC'] as const).map(c => (
                <div key={c} className="border border-[#1a222e] bg-[#0a0e14]">
                  <div className="px-3 py-2 text-[10px] font-mono uppercase tracking-widest text-cyan-500 border-b border-[#1a222e]">{c} playoff picture</div>
                  {standingsTable(conferenceRows(c), true)}
                </div>
              ))}
          </div>
        )}

        {tab === 'playoffs' && (
          <div className="space-y-4">
            {!season.seeds && (
              <div className="border border-[#1a222e] bg-[#0a0e14] p-4 text-xs font-mono text-slate-400">
                The bracket is set after week 18. Current seeds if the season ended today:
                <div className="grid sm:grid-cols-2 gap-3 mt-3">
                  {(['AFC', 'NFC'] as const).map(c => (
                    <div key={c}>
                      <div className="text-cyan-500 mb-1">{c}</div>
                      {conferenceRows(c).filter(r => r.seed).map(r => <div key={r.id} className="min-h-[32px] flex items-center gap-2"><span className="text-cyan-400 w-4">{r.seed}</span><span className={r.id === selectedTeamId ? 'text-white font-bold' : ''}>{nameOf(r.id)}</span><span className="ml-auto text-slate-500">{recordText(r)}</span></div>)}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {season.seeds && playoffRounds.map(week => {
              const games = season.games.filter(g => g.week === week);
              if (games.length === 0) return null;
              return (
                <div key={week} className="border border-[#1a222e] bg-[#0a0e14]">
                  <div className="px-3 py-2 text-[10px] font-mono uppercase tracking-widest text-cyan-500 border-b border-[#1a222e]">{weekLabel(week)}</div>
                  {games.map(g => <ScoreRow key={g.id} game={g} seeded />)}
                </div>
              );
            })}
            {season.seeds && season.games.filter(g => g.week === PLAYOFF_WEEK.divisional).length === 0 && (
              <div className="text-[10px] font-mono text-slate-500">Later rounds appear as each round finishes. Seeds with a bye: {season.seeds.AFC[0]} and {season.seeds.NFC[0]}.</div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  function ScoreRow({ game, seeded = false }: { game: SeasonGame; seeded?: boolean }) {
    const winner = winnerOf(game);
    const seedText = (id: string) => {
      if (!seeded || !season.seeds) return '';
      const s = season.seeds.AFC.indexOf(id) >= 0 ? season.seeds.AFC.indexOf(id) : season.seeds.NFC.indexOf(id);
      return s >= 0 ? `(${s + 1}) ` : '';
    };
    const line = (id: string, score?: number) => (
      <div className={`flex items-center justify-between min-h-[36px] ${id === selectedTeamId ? 'text-cyan-300' : ''} ${winner === id ? 'text-white font-bold' : 'text-slate-400'}`}>
        <span className="truncate">{seedText(id)}{nameOf(id)}</span>
        <span className="font-mono w-10 text-right">{game.played ? score : ''}</span>
      </div>
    );
    const mineHere = game.homeId === selectedTeamId || game.awayId === selectedTeamId;
    return (
      <div className={`px-4 py-2 border-b border-[#1a222e] text-sm ${mineHere ? 'bg-cyan-500/5' : ''}`}>
        {line(game.awayId, game.awayScore)}
        {line(game.homeId, game.homeScore)}
        <div className="text-[9px] font-mono text-slate-600 uppercase">{game.neutral ? 'Neutral site' : game.played ? 'Final' : 'Not played'}{game.source === 'coached' ? ' // coached' : ''}</div>
      </div>
    );
  }
};

export default SeasonView;
