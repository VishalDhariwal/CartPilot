"""
Recipe Knowledge Engine for CartPilot Smart Search & POS Billing.
Maps common Indian and global recipes, dishes, and culinary preparations to their essential grocery ingredients.
"""

from typing import Any, Dict, List, Optional

RECIPE_CATALOG: Dict[str, Dict[str, Any]] = {
    "halwa": {
        "name": "Halwa (Suji / Gajar / Atta)",
        "emoji": "🥘",
        "aliases": [
            "halwa",
            "halva",
            "suji halwa",
            "sooji halwa",
            "gajar halwa",
            "sheera",
            "kesari",
            "gajar ka halwa",
            "rava kesari",
            "atta halwa",
            "suji ka halwa",
        ],
        "description": "Essential ingredients for rich, homestyle Halwa & Sheera",
        "ingredients": [
            "Suji / Rava (Semolina)",
            "Sugar (Cheeni)",
            "Pure Desi Ghee",
            "Carrots (Gajar)",
            "Milk (Doodh)",
            "Dry Fruits (Cashews & Almonds)",
            "Cardamom (Elaichi)",
        ],
        "search_terms": ["sooji", "rava", "suji", "sugar", "ghee", "milk", "carrot", "kaju", "badam", "elaichi"],
        "ingredient_matchers": [
            {"name": "Suji / Rava", "keywords": ["suji", "sooji", "rava", "semolina"]},
            {"name": "Sugar", "keywords": ["sugar", "cheeni", "shakkar", "madhur"]},
            {"name": "Pure Ghee", "keywords": ["ghee"]},
            {"name": "Carrots", "keywords": ["carrot", "gajar"]},
            {"name": "Milk", "keywords": ["milk", "doodh", "taaza", "gold"]},
            {"name": "Dry Fruits", "keywords": ["kaju", "badam", "cashew", "almond", "kishmish"]},
            {"name": "Cardamom", "keywords": ["elaichi", "cardamom"]},
        ],
    },
    "biryani": {
        "name": "Biryani & Pulao",
        "emoji": "🍚",
        "aliases": ["biryani", "biriyani", "pulao", "veg biryani", "pulav", "dum biryani", "hyderabadi biryani"],
        "description": "Aromatic spices, long grain basmati rice, and essentials for Biryani",
        "ingredients": [
            "Basmati Rice",
            "Biryani Masala & Spices",
            "Pure Ghee / Cooking Oil",
            "Onion & Tomato",
            "Ginger Garlic Paste",
            "Paneer / Curd (Dahi)",
        ],
        "search_terms": ["basmati", "rice", "biryani masala", "ghee", "onion", "paneer", "dahi", "ginger garlic"],
        "ingredient_matchers": [
            {"name": "Basmati Rice", "keywords": ["basmati", "rice", "chawal", "daawat", "india gate"]},
            {"name": "Biryani Masala", "keywords": ["biryani masala", "garam masala", "elaichi", "laung"]},
            {"name": "Pure Ghee / Oil", "keywords": ["ghee", "oil"]},
            {"name": "Onion & Tomato", "keywords": ["onion", "pyaaz", "tomato", "tamatar"]},
            {"name": "Ginger Garlic Paste", "keywords": ["ginger garlic", "adrak", "garlic"]},
            {"name": "Paneer / Curd", "keywords": ["paneer", "curd", "dahi"]},
        ],
    },
    "tea": {
        "name": "Masala Chai & Tea",
        "emoji": "☕",
        "aliases": ["chai", "tea", "masala chai", "adrak chai", "ginger tea", "elaichi chai", "kadak chai"],
        "description": "Ingredients for the perfect cup of Indian Masala Chai",
        "ingredients": [
            "Tea Leaves / Powder (Chai Patti)",
            "Fresh Milk",
            "Sugar (Cheeni)",
            "Ginger & Cardamom",
        ],
        "search_terms": ["tea", "milk", "sugar", "ginger", "elaichi", "chai"],
        "ingredient_matchers": [
            {"name": "Tea Powder", "keywords": ["tea", "chai", "tata tea", "red label", "taj mahal", "wagh bakri"]},
            {"name": "Fresh Milk", "keywords": ["milk", "doodh", "amul", "mother dairy"]},
            {"name": "Sugar", "keywords": ["sugar", "cheeni", "shakkar"]},
            {"name": "Ginger & Cardamom", "keywords": ["ginger", "adrak", "elaichi", "cardamom"]},
        ],
    },
    "poha": {
        "name": "Poha (Flattened Rice)",
        "emoji": "🥣",
        "aliases": ["poha", "pohe", "kanda poha", "batata poha", "poha recipe"],
        "description": "Breakfast staple ingredients for soft, tasty Poha",
        "ingredients": [
            "Poha (Flattened Rice)",
            "Raw Peanuts (Moongphali)",
            "Mustard Seeds (Rai) & Cumin",
            "Turmeric (Haldi) & Chilli",
            "Cooking Oil",
            "Onion & Lemon",
        ],
        "search_terms": ["poha", "peanuts", "rai", "jeera", "haldi", "oil", "onion"],
        "ingredient_matchers": [
            {"name": "Poha", "keywords": ["poha", "pohe", "flattened rice"]},
            {"name": "Peanuts", "keywords": ["peanut", "peanuts", "moongphali", "singdana"]},
            {"name": "Mustard Seeds", "keywords": ["mustard seeds", "rai", "jeera"]},
            {"name": "Turmeric", "keywords": ["turmeric", "haldi", "mirch"]},
            {"name": "Cooking Oil", "keywords": ["oil"]},
            {"name": "Onion", "keywords": ["onion", "pyaaz", "lemon"]},
        ],
    },
    "kheer": {
        "name": "Kheer & Payasam",
        "emoji": "🍨",
        "aliases": ["kheer", "payasam", "firni", "chawal ki kheer", "rice kheer"],
        "description": "Rich traditional Indian dessert ingredients",
        "ingredients": [
            "Basmati Rice / Tukda",
            "Full Cream Milk",
            "Sugar (Cheeni)",
            "Cashews, Almonds & Raisins",
            "Cardamom & Saffron",
        ],
        "search_terms": ["rice", "milk", "sugar", "kaju", "badam", "elaichi", "kesar"],
        "ingredient_matchers": [
            {"name": "Rice", "keywords": ["rice", "chawal", "basmati"]},
            {"name": "Full Cream Milk", "keywords": ["milk", "gold", "doodh"]},
            {"name": "Sugar", "keywords": ["sugar", "cheeni"]},
            {"name": "Dry Fruits", "keywords": ["kaju", "badam", "kishmish", "cashew", "almond"]},
            {"name": "Cardamom", "keywords": ["elaichi", "cardamom", "kesar"]},
        ],
    },
    "dal_tadka": {
        "name": "Dal Tadka & Khichdi",
        "emoji": "🍲",
        "aliases": ["dal tadka", "dal fry", "toor dal", "arhar dal", "yellow dal", "khichdi", "dal"],
        "description": "Wholesome lentils, ghee, and tempering aromatics",
        "ingredients": [
            "Toor / Arhar / Moong Dal",
            "Desi Ghee",
            "Cumin (Jeera) & Hing",
            "Garlic, Ginger & Onion",
            "Turmeric & Spices",
            "Tomatoes",
        ],
        "search_terms": ["toor dal", "arhar dal", "moong dal", "ghee", "jeera", "hing", "haldi", "garlic"],
        "ingredient_matchers": [
            {"name": "Dal (Lentils)", "keywords": ["toor dal", "arhar dal", "moong dal", "dal"]},
            {"name": "Desi Ghee", "keywords": ["ghee"]},
            {"name": "Jeera & Hing", "keywords": ["jeera", "cumin", "hing"]},
            {"name": "Garlic & Onion", "keywords": ["garlic", "lasun", "ginger", "onion"]},
            {"name": "Turmeric", "keywords": ["haldi", "turmeric"]},
            {"name": "Tomato", "keywords": ["tomato", "tamatar"]},
        ],
    },
    "paneer": {
        "name": "Paneer Butter Masala",
        "emoji": "🧀",
        "aliases": [
            "paneer",
            "shahi paneer",
            "paneer butter masala",
            "kadai paneer",
            "matar paneer",
            "palak paneer",
            "paneer sabzi",
        ],
        "description": "Fresh paneer, rich butter, cream, and gravy spices",
        "ingredients": [
            "Fresh Paneer",
            "Butter & Fresh Cream",
            "Tomatoes & Onions",
            "Garam Masala & Kasuri Methi",
            "Green Peas (Matar)",
        ],
        "search_terms": ["paneer", "butter", "cream", "garam masala", "kasuri methi", "matar"],
        "ingredient_matchers": [
            {"name": "Fresh Paneer", "keywords": ["paneer", "cottage cheese"]},
            {"name": "Butter & Cream", "keywords": ["butter", "makhan", "cream", "malai"]},
            {"name": "Tomato & Onion", "keywords": ["tomato", "onion", "tamatar", "pyaaz"]},
            {"name": "Spices & Methi", "keywords": ["garam masala", "kasuri methi", "paneer masala"]},
            {"name": "Green Peas", "keywords": ["matar", "peas"]},
        ],
    },
    "pasta": {
        "name": "Pasta & Macaroni",
        "emoji": "🍝",
        "aliases": ["pasta", "macaroni", "red sauce pasta", "white sauce pasta", "maggi", "noodles", "chowmein"],
        "description": "Durum wheat pasta, sauces, cheese, and seasonings",
        "ingredients": [
            "Pasta / Macaroni / Noodles",
            "Pasta Sauce & Tomato Ketchup",
            "Cheese & Butter",
            "Oregano & Chilli Flakes",
            "Olive Oil / Cooking Oil",
        ],
        "search_terms": ["pasta", "macaroni", "pasta sauce", "ketchup", "cheese", "butter", "oregano"],
        "ingredient_matchers": [
            {"name": "Pasta / Noodles", "keywords": ["pasta", "macaroni", "penne", "noodles", "maggi"]},
            {"name": "Sauce", "keywords": ["pasta sauce", "ketchup", "sauce"]},
            {"name": "Cheese & Butter", "keywords": ["cheese", "butter"]},
            {"name": "Seasonings", "keywords": ["oregano", "chilli flakes"]},
            {"name": "Oil", "keywords": ["olive oil", "oil"]},
        ],
    },
    "chole": {
        "name": "Chole Bhature & Rajma",
        "emoji": "🧆",
        "aliases": ["chole", "chhole", "chana masala", "rajma", "chole bhature", "kabuli chana"],
        "description": "Punjabi Chole, Rajma, and Bhatura essentials",
        "ingredients": [
            "Kabuli Chana / Rajma",
            "Chole / Rajma Masala",
            "Maida (Flour for Bhature)",
            "Cooking Oil / Ghee",
            "Ginger, Garlic & Onions",
        ],
        "search_terms": ["kabuli chana", "rajma", "chole masala", "maida", "oil", "onion"],
        "ingredient_matchers": [
            {"name": "Chana / Rajma", "keywords": ["kabuli chana", "chole", "chhole", "rajma", "chana"]},
            {"name": "Masala", "keywords": ["chole masala", "rajma masala", "garam masala"]},
            {"name": "Maida", "keywords": ["maida", "flour"]},
            {"name": "Cooking Oil", "keywords": ["oil", "ghee"]},
            {"name": "Aromatics", "keywords": ["ginger", "garlic", "onion", "tomato"]},
        ],
    },
    "upma": {
        "name": "Rava Upma",
        "emoji": "🥣",
        "aliases": ["upma", "rava upma", "sooji upma"],
        "description": "Healthy, quick South Indian Rava Upma essentials",
        "ingredients": [
            "Suji / Rava (Semolina)",
            "Mustard Seeds (Rai)",
            "Peanuts / Cashews",
            "Ghee / Oil",
            "Green Chilli & Curry Leaves",
        ],
        "search_terms": ["suji", "sooji", "rava", "rai", "peanuts", "kaju", "ghee", "oil"],
        "ingredient_matchers": [
            {"name": "Suji / Rava", "keywords": ["suji", "sooji", "rava"]},
            {"name": "Mustard Seeds", "keywords": ["mustard seeds", "rai"]},
            {"name": "Peanuts", "keywords": ["peanut", "peanuts", "kaju"]},
            {"name": "Ghee / Oil", "keywords": ["ghee", "oil"]},
        ],
    },
    "sambar_dosa": {
        "name": "Dosa, Idli & Sambar",
        "emoji": "🥞",
        "aliases": ["idli", "dosa", "sambar", "sambhar", "dosa batter", "idli batter", "uttapam"],
        "description": "South Indian staple breakfast ingredients",
        "ingredients": [
            "Idli Rava / Dosa Batter / Rice",
            "Sambar Powder",
            "Toor Dal",
            "Tamarind (Imli)",
            "Mustard Seeds & Curry Leaves",
            "Cooking Oil",
        ],
        "search_terms": ["idli", "dosa", "sambar powder", "toor dal", "imli", "rai", "oil"],
        "ingredient_matchers": [
            {"name": "Batter / Rice", "keywords": ["idli rava", "idli", "dosa", "rice", "urad dal"]},
            {"name": "Sambar Powder", "keywords": ["sambar powder", "sambar masala"]},
            {"name": "Toor Dal", "keywords": ["toor dal", "arhar dal"]},
            {"name": "Tamarind", "keywords": ["tamarind", "imli"]},
            {"name": "Tempering", "keywords": ["mustard seeds", "rai", "curry leaves"]},
            {"name": "Oil", "keywords": ["oil", "ghee"]},
        ],
    },
    "sandwich": {
        "name": "Sandwich & Toast",
        "emoji": "🥪",
        "aliases": ["sandwich", "toast", "veg sandwich", "cheese sandwich", "grilled sandwich"],
        "description": "Fresh bread, spread, cheese, and crunchy veggies",
        "ingredients": [
            "Bread (White / Brown)",
            "Butter & Cheese Slices",
            "Mayonnaise & Ketchup",
            "Potatoes, Onion & Cucumber",
        ],
        "search_terms": ["bread", "butter", "cheese", "mayonnaise", "ketchup", "potato"],
        "ingredient_matchers": [
            {"name": "Bread", "keywords": ["bread", "sandwich bread", "brown bread", "pav"]},
            {"name": "Butter & Cheese", "keywords": ["butter", "cheese", "cheese slice"]},
            {"name": "Sauce & Mayo", "keywords": ["mayonnaise", "mayo", "ketchup", "sauce"]},
            {"name": "Veggies", "keywords": ["potato", "aloo", "onion", "cucumber", "tomato"]},
        ],
    },
    "besan_ladoo": {
        "name": "Besan Ladoo & Mithai",
        "emoji": "🍬",
        "aliases": ["ladoo", "laddu", "besan ladoo", "besan laddu", "mithai"],
        "description": "Homestyle sweets and festive Ladoo ingredients",
        "ingredients": [
            "Besan (Gram Flour)",
            "Pure Desi Ghee",
            "Bura / Powdered Sugar",
            "Cardamom & Dry Fruits",
        ],
        "search_terms": ["besan", "ghee", "sugar", "elaichi", "kaju", "badam"],
        "ingredient_matchers": [
            {"name": "Besan", "keywords": ["besan", "gram flour"]},
            {"name": "Desi Ghee", "keywords": ["ghee"]},
            {"name": "Sugar", "keywords": ["sugar", "cheeni", "bura"]},
            {"name": "Cardamom & Nuts", "keywords": ["elaichi", "kaju", "badam"]},
        ],
    },
}


