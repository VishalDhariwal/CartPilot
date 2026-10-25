"""
Canonical SKU Engine (Spec 15 Part B, Spec 17 §2.1 Track C2).

Format: {CATEGORY}-{PRODUCT_CODE}-{VARIANT}[-{TAG}]
Regex: ^[A-Z]{3}-[0-9]{3,4}-(LOOSE|[0-9]+(G|KG|ML|L|PC)|[0-9]+X[0-9]+(G|KG|ML|L|PC))(-[A-Z0-9]{1,8})?$

Examples:
- FLO-001-5KG
- FLO-002-LOOSE
- GRO-002-1KG
- DAL-001-500G
- SNK-003-52G-MASALA
"""

import re
from typing import Any, Dict, Optional, Tuple
import psycopg2.extensions
from psycopg2.extras import RealDictCursor
from cartpilot_common.synonyms import STOPWORDS, SYNONYMS

SKU_REGEX = re.compile(
    r"^[A-Z]{3}-[0-9]{3,4}-(LOOSE|[0-9]+(G|KG|ML|L|PC)|[0-9]+X[0-9]+(G|KG|ML|L|PC))(-[A-Z0-9]{1,8})?$"
)

# Keyword matching rules to map category name or product name to 3-char code
CATEGORY_CODE_MAP = [
    ("FLO", ["atta", "aata", "flour", "maida", "besan", "suji", "sooji", "rava", "wheat"]),
    ("DAL", ["dal", "daal", "dhal", "pulses", "toor", "moong", "chana", "masoor", "urad", "rajma", "choole"]),
    ("RIC", ["rice", "chawal", "basmati", "poha", "murmura"]),
    ("GRO", ["sugar", "chini", "salt", "namak", "grocery", "staple", "jaggery", "gur"]),
    ("DAI", ["dairy", "milk", "butter", "paneer", "cheese", "curd", "dahi", "ghee", "cream"]),
    ("OIL", ["oil", "tel", "mustard oil", "sunflower", "refined oil", "vanaspati"]),
    ("SPI", ["spice", "masala", "haldi", "mirch", "jeera", "dhaniya", "turmeric", "cumin", "pepper"]),
    ("SNK", ["snack", "chips", "namkeen", "bhujia", "popcorn", "kurkure", "lays"]),
    ("BIS", ["biscuit", "cookie", "rusk", "parle", "britannia", "oreo"]),
    ("BEV", ["beverage", "tea", "coffee", "juice", "drink", "soda", "cola", "water", "chai"]),
    ("CLN", ["clean", "detergent", "soap", "dishwash", "surf", "vim", "harpic", "cleaner"]),
    ("PER", ["personal", "shampoo", "toothpaste", "colgate", "cream", "lotion", "hair", "body"]),
    ("DRY", ["dry fruit", "badam", "kaju", "kishmish", "almond", "cashew", "walnut", "raisin"]),
    ("INS", ["instant", "noodle", "maggie", "maggi", "pasta", "yippee", "ready mix"]),
    ("BAK", ["bakery", "bread", "bun", "pav", "cake", "toast"]),
    ("FRZ", ["frozen", "ice cream", "peas", "french fries"]),
    ("BAB", ["baby", "diaper", "cerelac", "pampers", "huggies"]),
    ("HOM", ["home", "kitchen", "foil", "tissue", "matchbox", "agarbatti"]),
]


def validate_sku(sku: str) -> bool:
    """Checks if a SKU matches the canonical regex."""
    if not sku or not isinstance(sku, str):
        return False
    return bool(SKU_REGEX.match(sku.strip().upper()))


def extract_pack_info_from_name(name: str) -> Tuple[Optional[str], Optional[float], bool]:
    """
    Extracts (unit, pack_size, is_loose) from a string like:
    - 'Aashirvaad Atta 5 kg' -> ('KG', 5.0, False)
    - 'Tata Salt 1 kg' -> ('KG', 1.0, False)
    - 'Toor Dal packet 500 g' -> ('G', 500.0, False)
    - 'Loose wheat flour' -> (None, None, True)
    """
    n_lower = name.lower()
    is_loose = bool(re.search(r"\b(loose|khula|khulla)\b", n_lower))

    # Multi-pack pattern: 6x200ml, 4x100g
    m_pack = re.search(r"(\d+)\s*[xX]\s*(\d+(?:\.\d+)?)\s*(kg|g|gm|gram|grams|ml|l|ltr|litre|pc|pcs|piece|pieces)\b", n_lower)
    if m_pack:
        count = int(m_pack.group(1))
        size = float(m_pack.group(2))
        u = m_pack.group(3)
        unit = "KG" if u == "kg" else "G" if u in ("g", "gm", "gram", "grams") else "L" if u in ("l", "ltr", "litre") else "ML" if u == "ml" else "PC"
        return f"{count}X", size, is_loose

    # Standard size pattern: 5kg, 500g, 1L, 200ml, 12pc
    m_size = re.search(r"(\d+(?:\.\d+)?)\s*(kg|g|gm|gram|grams|ml|l|ltr|litre|pc|pcs|piece|pieces)\b", n_lower)
    if m_size:
        size = float(m_size.group(1))
        u = m_size.group(2)
        unit = "KG" if u == "kg" else "G" if u in ("g", "gm", "gram", "grams") else "L" if u in ("l", "ltr", "litre") else "ML" if u == "ml" else "PC"
        return unit, size, is_loose

    return None, None, is_loose


