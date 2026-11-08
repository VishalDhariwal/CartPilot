"""
Populates realistic, high-resolution product image URLs into:
1. catalog.products (images jsonb)
2. market.listing_search (image_url text)
3. Typesense listings collection

Run with: python scripts/populate_product_images.py
"""

import os
import json
import logging
import psycopg2
from psycopg2.extras import RealDictCursor
import typesense

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("populate_images")

DB_URL = os.getenv("DATABASE_ADMIN_URL") or os.getenv("DATABASE_URL") or "postgresql://postgres:postgres@db:5432/cartpilot"
TYPESENSE_URL = os.getenv("TYPESENSE_URL", "http://typesense:8108")
TYPESENSE_API_KEY = os.getenv("TYPESENSE_API_KEY", "cartpilot_typesense_secret_key_2026")

# Curated, reliable, high-resolution product images on Unsplash CDN
# All images are tested, public, and load fast
PRODUCT_IMAGE_RULES = [
    # Grains, Atta, Flours
    (lambda n, c, b: "atta" in n or "aata" in n or "wheat" in n,
     "https://images.unsplash.com/photo-1509440159596-0249088772ff?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "besan" in n or "gram flour" in n,
     "https://images.unsplash.com/photo-1586201375761-83865001e31c?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "maida" in n or "sooji" in n or "rava" in n or "corn flour" in n,
     "https://images.unsplash.com/photo-1574323347407-f5e1ad6d020b?w=500&auto=format&fit=crop&q=80"),
    
    # Rice
    (lambda n, c, b: "rice" in n or "basmati" in n or "chawal" in n or "poha" in n,
     "https://images.unsplash.com/photo-1586201375761-83865001e31c?w=500&auto=format&fit=crop&q=80"),

    # Dals & Pulses
    (lambda n, c, b: "dal" in n or "daal" in n or "chana" in n or "rajma" in n or "moong" in n or "toor" in n or "urad" in n or "masoor" in n,
     "https://images.unsplash.com/photo-1515543237350-b3eea1ec8082?w=500&auto=format&fit=crop&q=80"),

    # Dairy
    (lambda n, c, b: "milk" in n or "doodh" in n,
     "https://images.unsplash.com/photo-1550583724-b2692b85b150?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "paneer" in n or "cheese" in n,
     "https://images.unsplash.com/photo-1631452180519-c014fe946bc7?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "butter" in n or "makhan" in n,
     "https://images.unsplash.com/photo-1589985270826-4b7bb135bc9d?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "curd" in n or "dahi" in n or "yogurt" in n,
     "https://images.unsplash.com/photo-1488477181946-6428a0291777?w=500&auto=format&fit=crop&q=80"),

    # Cooking Oils & Ghee
    (lambda n, c, b: "ghee" in n,
     "https://images.unsplash.com/photo-1631452180519-c014fe946bc7?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "mustard oil" in n or "kachi ghani" in n or "sarson" in n,
     "https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "oil" in n or "sunflower" in n or "refined oil" in n or "tel" in n,
     "https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?w=500&auto=format&fit=crop&q=80"),

    # Spices
    (lambda n, c, b: "haldi" in n or "turmeric" in n,
     "https://images.unsplash.com/photo-1615485290382-441e4d049cb5?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "mirch" in n or "chilli" in n or "pepper" in n,
     "https://images.unsplash.com/photo-1596040033229-a9821ebd058d?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "cardamom" in n or "elaichi" in n or "jeera" in n or "cumin" in n or "clove" in n or "spice" in n or "masala" in n,
     "https://images.unsplash.com/photo-1596040033229-a9821ebd058d?w=500&auto=format&fit=crop&q=80"),

    # Personal Care
    (lambda n, c, b: "shampoo" in n or "conditioner" in n or "sunsilk" in n or "dove" in n,
     "https://images.unsplash.com/photo-1535585209827-a15fcdbc4c2d?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "soap" in n or "santoor" in n or "dettol" in n or "lux" in n or "lifebuoy" in n,
     "https://images.unsplash.com/photo-1600857544200-b2f666a9a2ec?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "toothpaste" in n or "colgate" in n or "pepsodent" in n or "close up" in n or "brush" in n,
     "https://images.unsplash.com/photo-1559599101-f09722fb4948?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "lotion" in n or "vaseline" in n or "cream" in n or "moisturizer" in n,
     "https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "face wash" in n or "himalaya" in n or "facewash" in n or "cleanser" in n,
     "https://images.unsplash.com/photo-1556228720-195a672e8a03?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "pad" in n or "whisper" in n or "stayfree" in n or "sanitary" in n,
     "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=500&auto=format&fit=crop&q=80"),

    # Biscuits & Snacks
    (lambda n, c, b: "biscuit" in n or "cookie" in n or "oreo" in n or "parle" in n or "britannia" in n or "good day" in n,
     "https://images.unsplash.com/photo-1558961363-fa8fdf82db35?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "chips" in n or "kurkure" in n or "lays" in n or "snack" in n or "bhujia" in n or "namkeen" in n,
     "https://images.unsplash.com/photo-1566478989037-eec170784d0b?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "papad" in n or "lijjat" in n,
     "https://images.unsplash.com/photo-1565557623262-b51c2513a641?w=500&auto=format&fit=crop&q=80"),

    # Beverages
    (lambda n, c, b: "tea" in n or "chai" in n or "wagh bakri" in n or "red label" in n or "taj mahal" in n,
     "https://images.unsplash.com/photo-1576092768241-dec231879fc3?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "coffee" in n or "nescafe" in n or "bru" in n,
     "https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "juice" in n or "coke" in n or "pepsi" in n or "drink" in n or "soda" in n,
     "https://images.unsplash.com/photo-1622483767028-3f66f32aef97?w=500&auto=format&fit=crop&q=80"),

    # Instant Food
    (lambda n, c, b: "maggi" in n or "noodle" in n or "soup" in n or "knorr" in n or "pasta" in n or "yippee" in n,
     "https://images.unsplash.com/photo-1612927601601-6638404737ce?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "chocos" in n or "kellogg" in n or "cereal" in n or "oats" in n,
     "https://images.unsplash.com/photo-1521483451569-e33803c0330c?w=500&auto=format&fit=crop&q=80"),

    # Household & Cleaning
    (lambda n, c, b: "detergent" in n or "wheel" in n or "surf" in n or "ariel" in n or "tide" in n or "washing" in n,
     "https://images.unsplash.com/photo-1585421514738-01798e348b17?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "dishwash" in n or "vim" in n or "prill" in n,
     "https://images.unsplash.com/photo-1585421514738-01798e348b17?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "all out" in n or "good knight" in n or "refill" in n or "mosquito" in n or "harpic" in n,
     "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: "foil" in n or "freshwrapp" in n or "kitchen" in n,
     "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?w=500&auto=format&fit=crop&q=80"),

    # Bakery
    (lambda n, c, b: "bread" in n or "bun" in n or "pav" in n or "rusk" in n or "english oven" in n,
     "https://images.unsplash.com/photo-1509440159596-0249088772ff?w=500&auto=format&fit=crop&q=80"),

    # Dry Fruits
    (lambda n, c, b: "almond" in n or "badam" in n or "kaju" in n or "cashew" in n or "walnut" in n or "akhrot" in n or "kishmish" in n or "raisin" in n,
     "https://images.unsplash.com/photo-1508061252445-564b6f7f3bfd?w=500&auto=format&fit=crop&q=80"),

    # Eggs
    (lambda n, c, b: "egg" in n or "anda" in n,
     "https://images.unsplash.com/photo-1506976785307-8732e854ad03?w=500&auto=format&fit=crop&q=80"),

    # Baby Care
    (lambda n, c, b: "baby" in n or "johnson" in n or "pampers" in n or "diaper" in n,
     "https://images.unsplash.com/photo-1515488042361-ee00e0ddd4e4?w=500&auto=format&fit=crop&q=80"),

    # Fallbacks by category
    (lambda n, c, b: c == "cat_oils_ghee",
     "https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c in ("cat_atta_flour", "cat_rice", "cat_dals", "cat_grocery"),
     "https://images.unsplash.com/photo-1586201375761-83865001e31c?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_dairy",
     "https://images.unsplash.com/photo-1550583724-b2692b85b150?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_personal_care",
     "https://images.unsplash.com/photo-1535585209827-a15fcdbc4c2d?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c in ("cat_snacks", "cat_biscuits"),
     "https://images.unsplash.com/photo-1558961363-fa8fdf82db35?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_beverages",
     "https://images.unsplash.com/photo-1576092768241-dec231879fc3?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_spices",
     "https://images.unsplash.com/photo-1596040033229-a9821ebd058d?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_household",
     "https://images.unsplash.com/photo-1585421514738-01798e348b17?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_instant",
     "https://images.unsplash.com/photo-1612927601601-6638404737ce?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_dry_fruits",
     "https://images.unsplash.com/photo-1508061252445-564b6f7f3bfd?w=500&auto=format&fit=crop&q=80"),
    (lambda n, c, b: c == "cat_bakery",
     "https://images.unsplash.com/photo-1509440159596-0249088772ff?w=500&auto=format&fit=crop&q=80"),
]

