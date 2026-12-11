import React, { useState, useEffect, useRef, useMemo } from 'react';
import { OFFENSIVE_PLAYS, TEAMS_DB, MOCK_PLAYERS } from '../constants';
import { SCHEDULE_2027 } from '../schedule';
import { Play, GameEvent, Player, Position, AppView, HighlightPackage, HeadCoachProfile, PlayerComposureLevel, SidelineReactionType, SidelineConferenceLog, LastGameResult } from '../types';
import { POST_GAME_PRESS_QUESTIONS } from '../data/hc09Data';
import { Play as PlayIcon, Clock, ShieldAlert, Wind, ChevronUp, CloudRain, Sun, Zap, Activity, Trophy, BarChart2, Award, ListFilter, RotateCcw, Video, Film, Sparkles, Radio, Tv, Maximize2, RefreshCw, Thermometer, CloudSnow, Shield, Flag, MessageSquare, Headphones, Flame, AlertOctagon, CheckCircle2, UserCheck, HelpCircle, Brain } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { parseSimCalibration } from '../engine/simCalibration';
import simCalibrationJson from '../data/snapshots/sim-calibration.json';
import { createGame, stepGame, SIM_TUNING, GameState, SimContext, createRng } from '../engine/sim';
import {
  addEventToStats, adjustUnits, awardChallenge, buildMatchContext, coachBonusPoints, COMPOSURE_RATING_POINTS, emptySideStats,
  leagueUnits, playToCall, toGameEvent, winProbability
} from '../engine/sim/session';

// The calibration ships with the app so a match works offline. It is validated once at load.
const CALIBRATION = parseSimCalibration(simCalibrationJson);

export interface WeatherConfig {
  type: 'Clear' | 'Snow' | 'Windy' | 'Rain' | 'Dome';
  label: string;
  temp: number;
  windSpeed: number;
  passModifier: number;
  rushModifier: number;
  fumbleRisk: number;
  kickingModifier: number;
  description: string;
}

const WEATHER_PRESETS: Record<string, WeatherConfig> = {
  Clear: {
    type: 'Clear',
    label: 'CLEAR & MILD',
    temp: 72,
    windSpeed: 6,
    passModifier: 1.0,
    rushModifier: 1.0,
    fumbleRisk: 0.015,
    kickingModifier: 1.0,
    description: 'Optimal playing conditions. Standard playbook efficiency.'
  },
  Snow: {
    type: 'Snow',
    label: 'FREEZING SNOWSTORM',
    temp: 22,
    windSpeed: 18,
    passModifier: 0.82,
    rushModifier: 1.15,
    fumbleRisk: 0.03,
    kickingModifier: 0.8,
    description: 'Freezing pitch. Passing accuracy -18%; power run attack favored.'
  },
  Windy: {
    type: 'Windy',
    label: 'HIGH WIND GUSTS',
    temp: 54,
    windSpeed: 30,
    passModifier: 0.72,
    rushModifier: 1.05,
    fumbleRisk: 0.02,
    kickingModifier: 0.65,
    description: '30+ MPH gusts. Deep passing & field goal accuracy severely penalized.'
  },
  Rain: {
    type: 'Rain',
    label: 'HEAVY DOWNPOUR',
    temp: 46,
    windSpeed: 16,
    passModifier: 0.88,
    rushModifier: 1.02,
    fumbleRisk: 0.035,
    kickingModifier: 0.85,
    description: 'Slippery turf. Higher fumble risk & dropped receptions.'
  },
  Dome: {
    type: 'Dome',
    label: 'INDOOR DOME',
    temp: 70,
    windSpeed: 0,
    passModifier: 1.08,
    rushModifier: 1.0,
    fumbleRisk: 0.01,
    kickingModifier: 1.1,
    description: 'Climate controlled. Enhanced passing precision & kicking range.'
  }
};

interface MatchSimProps {
  selectedTeamId: string;
  currentWeek?: number;
  allPlayers: Player[];
  setAllPlayers: React.Dispatch<React.SetStateAction<Player[]>>;
  teams: Record<string, any>;
  setTeams: React.Dispatch<React.SetStateAction<Record<string, any>>>;
  setView: (view: AppView) => void;
  coachProfile?: HeadCoachProfile;
  setCoachProfile?: React.Dispatch<React.SetStateAction<HeadCoachProfile>>;
  onCompleteGame?: (result: LastGameResult) => void;
  onGoToPressConference?: (result: LastGameResult) => void;
}

interface ScoringEvent {
  quarter: number;
  timeLeft: string;
  teamId: string;
  type: 'TD' | 'FG' | 'SAF';
  description: string;
  score: {
    home: number;
    away: number;
  };
}

const normalizeTeamCode = (code: string) => {
  if (!code) return '';
  const c = code.toUpperCase().trim();
  if (['WSH', 'WAS'].includes(c)) return 'WAS';
  if (['KAN', 'KC', 'KCC'].includes(c)) return 'KC';
  if (['SFO', 'SF'].includes(c)) return 'SF';
  if (['GNB', 'GB'].includes(c)) return 'GB';
  if (['NWE', 'NE', 'NEP'].includes(c)) return 'NE';
  if (['NOR', 'NO'].includes(c)) return 'NO';
  if (['TAM', 'TB', 'TBB'].includes(c)) return 'TB';
  if (['LVR', 'LV', 'RAI'].includes(c)) return 'LV';
  if (['LAC', 'SD', 'SDG'].includes(c)) return 'LAC';
  if (['LAR', 'LA', 'RAM', 'STL'].includes(c)) return 'LAR';
  if (['JAX', 'JAC'].includes(c)) return 'JAX';
  return c;
};

