"""
Builds data/snapshots/sim-calibration.json from nflverse play by play data (via nflreadpy).

The match sim should draw its probabilities from real NFL distributions instead of hand set numbers.
This script turns several seasons of play by play into small, versioned lookup tables. The game never
reads play by play at runtime: it reads only the JSON this script writes.

Usage:
    pip install -r scripts/etl/requirements.txt
    python3 scripts/etl/pbp_calibration.py                      # last 3 completed seasons
    python3 scripts/etl/pbp_calibration.py --seasons 2023 2024 2025
    npm run calibration:build

Every table carries its sample size `n`. Cells below MIN_CELL are written with null rates so the
consumer falls back to a coarser table instead of trusting a thin sample.
Regular season only. Plays voided by a penalty (play_type no_play) are excluded from outcome tables.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path

import polars as pl

import nflreadpy as nfl

SCHEMA_VERSION = 1
MIN_CELL = 150  # smallest sample a rate is published for
ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / "data" / "snapshots" / "sim-calibration.json"

# Buckets are labelled "lo-hi" (inclusive). The game reads the same labels, see engine/simCalibration.ts.
DIST_BUCKETS = [("1-2", 1, 2), ("3-4", 3, 4), ("5-7", 5, 7), ("8-10", 8, 10), ("11+", 11, 99)]
FIELD_BUCKETS = [("own", 60, 99), ("mid", 40, 59), ("fg_range", 20, 39), ("red_zone", 1, 19)]  # yardline_100
AIR_BUCKETS = [("behind_los", -99, -1), ("0-4", 0, 4), ("5-9", 5, 9), ("10-14", 10, 14), ("15-19", 15, 19), ("20+", 20, 99)]
FG_BUCKETS = [("<30", 0, 29), ("30-39", 30, 39), ("40-49", 40, 49), ("50-54", 50, 54), ("55+", 55, 99)]


def bucket_expr(column: str, buckets: list[tuple[str, int, int]]) -> pl.Expr:
    """Maps a numeric column to its bucket label."""
    expr = pl.lit(None, dtype=pl.Utf8)
    for label, low, high in reversed(buckets):
        expr = pl.when(pl.col(column).is_between(low, high)).then(pl.lit(label)).otherwise(expr)
    return expr


def rate(value: float | None, n: int) -> float | None:
    """A rate is published only when the cell has enough plays."""
    return None if value is None or n < MIN_CELL else round(float(value), 4)


def num(value: float | None, digits: int = 3) -> float | None:
    return None if value is None else round(float(value), digits)


def dist_summary(series: pl.Series) -> dict:
    """Mean, standard deviation and percentiles of a yardage distribution."""
    s = series.drop_nulls()
    if s.len() == 0:
        return {"n": 0}
    q = lambda p: num(s.quantile(p, "linear"), 2)
    return {"n": s.len(), "mean": num(s.mean()), "sd": num(s.std()), "p10": q(0.10), "p25": q(0.25), "p50": q(0.50), "p75": q(0.75), "p90": q(0.90)}


def load_data(seasons: list[int]) -> tuple[pl.DataFrame, pl.DataFrame]:
    pbp = nfl.load_pbp(seasons).filter(pl.col("season_type") == "REG")
    games = nfl.load_schedules(seasons).filter((pl.col("game_type") == "REG") & pl.col("home_score").is_not_null())
    return pbp, games


def tempo(pbp: pl.DataFrame, n_games: int) -> dict:
    """Plays per team game and the overall pass share."""
    plays = pbp.filter(pl.col("play_type").is_in(["pass", "run"]) & pl.col("posteam").is_not_null())
    n_team_games = n_games * 2
    return {
        "playsPerTeamGame": num(plays.height / n_team_games, 2),
        "passRate": num(plays.filter(pl.col("pass") == 1).height / plays.height, 4),
    }


def pass_rate_table(pbp: pl.DataFrame) -> list[dict]:
    """
    Pass rate by down and distance in neutral game states: first three quarters, win probability
    between 20 and 80 percent, so garbage time and clock management do not distort it.
    Dropbacks (pass == 1, includes sacks) versus designed runs (rush == 1, excluding scrambles and kneels).
    """
    neutral = pbp.filter(
        pl.col("down").is_between(1, 4)
        & pl.col("play_type").is_in(["pass", "run"])
        & (pl.col("qb_scramble") == 0)
        & (pl.col("qtr") <= 3)
        & pl.col("wp").is_between(0.2, 0.8)
    ).with_columns(bucket_expr("ydstogo", DIST_BUCKETS).alias("dist"))
    grouped = neutral.group_by(["down", "dist"]).agg(n=pl.len(), pass_rate=pl.col("pass").mean()).sort(["down", "dist"])
    return [{"down": int(r["down"]), "dist": r["dist"], "n": r["n"], "passRate": rate(r["pass_rate"], r["n"])} for r in grouped.iter_rows(named=True)]


def passing(pbp: pl.DataFrame) -> dict:
    """Dropback outcomes and completion / interception / yards by air yards bucket."""
    # nflverse flags scrambles with pass == 1 although the play_type is "run", so dropbacks are selected
    # by play_type "pass" (attempts plus sacks) and scrambles are counted separately.
    drop = pbp.filter((pl.col("play_type") == "pass") & pl.col("posteam").is_not_null())
    scrambles = pbp.filter(pl.col("qb_scramble") == 1).height
    attempts = drop.filter(pl.col("sack") == 0)  # pass attempts: dropbacks that were not sacks
    completions = attempts.filter(pl.col("complete_pass") == 1)

    by_air = (
        attempts.filter(pl.col("air_yards").is_not_null())
        .with_columns(bucket_expr("air_yards", AIR_BUCKETS).alias("air"))
        .group_by("air")
        .agg(
            n=pl.len(),
            completion=pl.col("complete_pass").mean(),
            interception=pl.col("interception").mean(),
            touchdown=pl.col("pass_touchdown").mean(),
            yac_mean=pl.when(pl.col("complete_pass") == 1).then(pl.col("yards_after_catch")).otherwise(None).mean(),
        )
    )
    order = {label: i for i, (label, _, _) in enumerate(AIR_BUCKETS)}
    air_rows = sorted(by_air.iter_rows(named=True), key=lambda r: order[r["air"]])

    return {
        "dropbacks": drop.height,
        "sackRate": num(drop.filter(pl.col("sack") == 1).height / drop.height, 4),
        "scrambleRate": num(scrambles / (drop.height + scrambles), 4),
        "completionRate": num(completions.height / attempts.height, 4),
        "interceptionRate": num(attempts.filter(pl.col("interception") == 1).height / attempts.height, 4),
        "touchdownRate": num(attempts.filter(pl.col("pass_touchdown") == 1).height / attempts.height, 4),
        "airYards": dist_summary(attempts["air_yards"]),
        "yardsPerCompletion": dist_summary(completions["yards_gained"]),
        "sackYardsLost": dist_summary(drop.filter(pl.col("sack") == 1)["yards_gained"]),
        "byAirYards": [
            {"air": r["air"], "n": r["n"], "completionRate": rate(r["completion"], r["n"]), "interceptionRate": rate(r["interception"], r["n"]),
             "touchdownRate": rate(r["touchdown"], r["n"]), "meanYac": num(r["yac_mean"], 2) if r["n"] >= MIN_CELL else None}
            for r in air_rows
        ],
    }


def rushing(pbp: pl.DataFrame) -> dict:
    """Designed runs only (scrambles and kneels excluded). Includes a short yardage table."""
    runs = pbp.filter((pl.col("play_type") == "run") & (pl.col("qb_scramble") == 0) & pl.col("yards_gained").is_not_null() & pl.col("down").is_not_null())
    short = runs.filter((pl.col("ydstogo") <= 2) & pl.col("down").is_between(3, 4))
    goal_line = runs.filter(pl.col("yardline_100") <= 3)
    return {
        "carries": runs.height,
        "yardsPerCarry": dist_summary(runs["yards_gained"]),
        "stuffRate": num(runs.filter(pl.col("yards_gained") <= 0).height / runs.height, 4),
        "explosiveRate": num(runs.filter(pl.col("yards_gained") >= 10).height / runs.height, 4),
        "fumbleLostRate": num(runs.filter(pl.col("fumble_lost") == 1).height / runs.height, 5),
        "shortYardage": {"n": short.height, "conversionRate": rate(short.filter(pl.col("first_down") == 1).height / max(short.height, 1), short.height)},
        "goalLine": {"n": goal_line.height, "touchdownRate": rate(goal_line.filter(pl.col("rush_touchdown") == 1).height / max(goal_line.height, 1), goal_line.height)},
    }


def fourth_down(pbp: pl.DataFrame) -> list[dict]:
    """
    Go for it, punt or kick a field goal on 4th down, by distance and field zone. Close game states only
    (win probability 10 to 90 percent) so trailing teams in desperation do not inflate the go rate.
    A 4th down is a "go" when the play is a pass or run (kneels and spikes are not).
    """
    fourth = pbp.filter(
        (pl.col("down") == 4) & pl.col("play_type").is_in(["pass", "run", "punt", "field_goal"]) & pl.col("wp").is_between(0.1, 0.9)
    ).with_columns(bucket_expr("ydstogo", DIST_BUCKETS).alias("dist"), bucket_expr("yardline_100", FIELD_BUCKETS).alias("field"))
    go = pl.col("play_type").is_in(["pass", "run"])
    grouped = fourth.group_by(["dist", "field"]).agg(
        n=pl.len(),
        go_rate=go.mean(),
        punt_rate=(pl.col("play_type") == "punt").mean(),
        fg_rate=(pl.col("play_type") == "field_goal").mean(),
        go_n=go.sum(),
        go_conv=pl.when(go).then(pl.col("fourth_down_converted")).otherwise(None).sum(),
    )
    d_order = {label: i for i, (label, _, _) in enumerate(DIST_BUCKETS)}
    f_order = {label: i for i, (label, _, _) in enumerate(FIELD_BUCKETS)}
    out = []
    for r in sorted(grouped.drop_nulls(["dist", "field"]).iter_rows(named=True), key=lambda r: (d_order[r["dist"]], f_order[r["field"]])):
        out.append({
            "dist": r["dist"], "field": r["field"], "n": r["n"],
            "goRate": rate(r["go_rate"], r["n"]), "puntRate": rate(r["punt_rate"], r["n"]), "fieldGoalRate": rate(r["fg_rate"], r["n"]),
            "goConversionRate": rate((r["go_conv"] or 0) / r["go_n"] if r["go_n"] else None, r["go_n"]),
        })
    return out


def fourth_down_conversion(pbp: pl.DataFrame) -> list[dict]:
    """Conversion rate of 4th down attempts by distance, all game states. Coarser than the decision table, so cells have enough plays."""
    tries = pbp.filter((pl.col("down") == 4) & pl.col("play_type").is_in(["pass", "run"])).with_columns(bucket_expr("ydstogo", DIST_BUCKETS).alias("dist"))
    grouped = tries.group_by("dist").agg(n=pl.len(), conv=pl.col("fourth_down_converted").mean())
    order = {label: i for i, (label, _, _) in enumerate(DIST_BUCKETS)}
    return [{"dist": r["dist"], "n": r["n"], "conversionRate": rate(r["conv"], r["n"])} for r in sorted(grouped.drop_nulls("dist").iter_rows(named=True), key=lambda r: order[r["dist"]])]


def kicking(pbp: pl.DataFrame) -> dict:
    """Field goal make rate by distance, extra points, two point tries, punts."""
    fg = pbp.filter((pl.col("play_type") == "field_goal") & pl.col("kick_distance").is_not_null()).with_columns(bucket_expr("kick_distance", FG_BUCKETS).alias("dist"))
    made = (pl.col("field_goal_result") == "made")
    by_dist = fg.group_by("dist").agg(n=pl.len(), make=made.mean())
    order = {label: i for i, (label, _, _) in enumerate(FG_BUCKETS)}
    xp = pbp.filter(pl.col("extra_point_attempt") == 1)
    two = pbp.filter(pl.col("two_point_attempt") == 1)
    punts = pbp.filter((pl.col("play_type") == "punt") & pl.col("kick_distance").is_not_null())
    return {
        "fieldGoal": [{"dist": r["dist"], "n": r["n"], "makeRate": rate(r["make"], r["n"])} for r in sorted(by_dist.iter_rows(named=True), key=lambda r: order[r["dist"]])],
        "extraPoint": {"n": xp.height, "makeRate": num(xp.filter(pl.col("extra_point_result") == "good").height / max(xp.height, 1), 4)},
        "twoPoint": {"n": two.height, "successRate": num(two.filter(pl.col("two_point_conv_result") == "success").height / max(two.height, 1), 4)},
        "punt": {"n": punts.height, "grossYards": dist_summary(punts["kick_distance"]), "blockedRate": num(punts.filter(pl.col("punt_blocked") == 1).height / max(punts.height, 1), 5),
                 "touchbackRate": num(punts.filter(pl.col("touchback") == 1).height / max(punts.height, 1), 4)},
    }


def discipline(pbp: pl.DataFrame, n_games: int) -> dict:
    """Accepted penalties per game (both teams combined) and yardage. Declined and offsetting penalties are excluded."""
    pen = pbp.filter((pl.col("penalty") == 1) & pl.col("penalty_yards").is_not_null() & (pl.col("penalty_yards") > 0))
    return {
        "penaltiesPerGameBothTeams": num(pen.height / n_games, 2),
        "yardsPerPenalty": dist_summary(pen["penalty_yards"]),
    }


def turnovers(pbp: pl.DataFrame, n_games: int) -> dict:
    n_team_games = n_games * 2
    return {
        "interceptionsPerTeamGame": num(pbp.filter(pl.col("interception") == 1).height / n_team_games, 3),
        "fumblesLostPerTeamGame": num(pbp.filter(pl.col("fumble_lost") == 1).height / n_team_games, 3),
    }


def scoring(games: pl.DataFrame) -> dict:
    """Points, margins and home field edge from final scores (regular season, ties excluded from win rate)."""
    margin = games["home_score"] - games["away_score"]
    team_points = pl.concat([games["home_score"], games["away_score"]])
    decided = games.filter(pl.col("home_score") != pl.col("away_score"))
    return {
        "games": games.height,
        "pointsPerTeamGame": dist_summary(team_points.cast(pl.Float64)),
        "homeMargin": dist_summary(margin.cast(pl.Float64)),
        "homeWinRate": num(decided.filter(pl.col("home_score") > pl.col("away_score")).height / decided.height, 4),
        "overtimeRate": num(games.filter(pl.col("overtime") == 1).height / games.height, 4),
    }


def build(seasons: list[int]) -> dict:
    pbp, games = load_data(seasons)
    if pbp.height == 0 or games.height == 0:
        raise SystemExit(f"No regular season data for seasons {seasons}")
    n_games = games.height
    # nflverse marks plays voided by a penalty as play_type "no_play". They are not real outcomes (they
    # inflate pass attempts by about 8 percent), so every outcome table uses `clean`. Discipline uses all rows.
    clean = pbp.filter(pl.col("play_type") != "no_play")
    return {
        "schemaVersion": SCHEMA_VERSION,
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": {"library": "nflreadpy", "libraryVersion": version("nflreadpy"), "seasons": seasons, "seasonType": "REG"},
        "sample": {"games": n_games, "plays": pbp.height},
        "minCell": MIN_CELL,
        "buckets": {"dist": [b[0] for b in DIST_BUCKETS], "field": [b[0] for b in FIELD_BUCKETS], "air": [b[0] for b in AIR_BUCKETS], "fieldGoal": [b[0] for b in FG_BUCKETS]},
        "tempo": tempo(clean, n_games),
        "passRateByDownDistance": pass_rate_table(clean),
        "passing": passing(clean),
        "rushing": rushing(clean),
        "fourthDown": fourth_down(clean),
        "fourthDownConversion": fourth_down_conversion(clean),
        "kicking": kicking(clean),
        "discipline": discipline(pbp, n_games),
        "turnovers": turnovers(clean, n_games),
        "scoring": scoring(games),
    }


def default_seasons() -> list[int]:
    """The three newest seasons that are finished. An in progress season is skipped so partial weeks do not skew rates."""
    current = int(nfl.get_current_season())
    games = nfl.load_schedules([current]).filter(pl.col("game_type") == "REG")
    season_done = games.height > 0 and games["home_score"].null_count() == 0
    newest = current if season_done else current - 1
    return [newest - 2, newest - 1, newest]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--seasons", type=int, nargs="+", help="Seasons to include (default: the 3 newest finished seasons)")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    seasons = sorted(args.seasons) if args.seasons else default_seasons()
    print(f"Building calibration from seasons {seasons} ...", file=sys.stderr)
    result = build(seasons)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=1, sort_keys=False) + "\n")
    print(f"Wrote {args.out} ({result['sample']['games']} games, {result['sample']['plays']} plays)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
