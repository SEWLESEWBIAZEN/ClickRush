# ADR-002: Game engine language strategy

- Status: Accepted for evaluation; no production language migration yet
- Date: 2026-11-29

## Context

ClickRush currently uses Node.js for the HTTP and Socket.IO gateway, Redis for live sorted-set scoreboards and PostgreSQL for finalized match records. A 2–16 player match is primarily network I/O and coordination. Replacing Node.js before measuring the bottleneck adds operational complexity without demonstrated user benefit.

## Decision

1. Keep the existing Node.js gateway and web client for the current MVP.
2. Add a small, dependency-free Go scoring-core prototype with deterministic input validation and final ranking rules.
3. Benchmark the complete workload (socket fan-out, Redis updates, event-loop lag, memory, p95/p99 latency) before deciding whether to move the authoritative match engine to Go.
4. Prefer Go over Rust for a future dedicated real-time match service if profiling demonstrates a need. Go offers straightforward concurrency, compact deployment and lower implementation/maintenance overhead for this workload.
5. Reserve Rust for a measured CPU-bound hotspot or a requirement for tighter memory/control guarantees. Do not introduce Rust solely because it is perceived as faster.

## Consequences

- No client protocol change is required now.
- The Go package is a tested reference implementation, not yet wired into the Node.js server.
- Node.js remains the runtime authority for match state in this release.
- Before production scale-out, move match ownership and player presence into a Redis-coordinated or dedicated match service, and make PostgreSQL finalization idempotent.
- Run load tests with realistic click batches and 16-player rooms, then compare Node-only and Go-engine variants on identical hardware.

## Benchmark gates

Consider extracting the match engine only when repeatable tests show one or more of:
- event-loop lag regularly exceeds 50 ms under expected peak load;
- p99 input-to-score broadcast latency exceeds the agreed SLO;
- CPU saturation is attributable to scoring/fan-out rather than Redis/network;
- memory per concurrent connection prevents target capacity.

A provisional initial target is p95 score broadcast under 100 ms within a region. This is a target, not a measured result.
