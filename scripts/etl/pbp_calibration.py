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

SCHEMA_VERSION = 4
MIN_CELL = 150  # smallest sample a rate is published for
ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = ROOT / "data" / "snapshots" / "sim-calibration.json"

# Buckets are labelled "lo-hi" (inclusive). The game reads the same labels, see engine/simCalibration.ts.
# Yard gain tables are built from snaps at least this far from the opponent goal line. The sim caps every gain at the
# goal line itself, and real gains near the goal line are already capped, so using them would cap twice.
FAR_FROM_GOAL = 60
# Snap behaviour changes by down: 1st down is a free play, 3rd and 4th down are aimed at the sticks.
DOWN_GROUPS = {"first": pl.col("down") == 1, "second": pl.col("down") == 2, "third": pl.col("down") == 3, "fourth": pl.col("down") == 4}
# 4th down decisions have few snaps per cell (distance x field zone), so 1 and 2 yards to go stay merged there.
FOURTH_DOWN_BUCKETS = [("1-2", 1, 2), ("3-4", 3, 4), ("5-7", 5, 7), ("8-10", 8, 10), ("11+", 11, 99)]
DIST_BUCKETS = [("1", 1, 1), ("2", 2, 2), ("3-4", 3, 4), ("5-7", 5, 7), ("8-10", 8, 10), ("11+", 11, 99)]
FIELD_BUCKETS = [("own", 60, 99), ("mid", 40, 59), ("fg_range", 20, 39), ("red_zone", 1, 19)]  # yardline_100
AIR_BUCKETS = [("behind_los", -99, -1), ("0-4", 0, 4), ("5-9", 5, 9), ("10-14", 10, 14), ("15-19", 15, 19), ("20+", 20, 99)]
QUANTILE_POINTS = [0.0, 0.01] + [round(0.02 * i, 2) for i in range(1, 50)] + [0.99, 1.0]  # 0, .01, then every .02 to .98, .99, 1: fine enough for small integer yardage
KICKOFF_MIN_SEASON = 2024  # dynamic kickoff rules: earlier seasons are not representative
SCRIPT_SCORE_BUCKETS = [("trail_9plus", -99, -9), ("trail_1_8", -8, -1), ("tied", 0, 0), ("lead_1_8", 1, 8), ("lead_9plus", 9, 99)]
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
    # `q` is the full inverse CDF on a fixed probability grid. The sim samples from it, so it reproduces the
    # real shape (skew, long tails) instead of assuming a normal distribution.
    return {"n": s.len(), "mean": num(s.mean()), "sd": num(s.std()), "p10": q(0.10), "p25": q(0.25), "p50": q(0.50), "p75": q(0.75), "p90": q(0.90),
            "q": [[p, q(p)] for p in QUANTILE_POINTS]}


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
            air_mean=pl.col("air_yards").mean(),
            completion=pl.col("complete_pass").mean(),
            interception=pl.col("interception").mean(),
            touchdown=pl.col("pass_touchdown").mean(),
            yac_mean=pl.when(pl.col("complete_pass") == 1).then(pl.col("yards_after_catch")).otherwise(None).mean(),
        )
    )
    order = {label: i for i, (label, _, _) in enumerate(AIR_BUCKETS)}
    air_rows = sorted(by_air.iter_rows(named=True), key=lambda r: order[r["air"]])
    # Real yards after the catch per depth, as a quantile table: screens and broken tackles make the tail far heavier than an exponential.
    def yac_for(label: str, group: str | None) -> dict:
        frame = completions.filter(pl.col("air_yards").is_not_null() & (pl.col("yardline_100") >= FAR_FROM_GOAL)).with_columns(bucket_expr("air_yards", AIR_BUCKETS).alias("air")).filter(pl.col("air") == label)
        if group is not None:
            frame = frame.filter(DOWN_GROUPS[group])
        return dist_summary(frame["yards_after_catch"])
    yac_by = {g: {label: yac_for(label, g) for label, _, _ in AIR_BUCKETS} for g in DOWN_GROUPS}
    yac = {label: yac_for(label, None) for label, _, _ in AIR_BUCKETS}

    return {
        "dropbacks": drop.height,
        "sackRate": num(drop.filter(pl.col("sack") == 1).height / drop.height, 4),
        "scrambleRate": num(scrambles / (drop.height + scrambles), 4),
        "completionRate": num(completions.height / attempts.height, 4),
        "interceptionRate": num(attempts.filter(pl.col("interception") == 1).height / attempts.height, 4),
        "touchdownRate": num(attempts.filter(pl.col("pass_touchdown") == 1).height / attempts.height, 4),
        "fumbleLostRate": num(drop.filter(pl.col("fumble_lost") == 1).height / drop.height, 5),
        "scrambleYards": dist_summary(pbp.filter(pl.col("qb_scramble") == 1)["yards_gained"]),
        "byField": pass_by_field(drop),
        "byDistance": pass_by_distance(drop),
        "airYards": dist_summary(attempts["air_yards"]),
        "yardsPerCompletion": dist_summary(completions["yards_gained"]),
        "sackYardsLost": dist_summary(drop.filter(pl.col("sack") == 1)["yards_gained"]),
        "byAirYards": [
            {"air": r["air"], "n": r["n"], "airMean": num(r["air_mean"], 2), "completionRate": rate(r["completion"], r["n"]), "interceptionRate": rate(r["interception"], r["n"]),
             "touchdownRate": rate(r["touchdown"], r["n"]), "meanYac": num(r["yac_mean"], 2) if r["n"] >= MIN_CELL else None, "yac": yac[r["air"]], "yacFirst": yac_by["first"][r["air"]], "yacSecond": yac_by["second"][r["air"]], "yacThird": yac_by["third"][r["air"]]}
            for r in air_rows
        ],
    }


