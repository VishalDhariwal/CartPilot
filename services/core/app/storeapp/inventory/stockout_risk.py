"""
Production-Ready Stockout Risk & Replenishment Intelligence Engine.

Classifies inventory into:
1. CRITICAL_STOCKOUT_RISK - Stock projected to exhaust before replenishment arrives
2. REORDER_REQUIRED - Inventory position (available + incoming) <= Reorder Point
3. RUNNING_OUT_SOON - Days of supply below warning threshold (default 5 days)
4. NO_STOCK - Completely out of stock on hand with historical demand
5. ZERO_DEMAND - Zero sales velocity or inactive item
6. DATA_ERROR - Negative on-hand inventory
7. HEALTHY - Sufficient stock cover
"""

import math
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Dict, Optional


class RiskStatus:
    CRITICAL = "CRITICAL_STOCKOUT_RISK"
    REORDER = "REORDER_REQUIRED"
    WARNING = "RUNNING_OUT_SOON"
    HEALTHY = "HEALTHY"
    ZERO_DEMAND = "ZERO_DEMAND"
    NO_STOCK = "NO_STOCK"
    DATA_ERROR = "DATA_ERROR"


@dataclass
class StockoutRiskResult:
    risk_status: str
    available_stock: int
    forecast_daily_demand: float
    days_of_supply: Optional[float]
    supplier_lead_time_days: int
    lead_time_demand: float
    safety_stock: int
    reorder_point: int
    inventory_position: int
    open_po_qty: int
    projected_stockout_date: Optional[date]
    replenishment_shortfall: int
    risk_reason: str
    lead_time_is_estimated: bool
    stockout_risk_days: float
    ranking_score: float

    def to_dict(self) -> Dict[str, Any]:
        return {
            "risk_status": self.risk_status,
            "available_stock": self.available_stock,
            "forecast_daily_demand": round(self.forecast_daily_demand, 2),
            "days_of_supply": self.days_of_supply,
            "supplier_lead_time_days": self.supplier_lead_time_days,
            "lead_time_demand": round(self.lead_time_demand, 2),
            "safety_stock": self.safety_stock,
            "reorder_point": self.reorder_point,
            "inventory_position": self.inventory_position,
            "open_po_qty": self.open_po_qty,
            "projected_stockout_date": self.projected_stockout_date.isoformat() if self.projected_stockout_date else None,
            "replenishment_shortfall": self.replenishment_shortfall,
            "risk_reason": self.risk_reason,
            "lead_time_is_estimated": self.lead_time_is_estimated,
            "stockout_risk_days": self.stockout_risk_days,
            "ranking_score": round(self.ranking_score, 2),
        }


