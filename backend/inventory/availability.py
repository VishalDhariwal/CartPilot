from dataclasses import dataclass
from typing import Any, Dict, Optional, Union


@dataclass
class AvailabilityResult:
    available_qty: int
    state: str  # 'in_stock' | 'few_left' | 'out_of_stock'
    visible: bool
    effective_buffer: int


def _get_val(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def effective_buffer(
    store_settings: Optional[Union[Dict[str, Any], Any]],
    store_product: Optional[Union[Dict[str, Any], Any]],
    category: Optional[Union[Dict[str, Any], Any]],
) -> int:
    """
    Computes the effective online buffer for a product at a store.
    Resolution order:
    1. store_product.online_buffer (if specified and not None)
    2. category.default_online_buffer (if specified and not None)
    3. store_settings.default_online_buffer (fallback to 1)
    """
    sp_buf = _get_val(store_product, "online_buffer")
    if sp_buf is not None:
        return int(sp_buf)

    cat_buf = _get_val(category, "default_online_buffer")
    if cat_buf is not None:
        return int(cat_buf)

    settings_dict = store_settings or {}
    if not isinstance(settings_dict, dict):
        settings_dict = _get_val(store_settings, "settings", {})

    st_buf = _get_val(settings_dict, "default_online_buffer", 1)
    return int(st_buf if st_buf is not None else 1)


def compute_availability(
    store: Union[Dict[str, Any], Any],
    store_product: Union[Dict[str, Any], Any],
    category: Optional[Union[Dict[str, Any], Any]],
    stock_level: Union[Dict[str, Any], Any],
    product: Optional[Union[Dict[str, Any], Any]] = None,
) -> AvailabilityResult:
    """
    The authoritative single source of truth for calculating item availability and visibility.
    Used identically by:
    - reserve_items SQL validation
    - marketplace listing search indexer
    - public store listings and search
    - store admin inventory table
    """
    settings = _get_val(store, "settings", {}) or {}
    buffer_qty = effective_buffer(settings, store_product, category)

    on_hand = int(_get_val(stock_level, "on_hand", 0))
    reserved = int(_get_val(stock_level, "reserved", 0))
    max_online = _get_val(store_product, "max_online_qty")

    # Available calculation: on_hand - reserved - buffer
    raw_available = on_hand - reserved - buffer_qty

    # Cap by max_online_qty if configured: min(available, max_online_qty - reserved)
    if max_online is not None:
        raw_available = min(raw_available, int(max_online) - reserved)

    available = max(raw_available, 0)

    # Threshold for few_left badge (C20: explicit is not None check)
    cat_thresh = _get_val(category, "few_left_threshold")
    if cat_thresh is not None:
        few_left_thresh = int(cat_thresh)
    else:
        st_thresh = _get_val(settings, "few_left_threshold")
        few_left_thresh = int(st_thresh) if st_thresh is not None else 5

    if available == 0:
        state = "out_of_stock"
    elif available <= few_left_thresh:
        state = "few_left"
    else:
        state = "in_stock"

    # Visibility rules:
    # 1. Store is live
    store_status = _get_val(store, "status")
    # 2. Product is listed and active
    listed = bool(_get_val(store_product, "listed", False))
    active = bool(_get_val(store_product, "active", True))
    # 3. Restricted categories check
    is_restricted = bool(_get_val(category, "restricted", False))
    allow_restricted = bool(_get_val(settings, "allow_restricted_categories", False))
    cat_allowed = not is_restricted or allow_restricted
    # 4. Weighed units check (MVP: piece only for online)
    unit = _get_val(product, "unit", "piece")
    unit_allowed = (unit == "piece")
    # 5. Hide out of stock online setting
    hide_oos = bool(_get_val(settings, "hide_out_of_stock_online", False))
    oos_allowed = not (state == "out_of_stock" and hide_oos)

    visible = bool(
        store_status == "live"
        and listed
        and active
        and cat_allowed
        and unit_allowed
        and oos_allowed
    )

    return AvailabilityResult(
        available_qty=available,
        state=state,
        visible=visible,
        effective_buffer=buffer_qty,
    )
