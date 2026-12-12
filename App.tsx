import React, { useState, useEffect, useMemo, useReducer, useRef, SetStateAction } from 'react';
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
import OffseasonView from './components/OffseasonView';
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
import { Step } from './engine/offseason';
import { Action, createInitialState, franchiseReducer, PatchKey, PatchValues } from './store/franchiseStore';
import { CALIBRATION } from './engine/calibrationData';
import {
  advanceFranchise, advanceLabel, applyRecords, buildSimLeague, computeStandings, createSeason, gameFor, recordCoachedResult, SeasonState,
  seasonTeams, SeasonSummary, startNextSeason
} from './engine/season';

const App: React.FC = () => {
  // The single store: one reducer owns the whole franchise (the object the save system writes). See store/franchiseStore.ts.
  const [store, dispatch] = useReducer(franchiseReducer, undefined, createInitialState);
  const franchise = store.franchise;
  const {
    selectedTeamId, currentView, teams, allPlayers, coaches, tradeHistory, prospects, scouts, picks, coachProfile, leagueState, lastGameResult,
    season, seasonHistory, offseason, retired
  } = franchise;
  const weeklyProgressionSummary = store.weeklySummary;

  // Setters in the shape the older screens expect. Each one is one `patch` action on the store.
  const set = useMemo(() => {
    const make = <K extends PatchKey>(key: K) => (update: SetStateAction<PatchValues[K]>) => dispatch({ type: 'patch', key, update } as Action);
    return {
      teams: make('teams'), allPlayers: make('allPlayers'), coaches: make('coaches'), tradeHistory: make('tradeHistory'), prospects: make('prospects'),
      scouts: make('scouts'), picks: make('picks'), coachProfile: make('coachProfile'), leagueState: make('leagueState'), seasonHistory: make('seasonHistory')
    };
  }, []);
  const setCurrentView = (view: AppView) => dispatch({ type: 'setView', view });

  // Screen only state: nothing here is saved.
  const [coachOfficeInitialTab, setCoachOfficeInitialTab] = useState<'agenda' | 'skills' | 'press' | 'philosophy' | 'security'>('agenda');
  const [inspectingPlayer, setInspectingPlayer] = useState<Player | null>(null);
  const [loading, setLoading] = useState(true);
  const [showSaves, setShowSaves] = useState(false);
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
          set.teams(prev => {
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
        set.allPlayers(ensureFullTeamRosters(seedLeagueRosters(basePlayers, storedLeague)));
        // Use the real league salary cap when the contract source reported one.
        const liveCap = storedLeague.find(t => t.salaryCapM)?.salaryCapM;
        if (liveCap) set.leagueState(prev => ({ ...prev, salaryCap: liveCap }));
      } catch (err) {
        console.warn('Initialization using default local databases:', err);
      } finally {
        setLoading(false);
      }
    };
    initData();
  }, []);
  
  // ----- Save system -----
  const saves = useFranchiseSave(franchise, selectedTeamId !== null && !loading);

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

  const applyFranchise = (state: FranchiseState) => {
    loadedSaveRef.current = true;
    setInspectingPlayer(null);
    dispatch({ type: 'load', state: { ...state, currentView: (state.currentView as AppView) in AppView ? state.currentView : AppView.DASHBOARD } });
  };

  const offseasonSetup = () => ({ teams: seasonTeams(teams), userTeamId: selectedTeamId! });
  const currentStep = (): Step | null => offseason ? { league: { players: allPlayers, prospects, picks, retired }, offseason } : null;

  /** Advance Week. The weekly development uses the older progression service (random), so it runs here and its result goes to the store. */
  const nextWeek = () => {
    if (!selectedTeamId) return;
    if (season.status === 'complete' || offseason) { dispatch({ type: 'advance', progression: null }); return; }
    const { updatedPlayers, summary } = advanceWeekProgression(allPlayers, leagueState.week, leagueState.year, teams, selectedTeamId);
    dispatch({ type: 'advance', progression: { players: updatedPlayers, summary } });
  };

  const renderView = () => {
    if (!selectedTeamId) {
      return <TeamSelection onSelect={async id => { await saves.archiveAutosave().catch(() => undefined); dispatch({ type: 'selectTeam', teamId: id }); }} teams={teams} latestSave={saves.slots[0] ?? null} onContinue={async () => { const save = await saves.latestSave(); if (save) applyFranchise(save.state); }} onOpenSaves={() => setShowSaves(true)} />;
    }

    switch (currentView) {
      case AppView.COACH_OFFICE:
        return (
          <CoachOffice
            selectedTeamId={selectedTeamId}
            teams={teams}
            coachProfile={coachProfile}
            setCoachProfile={set.coachProfile}
            allPlayers={allPlayers}
            setAllPlayers={set.allPlayers}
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
        return <RosterView selectedTeamId={selectedTeamId} allPlayers={allPlayers} setAllPlayers={set.allPlayers} teams={teams} />;
      case AppView.FREE_AGENCY:
        return <FreeAgency userTeamId={selectedTeamId} allPlayers={allPlayers} cap={leagueState.salaryCap} step={currentStep()} dispatch={dispatch} error={store.actionError} />;
      case AppView.TRADE_CENTER:
        return (
          <TradeCenter 
            selectedTeamId={selectedTeamId} 
            allPlayers={allPlayers} 
            setAllPlayers={set.allPlayers}
            teams={teams} 
            tradeHistory={tradeHistory}
            setTradeHistory={set.tradeHistory}
            currentWeek={leagueState.week}
          />
        );
      case AppView.GAMEPLAN:
        return (
          <GamePlan 
            selectedTeamId={selectedTeamId} 
            currentWeek={leagueState.week} 
            allPlayers={allPlayers} 
            setAllPlayers={set.allPlayers}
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
            setAllPlayers={set.allPlayers}
            teams={teams}
            setTeams={set.teams}
            setView={setCurrentView}
            coachProfile={coachProfile}
            setCoachProfile={set.coachProfile}
            onCompleteGame={(result) => {
              dispatch({ type: 'coachedGame', result });
            }}
            onGoToPressConference={(result) => {
              dispatch({ type: 'coachedGame', result });
              setCoachOfficeInitialTab('press');
              setCurrentView(AppView.COACH_OFFICE);
            }}
          />
        );
      }
      case AppView.OFFSEASON: {
        const step = currentStep();
        if (!step) return <MatchGate title="No offseason" detail="The offseason opens after the Super Bowl." actionLabel="Open season" onAction={() => setCurrentView(AppView.SEASON)} />;
        return <OffseasonView step={step} setup={offseasonSetup()} teams={teams} error={store.actionError} onOp={op => dispatch({ type: 'offseason', ...op })} onFinish={() => dispatch({ type: 'finishOffseason' })} />;
      }
      case AppView.SEASON:
        return <SeasonView selectedTeamId={selectedTeamId} teams={teams} season={season} seasonHistory={seasonHistory} currentWeek={leagueState.week} onPlayGame={() => setCurrentView(AppView.MATCH)} />;
      case AppView.DRAFT:
        return (
          <DraftRoom userTeamId={selectedTeamId} teams={teams} prospects={prospects} picks={picks} step={currentStep()} setup={offseasonSetup()} dispatch={dispatch} error={store.actionError} />
        );
      case AppView.STAFF:
        return <StaffView selectedTeamId={selectedTeamId} coaches={coaches} setCoaches={set.coaches} teams={teams} />;
      case AppView.SCOUTING:
        return (
          <ScoutingView 
            selectedTeamId={selectedTeamId}
            prospects={prospects} 
            setProspects={set.prospects} 
            scouts={scouts} 
            setScouts={set.scouts} 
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

      {selectedTeamId && <Navigation currentView={currentView as AppView} setView={setCurrentView} selectedTeamId={selectedTeamId} teams={teams} coachProfile={coachProfile} offseasonActive={offseason !== null} />}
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
                    onClick={() => undefined}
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
                {offseason ? 'OPEN OFFSEASON' : season.status === 'complete' ? `BEGIN ${season.year + 1} OFFSEASON` : advanceLabel(season, leagueState.week)}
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
            onClose={() => dispatch({ type: 'dismissSummary' })}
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
              set.allPlayers(prev => prev.map(p => p.id === updated.id ? updated : p));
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