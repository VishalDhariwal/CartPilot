"""
Shared Synonyms and Stopwords for CartPilot (Spec 15 §B4).

Maps common Hindi / regional / Hinglish spelling variants to canonical tokens
so that fuzzy copilot searches and catalog SKU family normalizations land
on the exact same product families.
"""

from typing import Dict, Set

SYNONYMS: Dict[str, str] = {
    # Pulses and dals
    "daal": "dal", "dhal": "dal", "dall": "dal", "dail": "dal",
    "tor": "toor", "tur": "toor", "tuar": "toor", "toovar": "toor", "arhar": "toor", "arahar": "toor",
    "moong": "moong", "mung": "moong", "mug": "moong", "chana": "chana", "channa": "chana", "chane": "chana",
    "masoor": "masoor", "masur": "masoor", "urad": "urad", "udad": "urad", "rajma": "rajma", "rajmah": "rajma",
    # Staples & Flour
    "aata": "atta", "ata": "atta", "atta": "atta", "flour": "flour", "wheat": "wheat",
    "maida": "maida", "besan": "besan", "sooji": "suji", "suji": "suji", "rava": "suji", "rawa": "suji",
    "chawal": "rice", "chaawal": "rice", "chaval": "rice", "rice": "rice", "basmati": "basmati",
    "cheeni": "sugar", "chini": "sugar", "shakkar": "sugar", "sugar": "sugar",
    "namak": "salt", "salt": "salt",
    # Oils & Dairy
    "tel": "oil", "tail": "oil", "oil": "oil", "sarso": "mustard", "sarson": "mustard", "mustard": "mustard",
    "doodh": "milk", "dudh": "milk", "milk": "milk", "dahi": "curd", "curd": "curd",
    "ghee": "ghee", "ghi": "ghee", "makhan": "butter", "butter": "butter", "paneer": "paneer", "panir": "paneer",
    # Spices
    "haldi": "turmeric", "turmeric": "turmeric", "mirch": "chilli", "mirchi": "chilli", "chilli": "chilli",
    "chili": "chilli", "jeera": "cumin", "jira": "cumin", "cumin": "cumin", "dhaniya": "coriander",
    "dhania": "coriander", "coriander": "coriander",
    # Beverages & Misc
    "chai": "tea", "chaay": "tea", "tea": "tea", "coffee": "coffee",
    "sabun": "soap", "soap": "soap", "biskut": "biscuit", "biscuit": "biscuit", "biscuits": "biscuit",
    "anda": "egg", "ande": "egg", "egg": "egg", "eggs": "egg",
    # Common adjectives
    "desi": "desi", "deshi": "desi", "loose": "loose", "khula": "loose", "khulla": "loose",
}

STOPWORDS: Set[str] = {
    "the", "a", "an", "of", "ka", "ki", "ke", "wala", "wali", "wale", "bhai", "ji",
    "packet", "pack", "pouch", "bag", "box", "loose", "item", "product", "sold",
}
