import React, { useState, useEffect, useMemo, useRef } from 'react';
import Navigation from './components/Navigation';
import Dashboard from './components/Dashboard';
import RosterView from './components/RosterView';
import FreeAgency from './components/FreeAgency';
import TradeCenter from './components/TradeCenter';
import GamePlan from './components/GamePlan';
import MatchSim from './components/MatchSim';
import DraftRoom from './components/DraftRoom';
import StaffView from './components/StaffView';
import ScoutingView from './components/ScoutingView';
import HallOfFame from './components/HallOfFame';
import TeamSelection from './components/TeamSelection';
import WeeklyProgressionReportModal from './components/WeeklyProgressionReportModal';
import PlayerProgressionModal from './components/PlayerProgressionModal';
import CoachOffice from './components/CoachOffice';
import SeasonView from './components/SeasonView';
import MatchGate from './components/MatchGate';
import { AppView, ScheduleMatch, DraftProspect, DraftPick, Scout, LeagueState, LeaguePhase, Player, Coach, TradeRecord, ProgressionWeekSummary, HeadCoachProfile, LastGameResult } from './types';
import { DRAFT_CLASS, INITIAL_PICKS, MOCK_SCOUTS, TEAMS_DB, MOCK_PLAYERS, MOCK_COACHES } from './constants';
import { ensureFullTeamRosters, REAL_NFL_PLAYERS } from './data/nflRosters';
import { nflverseService } from './services/nflverseService';
import { rosterService } from './services/rosterService';
import { seedLeagueRosters } from './engine/rosterMerge';
import { advanceWeekProgression } from './services/progressionService';
import { INITIAL_HEAD_COACH_PROFILE, createWeeklyAgenda } from './data/hc09Data';
import { Sparkles, TrendingUp, Award, Crown } from 'lucide-react';
import SaveManager, { SaveStatusBadge } from './components/SaveManager';
import { useFranchiseSave } from './hooks/useFranchiseSave';
import { FranchiseState } from './engine/save';
import { CALIBRATION } from './engine/calibrationData';
import {
  advanceFranchise, advanceLabel, applyRecords, buildSimLeague, computeStandings, createSeason, gameFor, recordCoachedResult, SeasonState,
  seasonTeams, SeasonSummary, startNextSeason
} from './engine/season';