def pass_by_field(drop: pl.DataFrame) -> list[dict]:
    """Sack, completion and interception rates by field zone (the field compresses near the goal line)."""
    zoned = drop.with_columns(bucket_expr("yardline_100", FIELD_BUCKETS).alias("field")).drop_nulls("field")
    grouped = zoned.group_by("field").agg(
        n=pl.len(),
        sack=pl.col("sack").mean(),
        attempts=(pl.col("sack") == 0).sum(),
        completion=pl.when(pl.col("sack") == 0).then(pl.col("complete_pass")).otherwise(None).mean(),
        interception=pl.when(pl.col("sack") == 0).then(pl.col("interception")).otherwise(None).mean(),
    )
    order = {label: i for i, (label, _, _) in enumerate(FIELD_BUCKETS)}
    return [{"field": r["field"], "n": r["n"], "sackRate": rate(r["sack"], r["n"]), "completionRate": rate(r["completion"], r["attempts"]), "interceptionRate": rate(r["interception"], r["attempts"])}
            for r in sorted(grouped.iter_rows(named=True), key=lambda r: order[r["field"]])]


def pass_by_distance(drop: pl.DataFrame) -> list[dict]:
    """
    Sack rate, and the throw mix with outcomes by air yards bucket, for each distance to go bucket. A 3rd and 12
    throw is not a 1st and 10 throw: the mix and the completion rate differ, and the sim has to know.
    """
    with_dist = drop.with_columns(bucket_expr("ydstogo", DIST_BUCKETS).alias("dist")).drop_nulls("dist")
    out = []
    d_order = {label: i for i, (label, _, _) in enumerate(DIST_BUCKETS)}
    for dist in sorted(with_dist["dist"].unique().to_list(), key=lambda label: d_order[label]):
        frame = with_dist.filter(pl.col("dist") == dist)
        attempts = frame.filter((pl.col("sack") == 0) & pl.col("air_yards").is_not_null()).with_columns(bucket_expr("air_yards", AIR_BUCKETS).alias("air"))
        by_air = attempts.group_by("air").agg(
            n=pl.len(), completion=pl.col("complete_pass").mean(), interception=pl.col("interception").mean(),
            yac_mean=pl.when(pl.col("complete_pass") == 1).then(pl.col("yards_after_catch")).otherwise(None).mean(),
        )
        a_order = {label: i for i, (label, _, _) in enumerate(AIR_BUCKETS)}
        cells = [{"air": r["air"], "n": r["n"], "completionRate": rate(r["completion"], r["n"]), "interceptionRate": rate(r["interception"], r["n"]), "meanYac": num(r["yac_mean"], 2) if r["n"] >= MIN_CELL else None}
                 for r in sorted(by_air.iter_rows(named=True), key=lambda r: a_order[r["air"]])]
        # Where the ball is thrown depends on the down: on 2nd to 4th down the throw is aimed at the sticks.
        def air_q(frame_: pl.DataFrame) -> dict | None:
            frame_ = frame_.filter(pl.col("yardline_100") >= FAR_FROM_GOAL)
            return dist_summary(frame_["air_yards"])["q"] if frame_.height >= MIN_CELL else None
        # Sack, completion and interception rates by down: 3rd and long is a sack and an incompletion far more often than 1st and 10.
        def down_rates(group: str) -> dict | None:
            cond = DOWN_GROUPS[group]
            drops, throws = frame.filter(cond), attempts.filter(cond)
            if drops.height < MIN_CELL:
                return None
            return {"n": drops.height, "sackRate": rate(drops.filter(pl.col("sack") == 1).height / drops.height, drops.height),
                    "completionRate": rate(throws.filter(pl.col("complete_pass") == 1).height / max(throws.height, 1), throws.height), "interceptionRate": rate(throws.filter(pl.col("interception") == 1).height / max(throws.height, 1), throws.height),
                    # Completion and interception rates by depth for this down group: the depth mix and the odds move together.
                    "byAirYards": [{"air": label, "completionRate": rate(cell["complete_pass"].mean(), cell.height), "interceptionRate": rate(cell["interception"].mean(), cell.height)}
                                   for label, _, _ in AIR_BUCKETS for cell in [throws.filter(pl.col("air") == label)] if cell.height > 0]}
        out.append({"dist": dist, "n": frame.height, "byDown": {g: down_rates(g) for g in DOWN_GROUPS}, "airFirst": air_q(attempts.filter(DOWN_GROUPS["first"])), "airSecond": air_q(attempts.filter(DOWN_GROUPS["second"])), "airThird": air_q(attempts.filter(DOWN_GROUPS["third"])), "sackRate": rate(frame.filter(pl.col("sack") == 1).height / frame.height, frame.height), "byAirYards": cells})
    return out