const MatchSim: React.FC<MatchSimProps> = ({ 
  selectedTeamId, 
  currentWeek = 1, 
  allPlayers, 
  setAllPlayers, 
  teams, 
  setTeams, 
  setView, 
  coachProfile, 
  setCoachProfile,
  onCompleteGame,
  onGoToPressConference
}) => {
  const [opponentTeamId, setOpponentTeamId] = useState<string>('');
  const [isGameOver, setIsGameOver] = useState(false);
  const [scoringSummary, setScoringSummary] = useState<ScoringEvent[]>([]);

  // Highlight Video Package State
  const [highlightPackage, setHighlightPackage] = useState<HighlightPackage | null>(null);
  const [isGeneratingHighlight, setIsGeneratingHighlight] = useState(false);
  const [showHighlightModal, setShowHighlightModal] = useState(false);
  const [isVideoPlaying, setIsVideoPlaying] = useState(true);

  const team = teams[selectedTeamId] || TEAMS_DB[selectedTeamId];
  const opponentTeam = teams[opponentTeamId] || TEAMS_DB[opponentTeamId] || { name: 'Opponent', city: 'NFL' };

  const fetchHighlightVideoPackage = async () => {
    setIsGeneratingHighlight(true);
    setShowHighlightModal(true);
    try {
      const response = await fetch('/api/highlights/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          homeTeamName: team ? `${team.city} ${team.name}` : 'Home Team',
          awayTeamName: opponentTeam ? `${opponentTeam.city} ${opponentTeam.name}` : 'Away Team',
          homeScore: gameState.homeScore,
          awayScore: gameState.awayScore,
          week: currentWeek,
          scoringSummary,
          keyPlays: playHistory.slice(0, 8)
        })
      });
      const data = await response.json();
      if (data.success && data.script) {
        setHighlightPackage({
          headline: data.script.headline,
          commentary: data.script.commentary,
          videoPrompt: data.script.videoPrompt,
          topPlay: data.script.topPlay,
          videoUrl: data.videoUrl,
          videoStatus: data.videoStatus
        });
      }
    } catch (err) {
      console.error('Failed to generate highlight video package:', err);
    } finally {
      setIsGeneratingHighlight(false);
    }
  };

  // Detailed Match Statistics State
  const [matchStats, setMatchStats] = useState({ home: emptySideStats(), away: emptySideStats() });

  useEffect(() => {
    // Find opponent from schedule for currentWeek or upcoming
    const normTeam = normalizeTeamCode(selectedTeamId);
    const nextMatch = SCHEDULE_2027.find(m => 
      m.week === currentWeek && (normalizeTeamCode(m.homeTeamId) === normTeam || normalizeTeamCode(m.awayTeamId) === normTeam)
    ) || SCHEDULE_2027.find(m => 
      m.week >= currentWeek && (normalizeTeamCode(m.homeTeamId) === normTeam || normalizeTeamCode(m.awayTeamId) === normTeam)
    );

    if (nextMatch) {
      const oppId = normalizeTeamCode(nextMatch.homeTeamId) === normTeam ? nextMatch.awayTeamId : nextMatch.homeTeamId;
      setOpponentTeamId(oppId);
    } else {
      setOpponentTeamId(Object.keys(teams).find(id => normalizeTeamCode(id) !== normTeam) || 'KC');
    }
  }, [selectedTeamId, currentWeek, teams]);
  
  const [activeWeatherPreset, setActiveWeatherPreset] = useState<WeatherConfig>(WEATHER_PRESETS['Clear']);
  const [gameState, setGameState] = useState({
    down: 1,
    distance: 10,
    ballOn: 25, // Own 25
    quarter: 1,
    homeScore: 0,
    awayScore: 0,
    possession: 'HOME', // User is HOME
    weather: WEATHER_PRESETS['Clear']
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const [playHistory, setPlayHistory] = useState<GameEvent[]>([]);
  const [isSimulating, setIsSimulating] = useState(false);
  const [lastEvent, setLastEvent] = useState<GameEvent | null>(null);
  const [winProb, setWinProb] = useState(50);
  const [timeRemaining, setTimeRemaining] = useState(15 * 60);

  // NFL Head Coach 2009 Authentic Sideline System States
  const [homeTimeouts, setHomeTimeouts] = useState(3);
  const [awayTimeouts, setAwayTimeouts] = useState(3);
  const [activeTempo, setActiveTempo] = useState<'NORMAL' | 'HURRY_UP' | 'CHEW_CLOCK'>('NORMAL');
  const [challengesLeft, setChallengesLeft] = useState(2);
  const [isReviewingChallenge, setIsReviewingChallenge] = useState(false);
  const [challengeNotice, setChallengeNotice] = useState<string | null>(null);

  // Live Player Composure (HC09 System)
  const [playerComposures, setPlayerComposures] = useState<Record<string, PlayerComposureLevel>>({});
  const [activeSidelinePlayer, setActiveSidelinePlayer] = useState<Player | null>(null);
  const [sidelineFeedback, setSidelineFeedback] = useState<string | null>(null);

  // Post-Game Press Conference State
  const [showPressConference, setShowPressConference] = useState(false);
  const [currentPressQuestionIdx, setCurrentPressQuestionIdx] = useState(0);
  const [pressHeadline, setPressHeadline] = useState<string | null>(null);

  // Function to change weather condition preset
  const handleWeatherToggle = (key: string) => {
    const preset = WEATHER_PRESETS[key] || WEATHER_PRESETS['Clear'];
    setActiveWeatherPreset(preset);
    setGameState(prev => ({ ...prev, weather: preset }));
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const getTeamRoster = (teamId: string) => {
    const norm = normalizeTeamCode(teamId);
    return allPlayers.filter(p => normalizeTeamCode(p.teamId) === norm);
  };

  // HC09 Timeout Handler
  const handleCallTimeout = (t: 'HOME' | 'AWAY') => {
    if (t === 'HOME') {
      if (homeTimeouts <= 0 || isSimulating || isGameOver) return;
      setHomeTimeouts(prev => prev - 1);
      setSidelineFeedback('TIMEOUT CALLED // Clock halted. Sideline instructions active.');
      setTimeout(() => setSidelineFeedback(null), 3000);
    } else {
      if (awayTimeouts <= 0 || isSimulating || isGameOver) return;
      setAwayTimeouts(prev => prev - 1);
    }
  };

  // HC09 Coach Red Flag Challenge Handler
  const handleChallengePlay = () => {
    if (challengesLeft <= 0 || isSimulating || isGameOver || !lastEvent) return;
    setChallengesLeft(prev => prev - 1);
    setIsReviewingChallenge(true);

    setTimeout(() => {
      const engine = engineRef.current;
      const isOverturned = createRng(`${engine?.seed ?? 'match'}/challenge/${challengesLeft}`).chance(0.65);
      if (isOverturned) {
        if (engine) { engineRef.current = awardChallenge(engine); syncFromEngine(engineRef.current); }
        setChallengeNotice('CALL OVERTURNED BY REFEREE BOOTH! First Down awarded (+6 Yards).');
      } else {
        setChallengeNotice('CALL STANDS! The ruling on the field is confirmed. Timeout charged.');
        setHomeTimeouts(prev => Math.max(0, prev - 1));
      }
      setIsReviewingChallenge(false);
      setTimeout(() => setChallengeNotice(null), 4500);
    }, 2500);
  };

  // HC09 Sideline Conference Handler (Chew Out, Praise, Calm Down, Pump Up)
  const handleSidelineConference = (player: Player, reaction: SidelineReactionType) => {
    let current = playerComposures[player.id] || 'COMPOSED';
    let next: PlayerComposureLevel = current;
    let feedback = '';
    const hasMotivatorSkill = coachProfile?.unlockedSkillIds?.includes('mot_sideline') ?? false;

    if (reaction === 'CHEW_OUT') {
      const roll = createRng(`${engineRef.current?.seed ?? 'match'}/sideline/${player.id}/${engineRef.current?.playNumber ?? 0}`).next();
      if (roll < (hasMotivatorSkill ? 0.75 : 0.55)) {
        next = 'ON_FIRE';
        feedback = `FIRED UP! ${player.name} responded with ruthless intensity! Composure locked to ON FIRE!`;
      } else {
        next = 'RATTLED';
        feedback = `BACKFIRED! ${player.name} was rattled by the tongue-lashing. Composure decreased.`;
      }
    } else if (reaction === 'PRAISE') {
      next = current === 'ICE_COLD' ? 'COMPOSED' : current === 'COMPOSED' ? 'HOT' : 'ON_FIRE';
      feedback = `VALIDATED! ${player.name} gained confidence from coach validation.`;
    } else if (reaction === 'CALM_DOWN') {
      next = 'COMPOSED';
      feedback = `RESET! ${player.name} regained mental composure. Focus restored.`;
    } else if (reaction === 'PUMP_UP') {
      next = current === 'RATTLED' ? 'COMPOSED' : current === 'ICE_COLD' ? 'COMPOSED' : 'HOT';
      feedback = `PUMPED UP! ${player.name} is amped for high-leverage execution!`;
    }

    setPlayerComposures(prev => ({ ...prev, [player.id]: next }));
    setSidelineFeedback(feedback);
    setTimeout(() => {
      setSidelineFeedback(null);
      setActiveSidelinePlayer(null);
    }, 3200);
  };

  // HC09 Headset Coordinator Intelligence
  const getCoordinatorTip = () => {
    if (gameState.ballOn >= 80) return 'RED ZONE // Compressed safeties. High-low slant concepts or power gap dive.';
    if (gameState.down === 3 && gameState.distance > 7) return '3RD & LONG // Opponent in dime coverage. Watch for blitz; Mesh Spot or Four Verts.';
    if (gameState.down === 3 && gameState.distance <= 3) return '3RD & SHORT // Heavy defensive front. Inside Zone or quick bootleg play-action.';
    if (activeTempo === 'HURRY_UP') return 'NO-HUDDLE // Opponent defensive line gassed. Keep pressure on with quick completions.';
    if (activeTempo === 'CHEW_CLOCK') return 'CHEW CLOCK // Milk the play clock to under 0:03 before each snap.';
    return 'STANDARD TEMPO // Base personnel on field. Balanced run/pass execution recommended.';
  };

  /** Moves every figure the screen shows to the engine state. The engine is the single source of truth. */
  const syncFromEngine = (state: GameState) => {
    setGameState(prev => ({
      ...prev,
      down: state.down, distance: state.distance, ballOn: state.ballOn, quarter: state.quarter,
      homeScore: state.score.home, awayScore: state.score.away, possession: state.possession === 'home' ? 'HOME' : 'AWAY'
    }));
    setTimeRemaining(state.clock);
    setWinProb(winProbability(state, 'home', SIM_TUNING.quarterSeconds));
  };

  // Ratings for every team in the league and the league mean (the engine measures edges against it).
  const league = useMemo(() => leagueUnits(allPlayers, normalizeTeamCode), [allPlayers]);

  /** Engine context for one snap. Live composure and coaching perks move the offense's units by rating points. */
  const buildContext = (situation: { ballOn: number; down: number; distance: number }): SimContext => {
    const flat = league.average;
    const adjust = (teamId: string, isUser: boolean) => {
      const roster = getTeamRoster(teamId);
      const qb = roster.find(p => p.position === Position.QB);
      const rb = roster.find(p => p.position === Position.RB);
      const offense = isUser ? coachBonusPoints(
        { prepScore: coachProfile?.opponentPrepScore ?? 35, redZonePerk: coachProfile?.unlockedSkillIds?.includes('tac_redzone') ?? false, thirdDownPerk: coachProfile?.unlockedSkillIds?.includes('tac_third_down') ?? false },
        situation
      ) : 0;
      return adjustUnits(league.byTeam.get(normalizeTeamCode(teamId)) ?? flat, {
        qb: qb ? COMPOSURE_RATING_POINTS[playerComposures[qb.id] || 'COMPOSED'] : 0,
        rb: rb ? COMPOSURE_RATING_POINTS[playerComposures[rb.id] || 'COMPOSED'] : 0,
        offense
      });
    };
    return buildMatchContext({
      cal: CALIBRATION, homeId: selectedTeamId, awayId: opponentTeamId, homeUnits: adjust(selectedTeamId, true), awayUnits: adjust(opponentTeamId, false),
      leagueAverage: flat, weather: gameState.weather || activeWeatherPreset
    });
  };

  // One engine game per fixture. The seed is fixed by the fixture, so the same calls replay the same game.
  const engineRef = useRef<GameState | null>(null);
  useEffect(() => {
    if (!opponentTeamId) return;
    const state = createGame(`${selectedTeamId}/${opponentTeamId}/w${currentWeek}`, buildContext({ ballOn: 25, down: 1, distance: 10 }));
    engineRef.current = state;
    syncFromEngine(state);
  }, [opponentTeamId, selectedTeamId, currentWeek]);

  /** Plays one snap. The user passes the play they called; with no play the CPU calls it (the opponent's turn). */
  const handlePlayCall = (play?: Play) => {
    const engine = engineRef.current;
    if (!engine || isSimulating || isGameOver || engine.final) return;
    setIsSimulating(true);

    setTimeout(() => {
      const ctx = buildContext(engine);
      const userBall = engine.possession === 'home';
      const { state, event } = stepGame(engine, ctx, { call: play ? playToCall(play) : undefined, tempo: userBall ? activeTempo : undefined });
      engineRef.current = state;

      const feed = toGameEvent(event);
      setLastEvent(feed);
      setPlayHistory(prev => [feed, ...prev]);
      setMatchStats(prev => ({ ...prev, [event.offense]: addEventToStats(prev[event.offense], event) }));

      // Mistakes rattle the quarterback and running back unless the coach has the Iron Composure perk.
      const ironComposure = coachProfile?.unlockedSkillIds?.includes('mot_composure') ?? false;
      const offenseRoster = getTeamRoster(event.offense === 'home' ? selectedTeamId : opponentTeamId);
      const qb = offenseRoster.find(p => p.position === Position.QB);
      const rb = offenseRoster.find(p => p.position === Position.RB);
      const rattled = (id: string) => setPlayerComposures(prev => ({ ...prev, [id]: 'RATTLED' }));
      if (!ironComposure) {
        if (event.outcome === 'interception' && qb) rattled(qb.id);
        if (event.outcome === 'sack' && qb && createRng(`${state.seed}/composure/p${event.playNumber}`).chance(0.4)) rattled(qb.id);
        if (event.turnover === 'fumble' && event.outcome === 'run' && rb) rattled(rb.id);
      }

      if (event.points) {
        const kind = event.points.kind;
        const left = Math.max(0, event.clockBefore - event.secondsUsed);
        setScoringSummary(prev => [...prev, {
          quarter: event.quarter, timeLeft: formatTime(left), teamId: event.points!.side === 'home' ? selectedTeamId : opponentTeamId,
          type: kind === 'touchdown' ? 'TD' : kind === 'safety' ? 'SAF' : 'FG', description: event.description,
          score: { home: state.score.home, away: state.score.away }
        }]);
      }

      syncFromEngine(state);
      setIsSimulating(false);
      if (state.final) setIsGameOver(true);
    }, 1500);
  };

  // The opponent's snaps: the engine's CPU calls the play.
  useEffect(() => {
    if (gameState.possession === 'AWAY' && !isSimulating && !isGameOver) {
      const timer = setTimeout(() => handlePlayCall(), 1800);
      return () => clearTimeout(timer);
    }
  }, [gameState.possession, isSimulating, isGameOver, gameState.down, gameState.ballOn]);

  // Saves career records and finishes session
  const saveAndExitGame = () => {
    // 1. Update team Standings / W-L record
    setTeams(prev => {
      const nextTeams = { ...prev };
      const homeTeam = nextTeams[selectedTeamId];
      const awayTeam = nextTeams[opponentTeamId];
      if (homeTeam && awayTeam) {
        const [hw, hl, ht] = homeTeam.record.split('-').map(Number);
        const [aw, al, at] = awayTeam.record.split('-').map(Number);
        if (gameState.homeScore > gameState.awayScore) {
          homeTeam.record = `${hw + 1}-${hl}-${ht}`;
          awayTeam.record = `${aw}-${al + 1}-${at}`;
        } else if (gameState.awayScore > gameState.homeScore) {
          homeTeam.record = `${hw}-${hl + 1}-${ht}`;
          awayTeam.record = `${aw + 1}-${al}-${at}`;
        } else {
          homeTeam.record = `${hw}-${hl}-${ht + 1}`;
          awayTeam.record = `${aw}-${al}-${at + 1}`;
        }
      }
      return nextTeams;
    });

    // 2. Accumulate simulated stats into active Player profiles
    setAllPlayers(prev => {
      return prev.map(player => {
        if (player.teamId === selectedTeamId) {
          if (player.position === Position.QB) {
            return {
              ...player,
              stats: {
                gamesPlayed: (player.stats.gamesPlayed || 0) + 1,
                completions: (player.stats.completions || 0) + matchStats.home.passComp,
                attempts: (player.stats.attempts || 0) + matchStats.home.passAtt,
                yards: (player.stats.yards || 0) + matchStats.home.passYds,
                touchdowns: (player.stats.touchdowns || 0) + matchStats.home.passTds,
                interceptions: (player.stats.interceptions || 0) + matchStats.home.intsThrown,
                rating: parseFloat((((player.stats.rating || 100) * (player.stats.gamesPlayed || 1) + 106) / ((player.stats.gamesPlayed || 1) + 1)).toFixed(1))
              }
            };
          }
          if (player.position === Position.RB) {
            return {
              ...player,
              stats: {
                ...player.stats,
                gamesPlayed: (player.stats.gamesPlayed || 0) + 1,
                yards: (player.stats.yards || 0) + matchStats.home.rushYds,
                touchdowns: (player.stats.touchdowns || 0) + matchStats.home.rushTds,
              }
            };
          }
          if (player.position === Position.WR) {
            return {
              ...player,
              stats: {
                ...player.stats,
                gamesPlayed: (player.stats.gamesPlayed || 0) + 1,
                yards: (player.stats.yards || 0) + Math.floor(matchStats.home.passYds * 0.7),
                touchdowns: (player.stats.touchdowns || 0) + Math.floor(matchStats.home.passTds * 0.7),
              }
            };
          }
        }
        return player;
      });
    });

    // 3. Award Coach Points (CP) and update Head Coach ratings
    if (setCoachProfile) {
      const isWin = gameState.homeScore > gameState.awayScore;
      const cpAward = isWin ? 150 : 75;
      setCoachProfile(prev => ({
        ...prev,
        coachPoints: prev.coachPoints + cpAward,
        totalCpEarned: prev.totalCpEarned + cpAward,
        ownerApproval: Math.min(100, Math.max(0, prev.ownerApproval + (isWin ? 3 : -2))),
        fanApproval: Math.min(100, Math.max(0, prev.fanApproval + (isWin ? 5 : -4)))
      }));
    }

    // 4. Record game result for post-game press conferences in Coach Office
    if (onCompleteGame) {
      const isWin = gameState.homeScore > gameState.awayScore;
      const oppTeam = teams[opponentTeamId] || TEAMS_DB[opponentTeamId] || { name: 'Opponent', city: 'AFC' };
      onCompleteGame({
        week: currentWeek,
        opponentId: opponentTeamId,
        opponentName: `${oppTeam.city} ${oppTeam.name}`,
        userScore: gameState.homeScore,
        opponentScore: gameState.awayScore,
        userWon: isWin,
        isHome: true,
        gameNarrative: isWin 
          ? `Resolute ${gameState.homeScore}-${gameState.awayScore} victory over ${oppTeam.city} ${oppTeam.name}.`
          : `Disappointing ${gameState.awayScore}-${gameState.homeScore} defeat against ${oppTeam.city} ${oppTeam.name}.`,
        pressConferenceCompleted: false
      });
    }

    // 5. Relocate to HQ Dashboard
    setView(AppView.DASHBOARD);
  };

  const userRoster = getTeamRoster(selectedTeamId);
  const homeQb = userRoster.find(p => p.position === Position.QB) || userRoster[0] || { name: 'C. Stroud', overall: 91, id: 'qb_1' };
  const homeRb = userRoster.find(p => p.position === Position.RB) || userRoster[1] || { name: 'J. Mixon', overall: 84, id: 'rb_1' };
  const homeWr = userRoster.find(p => p.position === Position.WR) || userRoster[2] || { name: 'N. Collins', overall: 89, id: 'wr_1' };
  const homeDefCap = userRoster.find(p => [Position.DL, Position.LB, Position.CB, Position.S].includes(p.position)) || userRoster[3] || { name: 'W. Anderson Jr.', overall: 88, id: 'def_1' };

  const oppRoster = getTeamRoster(opponentTeamId);
  const awayQb = oppRoster.find(p => p.position === Position.QB) || { name: 'Opp QB', overall: 85 };
  const awayRb = oppRoster.find(p => p.position === Position.RB) || { name: 'Opp RB', overall: 80 };
  const awayWr = oppRoster.find(p => p.position === Position.WR) || { name: 'Opp WR', overall: 82 };

  const getComposureStyle = (level?: PlayerComposureLevel) => {
    switch (level) {
      case 'ON_FIRE': return 'text-amber-300 border-amber-500/50 bg-amber-500/20 shadow-[0_0_10px_rgba(245,158,11,0.4)] animate-pulse';
      case 'HOT': return 'text-orange-400 border-orange-500/40 bg-orange-500/10';
      case 'ICE_COLD': return 'text-blue-400 border-blue-500/40 bg-blue-500/10';
      case 'RATTLED': return 'text-red-400 border-red-500/50 bg-red-500/20 animate-bounce';
      default: return 'text-cyan-400 border-cyan-500/30 bg-cyan-500/10';
    }
  };

  return (
    <div className="h-full flex flex-col bg-[#05070a] relative overflow-hidden">
        {/* Top Technical Scoreboard */}
        <div className="bg-[#0a0e14] border-b border-[#1a222e] p-6 flex justify-between items-center shadow-2xl z-20 relative">
            <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-cyan-500/50 to-transparent"></div>
            
            <div className="flex items-center gap-12">
                <div className="text-center relative">
                    <div className="text-4xl font-bold text-white header-font tracking-tighter uppercase italic">{selectedTeamId}</div>
                    <div className="text-cyan-400 font-mono font-bold text-3xl mt-1 tracking-widest">{gameState.homeScore}</div>
                    <div className="absolute -bottom-2 left-0 w-full h-[2px] bg-cyan-500 shadow-[0_0_8px_rgba(0,209,255,1)]"></div>
                </div>
                <div className="text-[#1a222e] font-bold text-2xl mono-font tracking-widest">VS</div>
                <div className="text-center">
                    <div className="text-4xl font-bold text-slate-600 header-font tracking-tighter uppercase italic opacity-80">{opponentTeamId}</div>
                    <div className="text-red-500 font-mono font-bold text-3xl mt-1 tracking-widest">{gameState.awayScore}</div>
                </div>
            </div>

            <div className="flex flex-col items-center">
                <div className="text-[10px] text-slate-500 font-bold uppercase tracking-[0.4em] mb-2 font-mono">NODE::TIME_REMAINING</div>
                <div className="bg-[#05070a] border border-[#1a222e] px-8 py-3 rounded-sm mb-1 text-amber-500 font-mono text-3xl font-bold shadow-[inset_0_0_20px_rgba(245,158,11,0.05)] border-amber-500/20">
                    {formatTime(timeRemaining)}
                </div>
                <div className="text-[10px] text-cyan-500/70 font-bold uppercase tracking-[0.2em] font-mono mt-1 italic">PERIOD::{gameState.quarter} // POSSESSION::{gameState.possession === 'HOME' ? 'SYS_OWN' : 'SYM_OPP'}</div>
            </div>

            <div className="flex items-center gap-10 text-right">
                <div className="border-r border-[#1a222e] pr-10">
                    <div className="text-[10px] text-slate-500 uppercase font-bold tracking-widest mb-1 mono-font">DN_DIST</div>
                    <div className="text-2xl text-white font-mono font-bold tracking-tighter">
                        {gameState.down === 1 ? '1ST' : gameState.down === 2 ? '2ND' : gameState.down === 3 ? '3RD' : '4TH'} & {gameState.distance <= 0 ? 'GOAL' : gameState.distance}
                    </div>
                </div>
                <div>
                    <div className="text-[10px] text-slate-500 uppercase font-bold tracking-widest mb-1 mono-font">COORD_VAL</div>
                    <div className="text-2xl text-white font-mono font-bold tracking-tighter">
                        {gameState.ballOn < 50 ? `OWN_${gameState.ballOn}` : gameState.ballOn === 50 ? 'MID_50' : `OPP_${100 - gameState.ballOn}`}
                    </div>
                </div>
            </div>
        </div>

        {/* HC09 SIDELINE COMMAND DECK // HEADSET, TIMEOUTS, TEMPO & CONFERENCES */}
        <div className="bg-[#0c1017] border-b border-[#1a222e] px-6 py-2.5 flex flex-wrap justify-between items-center gap-4 z-20 text-xs font-mono shadow-md">
          {/* Left: Timeouts & Challenge Flag */}
          <div className="flex items-center gap-4">
            {/* Timeouts */}
            <div className="flex items-center gap-2">
              <span className="text-[9px] text-slate-500 uppercase font-bold tracking-wider">TIMEOUTS:</span>
              <div className="flex gap-1">
                {[1, 2, 3].map(num => (
                  <div
                    key={num}
                    className={`w-2.5 h-2.5 rounded-full transition-all ${
                      num <= homeTimeouts
                        ? 'bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.8)]'
                        : 'bg-slate-800 border border-slate-700'
                    }`}
                  />
                ))}
              </div>
              <button
                onClick={() => handleCallTimeout('HOME')}
                disabled={homeTimeouts <= 0 || isSimulating || isGameOver}
                className="ml-2 px-2.5 py-1 bg-[#05070a] border border-amber-500/30 hover:border-amber-400 text-amber-400 text-[9px] font-bold uppercase tracking-wider transition-all disabled:opacity-30 disabled:cursor-not-allowed"
              >
                CALL TIMEOUT
              </button>
            </div>

            <div className="h-4 w-[1px] bg-[#1a222e]"></div>

            {/* Coach Red Flag Challenge */}
            <button
              onClick={handleChallengePlay}
              disabled={challengesLeft <= 0 || isSimulating || isGameOver || !lastEvent}
              className="px-2.5 py-1 bg-red-500/10 border border-red-500/30 hover:border-red-400 text-red-400 text-[9px] font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <Flag size={11} className="fill-current text-red-500" />
              <span>CHALLENGE RULING ({challengesLeft} LEFT)</span>
            </button>

            <div className="h-4 w-[1px] bg-[#1a222e]"></div>

            {/* Tempo Selector */}
            <div className="flex items-center gap-1 text-[9px]">
              <span className="text-slate-500 uppercase font-bold mr-1">TEMPO:</span>
              {(['NORMAL', 'HURRY_UP', 'CHEW_CLOCK'] as const).map(t => (
                <button
                  key={t}
                  onClick={() => setActiveTempo(t)}
                  className={`px-2 py-0.5 border font-bold uppercase transition-all ${
                    activeTempo === t
                      ? 'bg-cyan-500 text-black border-cyan-400 font-bold'
                      : 'bg-[#05070a] border-[#1a222e] text-slate-500 hover:text-white'
                  }`}
                >
                  {t === 'HURRY_UP' ? 'NO-HUDDLE' : t === 'CHEW_CLOCK' ? 'CHEW CLOCK' : 'NORMAL'}
                </button>
              ))}
            </div>
          </div>

          {/* Right: Key Player Sideline Composure Trackers */}
          <div className="flex items-center gap-2">
            <span className="text-[9px] text-slate-500 uppercase font-bold tracking-wider flex items-center gap-1">
              <Headphones size={11} className="text-cyan-400" />
              SIDELINE HUD:
            </span>

            {[
              { role: 'QB', player: homeQb },
              { role: 'RB', player: homeRb },
              { role: 'WR', player: homeWr },
              { role: 'DEF', player: homeDefCap }
            ].map(({ role, player }) => {
              const comp = playerComposures[player.id] || 'COMPOSED';
              return (
                <button
                  key={player.id}
                  onClick={() => setActiveSidelinePlayer(player as Player)}
                  className={`px-2 py-0.5 border text-[9px] font-bold uppercase tracking-wider flex items-center gap-1 transition-all hover:scale-105 ${getComposureStyle(comp)}`}
                >
                  <span>{role}: {player.name.split(' ').pop()}</span>
                  <span className="text-[8px] opacity-80">({comp.replace('_', ' ')})</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Real-Time Coordinator Radio & Opponent Tell HUD */}
        <div className="bg-[#080c12] border-b border-[#1a222e] px-6 py-1.5 flex justify-between items-center text-[10px] font-mono">
          <div className="flex items-center gap-2 text-cyan-400">
            <Headphones size={12} className="animate-pulse text-cyan-400" />
            <span className="text-slate-500 uppercase font-bold">COORDINATOR RADIO:</span>
            <span className="text-slate-300 italic">{getCoordinatorTip()}</span>
          </div>

          <div className="flex items-center gap-3">
            {coachProfile?.unlockedSkillIds?.includes('str_tell') && (
              <span className="text-[9px] px-2 py-0.5 bg-purple-500/10 border border-purple-500/30 text-purple-300 font-bold uppercase tracking-wider flex items-center gap-1 animate-pulse">
                <Brain size={10} />
                TELL READ: {gameState.down === 3 ? '82% PASS BLITZ' : '64% ZONE RUN'}
              </span>
            )}
            <span className="text-[9px] text-slate-500">
              WEEKLY PREP: <strong className="text-emerald-400">{coachProfile?.opponentPrepScore || 35}%</strong>
            </span>
          </div>
        </div>

        {/* Sideline Feedback Banner */}
        {sidelineFeedback && (
          <div className="bg-cyan-500/10 border-b border-cyan-500/30 px-6 py-1.5 text-center text-[10px] font-mono text-cyan-400 font-bold tracking-wider animate-pulse">
            {sidelineFeedback}
          </div>
        )}

        {/* Challenge Notice Banner */}
        {challengeNotice && (
          <div className="bg-amber-500/20 border-b border-amber-500/40 px-6 py-2 text-center text-xs font-mono text-amber-300 font-bold tracking-widest animate-pulse">
            {challengeNotice}
          </div>
        )}

        {/* Main Viewport */}
        <div className="flex-1 relative flex">
            {/* Tactical Field Vis (Left/Center) */}
            <div className="flex-1 bg-[#05070a] relative flex items-center justify-center overflow-hidden">
                <div className="absolute inset-0 grid-lines opacity-10"></div>

                {/* Central Tactical Display */}
                <div className="relative z-10 w-[700px] h-[350px] border border-[#1a222e] bg-[#0a0e14]/90 backdrop-blur-md flex items-center justify-center shadow-[0_0_50px_rgba(0,0,0,0.5)] overflow-hidden">
                    <div className="absolute top-0 left-0 w-full h-[1px] bg-gradient-to-r from-transparent via-cyan-500/20 to-transparent"></div>
                    
                    {isSimulating ? (
                        <div className="flex flex-col items-center">
                            <div className="text-cyan-400 font-mono text-xs mb-4 tracking-[0.5em] animate-pulse">PROCESSING_TACTICAL_DATA...</div>
                            <div className="w-80 h-[1px] bg-[#1a222e] relative overflow-hidden">
                                <div className="absolute top-0 left-0 h-full bg-cyan-500 w-1/3 animate-[shimmer_1.5s_infinite]"></div>
                            </div>
                        </div>
                    ) : lastEvent ? (
                        <div className="text-center p-10 relative">
                             <div className={`text-7xl mb-6 font-bold header-font tracking-tighter italic ${lastEvent.isScore ? 'text-emerald-400' : lastEvent.type === 'Turnover' ? 'text-red-500' : 'text-white'}`}>
                                {lastEvent.isScore ? 'SIGNAL_TOUCHDOWN' : lastEvent.type === 'Turnover' ? 'SYS_CRITICAL_LOST' : `GAIN::${lastEvent.yardage}Y`}
                             </div>
                             <p className="text-slate-500 text-sm font-mono tracking-widest uppercase italic opacity-85">{lastEvent.description}</p>
                             
                             <div className="absolute -top-4 -left-4 w-8 h-8 border-t border-l border-slate-700"></div>
                             <div className="absolute -bottom-4 -right-4 w-8 h-8 border-b border-r border-slate-700"></div>
                        </div>
                    ) : (
                        <div className="text-center text-slate-700">
                            <Zap size={48} className="mx-auto mb-6 opacity-20 animate-pulse text-cyan-500" />
                            <p className="uppercase tracking-[0.4em] text-[10px] font-mono">READY_FOR_PROTOCOL_INPUT</p>
                        </div>
                    )}
                </div>
                
                {/* Analytics Gauge */}
                <div className="absolute top-10 left-10 bg-[#0a0e14]/90 border border-[#1a222e] p-6 backdrop-blur shadow-2xl">
                    <div className="text-[10px] text-slate-500 uppercase tracking-[0.3em] mb-4 mono-font italic font-bold">WIN_PROB_ALGORITHM</div>
                    <div className="flex items-end gap-3 font-mono">
                        <span className="text-4xl font-bold text-white tracking-widest">{winProb.toFixed(1)}%</span>
                        <span className="text-[10px] text-emerald-500 mb-1 flex items-center tracking-tighter font-bold"><ChevronUp size={14} /> +1.2%</span>
                    </div>
                     <div className="w-48 h-[2px] bg-[#1a222e] mt-6 relative overflow-hidden">
                        <div className="bg-cyan-500 h-full transition-all duration-1000 shadow-[0_0_10px_rgba(0,209,255,1)]" style={{ width: `${winProb}%` }}></div>
                    </div>
                </div>

                {/* Environmental Readout & Climate Selector Toggle */}
                <div className="absolute top-10 right-10 flex flex-col items-end gap-2 z-20">
                     <div className="bg-[#0a0e14]/95 border border-[#1a222e] p-4 backdrop-blur shadow-2xl flex flex-col gap-3 font-mono max-w-sm">
                        <div className="flex items-center justify-between gap-4 border-b border-[#1a222e] pb-2">
                            <div className="flex items-center gap-2">
                                <div className="p-1.5 bg-cyan-500/10 border border-cyan-500/30 text-cyan-400">
                                    {gameState.weather.type === 'Clear' ? <Sun size={16} /> : 
                                     gameState.weather.type === 'Rain' ? <CloudRain size={16} /> : 
                                     gameState.weather.type === 'Snow' ? <CloudSnow size={16} /> : 
                                     gameState.weather.type === 'Dome' ? <Shield size={16} /> :
                                     <Wind size={16} />}
                                </div>
                                <div>
                                    <div className="text-[9px] uppercase tracking-widest font-bold text-slate-500">CLIMATE_SIMULATOR</div>
                                    <div className="text-xs text-white font-bold tracking-tight">
                                        {gameState.weather.label} ({gameState.weather.temp}°F)
                                    </div>
                                </div>
                            </div>
                            <div className="text-right">
                                <span className="text-[10px] text-cyan-400 font-bold block">{gameState.weather.windSpeed} MPH</span>
                                <span className="text-[9px] text-slate-500 block">WIND VECTOR</span>
                            </div>
                        </div>

                        {/* Climate Selector Toggles */}
                        <div className="flex gap-1 overflow-x-auto pb-1 scrollbar-none">
                            {Object.keys(WEATHER_PRESETS).map((key) => {
                                const preset = WEATHER_PRESETS[key];
                                const isActive = gameState.weather.type === preset.type;
                                return (
                                    <button
                                        key={key}
                                        onClick={() => handleWeatherToggle(key)}
                                        className={`px-2 py-1 text-[9px] font-bold uppercase transition-all whitespace-nowrap border ${
                                            isActive 
                                                ? 'bg-cyan-500 text-black border-cyan-400 shadow-[0_0_10px_rgba(0,209,255,0.4)]' 
                                                : 'bg-[#05070a] text-slate-400 border-[#1a222e] hover:border-slate-700 hover:text-white'
                                        }`}
                                    >
                                        {preset.type}
                                    </button>
                                );
                            })}
                        </div>

                        {/* Tactical Climate Impact Chips */}
                        <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[#1a222e]">
                            <div className="bg-[#05070a] px-2 py-1 border border-[#1a222e] flex justify-between items-center text-[9px]">
                                <span className="text-slate-500">PASS ACC</span>
                                <span className={`font-bold ${gameState.weather.passModifier >= 1 ? 'text-emerald-400' : 'text-red-400'}`}>
                                    {gameState.weather.passModifier >= 1 ? `+${Math.round((gameState.weather.passModifier - 1) * 100)}%` : `${Math.round((gameState.weather.passModifier - 1) * 100)}%`}
                                </span>
                            </div>
                            <div className="bg-[#05070a] px-2 py-1 border border-[#1a222e] flex justify-between items-center text-[9px]">
                                <span className="text-slate-500">RUSH EFF</span>
                                <span className={`font-bold ${gameState.weather.rushModifier >= 1 ? 'text-emerald-400' : 'text-amber-400'}`}>
                                    {gameState.weather.rushModifier >= 1 ? `+${Math.round((gameState.weather.rushModifier - 1) * 100)}%` : `${Math.round((gameState.weather.rushModifier - 1) * 100)}%`}
                                </span>
                            </div>
                            <div className="bg-[#05070a] px-2 py-1 border border-[#1a222e] flex justify-between items-center text-[9px]">
                                <span className="text-slate-500">KICK RANGE</span>
                                <span className={`font-bold ${gameState.weather.kickingModifier >= 1 ? 'text-emerald-400' : 'text-red-400'}`}>
                                    {gameState.weather.kickingModifier >= 1 ? `+${Math.round((gameState.weather.kickingModifier - 1) * 100)}%` : `${Math.round((gameState.weather.kickingModifier - 1) * 100)}%`}
                                </span>
                            </div>
                            <div className="bg-[#05070a] px-2 py-1 border border-[#1a222e] flex justify-between items-center text-[9px]">
                                <span className="text-slate-500">FUMBLE RISK</span>
                                <span className={`font-bold ${gameState.weather.fumbleRisk > 0.02 ? 'text-red-400 animate-pulse' : 'text-slate-300'}`}>
                                    {gameState.weather.fumbleRisk > 0.02 ? 'HIGH' : 'NORMAL'}
                                </span>
                            </div>
                        </div>

                        <div className="text-[9px] text-slate-400 italic leading-tight pt-1 border-t border-[#1a222e]">
                            💡 {gameState.weather.description}
                        </div>
                     </div>
                </div>
            </div>

            {/* Tactical Drive Log Sidebar */}
            <div className="w-96 bg-[#0a0e14] border-l border-[#1a222e] flex flex-col">
                <div className="p-6 border-b border-[#1a222e] font-bold text-slate-500 text-[10px] uppercase tracking-[0.3em] flex justify-between items-center mono-font italic bg-[#0d121a]/50">
                    <span>DRIVE_LOG_BUFFER</span>
                    {isSimulating && gameState.possession === 'AWAY' && (
                        <span className="text-red-500 animate-pulse text-[9px] font-bold">OPP_TURN...</span>
                    )}
                </div>
                <div className="flex-1 overflow-y-auto p-6 space-y-1" ref={scrollRef}>
                    {playHistory.map((play, idx) => (
                        <div key={idx} className={`p-4 border-l-2 text-[11px] font-mono transition-all duration-300 hover:bg-slate-900/30 ${play.isScore ? 'bg-emerald-900/10 border-emerald-500' : play.type === 'Turnover' ? 'bg-red-900/10 border-red-500' : 'bg-transparent border-[#1a222e] hover:border-cyan-500/50'}`}>
                            <div className="flex justify-between items-start mb-2">
                                <span className={`font-bold tracking-widest uppercase ${play.yardage > 0 ? 'text-emerald-400' : play.yardage < 0 ? 'text-red-400' : 'text-slate-500'}`}>
                                    {play.yardage > 0 ? `+${play.yardage}` : play.yardage} // YDS
                                </span>
                                <span className="text-[9px] text-slate-600 uppercase font-bold tracking-tighter">{play.type}</span>
                            </div>
                            <div className="text-slate-400 leading-relaxed uppercase opacity-85">{play.description}</div>
                        </div>
                    ))}
                    {playHistory.length === 0 && <div className="text-slate-700 text-center text-[10px] mono-font tracking-[0.5em] mt-20 opacity-50 italic">INITIALIZING_SESSION...</div>}
                </div>
            </div>
        </div>

        {/* Tactical Playbook Bottom Sheet */}
        <div className="h-72 bg-[#0a0e14] border-t border-[#1a222e] p-8 z-30 shadow-[0_-20px_50px_rgba(0,0,0,0.5)]">
            <div className="flex justify-between items-center mb-6">
                <h3 className="text-white font-bold flex items-center gap-4 text-xs tracking-[0.3em] font-mono italic">
                    <div className="p-1.5 bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
                        <ShieldAlert size={14} />
                    </div>
                    RECOMMENDED_PROTOCOLS
                </h3>
                <div className="flex gap-4 mono-font">
                     <span className="px-3 py-1 bg-[#05070a] border border-[#1a222e] text-[9px] text-slate-500 tracking-widest"><span className="text-emerald-500">RUN_RATIO:</span> 42%</span>
                     <span className="px-3 py-1 bg-[#05070a] border border-[#1a222e] text-[9px] text-slate-500 tracking-widest"><span className="text-cyan-500">PASS_RATIO:</span> 58%</span>
                </div>
            </div>
            
            <div className="grid grid-cols-4 gap-2 h-full pb-10">
                {OFFENSIVE_PLAYS.map((play) => (
                    <button 
                        key={play.id}
                        disabled={isSimulating || gameState.possession === 'AWAY' || isGameOver}
                        onClick={() => handlePlayCall(play)}
                        className="bg-[#05070a] border border-[#1a222e] hover:border-cyan-500/60 hover:bg-cyan-500/5 p-5 text-left transition-all group relative overflow-hidden disabled:opacity-30 disabled:cursor-not-allowed rounded-none h-24"
                    >
                        <div className="absolute top-0 right-0 w-[1px] h-0 bg-cyan-500 group-hover:h-full transition-all duration-300"></div>

                        <div className="flex justify-between items-start mb-2">
                            <span className="text-xs font-bold text-white group-hover:text-cyan-400 tracking-tight transition-colors mono-font uppercase">{play.name}</span>
                            <span className={`text-[8px] px-1.5 py-0.5 font-bold uppercase tracking-widest ${
                                play.type === 'Pass' ? 'bg-cyan-900/20 text-cyan-400 border border-cyan-500/20' : 
                                play.type === 'Run' ? 'bg-emerald-900/20 text-emerald-400 border border-emerald-500/20' :
                                'bg-purple-900/20 text-purple-400 border border-purple-500/20'
                            }`}>
                                {play.type}
                            </span>
                        </div>
                        <div className="text-[10px] text-slate-600 font-mono mb-2 tracking-tighter bg-[#0d121a] px-2 py-0.5 border-l border-slate-700 inline-block">{play.formation}</div>
                        
                        <div className="flex gap-4 text-[9px] font-mono text-slate-500 mt-auto uppercase">
                            <div className="flex items-center gap-1 group-hover:text-red-500 transition-colors">
                                <div className="w-1.5 h-1.5 bg-red-500 shadow-[0_0_5px_rgba(239,68,68,1)]"></div> RISK::{play.risk}
                            </div>
                            <div className="flex items-center gap-1 group-hover:text-emerald-500 transition-colors">
                                <div className="w-1.5 h-1.5 bg-emerald-500 shadow-[0_0_5px_rgba(16,185,129,1)]"></div> REW::{play.reward}
                            </div>
                        </div>
                    </button>
                ))}
            </div>
        </div>

        {/* BREATHTAKING MATCH RECAP OVERLAY MODAL */}
        <AnimatePresence>
          {isGameOver && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/90 backdrop-blur-md overflow-y-auto"
            >
              <motion.div 
                initial={{ scale: 0.95, y: 20 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.95, y: 20 }}
                className="max-w-5xl w-full bg-[#0a0e14] border border-[#1a222e] shadow-[0_0_60px_rgba(0,209,255,0.15)] relative flex flex-col max-h-[92vh] overflow-hidden rounded-none"
              >
                {/* Glowing neon header borders */}
                <div className="absolute top-0 left-0 w-full h-[2px] bg-gradient-to-r from-cyan-500 via-fuchsia-500 to-emerald-500 shadow-[0_0_15px_rgba(0,209,255,0.5)]"></div>

                {/* Scoreboard and Names */}
                <div className="bg-[#0d121a] border-b border-[#1a222e] p-8 text-center relative overflow-hidden">
                  <div className="absolute inset-0 grid-lines opacity-10"></div>
                  <div className="text-[10px] text-cyan-400 font-mono tracking-[0.4em] mb-3 uppercase font-bold text-center italic">/// STATS::COMMUNICATION_SESSION_COMPLETE ///</div>
                  
                  <div className="flex justify-center items-center gap-16 relative z-10">
                    <div className="text-right">
                      <div className="text-4xl font-bold text-white header-font tracking-tight uppercase italic">{selectedTeamId}</div>
                      <div className="text-slate-500 font-mono text-xs uppercase tracking-widest mt-1">HOME TEAM</div>
                    </div>
                    
                    <div className="flex items-center gap-8">
                      <span className="text-6xl font-mono font-bold text-cyan-400 tracking-tighter">{gameState.homeScore}</span>
                      <span className="text-[#1a222e] font-bold text-2xl font-mono tracking-widest">FINAL</span>
                      <span className="text-6xl font-mono font-bold text-red-500 tracking-tighter">{gameState.awayScore}</span>
                    </div>

                    <div className="text-left">
                      <div className="text-4xl font-bold text-slate-600 header-font tracking-tight uppercase italic">{opponentTeamId}</div>
                      <div className="text-slate-500 font-mono text-xs uppercase tracking-widest mt-1">AWAY TEAM</div>
                    </div>
                  </div>
                </div>

                {/* Main 3-Column Splitscreen Board */}
                <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-[#1a222e]">
                  
                  {/* Column 1: Team Stat Comparison */}
                  <div className="p-6 space-y-6">
                    <h4 className="text-[10px] font-bold text-cyan-500 font-mono tracking-[0.3em] uppercase border-b border-[#1a222e] pb-3 flex items-center gap-2">
                      <BarChart2 size={14} />
                      TEAM_COMPARISON_MATRIX
                    </h4>
                    
                    <div className="space-y-4 pt-2 font-mono text-xs">
                      {/* STATS ITEMS */}
                      {[
                        { label: 'TOTAL OFFENSIVE YARDS', valH: matchStats.home.passYds + matchStats.home.rushYds, valA: matchStats.away.passYds + matchStats.away.rushYds },
                        { label: 'PASSING YARDS', valH: matchStats.home.passYds, valA: matchStats.away.passYds },
                        { label: 'RUSHING YARDS', valH: matchStats.home.rushYds, valA: matchStats.away.rushYds },
                        { label: 'COMP / ATT', valH: `${matchStats.home.passComp}/${matchStats.home.passAtt}`, valA: `${matchStats.away.passComp}/${matchStats.away.passAtt}` },
                        { label: 'TOUCHDOWNS', valH: matchStats.home.passTds + matchStats.home.rushTds, valA: matchStats.away.passTds + matchStats.away.rushTds },
                        { label: 'INTERCEPTIONS THROWN', valH: matchStats.home.intsThrown, valA: matchStats.away.intsThrown },
                        { label: 'FUMBLES LOST', valH: matchStats.home.fumblesLost, valA: matchStats.away.fumblesLost },
                        { label: 'SACKS SUFFERED', valH: matchStats.home.sacksAllowed, valA: matchStats.away.sacksAllowed },
                        { label: 'FIELD GOALS MADE', valH: `${matchStats.home.fgMade}/${matchStats.home.fgAtt}`, valA: `${matchStats.away.fgMade}/${matchStats.away.fgAtt}` }
                      ].map((s, idx) => (
                        <div key={idx} className="pb-3 border-b border-[#1a222e]/30">
                          <div className="flex justify-between font-bold text-slate-400 text-[10px] uppercase mb-1.5 tracking-tight">{s.label}</div>
                          <div className="flex justify-between items-center bg-[#05070a] border border-[#1a222e]/60 px-3 py-1.5">
                            <span className="text-cyan-400 font-bold">{s.valH}</span>
                            <div className="text-[9px] text-slate-700 font-bold">||</div>
                            <span className="text-red-400 font-bold">{s.valA}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Column 2: Top Performers Cards */}
                  <div className="p-6 space-y-6">
                    <h4 className="text-[10px] font-bold text-cyan-500 font-mono tracking-[0.3em] uppercase border-b border-[#1a222e] pb-3 flex items-center gap-2">
                      <Award size={14} />
                       locker_room_TOP_PERFORMERS
                    </h4>

                    <div className="space-y-4 pt-2 font-mono">
                      {/* HOME Passer */}
                      <div className="bg-[#05070a] border border-[#1a222e] p-4 relative group">
                        <div className="text-[8px] tracking-widest bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 px-2 py-0.5 inline-block mb-3 uppercase font-bold">HOME PASSING LEADER</div>
                        <h5 className="text-sm font-bold text-white uppercase">{homeQb.name} <span className="text-[9px] text-slate-500">OVR {homeQb.overall}</span></h5>
                        <p className="text-[11px] text-slate-400 mt-2 uppercase">{matchStats.home.passComp} of {matchStats.home.passAtt} passes // {matchStats.home.passYds} Yards // {matchStats.home.passTds} touchdowns // {matchStats.home.intsThrown} interceptions</p>
                      </div>

                      {/* HOME Rusher */}
                      <div className="bg-[#05070a] border border-[#1a222e] p-4 relative group">
                        <div className="text-[8px] tracking-widest bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 px-2 py-0.5 inline-block mb-3 uppercase font-bold">HOME RUSHING LEADER</div>
                        <h5 className="text-sm font-bold text-white uppercase">{homeRb.name} <span className="text-[9px] text-slate-500">OVR {homeRb.overall}</span></h5>
                        <p className="text-[11px] text-slate-400 mt-2 uppercase">{matchStats.home.rushAtt} rushes // {matchStats.home.rushYds} Yards // {matchStats.home.rushTds} touchdowns</p>
                      </div>

                      <div className="h-[2px] bg-[#1a222e] my-4"></div>

                      {/* AWAY Passer */}
                      <div className="bg-[#05070a] border border-[#1a222e] p-4 relative group">
                        <div className="text-[8px] tracking-widest bg-red-500/10 border border-red-500/20 text-red-400 px-2 py-0.5 inline-block mb-3 uppercase font-bold">AWAY PASSING LEADER</div>
                        <h5 className="text-sm font-bold text-white uppercase">{awayQb.name} <span className="text-[9px] text-slate-500">OVR {awayQb.overall}</span></h5>
                        <p className="text-[11px] text-slate-400 mt-2 uppercase">{matchStats.away.passComp} of {matchStats.away.passAtt} passes // {matchStats.away.passYds} Yards // {matchStats.away.passTds} touchdowns // {matchStats.away.intsThrown} interceptions</p>
                      </div>

                      {/* AWAY Rusher */}
                      <div className="bg-[#05070a] border border-[#1a222e] p-4 relative group">
                        <div className="text-[8px] tracking-widest bg-red-500/10 border border-red-500/20 text-red-400 px-2 py-0.5 inline-block mb-3 uppercase font-bold">AWAY RUSHING LEADER</div>
                        <h5 className="text-sm font-bold text-white uppercase">{awayRb.name} <span className="text-[9px] text-slate-500">OVR {awayRb.overall}</span></h5>
                        <p className="text-[11px] text-slate-400 mt-2 uppercase">{matchStats.away.rushAtt} rushes // {matchStats.away.rushYds} Yards // {matchStats.away.rushTds} touchdowns</p>
                      </div>
                    </div>
                  </div>

                  {/* Column 3: Scoring Events Chronological sequence */}
                  <div className="p-6 space-y-6">
                    <h4 className="text-[10px] font-bold text-cyan-500 font-mono tracking-[0.3em] uppercase border-b border-[#1a222e] pb-3 flex items-center gap-2">
                      <ListFilter size={14} />
                      SCORING_TIMELINE_SEQUENCING
                    </h4>

                    <div className="space-y-4 pt-2 overflow-y-auto max-h-[480px] pr-2">
                      {scoringSummary.map((event, index) => (
                        <div key={index} className="p-3 bg-[#05070a] border border-[#1a222e] font-mono text-[10.5px]">
                          <div className="flex justify-between items-center mb-1.5 pb-1 border-b border-[#1a222e]/40">
                            <span className="text-cyan-400 font-bold uppercase tracking-widest">Q{event.quarter} - {event.timeLeft}</span>
                            <span className={`px-1.5 py-0.2 text-[8px] font-bold border ${event.type === 'TD' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-cyan-500/10 text-cyan-400 border-cyan-500/20'}`}>{event.type}</span>
                          </div>
                          <p className="text-slate-300 leading-relaxed uppercase tracking-tighter">{event.description}</p>
                          <div className="text-[9px] text-slate-500 mt-2 font-bold text-right">RUN_SCORE: {event.score.home} - {event.score.away}</div>
                        </div>
                      ))}
                      {scoringSummary.length === 0 && (
                        <div className="text-center text-[10px] text-slate-700 font-mono tracking-[0.4em] uppercase py-16 italic">NO_SCORES_SEQUENCED</div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Footer and exit buttons */}
                <div className="bg-[#0c1017] border-t border-[#1a222e] p-6 flex justify-between items-center gap-6">
                  <div className="flex items-center gap-2 text-[10px] text-slate-500 font-mono">
                    <Activity size={14} className="text-cyan-500 animate-pulse" />
                    <span>HQ DATABASE SYNC STABLE // W-L STANDINGS COMMITTED // CAREER STATISTICS MODIFIED S_RECORD</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => {
                        const isWin = gameState.homeScore > gameState.awayScore;
                        const oppTeam = teams[opponentTeamId] || TEAMS_DB[opponentTeamId] || { name: 'Opponent', city: 'AFC' };
                        const gameResult: LastGameResult = {
                          week: currentWeek,
                          opponentId: opponentTeamId,
                          opponentName: `${oppTeam.city} ${oppTeam.name}`,
                          userScore: gameState.homeScore,
                          opponentScore: gameState.awayScore,
                          userWon: isWin,
                          isHome: true,
                          gameNarrative: isWin 
                            ? `Resolute ${gameState.homeScore}-${gameState.awayScore} victory over ${oppTeam.city} ${oppTeam.name}.`
                            : `Disappointing ${gameState.awayScore}-${gameState.homeScore} defeat against ${oppTeam.city} ${oppTeam.name}.`,
                          pressConferenceCompleted: false
                        };
                        if (onGoToPressConference) {
                          onGoToPressConference(gameResult);
                        } else {
                          setShowPressConference(true);
                        }
                      }}
                      className="bg-purple-600 hover:bg-purple-500 text-white font-bold uppercase tracking-[0.2em] text-[10px] px-6 py-3.5 border border-purple-400 flex items-center gap-2 transition-all font-mono shadow-[0_0_15px_rgba(168,85,247,0.4)]"
                    >
                      <MessageSquare size={14} />
                      POST-GAME PRESS CONFERENCE (+100 CP)
                    </button>
                    <button
                      onClick={fetchHighlightVideoPackage}
                      className="bg-amber-500 hover:bg-amber-400 text-black font-bold uppercase tracking-[0.2em] text-[10px] px-6 py-3.5 border border-amber-400 flex items-center gap-2 transition-all font-mono shadow-lg"
                    >
                      <Film size={14} />
                      VEO 3 HIGHLIGHT PACKAGE
                    </button>
                    <button 
                      onClick={saveAndExitGame}
                      className="bg-cyan-500 hover:bg-cyan-400 text-black font-bold uppercase tracking-[0.3em] text-[10px] px-8 py-3.5 shadow-[0_0_20px_rgba(6,182,212,0.3)] transition-all font-mono"
                    >
                      EXIT TO HQ
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 16:9 Weekly Highlight Video Package Modal */}
        <AnimatePresence>
          {showHighlightModal && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-4"
            >
              <div className="bg-[#0a0e14] border border-amber-500/50 w-full max-w-4xl p-6 shadow-2xl relative font-mono">
                <button
                  onClick={() => setShowHighlightModal(false)}
                  className="absolute top-4 right-4 text-slate-400 hover:text-white transition-colors text-sm"
                >
                  ✕ CLOSE
                </button>

                <div className="flex items-center gap-3 mb-4 pb-3 border-b border-[#1a222e]">
                  <Film className="text-amber-400 animate-pulse" size={24} />
                  <div>
                    <span className="text-[9px] text-amber-400 font-bold uppercase tracking-widest block flex items-center gap-2">
                      <span>VEO 3.1 VIDEO ENGINE</span>
                      <span className="text-cyan-400">•</span>
                      <span className="text-cyan-400">GEMINI 3.8 FLASH SCRIPT SYNTHESIS</span>
                    </span>
                    <h3 className="text-xl font-bold text-white header-font uppercase italic">
                      {highlightPackage?.headline || `${team.name} vs ${opponentTeam.name} Weekly Highlights`}
                    </h3>
                  </div>
                </div>

                {isGeneratingHighlight ? (
                  <div className="aspect-video bg-[#05070a] border border-[#1a222e] flex flex-col items-center justify-center space-y-4 p-8">
                    <RefreshCw className="animate-spin text-amber-400" size={36} />
                    <p className="text-xs font-bold text-amber-400 uppercase tracking-widest">
                      GENERATING VEO 3.1 & GEMINI 3.8 FLASH BROADCAST HIGHLIGHT REEL...
                    </p>
                    <p className="text-[10px] text-slate-500 max-w-md text-center">
                      Synthesizing 16:9 slow-motion touchdown sequences via Veo 3.1, stadium crowd ambience, and Gemini 3.8 Flash lead anchor commentary...
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* 16:9 Video Player Container */}
                    <div className="aspect-video bg-gradient-to-br from-slate-950 via-[#0a0e14] to-amber-950/30 border border-amber-500/30 relative overflow-hidden flex flex-col justify-between p-6 group">
                      {/* Stadium Floodlight Grid Lines Visual */}
                      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(245,158,11,0.15),transparent_60%)] pointer-events-none"></div>

                      {/* Header Overlays */}
                      <div className="flex justify-between items-center relative z-10">
                        <span className="px-2.5 py-1 bg-red-600/90 text-white font-bold text-[9px] uppercase tracking-widest flex items-center gap-1.5 animate-pulse">
                          <Radio size={12} /> LIVE BROADCAST REEL
                        </span>
                        <span className="text-[10px] text-slate-400 font-bold">16:9 HIGH DEFINITION</span>
                      </div>

                      {/* Simulated Motion Play / Video Canvas overlay */}
                      <div className="my-auto text-center relative z-10 py-6">
                        <div className="w-16 h-16 rounded-full bg-amber-500/20 border-2 border-amber-400 flex items-center justify-center mx-auto mb-4 cursor-pointer hover:scale-110 transition-transform shadow-[0_0_20px_rgba(245,158,11,0.4)]" onClick={() => setIsVideoPlaying(!isVideoPlaying)}>
                          {isVideoPlaying ? <Tv className="text-amber-400" size={28} /> : <PlayIcon className="text-amber-400 ml-1" size={28} />}
                        </div>
                        <h4 className="text-2xl font-bold text-white header-font uppercase tracking-tight italic">
                          {highlightPackage?.topPlay || '4th Quarter Game-Winning Touchdown Drive'}
                        </h4>
                        <p className="text-xs text-amber-300 mt-1 uppercase font-bold">
                          {team.name} {gameState.homeScore} — {opponentTeam.name} {gameState.awayScore}
                        </p>
                      </div>

                      {/* Video Player Bottom Controls Bar */}
                      <div className="flex justify-between items-center pt-2 border-t border-amber-500/20 relative z-10 text-[10px] text-slate-300">
                        <div className="flex items-center gap-3">
                          <button onClick={() => setIsVideoPlaying(!isVideoPlaying)} className="hover:text-amber-400 font-bold">
                            {isVideoPlaying ? 'PAUSE' : 'PLAY'}
                          </button>
                          <span>00:45 / 01:30</span>
                        </div>
                        <span className="text-[9px] text-slate-500 italic">VEO 3.1 FAST GENERATE PREVIEW (16:9)</span>
                      </div>
                    </div>

                    {/* AI Anchor Commentary Script */}
                    <div className="bg-[#05070a] border border-[#1a222e] p-4 space-y-2 text-xs text-slate-300">
                      <span className="text-[9px] text-amber-400 font-bold uppercase tracking-widest block">
                        NFL NETWORK HIGHLIGHT DESK COMMENTARY SCRIPT
                      </span>
                      {highlightPackage?.commentary?.map((line, i) => (
                        <p key={i} className="leading-relaxed">
                          • {line}
                        </p>
                      ))}
                    </div>

                    <div className="text-right">
                      <button
                        onClick={() => setShowHighlightModal(false)}
                        className="px-6 py-2.5 bg-amber-500 hover:bg-amber-400 text-black font-bold text-xs uppercase tracking-wider transition-all"
                      >
                        CLOSE HIGHLIGHT REEL
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* HC09 REFEREE BOOTH REVIEW OVERLAY */}
        <AnimatePresence>
          {isReviewingChallenge && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-6"
            >
              <div className="bg-[#0a0e14] border-2 border-amber-500 max-w-xl w-full p-8 text-center font-mono relative shadow-[0_0_50px_rgba(245,158,11,0.3)]">
                <div className="w-16 h-16 rounded-full bg-amber-500/20 border-2 border-amber-400 flex items-center justify-center mx-auto mb-6 animate-pulse">
                  <Flag size={28} className="text-amber-400 fill-current" />
                </div>
                <h3 className="text-2xl font-bold text-white header-font uppercase italic tracking-wider">
                  OFFICIAL REFEREE REPLAY BOOTH REVIEW
                </h3>
                <p className="text-xs text-amber-400 mt-2 font-bold tracking-widest uppercase animate-pulse">
                  HEAD LINESMAN AT SIDELINE HOOD // EXAMINING PREVIOUS PLAY
                </p>
                <div className="w-64 h-1 bg-slate-800 mx-auto mt-6 overflow-hidden">
                  <div className="bg-amber-400 h-full w-1/2 animate-[shimmer_1.2s_infinite]"></div>
                </div>
                <p className="text-[10px] text-slate-500 mt-4 uppercase">
                  Checking boundary feet, ball control, and line to gain...
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* HC09 SIDELINE PLAYER CONFERENCE MODAL */}
        <AnimatePresence>
          {activeSidelinePlayer && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-6"
            >
              <motion.div
                initial={{ scale: 0.95, y: 15 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.95, y: 15 }}
                className="bg-[#0a0e14] border-2 border-cyan-500/60 max-w-lg w-full p-6 font-mono shadow-[0_0_40px_rgba(0,209,255,0.2)] relative"
              >
                <button
                  onClick={() => setActiveSidelinePlayer(null)}
                  className="absolute top-4 right-4 text-slate-500 hover:text-white text-xs font-bold"
                >
                  ✕ CANCEL
                </button>

                <div className="flex items-center gap-4 border-b border-[#1a222e] pb-4">
                  <div className="w-14 h-14 bg-[#05070a] border border-cyan-500/40 flex items-center justify-center">
                    <UserCheck size={28} className="text-cyan-400" />
                  </div>
                  <div>
                    <span className="text-[9px] text-cyan-400 font-bold uppercase tracking-widest block">
                      HC09 SIDELINE CONFERENCE
                    </span>
                    <h4 className="text-xl font-bold text-white header-font uppercase italic">
                      {activeSidelinePlayer.name} ({activeSidelinePlayer.position})
                    </h4>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-[10px] text-slate-400 font-bold">OVR {activeSidelinePlayer.overall}</span>
                      <span className="text-slate-600">•</span>
                      <span className={`text-[9px] px-2 py-0.5 border font-bold uppercase ${getComposureStyle(playerComposures[activeSidelinePlayer.id])}`}>
                        {playerComposures[activeSidelinePlayer.id] || 'COMPOSED'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="py-5 space-y-3">
                  <p className="text-xs text-slate-400">
                    Choose how you want to address {activeSidelinePlayer.name} on the sideline to impact composure, focus, and drive momentum:
                  </p>

                  <div className="grid grid-cols-1 gap-2.5 pt-1">
                    {/* CHEW OUT */}
                    <button
                      onClick={() => handleSidelineConference(activeSidelinePlayer, 'CHEW_OUT')}
                      className="p-3 bg-[#05070a] border border-red-500/30 hover:border-red-500 hover:bg-red-500/10 text-left transition-all group"
                    >
                      <div className="flex justify-between items-center text-xs font-bold text-red-400 mb-1">
                        <span className="flex items-center gap-1.5"><AlertOctagon size={13} /> CHEW OUT (HIGH FIRE / HIGH RISK)</span>
                        <span className="text-[8px] px-1.5 py-0.5 bg-red-500/20 text-red-300">INTENSE</span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-snug">
                        "Get your head in the game! We don't accept blown assignments or lack of effort!" (55% ON FIRE, 45% RATTLED).
                      </p>
                    </button>

                    {/* PRAISE */}
                    <button
                      onClick={() => handleSidelineConference(activeSidelinePlayer, 'PRAISE')}
                      className="p-3 bg-[#05070a] border border-emerald-500/30 hover:border-emerald-500 hover:bg-emerald-500/10 text-left transition-all group"
                    >
                      <div className="flex justify-between items-center text-xs font-bold text-emerald-400 mb-1">
                        <span className="flex items-center gap-1.5"><CheckCircle2 size={13} /> PRAISE EFFORT & PLAYMAKING</span>
                        <span className="text-[8px] px-1.5 py-0.5 bg-emerald-500/20 text-emerald-300">CONFIDENCE</span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-snug">
                        "Outstanding poise out there. Keep trusting your reads and attack the space." (+1 Composure stage).
                      </p>
                    </button>

                    {/* CALM DOWN */}
                    <button
                      onClick={() => handleSidelineConference(activeSidelinePlayer, 'CALM_DOWN')}
                      className="p-3 bg-[#05070a] border border-cyan-500/30 hover:border-cyan-500 hover:bg-cyan-500/10 text-left transition-all group"
                    >
                      <div className="flex justify-between items-center text-xs font-bold text-cyan-400 mb-1">
                        <span className="flex items-center gap-1.5"><HelpCircle size={13} /> CALM DOWN & RESET MINDSET</span>
                        <span className="text-[8px] px-1.5 py-0.5 bg-cyan-500/20 text-cyan-300">STEADY</span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-snug">
                        "Take a breath. Forget the last play, reset your eyes and focus on your keys." (Cures RATTLED state).
                      </p>
                    </button>

                    {/* PUMP UP */}
                    <button
                      onClick={() => handleSidelineConference(activeSidelinePlayer, 'PUMP_UP')}
                      className="p-3 bg-[#05070a] border border-amber-500/30 hover:border-amber-500 hover:bg-amber-500/10 text-left transition-all group"
                    >
                      <div className="flex justify-between items-center text-xs font-bold text-amber-400 mb-1">
                        <span className="flex items-center gap-1.5"><Flame size={13} /> PUMP UP FOR CRUNCH TIME</span>
                        <span className="text-[8px] px-1.5 py-0.5 bg-amber-500/20 text-amber-300">HOT STREAK</span>
                      </div>
                      <p className="text-[10px] text-slate-400 leading-snug">
                        "This is your drive! Put the team on your back and make the winning play!" (+1 Composure).
                      </p>
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* HC09 POST-GAME PRESS CONFERENCE MODAL */}
        <AnimatePresence>
          {showPressConference && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex items-center justify-center p-6 font-mono"
            >
              <motion.div
                initial={{ scale: 0.95, y: 15 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.95, y: 15 }}
                className="bg-[#0a0e14] border-2 border-purple-500/50 max-w-2xl w-full p-8 shadow-[0_0_50px_rgba(168,85,247,0.25)] relative"
              >
                <div className="flex items-center justify-between border-b border-[#1a222e] pb-4 mb-6">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 bg-purple-500/10 border border-purple-500/30 text-purple-400">
                      <MessageSquare size={22} />
                    </div>
                    <div>
                      <span className="text-[9px] text-purple-400 font-bold uppercase tracking-widest block">
                        MEDIA ROOM // POST-GAME INTERVIEW
                      </span>
                      <h3 className="text-2xl font-bold text-white header-font uppercase italic">
                        HEAD COACH PRESS CONFERENCE
                      </h3>
                    </div>
                  </div>

                  <span className="text-[10px] px-2.5 py-1 bg-amber-500/10 border border-amber-500/30 text-amber-400 font-bold">
                    +100 COACH POINTS
                  </span>
                </div>

                {pressHeadline ? (
                  <div className="space-y-6 text-center py-6">
                    <span className="text-[10px] text-slate-500 uppercase tracking-widest block font-bold">
                      BREAKING NEWS HEADLINE GENERATED:
                    </span>
                    <div className="p-4 bg-[#05070a] border border-cyan-500/40 text-lg font-bold text-cyan-400 header-font uppercase italic">
                      "{pressHeadline}"
                    </div>
                    <p className="text-xs text-emerald-400 font-bold">
                      Owner Approval, Fan Loyalty, and Locker Room Morale updated!
                    </p>
                    <button
                      onClick={() => {
                        setShowPressConference(false);
                        setPressHeadline(null);
                        saveAndExitGame();
                      }}
                      className="px-8 py-3 bg-cyan-500 hover:bg-cyan-400 text-black font-bold uppercase tracking-widest text-xs transition-all shadow-[0_0_20px_rgba(0,209,255,0.4)]"
                    >
                      EXIT PRESS ROOM TO HQ DASHBOARD
                    </button>
                  </div>
                ) : (
                  (() => {
                    const question = POST_GAME_PRESS_QUESTIONS[currentPressQuestionIdx] || POST_GAME_PRESS_QUESTIONS[0];
                    return (
                      <div className="space-y-6">
                        <div className="p-4 bg-[#05070a] border border-[#1a222e]">
                          <div className="flex items-center gap-2 mb-2 text-xs font-bold text-slate-400">
                            <span className="text-white">{question.reporter}</span>
                            <span className="text-slate-600">•</span>
                            <span className="text-purple-400">{question.outlet}</span>
                          </div>
                          <p className="text-sm font-bold text-white leading-relaxed italic">
                            "{question.question}"
                          </p>
                        </div>

                        <div className="space-y-3">
                          <span className="text-[9px] text-slate-500 uppercase font-bold tracking-widest block">
                            CHOOSE COACH STATEMENT:
                          </span>
                          {question.answers.map((answer, aIdx) => (
                            <button
                              key={aIdx}
                              onClick={() => {
                                setPressHeadline(answer.headline);
                                if (setCoachProfile) {
                                  setCoachProfile(prev => ({
                                    ...prev,
                                    coachPoints: prev.coachPoints + 100,
                                    totalCpEarned: prev.totalCpEarned + 100,
                                    ownerApproval: Math.min(100, Math.max(0, prev.ownerApproval + answer.ownerDelta)),
                                    fanApproval: Math.min(100, Math.max(0, prev.fanApproval + answer.fanDelta))
                                  }));
                                }
                                if (setAllPlayers) {
                                  setAllPlayers(prev => prev.map(p => {
                                    if (p.teamId !== selectedTeamId) return p;
                                    const delta = answer.lockerRoomDelta;
                                    return {
                                      ...p,
                                      morale: Math.min(100, Math.max(20, p.morale + delta))
                                    };
                                  }));
                                }
                              }}
                              className="w-full p-4 bg-[#05070a] border border-[#1a222e] hover:border-purple-500/60 hover:bg-purple-500/5 text-left transition-all group"
                            >
                              <p className="text-xs text-white leading-relaxed group-hover:text-purple-300 transition-colors">
                                "{answer.text}"
                              </p>
                              <div className="flex gap-4 mt-3 pt-2 border-t border-[#1a222e] text-[9px] text-slate-500">
                                <span>OWNER: <strong className={answer.ownerDelta >= 0 ? 'text-emerald-400' : 'text-red-400'}>{answer.ownerDelta >= 0 ? `+${answer.ownerDelta}` : answer.ownerDelta}</strong></span>
                                <span>FANS: <strong className={answer.fanDelta >= 0 ? 'text-cyan-400' : 'text-red-400'}>{answer.fanDelta >= 0 ? `+${answer.fanDelta}` : answer.fanDelta}</strong></span>
                                <span>LOCKER ROOM: <strong className={answer.lockerRoomDelta >= 0 ? 'text-amber-400' : 'text-red-400'}>{answer.lockerRoomDelta >= 0 ? `+${answer.lockerRoomDelta}` : answer.lockerRoomDelta}</strong></span>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })()
                )}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
    </div>
  );
};

export default MatchSim;
