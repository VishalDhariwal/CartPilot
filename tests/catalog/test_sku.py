"""
Unit tests for Canonical SKU Engine (Spec 15 Part B).

Verifies:
1. All 11 owner examples produce exact expected SKU and variant forms.
2. Canonical SKU regex validation rules.
3. Family normalisation collapsing synonyms (e.g. 'toor daal' -> 'toor dal', 'aata' -> 'atta').
4. Shortest whole form rules (1000g -> 1KG, 1500g -> 1500G, 1000ml -> 1L).
5. Multi-pack and flavour tag suffixes.
"""

import pytest
from services.catalog.app.sku import (
    SKU_REGEX,
    extract_pack_info_from_name,
    normalize_family_name,
    validate_sku,
    variant_for,
)


def test_eleven_owner_examples_variants_and_families():
    """All 11 owner examples from Spec 15 §B1."""
    cases = [
        ("Aashirvaad Atta 5 kg", "aashirvaad atta", "5KG"),
        ("Aashirvaad Atta 1 kg", "aashirvaad atta", "1KG"),
        ("Loose wheat flour", "wheat flour", "LOOSE"),
        ("Tata Salt 1 kg", "tata salt", "1KG"),
        ("Loose sugar", "sugar", "LOOSE"),
        ("Sugar packet 1 kg", "sugar", "1KG"),
        ("Toor Dal sold loose", "toor dal", "LOOSE"),
        ("Toor Dal packet 500 g", "toor dal", "500G"),
        ("Amul Butter 100 g", "amul butter", "100G"),
        ("Loose basmati rice", "basmati rice", "LOOSE"),
        ("Basmati rice packet 5 kg", "basmati rice", "5KG"),
    ]

    for product_name, expected_family, expected_variant in cases:
        fam = normalize_family_name(product_name)
        var = variant_for(product_name=product_name)
        assert fam == expected_family, f"Failed family for '{product_name}': got '{fam}', expected '{expected_family}'"
        assert var == expected_variant, f"Failed variant for '{product_name}': got '{var}', expected '{expected_variant}'"


def test_sku_regex_validation():
    """Valid and invalid SKU formats against canonical regex."""
    valid_skus = [
        "FLO-001-5KG",
        "FLO-002-LOOSE",
        "GRO-001-1KG",
        "GRO-002-LOOSE",
        "GRO-002-1KG",
        "DAL-001-LOOSE",
        "DAL-001-500G",
        "DAI-001-100G",
        "RIC-001-LOOSE",
        "RIC-001-5KG",
        "SNK-003-52G-MASALA",
        "BEV-004-6X200ML",
        "OTH-005-12PC",
        "FLO-1000-10KG",
    ]

    for sku in valid_skus:
        assert validate_sku(sku) is True, f"Expected '{sku}' to be valid"

    invalid_skus = [
        "FLO-1-5KG",             # product code must be 3 or 4 digits
        "flo-001-5kg",           # must be uppercase
        "FLOUR-001-5KG",         # category code must be 3 letters
        "FLO-001-1.5KG",         # no decimal points in variant (must be 1500G)
        "FLO-001-5 KG",          # no spaces
        "FLO-001-5KG-LONGTAG1234", # tag max 8 characters
    ]

    for sku in invalid_skus:
        assert validate_sku(sku) is False, f"Expected '{sku}' to be invalid"


def test_shortest_whole_form_rules():
    """Tests shortest whole form rules per Spec 15 §B1."""
    # 500g -> 500G
    assert variant_for(unit="G", pack_size_g_or_ml=500) == "500G"
    # 1000g -> 1KG
    assert variant_for(unit="G", pack_size_g_or_ml=1000) == "1KG"
    # 1500g -> 1500G (not 1.5KG)
    assert variant_for(unit="G", pack_size_g_or_ml=1500) == "1500G"
    assert variant_for(unit="KG", pack_size_g_or_ml=1.5) == "1500G"
    # 5000g / 5kg -> 5KG
    assert variant_for(unit="G", pack_size_g_or_ml=5000) == "5KG"
    assert variant_for(unit="KG", pack_size_g_or_ml=5.0) == "5KG"
    # 200ml -> 200ML
    assert variant_for(unit="ML", pack_size_g_or_ml=200) == "200ML"
    # 1000ml / 1L -> 1L
    assert variant_for(unit="ML", pack_size_g_or_ml=1000) == "1L"
    assert variant_for(unit="L", pack_size_g_or_ml=1.0) == "1L"
    # 12 pieces -> 12PC
    assert variant_for(pieces=12) == "12PC"
    # Multi-pack 6X200ML
    assert variant_for(unit="ML", pack_size_g_or_ml=200, multipack_count=6) == "6X200ML"
    # Optional tag
    assert variant_for(unit="G", pack_size_g_or_ml=52, tag="MASALA") == "52G-MASALA"


def test_synonym_merging_into_families():
    """Hindi/Hinglish spelling variants should map to the exact same family name."""
    assert normalize_family_name("Toor Daal") == normalize_family_name("toor dal")
    assert normalize_family_name("Tuvar Dal 500g") == normalize_family_name("Toor Dal 1kg")
    assert normalize_family_name("Chawal 5kg") == normalize_family_name("Rice 1kg")
    assert normalize_family_name("Aata 10kg") == normalize_family_name("Atta 5kg")
    assert normalize_family_name("Cheeni packet 1kg") == normalize_family_name("Loose Sugar")