def rushing(pbp: pl.DataFrame) -> dict:
    """Designed runs only (scrambles and kneels excluded). Includes a short yardage table."""
    runs = pbp.filter((pl.col("play_type") == "run") & (pl.col("qb_scramble") == 0) & pl.col("yards_gained").is_not_null() & pl.col("down").is_not_null())
    short = runs.filter((pl.col("ydstogo") <= 2) & pl.col("down").is_between(3, 4))
    goal_line = runs.filter(pl.col("yardline_100") <= 3)
    by_dist = runs.with_columns(bucket_expr("ydstogo", DIST_BUCKETS).alias("dist")).drop_nulls("dist")
    d_order = {label: i for i, (label, _, _) in enumerate(DIST_BUCKETS)}
    return {
        "carries": runs.height,
        "yardsPerCarry": dist_summary(runs["yards_gained"]),
        # qFirst / qSecond / qThird: the same table for 1st, 2nd, 3rd and 4th down (4th is null where the cell is thin; the sim falls back to 3rd). Short yardage plays on later downs are
        # different plays (sneaks, heavy sets), so a single table understates the conversion rate.
        "byDistance": [{"dist": label, **dist_summary(by_dist.filter(pl.col("dist") == label)["yards_gained"]),
                        **{f"q{g.capitalize()}": (dist_summary(cell["yards_gained"])["q"] if cell.height >= MIN_CELL else None)
                           for g, cond in DOWN_GROUPS.items() for cell in [by_dist.filter((pl.col("dist") == label) & cond)]}}
                       for label in sorted(by_dist["dist"].unique().to_list(), key=lambda label: d_order[label])],
        "stuffRate": num(runs.filter(pl.col("yards_gained") <= 0).height / runs.height, 4),
        "explosiveRate": num(runs.filter(pl.col("yards_gained") >= 10).height / runs.height, 4),
        "fumbleLostRate": num(runs.filter(pl.col("fumble_lost") == 1).height / runs.height, 5),
        "shortYardage": {"n": short.height, "conversionRate": rate(short.filter(pl.col("first_down") == 1).height / max(short.height, 1), short.height)},
        "goalLine": {"n": goal_line.height, "touchdownRate": rate(goal_line.filter(pl.col("rush_touchdown") == 1).height / max(goal_line.height, 1), goal_line.height)},
    }