def variant_for(
    unit: Optional[str] = None,
    pack_size_g_or_ml: Optional[float] = None,
    pieces: Optional[int] = None,
    multipack_count: Optional[int] = None,
    tag: Optional[str] = None,
    is_loose: bool = False,
    product_name: str = "",
) -> str:
    """
    Computes canonical variant string per Spec 15 §B1:
    - Loose items: 'LOOSE'
    - Shortest whole form:
      500g -> 500G
      1000g / 1kg -> 1KG
      1500g -> 1500G (not 1.5KG)
      5000g / 5kg -> 5KG
      200ml -> 200ML
      1000ml / 1L -> 1L
      12 pieces -> 12PC
    - Multipacks: 6X200ML
    - Optional tag: e.g. -MASALA
    """
    # 1. Loose item check
    if is_loose or (product_name and re.search(r"\b(loose|khula|khulla)\b", product_name.lower())):
        base_variant = "LOOSE"
        if tag:
            clean_tag = re.sub(r"[^A-Z0-9]", "", tag.upper())[:8]
            return f"{base_variant}-{clean_tag}" if clean_tag else base_variant
        return base_variant

    # 2. If info not passed directly, infer from product_name
    if pack_size_g_or_ml is None and pieces is None and product_name:
        extracted_unit, extracted_size, extracted_loose = extract_pack_info_from_name(product_name)
        if extracted_loose and extracted_size is None:
            return "LOOSE"
        if extracted_unit and extracted_size is not None:
            if extracted_unit.endswith("X"):
                multipack_count = int(extracted_unit[:-1])
                unit = "ML" if "ml" in product_name.lower() else "G"
            else:
                unit = extracted_unit
            pack_size_g_or_ml = extracted_size

    # 3. Pieces
    if pieces is not None or (unit and unit.upper() in ("PC", "PCS", "PIECE", "PIECES")):
        qty = pieces or int(pack_size_g_or_ml or 1)
        base_variant = f"{qty}PC"
    # 4. Multipack
    elif multipack_count and multipack_count > 1 and pack_size_g_or_ml:
        size_int = int(pack_size_g_or_ml) if pack_size_g_or_ml.is_integer() else pack_size_g_or_ml
        u = (unit or "ML").upper()
        if u in ("L", "LTR", "LITRE"):
            u = "L"
        elif u in ("KG", "KGS"):
            u = "KG"
        elif u in ("G", "GM", "GRAM"):
            u = "G"
        else:
            u = "ML"
        base_variant = f"{multipack_count}X{size_int}{u}"
    # 5. Weight / Volume format in shortest whole form
    elif pack_size_g_or_ml is not None and pack_size_g_or_ml > 0:
        val = pack_size_g_or_ml
        u = (unit or "G").upper()
        if u in ("KG", "KGS"):
            # Whole number KG -> e.g. 5KG, 1KG
            if val.is_integer():
                base_variant = f"{int(val)}KG"
            else:
                # Fractional KG converts to grams: 1.5kg -> 1500G
                g_val = int(round(val * 1000))
                base_variant = f"{g_val}G"
        elif u in ("G", "GM", "GRAM", "GRAMS"):
            # If 1000g, 2000g, 5000g -> 1KG, 2KG, 5KG
            if val >= 1000 and (val % 1000 == 0):
                base_variant = f"{int(val // 1000)}KG"
            else:
                base_variant = f"{int(val)}G"
        elif u in ("L", "LTR", "LITRE"):
            if val.is_integer():
                base_variant = f"{int(val)}L"
            else:
                ml_val = int(round(val * 1000))
                base_variant = f"{ml_val}ML"
        elif u in ("ML", "MILLILITRE"):
            if val >= 1000 and (val % 1000 == 0):
                base_variant = f"{int(val // 1000)}L"
            else:
                base_variant = f"{int(val)}ML"
        else:
            base_variant = f"{int(val)}{u}"
    else:
        # Fallback to 1PC
        base_variant = "1PC"

    if tag:
        clean_tag = re.sub(r"[^A-Z0-9]", "", tag.upper())[:8]
        if clean_tag:
            return f"{base_variant}-{clean_tag}"

    return base_variant


