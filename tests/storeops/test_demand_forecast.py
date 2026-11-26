"""
Unit tests for Demand Forecasting & Weighted Demand Calculation (Spec 17 Track C6).
"""

from services.storeops.app.ops.forecasting import compute_weighted_demand, DEFAULT_DEMAND_WEIGHTS


def approx(a, b, tol=1e-3):
    return abs(a - b) < tol


def test_weighted_demand_stable():
    """Stable daily sales across all windows should produce identical forecast."""
    fdd = compute_weighted_demand(ads_7=10.0, ads_14=10.0, ads_28=10.0)
    assert approx(fdd, 10.0)


def test_weighted_demand_recent_spike():
    """Recent surge in last 7 days should pull forecast up toward ADS_7."""
    # 0.5*20 + 0.3*10 + 0.2*10 = 10 + 3 + 2 = 15.0
    fdd = compute_weighted_demand(ads_7=20.0, ads_14=10.0, ads_28=10.0)
    assert approx(fdd, 15.0)


def test_weighted_demand_recent_drop():
    """Recent slowdown should pull forecast down."""
    # 0.5*5 + 0.3*10 + 0.2*15 = 2.5 + 3.0 + 3.0 = 8.5
    fdd = compute_weighted_demand(ads_7=5.0, ads_14=10.0, ads_28=15.0)
    assert approx(fdd, 8.5)


def test_weighted_demand_zero_sales():
    """Zero sales across all windows should return 0.0."""
    fdd = compute_weighted_demand(ads_7=0.0, ads_14=0.0, ads_28=0.0)
    assert fdd == 0.0


def test_weighted_demand_custom_weights():
    """Custom weights should be respected."""
    weights = {"w7": 0.7, "w14": 0.2, "w28": 0.1}
    # 0.7*10 + 0.2*20 + 0.1*30 = 7 + 4 + 3 = 14.0
    fdd = compute_weighted_demand(ads_7=10.0, ads_14=20.0, ads_28=30.0, weights=weights)
    assert approx(fdd, 14.0)


def test_weighted_demand_weights_normalization():
    """Non-normalized weights (e.g. 70, 20, 10) should be normalized correctly."""
    weights = {"w7": 70, "w14": 20, "w28": 10}
    fdd = compute_weighted_demand(ads_7=10.0, ads_14=20.0, ads_28=30.0, weights=weights)
    assert approx(fdd, 14.0)


def test_weighted_demand_zero_or_negative_weights_fallback():
    """Degenerate zero or negative total weights should safely fall back to defaults."""
    weights = {"w7": 0.0, "w14": 0.0, "w28": 0.0}
    fdd = compute_weighted_demand(ads_7=10.0, ads_14=10.0, ads_28=10.0, weights=weights)
    assert approx(fdd, 10.0)

