# Rate limiting

## Decision
A fixed-window limit per caller (user id, else IP), kept in memory in each API instance. Service calls are exempt.

## Trade-offs
- With N instances behind a load balancer the effective limit is N times higher. Moving the counters to Postgres (`INSERT ... ON CONFLICT DO UPDATE SET count = count + 1`) or Redis fixes that once there is more than one instance.
- Fixed windows allow a burst at the window boundary; a token bucket would smooth it. Not worth the complexity at this scale.
- Model calls have a separate, stricter daily quota per user, checked in the LLM gateway.