def normalize_family_name(name: str) -> str:
    """
    Normalizes a product name into a family name (Spec 15 §B4):
    - remove sizes (e.g. '5kg', '500 g', '1L', '12 pcs')
    - remove 'loose', 'packet', 'pack', 'pouch', 'sold', 'item', 'bag', 'box'
    - remove brackets () and []
    - collapse spaces
    - map spelling variants via SYNONYMS (e.g. 'toor daal' -> 'toor dal', 'aata' -> 'atta')
    """
    if not name:
        return ""

    t = name.lower()
    # Remove brackets and contents or brackets themselves
    t = re.sub(r"[\(\)\[\]\{\}]", " ", t)

    # Remove multipack sizes e.g. 6x200ml
    t = re.sub(r"\b\d+\s*[xX]\s*\d+(?:\.\d+)?\s*(kg|g|gm|gram|grams|ml|l|ltr|litre|pc|pcs|piece|pieces)\b", " ", t)
    # Remove standard sizes e.g. 5kg, 500g, 1000ml, 1l, 12pc
    t = re.sub(r"\b\d+(?:\.\d+)?\s*(kg|g|gm|gram|grams|ml|l|ltr|litre|pc|pcs|piece|pieces)\b", " ", t)

    # Replace punctuation
    t = re.sub(r"[^a-z0-9 ]+", " ", t)

    # Tokenize and normalize words with SYNONYMS and STOPWORDS
    tokens = []
    for word in t.split():
        canon = SYNONYMS.get(word, word)
        if canon not in STOPWORDS and len(canon) > 0:
            tokens.append(canon)

    # Join and collapse whitespace
    result = " ".join(tokens).strip()
    return result


def resolve_category_code(
    conn: psycopg2.extensions.connection,
    category_id: Optional[str] = None,
    product_name: str = "",
    brand: Optional[str] = None,
) -> str:
    """
    Resolves the 3-letter category code:
    1. If category_id maps to categories.sku_code in DB, return that.
    2. Else keyword match against product_name, category name, or brand.
    3. Default to 'OTH'.
    """
    if category_id:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT sku_code, name FROM categories WHERE id = %s;", (category_id,))
            row = cur.fetchone()
            if row:
                if row.get("sku_code"):
                    return row["sku_code"].strip().upper()
                cat_name = (row.get("name") or "").lower()
                for code, keywords in CATEGORY_CODE_MAP:
                    if any(kw in cat_name for kw in keywords):
                        return code

    search_text = f"{product_name} {brand or ''}".lower()
    for code, keywords in CATEGORY_CODE_MAP:
        if any(kw in search_text for kw in keywords):
            return code

    return "OTH"