def fourth_down(pbp: pl.DataFrame) -> list[dict]:
    """
    Go for it, punt or kick a field goal on 4th down, by game state (second half and down 9 or more, up 9 or more,
    or anything else), distance and field zone. Without the state, blowouts would inflate or deflate the go rate of close games.
    A 4th down is a "go" when the play is a pass or run (kneels and spikes are not).
    """
    fourth = pbp.filter(
        (pl.col("down") == 4) & pl.col("play_type").is_in(["pass", "run", "punt", "field_goal"]) & pl.col("score_differential").is_not_null()
    ).with_columns(
        bucket_expr("ydstogo", FOURTH_DOWN_BUCKETS).alias("dist"), bucket_expr("yardline_100", FIELD_BUCKETS).alias("field"),
        pl.when((pl.col("qtr") >= 3) & (pl.col("score_differential") <= -9)).then(pl.lit("trailing"))
        .when((pl.col("qtr") >= 3) & (pl.col("score_differential") >= 9)).then(pl.lit("leading")).otherwise(pl.lit("normal")).alias("state"))
    go = pl.col("play_type").is_in(["pass", "run"])
    grouped = fourth.group_by(["state", "dist", "field"]).agg(
        n=pl.len(),
        go_rate=go.mean(),
        punt_rate=(pl.col("play_type") == "punt").mean(),
        fg_rate=(pl.col("play_type") == "field_goal").mean(),
        go_n=go.sum(),
        go_conv=pl.when(go).then(pl.col("fourth_down_converted")).otherwise(None).sum(),
    )
    d_order = {label: i for i, (label, _, _) in enumerate(FOURTH_DOWN_BUCKETS)}
    f_order = {label: i for i, (label, _, _) in enumerate(FIELD_BUCKETS)}
    out = []
    for r in sorted(grouped.drop_nulls(["dist", "field"]).iter_rows(named=True), key=lambda r: (r["state"], d_order[r["dist"]], f_order[r["field"]])):
        out.append({
            "state": r["state"], "dist": r["dist"], "field": r["field"], "n": r["n"],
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
        "punt": {"n": punts.height, "grossYards": dist_summary(punts["kick_distance"]),
                 "returnYards": dist_summary(punts.filter((pl.col("touchback") == 0) & pl.col("return_yards").is_not_null())["return_yards"]), "blockedRate": num(punts.filter(pl.col("punt_blocked") == 1).height / max(punts.height, 1), 5),
                 "touchbackRate": num(punts.filter(pl.col("touchback") == 1).height / max(punts.height, 1), 4)},
    }


def discipline(pbp: pl.DataFrame, n_games: int) -> dict:
    """Accepted penalties per game (both teams combined) and yardage. Declined and offsetting penalties are excluded."""
    pen = pbp.filter((pl.col("penalty") == 1) & pl.col("penalty_yards").is_not_null() & (pl.col("penalty_yards") > 0) & pl.col("penalty_team").is_not_null())
    on_offense = pen.filter(pl.col("penalty_team") == pl.col("posteam"))
    on_defense = pen.filter(pl.col("penalty_team") == pl.col("defteam"))
    return {
        "offenseShare": num(on_offense.height / max(pen.height, 1), 4),
        "defensiveAutoFirstDownRate": num(on_defense.filter(pl.col("first_down_penalty") == 1).height / max(on_defense.height, 1), 4),
        "penaltiesPerGameBothTeams": num(pen.height / n_games, 2),
        "yardsPerPenalty": dist_summary(pen["penalty_yards"]),
    }


def turnovers(pbp: pl.DataFrame, n_games: int) -> dict:
    n_team_games = n_games * 2
    scrimmage = pbp.filter(pl.col("play_type").is_in(["pass", "run"]))
    return {
        # Fumbles on run and pass plays only. The all plays figure below also has kick and punt return fumbles, which the sim does not model.
        "scrimmageFumblesLostPerTeamGame": num(scrimmage.filter(pl.col("fumble_lost") == 1).height / n_team_games, 3),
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


def scrimmage_order(pbp: pl.DataFrame) -> pl.DataFrame:
    """Scrimmage plays in game order with the next scrimmage play of the same half (for clock and kickoff tables)."""
    plays = pbp.filter(pl.col("play_type").is_in(["pass", "run", "punt", "field_goal"]) & pl.col("posteam").is_not_null()).sort(["game_id", "play_id"])
    return plays.with_columns(
        next_gsr=pl.col("game_seconds_remaining").shift(-1).over("game_id"),
        next_half=pl.col("game_half").shift(-1).over("game_id"),
        next_drive=pl.col("fixed_drive").shift(-1).over("game_id"),
    ).with_columns(elapsed=pl.col("game_seconds_remaining") - pl.col("next_gsr"))


def clock(pbp: pl.DataFrame) -> dict:
    """
    Seconds from one snap to the next, by what the play was. Normal tempo only: win probability 10 to 90 percent
    and more than 5 minutes left in the half, so hurry up, kneel downs and timeouts do not distort it.
    `driveEnd` is the time from the last snap of a drive to the first snap of the next one (kicks, returns, PAT, kickoff).
    """
    plays = scrimmage_order(pbp).filter(
        (pl.col("game_half") == pl.col("next_half")) & pl.col("elapsed").is_between(0, 60)
        & pl.col("wp").is_between(0.05, 0.95) & (pl.col("half_seconds_remaining") > 300)
    )
    scored = ((pl.col("touchdown") == 1) | (pl.col("field_goal_result") == "made")).fill_null(False)  # null != 1 would drop the row
    ended = plays.filter(pl.col("fixed_drive") != pl.col("next_drive"))

    def same_drive(frame: pl.DataFrame) -> dict:
        same = frame.filter(pl.col("fixed_drive") == pl.col("next_drive"))
        return {
            "run": dist_summary(same.filter((pl.col("play_type") == "run") & (pl.col("qb_scramble") == 0))["elapsed"]),
            "scramble": dist_summary(same.filter(pl.col("qb_scramble") == 1)["elapsed"]),
            "passComplete": dist_summary(same.filter((pl.col("play_type") == "pass") & (pl.col("complete_pass") == 1))["elapsed"]),
            "passIncomplete": dist_summary(same.filter((pl.col("play_type") == "pass") & (pl.col("complete_pass") == 0) & (pl.col("sack") == 0))["elapsed"]),
            "sack": dist_summary(same.filter(pl.col("sack") == 1)["elapsed"]),
        }

    # Hurry up and clock chewing are measured, not assumed: the same tables restricted to the situations where teams
    # change pace (two minute drills, trailing late, leading late). Timeouts show up here as shorter gaps between snaps.
    tempo_base = scrimmage_order(pbp).filter((pl.col("game_half") == pl.col("next_half")) & pl.col("elapsed").is_between(0, 60) & pl.col("score_differential").is_not_null())
    hurry = tempo_base.filter(
        ((pl.col("half_seconds_remaining") <= 120) & ((pl.col("qtr") == 2) | ((pl.col("qtr") == 4) & (pl.col("score_differential") <= 0))))
        | ((pl.col("qtr") == 4) & (pl.col("score_differential") < 0) & (pl.col("game_seconds_remaining") <= 300))
    )
    chew = tempo_base.filter((pl.col("qtr") == 4) & (pl.col("score_differential") > 0) & (pl.col("game_seconds_remaining") <= 420))
    return {
        "sameDrive": same_drive(plays),
        "sameDriveHurryUp": same_drive(hurry),
        "sameDriveChewClock": same_drive(chew),
        "driveEnd": {"score": dist_summary(ended.filter(scored)["elapsed"]), "other": dist_summary(ended.filter(~scored)["elapsed"])},
    }


def kickoffs(pbp: pl.DataFrame, seasons: list[int]) -> dict:
    """
    Where the receiving team starts (yards from its own goal line) after a kickoff, from the first scrimmage play that follows.
    In nflverse data the kickoff row's posteam is the receiving team.
    """
    used = [season for season in seasons if season >= KICKOFF_MIN_SEASON] or seasons
    rows = pbp.filter(pl.col("season").is_in(used) & ((pl.col("kickoff_attempt") == 1) | pl.col("play_type").is_in(["pass", "run", "punt", "field_goal"]))).sort(["game_id", "play_id"])
    rows = rows.with_columns(next_type=pl.col("play_type").shift(-1).over("game_id"), next_pos=pl.col("posteam").shift(-1).over("game_id"), next_yl=pl.col("yardline_100").shift(-1).over("game_id"))
    k = rows.filter((pl.col("kickoff_attempt") == 1) & pl.col("next_type").is_in(["pass", "run", "punt", "field_goal"]) & (pl.col("next_pos") == pl.col("posteam")) & pl.col("next_yl").is_not_null())
    start = (100 - k["next_yl"]).alias("start")
    return {"seasons": used, "n": k.height, "touchbackRate": num(k.filter(pl.col("touchback") == 1).height / max(k.height, 1), 4), "startYardLine": dist_summary(start)}


def pass_rate_by_script(pbp: pl.DataFrame) -> list[dict]:
    """Pass rate on 1st to 3rd down by score margin and clock situation (game script). Dropbacks versus designed runs."""
    plays = pbp.filter(pl.col("down").is_between(1, 3) & pl.col("play_type").is_in(["pass", "run"]) & (pl.col("qb_scramble") == 0) & pl.col("score_differential").is_not_null())
    time_expr = (
        pl.when(pl.col("half_seconds_remaining") <= 120).then(pl.lit("two_minute"))
        .when((pl.col("qtr") == 4) & (pl.col("game_seconds_remaining") <= 450)).then(pl.lit("q4_late"))
        .otherwise(pl.lit("standard"))
    )
    plays = plays.with_columns(bucket_expr("score_differential", SCRIPT_SCORE_BUCKETS).alias("score"), time_expr.alias("time"))
    grouped = plays.group_by(["score", "time"]).agg(n=pl.len(), pass_rate=pl.col("pass").mean())
    s_order = {label: i for i, (label, _, _) in enumerate(SCRIPT_SCORE_BUCKETS)}
    t_order = {"standard": 0, "q4_late": 1, "two_minute": 2}
    return [{"score": r["score"], "time": r["time"], "n": r["n"], "passRate": rate(r["pass_rate"], r["n"])}
            for r in sorted(grouped.drop_nulls("score").iter_rows(named=True), key=lambda r: (s_order[r["score"]], t_order[r["time"]]))]


def downs(pbp: pl.DataFrame) -> list[dict]:
    """Per down yards per play and conversion rate. Backtest targets, not sim inputs (run and pass plays incl. sacks and scrambles)."""
    plays = pbp.filter(pl.col("play_type").is_in(["pass", "run"]) & pl.col("down").is_between(1, 4) & pl.col("yards_gained").is_not_null())
    grouped = plays.group_by("down").agg(
        n=pl.len(), yards=pl.col("yards_gained").mean(), pass_rate=pl.col("pass").mean(),
        converted=((pl.col("first_down") == 1) | (pl.col("touchdown") == 1)).fill_null(False).mean(),
    ).sort("down")
    return [{"down": int(r["down"]), "n": r["n"], "yardsPerPlay": num(r["yards"], 3), "conversionRate": num(r["converted"], 4), "passRate": num(r["pass_rate"], 4)} for r in grouped.iter_rows(named=True)]


DRIVE_KEYS = {"Touchdown": "touchdown", "Field goal": "fieldGoal", "Punt": "punt", "Turnover": "turnover", "Turnover on downs": "turnoverOnDowns",
              "End of half": "endOfHalf", "Missed field goal": "missedFieldGoal", "Opp touchdown": "oppTouchdown", "Safety": "safety"}


def drives(pbp: pl.DataFrame, n_games: int) -> dict:
    """Possession level outcomes. Not used by the sim directly: they are the targets the sim backtest must reproduce."""
    plays = pbp.filter(pl.col("play_type").is_in(["pass", "run", "qb_kneel", "qb_spike"]) & pl.col("fixed_drive_result").is_not_null() & pl.col("posteam").is_not_null())
    per_drive = plays.group_by(["game_id", "fixed_drive"]).agg(result=pl.col("fixed_drive_result").first(), plays=pl.len())
    total = per_drive.height
    shares = {key: num(per_drive.filter(pl.col("result") == label).height / total, 4) for label, key in DRIVE_KEYS.items()}
    return {"n": total, "perTeamGame": num(total / (n_games * 2), 3), "playsPerDrive": num(per_drive["plays"].mean(), 3), "resultShare": shares}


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
        "clock": clock(clean),
        "kickoff": kickoffs(clean, seasons),
        "passRateByScript": pass_rate_by_script(clean),
        "drives": drives(clean, n_games),
        "downs": downs(clean),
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
