package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// Live notifications carry the document. The append-only file keeps its
// existing format, but in-memory history only needs the change coordinates.
// A replay loads the current value after checking the caller's permission.
type docEvent struct {
	Path    string          `json:"path"`
	V       int             `json:"v"`
	Deleted bool            `json:"deleted"`
	Data    json.RawMessage `json:"data"`
}

func (s *Store) readHistory(f io.Reader) error {
	// Escaping a valid 1 MiB document can expand its record sixfold. Older
	// merged revisions can be larger still. Never mistake a read error for EOF.
	r := bufio.NewReaderSize(f, 128<<10)
	// Most records fit in the reader, so only allocate scratch space for
	// larger entries. ReadSlice remains valid until the next reader call.
	var overflow []byte
	for {
		line, err := r.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			overflow = append(overflow, line...)
			continue
		}
		if len(overflow) > 0 {
			line = append(overflow, line...)
			overflow = nil
		}
		if err == io.EOF && len(line) == 0 {
			return nil
		}
		n := len(s.evs) + 1
		if err != nil {
			return fmt.Errorf("events.jsonl record %d is incomplete: %w", n, err)
		}
		// Shadow Event.Data so the decoder skips historical bodies without
		// building a tree of strings, arrays and numbers for each revision.
		var rec struct {
			Event
			Data struct {
				Path    string
				V       int
				Deleted bool
				Title   string
				Head    int
			} `json:"data"`
		}
		if err := json.Unmarshal(line, &rec); err != nil || rec.Seq != n || !segRe.MatchString(rec.A) {
			return fmt.Errorf("invalid events.jsonl record %d, check the store before restarting", n)
		}
		e, d := rec.Event, rec.Data
		switch e.Type {
		case "doc":
			if p, valid := safePath(d.Path); !valid || p != d.Path || d.V <= 0 {
				return fmt.Errorf("invalid document in events.jsonl record %d", n)
			}
			e.Data = docEvent{Path: d.Path, V: d.V, Deleted: d.Deleted}
		case "meta", "version":
			e.Data = map[string]any{"title": d.Title, "head": d.Head}
		case "delete":
		default:
			return fmt.Errorf("unknown event in events.jsonl record %d", n)
		}
		s.evs = append(s.evs, e)
	}
}

// Only the last change to a path in this snapshot can still describe the
// document. Deleting and recreating a document restarts its revision at 1.
func latestDocs(events []Event, only string) map[[2]string]int {
	last := map[[2]string]int{}
	for _, e := range events {
		if d, ok := e.Data.(docEvent); ok && (only == "" || only == e.A) {
			last[[2]string{e.A, d.Path}] = e.Seq
		}
	}
	return last
}

func (s *Store) replayDoc(e Event, d docEvent) (docEvent, bool) {
	cur, err := s.GetDoc(e.A, d.Path)
	if d.Deleted {
		return d, errors.Is(err, errNotFound)
	}
	if err != nil || cur.V != d.V || cur.By != e.By || cur.Time.After(e.Time) {
		return d, false
	}
	d.Data = cur.Data
	return d, true
}
