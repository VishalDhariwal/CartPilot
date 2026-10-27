# Identity Service (`services/identity`)

Port: **8001**  
Database Login: `svc_identity`  
Database Schema: `identity`  

### Owned Domains
- Staff registration, authentication, password management, session invalidation (`/api/auth/*`)
- Shopper phone OTP generation & verification
- Customer profile & addresses (`/api/customers/*`)
- Store creation, lifecycle (go-live, pause, resume), team & membership roles (`/api/stores/*`)
- Platform administration (`/api/platform/*`)
- Internal Traefik forwardAuth (`/internal/authz`) and context signer (`/internal/system-ctx`)

### Running Locally
```bash
# In virtualenv with cartpilot_common installed:
uvicorn services.identity.app.main:app --port 8001 --reload
```
