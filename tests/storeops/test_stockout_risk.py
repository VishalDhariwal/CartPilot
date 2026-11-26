"""
Unit tests for Stockout Risk & Replenishment Intelligence Engine (Spec 17 Track C6).
"""

from datetime import date, timedelta

from services.storeops.app.storeapp.inventory.stockout_risk import (
    RiskStatus,
    classify_stockout_risk,
)


def approx(a, b, tol=1e-2):
    return abs(a - b) < tol


def get_default_today():
    return date(2026, 11, 8)


def test_data_error_on_negative_stock(today=None):
    """Negative on-hand should immediately trigger DATA_ERROR."""
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=-5,
        reserved=0,
        forecast_daily_demand=2.0,
        lead_time_days=3,
        today=today,
    )
    assert res.risk_status == RiskStatus.DATA_ERROR
    assert "Negative stock" in res.risk_reason
    assert res.ranking_score < -25000.0


def test_no_stock_with_sales_history(today=None):
    """Zero available stock with historical demand should trigger NO_STOCK."""
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=0,
        reserved=0,
        forecast_daily_demand=5.0,
        lead_time_days=4,
        today=today,
        ever_sold=True,
    )
    assert res.risk_status == RiskStatus.NO_STOCK
    assert res.days_of_supply == 0.0
    assert "Out of stock" in res.risk_reason
    assert res.ranking_score < -15000.0


def test_zero_demand_classification(today=None):
    """Product with stock but no sales velocity should trigger ZERO_DEMAND without recommending reorder."""
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=50,
        reserved=0,
        forecast_daily_demand=0.0,
        lead_time_days=3,
        today=today,
    )
    assert res.risk_status == RiskStatus.ZERO_DEMAND
    assert res.days_of_supply is None
    assert "No sales activity detected" in res.risk_reason


def test_reserved_stock_deducted_from_available(today=None):
    """Available stock must be on_hand minus reserved."""
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=15,
        reserved=5,
        forecast_daily_demand=2.0,
        lead_time_days=3,
        today=today,
    )
    assert res.available_stock == 10
    assert approx(res.days_of_supply, 5.0)


def test_critical_stockout_before_lead_time_arrival(today=None):
    """
    Projected stockout in 2 days, but supplier delivery takes 5 days (no PO).
    Must trigger CRITICAL_STOCKOUT_RISK.
    """
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=10,
        reserved=0,
        open_po_qty=0,
        forecast_daily_demand=5.0,
        lead_time_days=5,
        reorder_point=30,
        today=today,
    )
    assert res.risk_status == RiskStatus.CRITICAL
    assert approx(res.days_of_supply, 2.0)
    assert res.projected_stockout_date == today + timedelta(days=2)
    assert "Projected stockout in 2.0 days" in res.risk_reason
    assert "Supplier delivery takes 5 days" in res.risk_reason


def test_critical_prevented_by_timely_incoming_po(today=None):
    """
    Projected stockout in 3 days, standard lead time 5 days.
    However, a confirmed PO arrives in 2 days (before stockout).
    Should transition to REORDER_REQUIRED (or WARNING), NOT Critical.
    """
    today = today or get_default_today()
    po_arrival = today + timedelta(days=2)
    res = classify_stockout_risk(
        on_hand=15,
        reserved=0,
        open_po_qty=20,
        po_expected_date=po_arrival,
        forecast_daily_demand=5.0,
        lead_time_days=5,
        reorder_point=40,
        today=today,
    )
    # Timely PO prevents stockout before replenishment, so not Critical
    assert res.risk_status != RiskStatus.CRITICAL
    assert res.risk_status == RiskStatus.REORDER


def test_critical_triggered_when_po_arrives_too_late(today=None):
    """
    Projected stockout in 2 days, but PO does not arrive until 6 days.
    Must still trigger CRITICAL_STOCKOUT_RISK.
    """
    today = today or get_default_today()
    po_arrival = today + timedelta(days=6)
    res = classify_stockout_risk(
        on_hand=10,
        reserved=0,
        open_po_qty=50,
        po_expected_date=po_arrival,
        forecast_daily_demand=5.0,
        lead_time_days=5,
        reorder_point=40,
        today=today,
    )
    assert res.risk_status == RiskStatus.CRITICAL


def test_reorder_required_when_position_below_rop(today=None):
    """
    Position (available 20 + PO 0) is below ROP (35), but supply lasts 4 days with lead time 3 days.
    Not critical, but reorder required.
    """
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=20,
        reserved=0,
        open_po_qty=0,
        forecast_daily_demand=5.0,
        lead_time_days=3,
        reorder_point=35,
        today=today,
    )
    assert res.risk_status == RiskStatus.REORDER
    assert res.replenishment_shortfall == 15
    assert "reorder point" in res.risk_reason


def test_running_out_soon_warning_threshold(today=None):
    """
    Supply is 4 days (<= 5 day warning), lead time is 1 day, ROP is 10 (position is 20 > ROP).
    Should trigger RUNNING_OUT_SOON.
    """
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=20,
        reserved=0,
        open_po_qty=0,
        forecast_daily_demand=5.0,
        lead_time_days=1,
        reorder_point=10,
        warning_days=5,
        today=today,
    )
    assert res.risk_status == RiskStatus.WARNING
    assert "below warning threshold" in res.risk_reason


def test_healthy_inventory(today=None):
    """Stock provides 20 days cover with 3 day lead time and low ROP."""
    today = today or get_default_today()
    res = classify_stockout_risk(
        on_hand=100,
        reserved=0,
        open_po_qty=0,
        forecast_daily_demand=5.0,
        lead_time_days=3,
        reorder_point=25,
        warning_days=5,
        today=today,
    )
    assert res.risk_status == RiskStatus.HEALTHY
    assert "healthy" in res.risk_reason


def test_ranking_lead_time_priority(today=None):
    """
    CRITICAL ACCEPTANCE CRITERION:
    Product A has 4 days of supply, but a 6-day supplier lead time (Critical, -2 days risk).
    Product B has 2 days of supply, but a 1-day supplier lead time (Covered, +1 days risk).
    Product A must rank HIGHER (lower ranking_score) than Product B!
    """
    today = today or get_default_today()
    prod_a = classify_stockout_risk(
        on_hand=40,
        reserved=0,
        forecast_daily_demand=10.0,  # 4 days supply
        lead_time_days=6,            # 6 days lead time -> Critical (-2 days)
        reorder_point=70,
        today=today,
    )
    prod_b = classify_stockout_risk(
        on_hand=20,
        reserved=0,
        forecast_daily_demand=10.0,  # 2 days supply
        lead_time_days=1,            # 1 day lead time -> Not critical (+1 days)
        reorder_point=15,
        warning_days=5,
        today=today,
    )

    assert prod_a.risk_status == RiskStatus.CRITICAL
    assert prod_b.risk_status == RiskStatus.WARNING
    assert prod_a.ranking_score < prod_b.ranking_score

