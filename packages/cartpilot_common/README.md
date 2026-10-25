# CartPilot Common (`cartpilot_common`)

Version: `0.1.0`

Shared package for CartPilot microservices and monolith transition (Spec 16 §6).

### Rules
1. Only infrastructure and pure functions.
2. **No domain models, no SQL against service tables.**
3. Pure single sources for pricing, ID generation, units, outbox emission, context handling, and logging.
