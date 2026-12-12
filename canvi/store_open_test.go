package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestStorePreservesDamage(t *testing.T) {
	for _, test := range []string{"short key", "missing key", "missing log", "missing both", "empty log", "key link", "log link", "missing blobs", "linked artifacts"} {
		t.Run(test, func(t *testing.T) {
			dir := t.TempDir()
			s, m := historyFixture(t, dir)
			if err := s.log.Close(); err != nil {
				t.Fatal(err)
			}
			key, log := filepath.Join(dir, "key"), filepath.Join(dir, "events.jsonl")
			outside := filepath.Join(t.TempDir(), "outside")
			mustOK := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			switch test {
			case "short key":
				mustOK(os.WriteFile(key, []byte("damaged"), 0600))
			case "missing key":
				mustOK(os.Remove(key))
			case "missing log":
				mustOK(os.Remove(log))
			case "missing both":
				mustOK(os.Remove(key))
				mustOK(os.Remove(log))
			case "empty log":
				mustOK(os.Truncate(log, 0))
			case "key link":
				mustOK(os.Rename(key, outside))
				mustOK(os.Symlink(outside, key))
			case "log link":
				mustOK(os.Rename(log, outside))
				mustOK(os.Symlink(outside, log))
			case "missing blobs":
				mustOK(os.Remove(filepath.Join(dir, "blobs")))
			case "linked artifacts":
				mustOK(os.Rename(filepath.Join(dir, "a"), outside))
				mustOK(os.Symlink(outside, filepath.Join(dir, "a")))
			}
			keyBefore, keyErr := os.ReadFile(key)
			logBefore, logErr := os.ReadFile(log)
			if opened, err := Open(dir); err == nil {
				opened.log.Close()
				t.Error("continued with damaged input")
			}
			keyAfter, keyAfterErr := os.ReadFile(key)
			logAfter, logAfterErr := os.ReadFile(log)
			if !bytes.Equal(keyBefore, keyAfter) || (keyErr == nil) != (keyAfterErr == nil) || !bytes.Equal(logBefore, logAfter) || (logErr == nil) != (logAfterErr == nil) {
				t.Error("changed existing store files")
			}
			if _, err := s.Meta(m.ID); err != nil {
				t.Fatal("artifact lost")
			}
		})
	}
}

func TestStoreNewAndExisting(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "new")
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.key) != 32 {
		t.Fatal("bad new key")
	}
	if err := s.log.Close(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"events.jsonl", "key"} {
		info, err := os.Stat(filepath.Join(dir, name))
		if err != nil || info.Mode().Perm()&0077 != 0 {
			t.Fatalf("missing or public %s", name)
		}
	}
	next, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer next.log.Close()
	if !bytes.Equal(next.key, s.key) {
		t.Fatal("new key on restart")
	}
}
