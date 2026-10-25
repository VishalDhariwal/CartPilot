# CartPilot Copilot Microservice (`services/copilot`)

**Port:** 8004  
**Database Role:** `svc_copilot` (search_path: `copilot, sec, public`)  
**Deployment:** Single root Docker image (`cartpilot:<tag>`), dispatched via `CP_SERVICE=copilot` in `entrypoint.py`.

## Responsibilities
- Natural-language & Hinglish operational queries for store operators ("Ask CartPilot").
- Rule-based fast paths for common questions (sales, low stock, cancellations, top selling).
- Safe read-only SQL generation restricted exclusively to the 16 views in `copilot.*`.
- Conversational chat history tracking in `copilot.copilot_conversations` and `copilot.copilot_messages`.

## Endpoints
- `POST   /api/stores/{store_id}/ask`
- `GET    /api/stores/{store_id}/ask/conversations`
- `GET    /api/stores/{store_id}/ask/conversations/{id}`
- `DELETE /api/stores/{store_id}/ask/conversations/{id}`
- `POST   /api/stores/{store_id}/ask/messages/{id}/feedback`
- `GET    /api/stores/{store_id}/ask/schema`
- `GET    /api/stores/{store_id}/ask/status`
- `POST   /api/stores/{store_id}/ask/consent`
- `GET    /healthz`
- `GET    /readyz`