def find_recipe_intent(query: str) -> Optional[Dict[str, Any]]:
    """
    Detects if a user query represents a recipe, preparation, or dish intent.
    Returns recipe metadata and recommended search terms for grocery item retrieval.
    """
    if not query:
        return None

    raw = query.lower().strip()
    # Normalize colloquial recipe search suffixes/prefixes
    cleaned = (
        raw.replace("recipe", " ")
        .replace("ingredients", " ")
        .replace("saman", " ")
        .replace("samagri", " ")
        .replace("banane", " ")
        .replace("wala", " ")
        .replace("wali", " ")
        .replace("dish", " ")
        .replace("ka", " ")
        .replace("ki", " ")
        .replace("ke", " ")
        .strip()
    )
    tokens = [t for t in cleaned.split() if len(t) > 1]

    # 1. Exact / Full match against aliases
    for key, data in RECIPE_CATALOG.items():
        for alias in data["aliases"]:
            if alias == raw or alias == cleaned:
                return {
                    "key": key,
                    "name": data["name"],
                    "emoji": data.get("emoji", "🥘"),
                    "description": data["description"],
                    "ingredients": data["ingredients"],
                    "search_terms": data["search_terms"],
                    "matched_alias": alias,
                }

    # 2. Substring & Token match
    for key, data in RECIPE_CATALOG.items():
        for alias in data["aliases"]:
            if alias in cleaned or any(tok == alias for tok in tokens):
                return {
                    "key": key,
                    "name": data["name"],
                    "emoji": data.get("emoji", "🥘"),
                    "description": data["description"],
                    "ingredients": data["ingredients"],
                    "search_terms": data["search_terms"],
                    "matched_alias": alias,
                }

    return None


def get_recipe_intent_keywords_for_product(product_name: str, category_name: str = "") -> List[str]:
    """
    Given a product name (e.g. 'Fortune Rava Sooji 500 g'), returns all recipe tags
    where this product serves as a core ingredient, for indexing into Typesense intent_keywords.
    """
    cat_lower = category_name.lower()
    p_lower = f"{product_name} {category_name}".lower()

    # Exclude non-food categories (hair oil, shampoos, detergents, beauty products)
    non_food_markers = [
        "personal", "beauty", "hair", "skin", "shampoo", "soap", 
        "detergent", "household", "cleaning", "baby", "pharma", "tobacco", "sanitary"
    ]
    if any(m in cat_lower for m in non_food_markers) or "hair oil" in p_lower:
        return []

    matched_recipes: List[str] = []

    for key, data in RECIPE_CATALOG.items():
        for matcher in data.get("ingredient_matchers", []):
            if any(k in p_lower for k in matcher["keywords"]):
                matched_recipes.append(data["aliases"][0])
                if len(data["aliases"]) > 1:
                    matched_recipes.append(data["aliases"][1])
                break

    return list(dict.fromkeys(matched_recipes))[:8]