def classify_stockout_risk(
    *,
    on_hand: int,
    reserved: int = 0,
    open_po_qty: int = 0,
    po_expected_date: Optional[date] = None,
    forecast_daily_demand: float,
    daily_stddev: float = 0.0,
    lead_time_days: int = 3,
    lead_time_is_estimated: bool = False,
    safety_stock: int = 0,
    reorder_point: int = 0,
    today: date,
    warning_days: int = 5,
    ever_sold: bool = False,
) -> StockoutRiskResult:
    """
    Evaluates inventory position, days of supply, replenishment requirements,
    and stockout risk for a product.
    
    Formulas:
    - available_stock = on_hand - reserved
    - inventory_position = available_stock + open_po_qty
    - lead_time_demand = forecast_daily_demand * lead_time_days
    - replenishment_shortfall = max(0, reorder_point - inventory_position)
    - days_of_supply = available_stock / forecast_daily_demand (if demand > 0)
    - stockout_risk_days = days_of_supply - lead_time_days
    """
    effective_lead_time = max(1, lead_time_days)
    available_stock = on_hand - max(0, reserved)
    inventory_position = available_stock + max(0, open_po_qty)
    lead_time_demand = max(0.0, forecast_daily_demand * float(effective_lead_time))
    shortfall = max(0, reorder_point - inventory_position)

    # 1. Days of supply and projected stockout date
    if forecast_daily_demand > 0:
        if available_stock > 0:
            days_of_supply = round(available_stock / forecast_daily_demand, 2)
            days_to_add = int(math.floor(days_of_supply))
            projected_stockout_date = today + timedelta(days=days_to_add)
        else:
            days_of_supply = 0.0
            projected_stockout_date = today
        stockout_risk_days = round(days_of_supply - float(effective_lead_time), 2)
    else:
        days_of_supply = None
        projected_stockout_date = None
        stockout_risk_days = 999.0

    # 2. Risk State Classification (checked in strict priority order)
    # Priority A: Data error (negative on hand)
    if on_hand < 0:
        return StockoutRiskResult(
            risk_status=RiskStatus.DATA_ERROR,
            available_stock=available_stock,
            forecast_daily_demand=forecast_daily_demand,
            days_of_supply=days_of_supply,
            supplier_lead_time_days=effective_lead_time,
            lead_time_demand=lead_time_demand,
            safety_stock=safety_stock,
            reorder_point=reorder_point,
            inventory_position=inventory_position,
            open_po_qty=open_po_qty,
            projected_stockout_date=projected_stockout_date,
            replenishment_shortfall=shortfall,
            risk_reason=f"Negative stock ({on_hand}). Physical count required.",
            lead_time_is_estimated=lead_time_is_estimated,
            stockout_risk_days=stockout_risk_days,
            ranking_score=-30000.0,
        )

    # Priority B: No stock available
    if available_stock <= 0:
        if ever_sold or forecast_daily_demand > 0:
            has_po = open_po_qty > 0
            if has_po:
                status = RiskStatus.HEALTHY
                reason = f"Out of stock ({open_po_qty} on order)."
                score = 10000.0
            else:
                status = RiskStatus.NO_STOCK
                reason = "Out of stock · Reorder required."
                score = -20000.0 - min(float(shortfall), 1000.0)
        else:
            status = RiskStatus.ZERO_DEMAND
            reason = "No stock and zero historical sales demand."
            score = 50000.0

        return StockoutRiskResult(
            risk_status=status,
            available_stock=available_stock,
            forecast_daily_demand=forecast_daily_demand,
            days_of_supply=days_of_supply,
            supplier_lead_time_days=effective_lead_time,
            lead_time_demand=lead_time_demand,
            safety_stock=safety_stock,
            reorder_point=reorder_point,
            inventory_position=inventory_position,
            open_po_qty=open_po_qty,
            projected_stockout_date=projected_stockout_date,
            replenishment_shortfall=shortfall,
            risk_reason=reason,
            lead_time_is_estimated=lead_time_is_estimated,
            stockout_risk_days=stockout_risk_days,
            ranking_score=score,
        )

    # Priority C: Zero Demand
    if forecast_daily_demand <= 0.001:
        return StockoutRiskResult(
            risk_status=RiskStatus.ZERO_DEMAND,
            available_stock=available_stock,
            forecast_daily_demand=0.0,
            days_of_supply=None,
            supplier_lead_time_days=effective_lead_time,
            lead_time_demand=0.0,
            safety_stock=safety_stock,
            reorder_point=reorder_point,
            inventory_position=inventory_position,
            open_po_qty=open_po_qty,
            projected_stockout_date=None,
            replenishment_shortfall=0,
            risk_reason="No sales activity detected over historical windows.",
            lead_time_is_estimated=lead_time_is_estimated,
            stockout_risk_days=999.0,
            ranking_score=40000.0,
        )

    # Priority D: Critical Stockout Risk
    # Stockout will occur before standard supplier replenishment can arrive,
    # unless an incoming confirmed PO is already placed.
    est_lead_time_arrival = today + timedelta(days=effective_lead_time)
    has_timely_po = open_po_qty > 0

    if (
        projected_stockout_date is not None
        and projected_stockout_date < est_lead_time_arrival
        and not has_timely_po
    ):
        dos_str = f"{days_of_supply:.1f}" if days_of_supply is not None else "0"
        reason = f"~{dos_str} days left ({effective_lead_time}d lead time)."
        # Sorter: Earliest stockout / most negative risk days first, then highest shortfall
        score = -10000.0 + (stockout_risk_days * 100.0) - min(float(shortfall), 1000.0)
        return StockoutRiskResult(
            risk_status=RiskStatus.CRITICAL,
            available_stock=available_stock,
            forecast_daily_demand=forecast_daily_demand,
            days_of_supply=days_of_supply,
            supplier_lead_time_days=effective_lead_time,
            lead_time_demand=lead_time_demand,
            safety_stock=safety_stock,
            reorder_point=reorder_point,
            inventory_position=inventory_position,
            open_po_qty=open_po_qty,
            projected_stockout_date=projected_stockout_date,
            replenishment_shortfall=shortfall,
            risk_reason=reason,
            lead_time_is_estimated=lead_time_is_estimated,
            stockout_risk_days=stockout_risk_days,
            ranking_score=score,
        )

    # Priority E: Reorder Required (inventory position <= reorder point)
    if inventory_position <= reorder_point and open_po_qty <= 0:
        reason = f"Below reorder point ({shortfall} units short)."
        score = 1000.0 + (stockout_risk_days * 10.0) - min(float(shortfall), 500.0)
        return StockoutRiskResult(
            risk_status=RiskStatus.REORDER,
            available_stock=available_stock,
            forecast_daily_demand=forecast_daily_demand,
            days_of_supply=days_of_supply,
            supplier_lead_time_days=effective_lead_time,
            lead_time_demand=lead_time_demand,
            safety_stock=safety_stock,
            reorder_point=reorder_point,
            inventory_position=inventory_position,
            open_po_qty=open_po_qty,
            projected_stockout_date=projected_stockout_date,
            replenishment_shortfall=shortfall,
            risk_reason=reason,
            lead_time_is_estimated=lead_time_is_estimated,
            stockout_risk_days=stockout_risk_days,
            ranking_score=score,
        )

    # Priority F: Running Out Soon (Days of Supply <= warning_days)
    if days_of_supply is not None and days_of_supply <= float(warning_days) and open_po_qty <= 0:
        reason = f"~{days_of_supply:.1f} days left."
        score = 5000.0 + (days_of_supply * 10.0)
        return StockoutRiskResult(
            risk_status=RiskStatus.WARNING,
            available_stock=available_stock,
            forecast_daily_demand=forecast_daily_demand,
            days_of_supply=days_of_supply,
            supplier_lead_time_days=effective_lead_time,
            lead_time_demand=lead_time_demand,
            safety_stock=safety_stock,
            reorder_point=reorder_point,
            inventory_position=inventory_position,
            open_po_qty=open_po_qty,
            projected_stockout_date=projected_stockout_date,
            replenishment_shortfall=shortfall,
            risk_reason=reason,
            lead_time_is_estimated=lead_time_is_estimated,
            stockout_risk_days=stockout_risk_days,
            ranking_score=score,
        )

    # Priority G: Healthy
    dos_str = f"{days_of_supply:.1f}" if days_of_supply is not None else "0"
    return StockoutRiskResult(
        risk_status=RiskStatus.HEALTHY,
        available_stock=available_stock,
        forecast_daily_demand=forecast_daily_demand,
        days_of_supply=days_of_supply,
        supplier_lead_time_days=effective_lead_time,
        lead_time_demand=lead_time_demand,
        safety_stock=safety_stock,
        reorder_point=reorder_point,
        inventory_position=inventory_position,
        open_po_qty=open_po_qty,
        projected_stockout_date=projected_stockout_date,
        replenishment_shortfall=0,
        risk_reason=f"Stock level is healthy ({dos_str} days of supply).",
        lead_time_is_estimated=lead_time_is_estimated,
        stockout_risk_days=stockout_risk_days,
        ranking_score=10000.0 + ((days_of_supply or 0.0) * 10.0),
    )

