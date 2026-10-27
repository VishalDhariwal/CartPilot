from dataclasses import dataclass
import json
from typing import Any, Dict, List, Optional, Union

LOOSE_UNITS = ("g", "ml")
DEFAULT_LOOSE_BUFFER_G = 1000      # keep 1 kg back for counter customers
DEFAULT_FEW_LEFT_LOOSE_G = 5000    # "few left" under 5 kg


@dataclass
class AvailabilityResult:
    available_qty: int
    state: str  # 'in_stock' | 'few_left' | 'out_of_stock'
    visible: bool
    effective_buffer: int

    @property
    def sellable_online(self) -> bool:
        return self.visible and self.available_qty > 0


def _get_val(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def normalize_pack_options(raw: Any) -> List[int]:
    """Pack sizes (grams/ml) a loose item is sold in online, e.g. [500, 1000, 5000]. Accepts
    a list of ints or of {"qty": ...}/{"qty_g": ...} objects (or a JSON string of either)."""
    if raw is None:
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return []
    if not isinstance(raw, list):
        return []
    out = set()
    for o in raw:
        v = o
        if isinstance(o, dict):
            v = o.get("qty_g", o.get("qty", o.get("grams")))
        try:
            v = int(v)
        except Exception:
            continue
        if v > 0:
            out.add(v)
    return sorted(out)


def pack_label(qty: int, unit: str) -> str:
    big, small = ("L", "ml") if unit == "ml" else ("kg", "g")
    if qty < 1000:
        return f"{qty} {small}"
    v = qty / 1000
    return f"{int(v) if v == int(v) else round(v, 2)} {big}"


def effective_buffer(
    store_settings: Optional[Union[Dict[str, Any], Any]],
    store_product: Optional[Union[Dict[str, Any], Any]],
    category: Optional[Union[Dict[str, Any], Any]],
    unit: str = "piece",
) -> int:
    """
    Computes the effective online buffer for a product at a store.
    Resolution order:
    1. store_product.online_buffer (if specified and not None)
    2. category.default_online_buffer (if specified and not None)
    3. store_settings.default_online_buffer (fallback to 1)
    Loose goods (grams/ml) never use the piece-count defaults: their fallback is
    store_settings.default_loose_buffer_g (1 kg), since "1" would mean 1 gram.
    """
    sp_buf = _get_val(store_product, "online_buffer")
    if sp_buf is not None:
        return int(sp_buf)

    settings_dict = store_settings or {}
    if not isinstance(settings_dict, dict):
        settings_dict = _get_val(store_settings, "settings", {}) or {}

    if unit in LOOSE_UNITS:
        lb = _get_val(settings_dict, "default_loose_buffer_g")
        return int(lb) if lb is not None else DEFAULT_LOOSE_BUFFER_G

    cat_buf = _get_val(category, "default_online_buffer")
    if cat_buf is not None:
        return int(cat_buf)

    st_buf = _get_val(settings_dict, "default_online_buffer", 1)
    return int(st_buf if st_buf is not None else 1)


def compute_availability(
    store: Optional[Union[Dict[str, Any], Any]] = None,
    store_product: Optional[Union[Dict[str, Any], Any]] = None,
    category: Optional[Union[Dict[str, Any], Any]] = None,
    stock_level: Optional[Union[Dict[str, Any], Any]] = None,
    product: Optional[Union[Dict[str, Any], Any]] = None,
    store_settings: Optional[Dict[str, Any]] = None,
    category_defaults: Optional[Dict[str, Any]] = None,
) -> AvailabilityResult:
    """
    The authoritative single source of truth for calculating item availability and visibility.
    Used identically by:
    - reserve_items SQL validation
    - marketplace listing search indexer
    - public store listings and search
    - store admin inventory table
    """
    if store is None and store_settings is not None:
        settings = store_settings
    else:
        settings = _get_val(store, "settings", {}) or {}
    if category is None and category_defaults is not None:
        category = category_defaults
    if store_product is None and product is not None:
        store_product = product
    unit = _get_val(product, "unit", "piece") or "piece"
    is_loose = unit in LOOSE_UNITS
    pack_opts = normalize_pack_options(_get_val(store_product, "pack_options"))
    buffer_qty = effective_buffer(settings, store_product, category, unit)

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
    if is_loose:
        lt = _get_val(settings, "few_left_loose_g")
        few_left_thresh = int(lt) if lt is not None else DEFAULT_FEW_LEFT_LOOSE_G
        # Can't sell even the smallest pack -> out of stock online
        if pack_opts and available < pack_opts[0]:
            available = 0
    else:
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
    # 4. Weighed units check (Spec 09 Section 3.6 & 3.7: piece items OR loose goods with pack_options configured)
    unit_allowed = (not is_loose) or bool(pack_opts)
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