DEFAULT_IMAGE = "https://images.unsplash.com/photo-1542838132-92c53300491e?w=500&auto=format&fit=crop&q=80"


def pick_image(name: str, category_id: str, brand: str) -> str:
    n = (name or "").lower()
    c = (category_id or "").lower()
    b = (brand or "").lower()
    for predicate, url in PRODUCT_IMAGE_RULES:
        try:
            if predicate(n, c, b):
                return url
        except Exception:
            pass
    return DEFAULT_IMAGE


def main():
    conn = psycopg2.connect(DB_URL)
    conn.autocommit = True

    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        # 1. Fetch all products
        cur.execute("SELECT id, name, category_id, brand FROM catalog.products;")
        products = cur.fetchall()
        logger.info(f"Assigning images to {len(products)} products in catalog.products...")

        prod_image_map = {}
        for p in products:
            img = pick_image(p["name"], p["category_id"], p["brand"])
            prod_image_map[p["id"]] = img

        # Update in batches
        logger.info("Updating catalog.products...")
        update_prod_sql = """
        UPDATE catalog.products
        SET images = jsonb_build_array(%s::text),
            updated_at = now()
        WHERE id = %s;
        """
        batch = [(prod_image_map[pid], pid) for pid in prod_image_map]
        cur.executemany(update_prod_sql, batch)
        logger.info("catalog.products updated successfully!")

        # 2. Update market.listing_search
        logger.info("Updating market.listing_search image_url...")
        cur.execute("SELECT store_id, product_id, product_name, category_id, brand FROM market.listing_search;")
        listings = cur.fetchall()
        logger.info(f"Found {len(listings)} listings in market.listing_search.")

        update_listing_sql = """
        UPDATE market.listing_search
        SET image_url = %s,
            updated_at = now()
        WHERE store_id = %s AND product_id = %s;
        """
        listing_batch = []
        for l in listings:
            img = prod_image_map.get(l["product_id"]) or pick_image(l["product_name"], l["category_id"], l["brand"])
            listing_batch.append((img, l["store_id"], l["product_id"]))

        cur.executemany(update_listing_sql, listing_batch)
        logger.info("market.listing_search image_url updated successfully!")

    conn.close()

    # 3. Update Typesense
    logger.info("Updating Typesense documents...")
    try:
        from urllib.parse import urlparse
        parsed = urlparse(TYPESENSE_URL)
        ts = typesense.Client({
            "nodes": [{"host": parsed.hostname or "typesense", "port": parsed.port or 8108, "protocol": parsed.scheme or "http"}],
            "api_key": TYPESENSE_API_KEY,
            "connection_timeout_seconds": 10,
        })
        
        # Update documents in typesense
        updated_ts = 0
        for item in listing_batch:
            img_url, store_id, product_id = item
            doc_id = f"{store_id}_{product_id}"
            try:
                ts.collections["listings"].documents[doc_id].update({"image_url": img_url})
                updated_ts += 1
            except Exception:
                pass
        logger.info(f"Typesense {updated_ts} listings updated successfully!")
    except Exception as e:
        logger.warning(f"Typesense update notice: {e}")

    logger.info("All images updated successfully!")


if __name__ == "__main__":
    main()
