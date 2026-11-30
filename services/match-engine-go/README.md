# ClickRush Go scoring-core prototype

This package isolates deterministic server-authoritative scoring and ranking rules.

It is **not wired into the running Node.js Socket.IO gateway yet**. The current runtime remains Node.js. This package is an evaluation artifact to support a measured Go-vs-Node decision.

## Test

```bash
cd services/match-engine-go
go test ./...
go test -bench=. ./...
```

Validates sequence continuity, batch size, match time boundaries, configured rate thresholds and deterministic final standings.
