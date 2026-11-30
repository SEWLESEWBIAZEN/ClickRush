// Package engine contains deterministic, server-authoritative match scoring rules.
package engine

import (
	"errors"
	"sort"
	"time"
)

var (
	ErrMatchNotRunning = errors.New("match is not running")
	ErrInvalidSequence = errors.New("invalid input sequence")
	ErrInvalidBatch    = errors.New("invalid input batch")
	ErrOutsideWindow   = errors.New("input is outside the match window")
	ErrRateExceeded    = errors.New("input rate exceeds configured limit")
)

type State string

const (
	Waiting   State = "waiting"
	Running   State = "running"
	Finished  State = "finished"
	Cancelled State = "cancelled"
)

type Config struct {
	MaxClicksPerSecond float64
	RateTolerance      int
	MaxBatchSize       int
}

func DefaultConfig() Config { return Config{MaxClicksPerSecond: 25, RateTolerance: 5, MaxBatchSize: 5} }

type Participant struct {
	ID          string
	Name        string
	Score       int
	LastSeq     uint64
	InputMethod string
	Connected   bool
	Flagged     bool
}
type Match struct {
	ID        string
	Duration  time.Duration
	State     State
	StartedAt time.Time
	EndsAt    time.Time
	Players   map[string]*Participant
}
type InputBatch struct {
	Sequence    uint64
	Count       int
	InputMethod string
	ReceivedAt  time.Time
}
type Standing struct {
	PlayerID string  `json:"playerId"`
	Name     string  `json:"name"`
	Score    int     `json:"score"`
	CPS      float64 `json:"cps"`
	Rank     int     `json:"rank"`
	Valid    bool    `json:"valid"`
}

func ApplyBatch(match *Match, playerID string, batch InputBatch, cfg Config) error {
	if match == nil || match.State != Running {
		return ErrMatchNotRunning
	}
	player, ok := match.Players[playerID]
	if !ok {
		return errors.New("player is not part of this match")
	}
	if batch.Sequence == 0 || batch.Sequence != player.LastSeq+1 {
		player.Flagged = true
		return ErrInvalidSequence
	}
	if batch.Count < 1 || batch.Count > cfg.MaxBatchSize {
		player.Flagged = true
		return ErrInvalidBatch
	}
	if batch.ReceivedAt.Before(match.StartedAt) || !batch.ReceivedAt.Before(match.EndsAt) {
		return ErrOutsideWindow
	}
	elapsed := batch.ReceivedAt.Sub(match.StartedAt).Seconds()
	maxAllowed := int(elapsed*cfg.MaxClicksPerSecond) + cfg.RateTolerance
	if player.Score+batch.Count > maxAllowed {
		player.Flagged = true
		return ErrRateExceeded
	}
	player.LastSeq = batch.Sequence
	player.Score += batch.Count
	switch batch.InputMethod {
	case "mouse", "touch", "keyboard":
		player.InputMethod = batch.InputMethod
	default:
		player.InputMethod = "unknown"
	}
	return nil
}

func Finalize(match *Match) []Standing {
	if match == nil {
		return nil
	}
	rows := make([]Standing, 0, len(match.Players))
	for _, p := range match.Players {
		cps := 0.0
		if match.Duration > 0 {
			cps = float64(p.Score) / match.Duration.Seconds()
		}
		rows = append(rows, Standing{PlayerID: p.ID, Name: p.Name, Score: p.Score, CPS: cps, Valid: !p.Flagged})
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Valid != rows[j].Valid {
			return rows[i].Valid
		}
		if rows[i].Score != rows[j].Score {
			return rows[i].Score > rows[j].Score
		}
		return rows[i].PlayerID < rows[j].PlayerID
	})
	for i := range rows {
		rows[i].Rank = i + 1
	}
	return rows
}