const App: React.FC = () => {
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [currentView, setCurrentView] = useState<AppView>(AppView.DASHBOARD);
  const [teams, setTeams] = useState<Record<string, any>>(TEAMS_DB);
  const [allPlayers, setAllPlayers] = useState<Player[]>(MOCK_PLAYERS);
  const [lastGameResult, setLastGameResult] = useState<LastGameResult | null>(null);
  const [coachOfficeInitialTab, setCoachOfficeInitialTab] = useState<'agenda' | 'skills' | 'press' | 'philosophy' | 'security'>('agenda');
  const [coaches, setCoaches] = useState<Coach[]>(MOCK_COACHES);
  const [tradeHistory, setTradeHistory] = useState<TradeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  // Set once a save is loaded, so the startup league fetch cannot overwrite it.
  const loadedSaveRef = useRef(false);

  
  useEffect(() => {
    const initData = async () => {
      setLoading(true);
      try {
        const [nflTeams, nflPlayers] = await Promise.all([
          nflverseService.fetchTeams().catch(() => []),
          nflverseService.fetchRosters().catch(() => [])
        ]);
        
        if (nflTeams && nflTeams.length > 0 && !loadedSaveRef.current) {
          setTeams(prev => {
            const newTeams = { ...prev };
            nflTeams.forEach(nt => {
              if (newTeams[nt.team_abbr]) {
                newTeams[nt.team_abbr] = {
                  ...newTeams[nt.team_abbr],
                  name: nt.team_nick,
                  city: nt.team_name.replace(nt.team_nick, '').trim(),
                  logo: nt.team_logo_espn || nt.team_logo_wikipedia,
                  primaryColor: nt.team_color,
                  secondaryColor: nt.team_color2
                };
              }
            });
            return newTeams;
          });
        }

        let basePlayers: Player[] = REAL_NFL_PLAYERS;
        if (nflPlayers && nflPlayers.length > 0) {
          const curatedNames = new Set(REAL_NFL_PLAYERS.map(p => p.name.toLowerCase()));
          const nonCurated = nflPlayers.filter(p => !curatedNames.has(p.name.toLowerCase()));
          basePlayers = [...REAL_NFL_PLAYERS, ...nonCurated];
        }
        // Teams with a stored live roster (server cache or snapshot) replace their base roster.
        const storedLeague = await rosterService.fetchStoredLeague();
        // A save the user loaded while this was running wins over the freshly fetched league.
        if (loadedSaveRef.current) return;
        setAllPlayers(ensureFullTeamRosters(seedLeagueRosters(basePlayers, storedLeague)));
        // Use the real league salary cap when the contract source reported one.
        const liveCap = storedLeague.find(t => t.salaryCapM)?.salaryCapM;
        if (liveCap) setLeagueState(prev => ({ ...prev, salaryCap: liveCap }));
      } catch (err) {
        console.warn('Initialization using default local databases:', err);
      } finally {
        setLoading(false);
      }
    };
    initData();
  }, []);
  
  // Global State
  const [prospects, setProspects] = useState<DraftProspect[]>(DRAFT_CLASS);
  const [scouts, setScouts] = useState<Scout[]>(MOCK_SCOUTS);
  const [picks, setPicks] = useState<DraftPick[]>(INITIAL_PICKS);
  const [teamBudget, setTeamBudget] = useState(255.4); // Cap space in millions
  const [weeklyProgressionSummary, setWeeklyProgressionSummary] = useState<ProgressionWeekSummary | null>(null);
  const [inspectingPlayer, setInspectingPlayer] = useState<Player | null>(null);
  const [coachProfile, setCoachProfile] = useState<HeadCoachProfile>(INITIAL_HEAD_COACH_PROFILE);
  const [leagueState, setLeagueState] = useState<LeagueState>({
    currentPhase: LeaguePhase.REGULAR_SEASON,
    week: 1,
    year: 2027,
    salaryCap: 255.4,
    difficulty: 'Simulation'
  });
  // The season: schedule, scores and playoff bracket. Team records are derived from it.
  const [season, setSeason] = useState<SeasonState>(() => createSeason(2027, seasonTeams(TEAMS_DB)));
  const [seasonHistory, setSeasonHistory] = useState<SeasonSummary[]>([]);

  // ----- Save system -----
  const franchise: FranchiseState = useMemo(() => ({
    selectedTeamId, currentView, teams, allPlayers, coaches, tradeHistory, prospects, scouts, picks, teamBudget, coachProfile, leagueState, lastGameResult, season, seasonHistory
  }), [selectedTeamId, currentView, teams, allPlayers, coaches, tradeHistory, prospects, scouts, picks, teamBudget, coachProfile, leagueState, lastGameResult, season, seasonHistory]);
  const saves = useFranchiseSave(franchise, selectedTeamId !== null && !loading);
  const [showSaves, setShowSaves] = useState(false);

  // Team records are never edited by hand: they are rebuilt from the season whenever it changes.
  useEffect(() => { setTeams(prev => applyRecords(prev, season)); }, [season]);
  const scheduleMatches: ScheduleMatch[] = useMemo(() => season.games.map(g => ({
    week: g.week, homeTeamId: g.homeId, awayTeamId: g.awayId, isCompleted: g.played,
    score: g.played ? { home: g.homeScore!, away: g.awayScore! } : undefined
  })), [season.games]);
  const pointDiff = useMemo(
    () => Object.fromEntries(computeStandings(season.games, seasonTeams(teams), season.year).map(r => [r.id, r.diff])),
    [season.games, season.year, teams]
  );
  /** The player's scheduled game this week, or undefined on a bye or once out of the playoffs. */
  const userGame = selectedTeamId ? gameFor(season, selectedTeamId, leagueState.week) : undefined;
  /** Stores the score of a game the player coached. Safe to call twice for the same game. */
  const recordCoachedGame = (result: LastGameResult) => {
    if (!selectedTeamId) return;
    setSeason(prev => recordCoachedResult(prev, selectedTeamId, result.week, result.userScore, result.opponentScore));
  };

  const applyFranchise = (state: FranchiseState) => {
    loadedSaveRef.current = true;
    setTeams(state.teams); setAllPlayers(state.allPlayers); setCoaches(state.coaches); setTradeHistory(state.tradeHistory);
    setProspects(state.prospects); setScouts(state.scouts); setPicks(state.picks); setTeamBudget(state.teamBudget);
    setCoachProfile(state.coachProfile); setLeagueState(state.leagueState); setLastGameResult(state.lastGameResult);
    setSeason(state.season); setSeasonHistory(state.seasonHistory);
    setWeeklyProgressionSummary(null); setInspectingPlayer(null);
    setCurrentView((state.currentView as AppView) in AppView ? (state.currentView as AppView) : AppView.DASHBOARD);
    setSelectedTeamId(state.selectedTeamId);
  };

  const nextWeek = () => {
    if (!selectedTeamId) return;
    // A finished season rolls into the next one.
    if (season.status === 'complete') {
      const next = startNextSeason(season, teams, leagueState);
      setSeason(next.season); setTeams(next.teams); setLeagueState(next.leagueState); setLastGameResult(null);
      setCoachProfile(prev => ({ ...prev, weeklyAgenda: createWeeklyAgenda(1, 'Upcoming Opponent'), completedAgendaDays: 0, opponentPrepScore: 30 }));
      return;
    }

    // Weekly player progression and development.
    const { updatedPlayers, summary } = advanceWeekProgression(allPlayers, leagueState.week, leagueState.year, teams, selectedTeamId);
    setAllPlayers(updatedPlayers);
    setWeeklyProgressionSummary(summary);

    // The season engine plays every game of the week the player did not coach, then sets up the next stage.
    const out = advanceFranchise({
      season, teams, leagueState, seasonHistory, selectedTeamId, league: buildSimLeague(updatedPlayers, CALIBRATION)
    });
    setSeason(out.season);
    setSeasonHistory(out.seasonHistory);
    setLeagueState(out.leagueState);
    if (out.userResult) setLastGameResult(out.userResult);

    // New weekly agenda against the real next opponent.
    const opponent = out.nextOpponentId ? teams[out.nextOpponentId] : null;
    setCoachProfile(prev => ({
      ...prev,
      weeklyAgenda: createWeeklyAgenda(out.leagueState.week, opponent ? `${opponent.city} ${opponent.name}` : 'No game this week'),
      completedAgendaDays: 0,
      opponentPrepScore: 30,
      coachPoints: prev.coachPoints + 75,
      totalCpEarned: prev.totalCpEarned + 75
    }));
  };

  const renderView = () => {
    if (!selectedTeamId) {
      return <TeamSelection onSelect={async id => { await saves.archiveAutosave().catch(() => undefined); setSelectedTeamId(id); }} teams={teams} latestSave={saves.slots[0] ?? null} onContinue={async () => { const save = await saves.latestSave(); if (save) applyFranchise(save.state); }} onOpenSaves={() => setShowSaves(true)} />;
    }

    switch (currentView) {
      case AppView.COACH_OFFICE:
        return (
          <CoachOffice
            selectedTeamId={selectedTeamId}
            teams={teams}
            coachProfile={coachProfile}
            setCoachProfile={setCoachProfile}
            allPlayers={allPlayers}
            setAllPlayers={setAllPlayers}
            currentWeek={leagueState.week}
            lastGameResult={lastGameResult}
            initialTab={coachOfficeInitialTab}
            onLaunchGame={() => {
              setCoachOfficeInitialTab('agenda');
              setCurrentView(AppView.MATCH);
            }}
          />
        );
      case AppView.DASHBOARD:
        return <Dashboard selectedTeamId={selectedTeamId} leaguePhase={leagueState.currentPhase} currentWeek={leagueState.week} teams={teams} allPlayers={allPlayers} schedule={scheduleMatches} pointDiff={pointDiff} />;
      case AppView.ROSTER:
        return <RosterView selectedTeamId={selectedTeamId} allPlayers={allPlayers} setAllPlayers={setAllPlayers} teams={teams} />;
      case AppView.FREE_AGENCY:
        return <FreeAgency selectedTeamId={selectedTeamId} allPlayers={allPlayers} setAllPlayers={setAllPlayers} />;
      case AppView.TRADE_CENTER:
        return (
          <TradeCenter 
            selectedTeamId={selectedTeamId} 
            allPlayers={allPlayers} 
            setAllPlayers={setAllPlayers}
            teams={teams} 
            tradeHistory={tradeHistory}
            setTradeHistory={setTradeHistory}
            currentWeek={leagueState.week}
          />
        );
      case AppView.GAMEPLAN:
        return (
          <GamePlan 
            selectedTeamId={selectedTeamId} 
            currentWeek={leagueState.week} 
            allPlayers={allPlayers} 
            setAllPlayers={setAllPlayers}
            teams={teams} 
            schedule={scheduleMatches}
          />
        );
      case AppView.MATCH: {
        if (season.status === 'complete') {
          return <MatchGate title="Season complete" detail="The season is over. Use the start button in the top bar to begin the next one." />;
        }
        if (!userGame) {
          return <MatchGate title={season.status === 'playoffs' ? 'Not in this round' : 'Bye week'} detail="Your team does not play this week. Advance the week when you are ready." />;
        }
        if (userGame.played) {
          return <MatchGate title="Game played" detail={`Final: ${teams[userGame.awayId]?.name ?? userGame.awayId} ${userGame.awayScore}, ${teams[userGame.homeId]?.name ?? userGame.homeId} ${userGame.homeScore}. Advance the week to continue.`} actionLabel="Open season" onAction={() => setCurrentView(AppView.SEASON)} />;
        }
        const userHosts = userGame.homeId === selectedTeamId;
        return (
          <MatchSim
            // A new fixture gets a fresh screen state.
            key={userGame.id}
            fixture={{ year: season.year, opponentId: userHosts ? userGame.awayId : userGame.homeId, isHome: userHosts, neutral: !!userGame.neutral }}
            selectedTeamId={selectedTeamId}
            currentWeek={leagueState.week}
            allPlayers={allPlayers}
            setAllPlayers={setAllPlayers}
            teams={teams}
            setTeams={setTeams}
            setView={setCurrentView}
            coachProfile={coachProfile}
            setCoachProfile={setCoachProfile}
            onCompleteGame={(result) => {
              recordCoachedGame(result);
              setLastGameResult(result);
            }}
            onGoToPressConference={(result) => {
              recordCoachedGame(result);
              setLastGameResult(result);
              setCoachOfficeInitialTab('press');
              setCurrentView(AppView.COACH_OFFICE);
            }}
          />
        );
      }
      case AppView.SEASON:
        return <SeasonView selectedTeamId={selectedTeamId} teams={teams} season={season} seasonHistory={seasonHistory} currentWeek={leagueState.week} onPlayGame={() => setCurrentView(AppView.MATCH)} />;
      case AppView.DRAFT:
        return (
          <DraftRoom 
            selectedTeamId={selectedTeamId}
            prospects={prospects} 
            setProspects={setProspects} 
            picks={picks} 
            setPicks={setPicks} 
            teams={teams}
            allPlayers={allPlayers}
          />
        );
      case AppView.STAFF:
        return <StaffView selectedTeamId={selectedTeamId} coaches={coaches} setCoaches={setCoaches} teams={teams} />;
      case AppView.SCOUTING:
        return (
          <ScoutingView 
            selectedTeamId={selectedTeamId}
            prospects={prospects} 
            setProspects={setProspects} 
            scouts={scouts} 
            setScouts={setScouts} 
          />
        );
      case AppView.HALL_OF_FAME:
        return (
          <HallOfFame
            selectedTeamId={selectedTeamId}
            allPlayers={allPlayers}
            teams={teams}
          />
        );
      default:
        return <Dashboard selectedTeamId={selectedTeamId} leaguePhase={leagueState.currentPhase} currentWeek={leagueState.week} teams={teams} allPlayers={allPlayers} schedule={scheduleMatches} pointDiff={pointDiff} />;
    }
  };

  return (
    <div className="flex h-screen bg-[#05070a] text-slate-200 overflow-hidden font-sans selection:bg-cyan-500/30 relative">
      {/* Visual Effects Layer */}
      <div className="absolute inset-0 grid-lines opacity-20 pointer-events-none"></div>
      <div className="scan-line"></div>

      {selectedTeamId && <Navigation currentView={currentView} setView={setCurrentView} selectedTeamId={selectedTeamId} teams={teams} coachProfile={coachProfile} />}
      <main className="flex-1 relative overflow-hidden flex flex-col z-10">
        {/* League Status Bar */}
        {selectedTeamId && (() => {
          const teamPlayers = allPlayers.filter(p => p.teamId === selectedTeamId);
          const playersWithSP = teamPlayers.filter(p => (p.skillPoints || 0) > 0);

          return (
            <div className="bg-slate-900 border-b border-slate-800 px-6 py-2 flex justify-between items-center z-10">
              <div className="flex gap-6 items-center">
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-500 uppercase font-bold tracking-widest">League Year</span>
                  <span className="text-sm font-bold text-white">{leagueState.year}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-500 uppercase font-bold tracking-widest">Phase</span>
                  <span className="text-sm font-bold text-cyan-400">{leagueState.currentPhase.replace('_', ' ')}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] text-slate-500 uppercase font-bold tracking-widest">Week</span>
                  <span className="text-sm font-bold text-white">{leagueState.week}</span>
                </div>

                {/* NFL Head Coach 2009 Coach Office Quick Access */}
                <button
                  onClick={() => setCurrentView(AppView.COACH_OFFICE)}
                  className="flex items-center gap-2 px-3 py-1 bg-amber-500/10 border border-amber-500/40 text-amber-400 text-xs font-mono font-bold hover:bg-amber-500/20 transition-all shadow-[0_0_10px_rgba(245,158,11,0.15)]"
                >
                  <Crown size={13} className="text-amber-400" />
                  <span>{coachProfile.coachPoints} CP // {coachProfile.opponentPrepScore}% PREP</span>
                </button>

                {/* Skill Points Ready Notification */}
                {playersWithSP.length > 0 && (
                  <button
                    onClick={() => setCurrentView(AppView.ROSTER)}
                    className="flex items-center gap-2 px-3 py-1 bg-cyan-500/10 border border-cyan-500/40 text-cyan-400 text-xs font-mono font-bold animate-pulse hover:bg-cyan-500/20 transition-all"
                  >
                    <Sparkles size={13} />
                    <span>{playersWithSP.length} PLAYER{playersWithSP.length > 1 ? 'S' : ''} WITH SKILL POINTS</span>
                  </button>
                )}

                {/* Latest Weekly Progression Summary button */}
                {weeklyProgressionSummary && (
                  <button
                    onClick={() => setWeeklyProgressionSummary(weeklyProgressionSummary)}
                    className="flex items-center gap-1.5 px-3 py-1 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-mono font-bold hover:bg-emerald-500/20 transition-all"
                  >
                    <TrendingUp size={13} />
                    <span>DEV REPORT (WK {weeklyProgressionSummary.week})</span>
                  </button>
                )}
              </div>
              
              <SaveStatusBadge status={saves.status} lastSavedAt={saves.lastSavedAt} error={saves.error} onClick={() => setShowSaves(true)} />
              <button 
                onClick={nextWeek}
                className="bg-cyan-600 hover:bg-cyan-500 text-white px-4 py-1.5 rounded-none text-xs font-bold font-mono uppercase tracking-wider transition-colors flex items-center gap-2 shadow-[0_0_15px_rgba(8,145,178,0.3)]"
              >
                {advanceLabel(season, leagueState.week)}
              </button>
            </div>
          );
        })()}
        
        <div className="flex-1 relative overflow-hidden">
          {renderView()}
        </div>

        {/* Weekly Progression Report Modal */}
        {weeklyProgressionSummary && (
          <WeeklyProgressionReportModal
            summary={weeklyProgressionSummary}
            onClose={() => setWeeklyProgressionSummary(null)}
            onSelectPlayer={(p) => {
              setInspectingPlayer(p);
            }}
            allPlayers={allPlayers}
          />
        )}

        {/* Detailed Player Progression Modal */}
        {inspectingPlayer && selectedTeamId && (
          <PlayerProgressionModal
            player={inspectingPlayer}
            onClose={() => setInspectingPlayer(null)}
            onUpdatePlayer={(updated) => {
              setAllPlayers(prev => prev.map(p => p.id === updated.id ? updated : p));
              setInspectingPlayer(updated);
            }}
            team={teams[selectedTeamId] || TEAMS_DB[selectedTeamId]}
          />
        )}
      </main>
      {showSaves && (
        <SaveManager
          slots={saves.slots}
          canSave={selectedTeamId !== null}
          onClose={() => setShowSaves(false)}
          onLoad={async id => { const save = await saves.load(id); applyFranchise(save.state); setShowSaves(false); }}
          onSave={async (name, id) => { await saves.saveSlot(name, id); }}
          onDelete={saves.remove}
          onExport={saves.load}
          onImport={async save => { await saves.importSave(save); }}
        />
      )}
    </div>
  );
};

export default App;