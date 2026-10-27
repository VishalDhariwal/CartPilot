# CartPilot Marketplace Microservice (`services/market/`)

**Port:** `8003`  
**Container Role:** `svc_market`  
**Single Docker Image:** `cartpilot:${CP_IMAGE_TAG:-dev}` via root [`entrypoint.py`](../../entrypoint.py)  

## Overview
The Marketplace microservice owns public catalog discovery, nearby store listings, category navigation, the AI shopping assistant, shopper-submitted order ratings, and the Model Context Protocol (MCP) server.

## Owned Schemas & Tables
- `market.listing_search`: Denormalized, high-performance product discovery read model.
- `market.store_directory`: Public live store directory with geo-coordinates, operating hours, and fulfillment terms.
- `market.order_ratings`: Shopper order ratings, review tags, comments, and store responses.
- `market.ratable_orders`: Read model of orders completed within rating eligibility window.
- `market.outbox`: Transactional outbox for marketplace domain events.

## Zero Core Read Guarantee
`svc_market` has NO direct database access to schema `core`. It exclusively reads `market.*` and published cross-schema view `identity.v_public_stores`.