def assign_sku(
    conn: psycopg2.extensions.connection,
    tenant_id: str,
    product_id: str,
    sku_override: Optional[str] = None,
) -> str:
    """
    Generates and persists a canonical SKU for product_id (Spec 15 §B4).
    Runs within the caller's transaction.
    """
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        # Check if tenant already has an active SKU for this product
        cur.execute(
            "SELECT sku FROM tenant_skus WHERE tenant_id = %s AND product_id = %s AND retired_at IS NULL;",
            (tenant_id, product_id),
        )
        existing = cur.fetchone()
        if existing and not sku_override:
            return existing["sku"]

        # Fetch product details
        cur.execute(
            """
            SELECT id, name, brand, category_id, unit, pack_size
            FROM products
            WHERE id = %s;
            """,
            (product_id,),
        )
        prod = cur.fetchone()
        if not prod:
            raise ValueError(f"Product {product_id} not found.")

        p_name = prod["name"] or ""
        p_brand = (prod["brand"] or "").strip() or None

        # If user supplied a valid custom SKU override
        if sku_override:
            clean_override = sku_override.strip().upper()
            if not validate_sku(clean_override):
                raise ValueError(f"Invalid SKU format: '{sku_override}'. Must match regex {SKU_REGEX.pattern}")

            # Check if used by another product in this tenant
            cur.execute(
                "SELECT product_id FROM tenant_skus WHERE tenant_id = %s AND sku = %s AND retired_at IS NULL;",
                (tenant_id, clean_override),
            )
            clash = cur.fetchone()
            if clash and clash["product_id"] != product_id:
                raise ValueError(f"SKU '{clean_override}' is already assigned to product '{clash['product_id']}' in this business.")

            cat_code = clean_override.split("-")[0]
            family_no = int(clean_override.split("-")[1])
            variant = "-".join(clean_override.split("-")[2:])
            norm_name = normalize_family_name(p_name)

            # Find or insert family
            cur.execute(
                """
                INSERT INTO product_families (tenant_id, category_code, family_no, name, brand, normalized_name)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (tenant_id, category_code, family_no) DO UPDATE SET name = EXCLUDED.name
                RETURNING id;
                """,
                (tenant_id, cat_code, family_no, p_name, p_brand, norm_name),
            )
            family_id = cur.fetchone()["id"]

            # Retire any previous SKU for this product
            cur.execute(
                "UPDATE tenant_skus SET retired_at = now() WHERE tenant_id = %s AND product_id = %s AND retired_at IS NULL;",
                (tenant_id, product_id),
            )

            cur.execute(
                """
                INSERT INTO tenant_skus (tenant_id, sku, product_id, family_id, variant)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (tenant_id, sku) DO UPDATE SET retired_at = NULL, product_id = EXCLUDED.product_id;
                """,
                (tenant_id, clean_override, product_id, family_id, variant),
            )
            return clean_override

        # 1. Resolve Category Code
        cat_code = resolve_category_code(conn, prod.get("category_id"), p_name, p_brand)

        # 2. Normalize Family Name
        norm_name = normalize_family_name(p_name)
        if not norm_name:
            norm_name = p_name.lower().strip()

        # 3. Find or Create Family
        cur.execute(
            """
            SELECT id, family_no
            FROM product_families
            WHERE tenant_id = %s
              AND category_code = %s
              AND normalized_name = %s
              AND coalesce(lower(brand), '') = coalesce(lower(%s), '')
            LIMIT 1;
            """,
            (tenant_id, cat_code, norm_name, p_brand or ""),
        )
        fam = cur.fetchone()

        if fam:
            family_id = fam["id"]
            family_no = fam["family_no"]
        else:
            # Allocate sequential family_no with row lock on sku_counters
            cur.execute(
                """
                INSERT INTO sku_counters (tenant_id, category_code, next_no)
                VALUES (%s, %s, 2)
                ON CONFLICT (tenant_id, category_code) DO UPDATE
                SET next_no = sku_counters.next_no + 1
                RETURNING (sku_counters.next_no - 1) AS next_no;
                """,
                (tenant_id, cat_code),
            )
            row = cur.fetchone()
            if isinstance(row, dict):
                family_no = row.get("next_no") or list(row.values())[0]
            else:
                family_no = row[0] if row else 1

            cur.execute(
                """
                INSERT INTO product_families (tenant_id, category_code, family_no, name, brand, normalized_name)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id;
                """,
                (tenant_id, cat_code, family_no, p_name, p_brand, norm_name),
            )
            family_id = cur.fetchone()["id"]

        # 4. Build Variant
        variant = variant_for(
            unit=prod.get("unit"),
            pack_size_g_or_ml=float(prod["pack_size"]) if prod.get("pack_size") is not None else None,
            product_name=p_name,
        )

        candidate_sku = f"{cat_code}-{family_no:03d}-{variant}"

        # 5. Check uniqueness and resolve conflicts
        cur.execute(
            "SELECT product_id FROM tenant_skus WHERE tenant_id = %s AND sku = %s AND retired_at IS NULL;",
            (tenant_id, candidate_sku),
        )
        clash = cur.fetchone()
        if clash and clash["product_id"] != product_id:
            # Suffix with flavour or unique tag
            tag_match = re.search(r"\b(masala|pudina|chilli|salted|cream|onion|tomato|lemon|garlic)\b", p_name.lower())
            if tag_match:
                tag = tag_match.group(1).upper()
                candidate_sku = f"{cat_code}-{family_no:03d}-{variant}-{tag}"
            else:
                # Disambiguation variant counter
                candidate_sku = f"{cat_code}-{family_no:03d}-{variant}-V2"

        # 6. Insert into tenant_skus
        cur.execute(
            """
            INSERT INTO tenant_skus (tenant_id, sku, product_id, family_id, variant)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (tenant_id, sku) DO UPDATE
            SET retired_at = NULL, product_id = EXCLUDED.product_id;
            """,
            (tenant_id, candidate_sku, product_id, family_id, variant),
        )

        return candidate_sku
