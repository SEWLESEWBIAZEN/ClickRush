package engine

import (
	"errors"
	"testing"
	"time"
)

func testMatch() *Match {
	start := time.Unix(1_800_000_000, 0)
	return &Match{ID: "TEST1234", Duration: 10 * time.Second, State: Running, StartedAt: start, EndsAt: start.Add(10 * time.Second), Players: map[string]*Participant{"p1": {ID: "p1", Name: "Ada", Connected: true}, "p2": {ID: "p2", Name: "Linus", Connected: true}}}
}
func TestApplyBatchAcceptsValidInput(t *testing.T) {
	m := testMatch()
	err := ApplyBatch(m, "p1", InputBatch{Sequence: 1, Count: 4, InputMethod: "touch", ReceivedAt: m.StartedAt.Add(time.Second)}, DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	if m.Players["p1"].Score != 4 {
		t.Fatalf("score=%d", m.Players["p1"].Score)
	}
	if m.Players["p1"].InputMethod != "touch" {
		t.Fatal("input method not recorded")
	}
}
func TestApplyBatchRejectsDuplicateSequence(t *testing.T) {
	m := testMatch()
	b := InputBatch{Sequence: 1, Count: 2, ReceivedAt: m.StartedAt.Add(time.Second)}
	if err := ApplyBatch(m, "p1", b, DefaultConfig()); err != nil {
		t.Fatal(err)
	}
	if err := ApplyBatch(m, "p1", b, DefaultConfig()); !errors.Is(err, ErrInvalidSequence) {
		t.Fatalf("got %v", err)
	}
	if !m.Players["p1"].Flagged {
		t.Fatal("player should be flagged")
	}
}
func TestApplyBatchRejectsOutsideWindow(t *testing.T) {
	m := testMatch()
	b := InputBatch{Sequence: 1, Count: 1, ReceivedAt: m.EndsAt}
	if err := ApplyBatch(m, "p1", b, DefaultConfig()); !errors.Is(err, ErrOutsideWindow) {
		t.Fatalf("got %v", err)
	}
}
func TestFinalizeRanksValidScoresFirst(t *testing.T) {
	m := testMatch()
	m.Players["p1"].Score = 50
	m.Players["p2"].Score = 99
	m.Players["p2"].Flagged = true
	rows := Finalize(m)
	if rows[0].PlayerID != "p1" || rows[0].Rank != 1 {
		t.Fatalf("unexpected first: %+v", rows[0])
	}
	if rows[1].PlayerID != "p2" || rows[1].Valid {
		t.Fatalf("unexpected second: %+v", rows[1])
	}
}
func BenchmarkApplyBatch(b *testing.B) {
	cfg := DefaultConfig()
	for i := 0; i < b.N; i++ {
		m := testMatch()
		for seq := uint64(1); seq <= 20; seq++ {
			at := m.StartedAt.Add(time.Duration(seq) * 100 * time.Millisecond)
			_ = ApplyBatch(m, "p1", InputBatch{Sequence: seq, Count: 1, InputMethod: "mouse", ReceivedAt: at}, cfg)
		}
	}
}
