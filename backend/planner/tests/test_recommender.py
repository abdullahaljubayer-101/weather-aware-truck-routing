import pytest

from planner.services.recommender import (
    Candidate,
    format_duration,
    rank_key,
    recommend,
    summarize,
)
from planner.services.risk import RiskLevel

L, M, H, S, N = RiskLevel.LOW, RiskLevel.MODERATE, RiskLevel.HIGH, RiskLevel.SEVERE, RiskLevel.NO_TRAVEL


def cand(route_id: str, segments: list[tuple[float, RiskLevel | None]], hours: float = 5.0) -> Candidate:
    label = f"Route {route_id.upper()}"
    return Candidate(route_id=route_id, label=label, summary=summarize(segments), travel_s=hours * 3600)


# --------------------------------------------------------------------------- summaries


def test_summary_counts_miles_per_level_and_weights_the_average_by_distance() -> None:
    s = summarize([(10, L), (20, M), (5, H), (5, S), (10, None)])
    assert s.miles_by_level == {
        "low": 10,
        "moderate": 20,
        "high": 5,
        "severe": 5,
        "no_travel": 0,
        "unknown": 10,
    }
    # (10·0 + 20·1 + 5·2 + 5·3) / 40 known miles; unknown miles are left out
    assert s.avg_risk == pytest.approx(45 / 40)
    assert s.worst_level == S


def test_summary_with_no_known_miles() -> None:
    s = summarize([(30, None)])
    assert s.avg_risk is None
    assert s.worst_level is None
    assert s.unknown_mi == 30


# --------------------------------------------------------------------------- ranking order


def test_fewer_no_travel_miles_beats_fewer_severe_miles() -> None:
    a = cand("a", [(1, N), (99, L)])
    b = cand("b", [(80, S), (20, L)])
    rec = recommend([a, b])
    assert rec.route_id == "b"
    assert rec.reason.startswith("Fewest No Travel miles: 0 mi vs 1.0 mi on Route A")


def test_fewest_severe_miles_comes_first() -> None:
    a = cand("a", [(10, S), (90, L)], hours=4)
    b = cand("b", [(5, S), (95, H)], hours=9)  # far more High miles and slower, but fewer Severe
    rec = recommend([a, b])
    assert rec.route_id == "b"
    assert rec.reason == "Fewest Severe miles: 5.0 mi vs 10 mi on Route A."


def test_then_fewest_high_miles() -> None:
    a = cand("a", [(10, S), (30, H), (60, L)], hours=4)
    b = cand("b", [(10, S), (20, H), (70, M)], hours=6)
    rec = recommend([a, b])
    assert rec.route_id == "b"
    assert "fewest High miles: 20 mi vs 30 mi on Route A" in rec.reason


def test_then_lowest_average_risk() -> None:
    a = cand("a", [(10, H), (90, M)], hours=4)  # avg (20 + 90) / 100 = 1.10
    b = cand("b", [(10, H), (90, L)], hours=6)  # avg 0.20
    rec = recommend([a, b])
    assert rec.route_id == "b"
    assert "lowest average risk: 0.20 vs 1.10 on Route A" in rec.reason


def test_then_shortest_travel_time() -> None:
    a = cand("a", [(100, L)], hours=6.5)
    b = cand("b", [(100, L)], hours=6.0)
    rec = recommend([a, b])
    assert rec.route_id == "b"
    assert rec.reason == (
        "Weather risk is equal, so the shortest travel time wins: 6 h vs 6 h 30 min on Route A."
    )


def test_full_ranking_of_three_routes() -> None:
    a = cand("a", [(5, S), (95, L)], hours=4)
    b = cand("b", [(100, L)], hours=7)
    c = cand("c", [(100, M)], hours=5)
    rec = recommend([a, b, c])
    assert rec.ranking == ["b", "c", "a"]
    assert rec.safe_route_exists


def test_float_noise_does_not_decide_the_winner() -> None:
    # Severe miles differ by 0.00001 mi and time by 10 s: both count as equal, so High miles decide.
    a = cand("a", [(10.00001, S), (5, H), (85, L)], hours=5.0)
    b = cand("b", [(10.0, S), (9, H), (81, L)], hours=5.0 + 10 / 3600)
    assert rank_key(a)[1] == rank_key(b)[1]
    assert recommend([a, b]).route_id == "a"


def test_complete_ties_keep_input_order_and_say_so() -> None:
    a = cand("a", [(100, L)])
    b = cand("b", [(100, L)])
    rec = recommend([a, b])
    assert rec.route_id == "a"
    assert rec.reason == "Ties with Route B on every criterion; listed first."


def test_all_routes_no_travel_is_never_presented_as_safe() -> None:
    a = cand("a", [(30, N), (70, L)])
    b = cand("b", [(10, N), (90, S)])
    rec = recommend([a, b])
    assert rec.route_id == "b"
    assert not rec.safe_route_exists
    assert rec.reason.startswith("No route is safe at this departure time")


def test_route_with_only_unknown_weather_ranks_after_known_ones_on_average() -> None:
    a = cand("a", [(100, None)], hours=3)
    b = cand("b", [(100, M)], hours=8)
    assert recommend([a, b]).route_id == "b"


def test_single_route() -> None:
    rec = recommend([cand("a", [(100, L)])])
    assert rec.route_id == "a"
    assert rec.reason == "This is the only route found."


def test_no_routes_is_an_error() -> None:
    with pytest.raises(ValueError, match="no routes"):
        recommend([])


@pytest.mark.parametrize(
    ("seconds", "text"),
    [(59 * 60, "59 min"), (3600, "1 h"), (36_000, "10 h"), (6 * 3600 + 29 * 60 + 40, "6 h 30 min")],
)
def test_format_duration(seconds: float, text: str) -> None:
    assert format_duration(seconds) == text


@pytest.mark.parametrize(
    ("a_segments", "b_segments", "a_hours", "b_hours", "step"),
    [
        ([(100, N)], [(100, S)], 1, 1, "no_travel"),
        ([(100, S)], [(100, H)], 1, 1, "severe"),
        ([(100, H)], [(100, M)], 1, 1, "high"),
        ([(100, M)], [(100, L)], 1, 1, "avg_risk"),
        ([(100, L)], [(100, L)], 2, 1, "time"),
        ([(100, L)], [(100, L)], 1, 1, "tie"),
    ],
)
def test_the_api_names_the_step_that_decided(
    a_segments: list[tuple[float, RiskLevel | None]],
    b_segments: list[tuple[float, RiskLevel | None]],
    a_hours: float,
    b_hours: float,
    step: str,
) -> None:
    rec = recommend([cand("a", a_segments, hours=a_hours), cand("b", b_segments, hours=b_hours)])
    assert rec.decided_by == step


def test_a_single_route_is_decided_by_being_the_only_one() -> None:
    assert recommend([cand("a", [(100, L)])]).decided_by == "only_route"
