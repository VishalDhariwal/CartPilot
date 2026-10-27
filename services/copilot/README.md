# CartPilot Copilot Microservice (`services/copilot`)

**Port:** 8004  
**Database Role:** `svc_copilot` (search_path: `copilot, sec, public`)  
**Deployment:** Single root Docker image (`cartpilot:<tag>`), dispatched via `CP_SERVICE=copilot` in `entrypoint.py`.

## Responsibilities
- Natural-language & Hinglish operational queries for store operators ("Ask CartPilot").
- Grounded text-to-SQL: the question is matched to the shop's real item / category / supplier / staff names (`grounding.py`), the model reasons then writes one SELECT, failures go back to it with the full context (up to 3 attempts), and the answer is written from the rows and checked against them (`answer.py`). No keyword rules: `intents.py` is no longer used.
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
