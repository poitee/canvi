package main

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func (c *client) exportCopy(id, dir, approval string) error {
	if !nameRe.MatchString(id) || (dir == "") != (approval == "") {
		return fmt.Errorf("preview an artifact ID first, then provide both --dir and --approve")
	}
	var p portableCopy
	if err := c.do("GET", "/api/a/"+url.PathEscape(id)+"/portable", nil, &p); err != nil {
		return err
	}
	if (p.Format != "md" && p.Format != "json" && p.Format != "canvas") || p.digest(id) != p.Digest {
		return fmt.Errorf("invalid portable copy")
	}
	for _, msg := range p.Warnings {
		fmt.Fprintln(os.Stderr, "Warning:", plain(msg))
	}
	if dir == "" {
		for _, line := range strings.Split(strings.TrimSuffix(p.Content, "\n"), "\n") {
			fmt.Println(plain(line))
		}
		fmt.Fprintf(os.Stderr, "Review this .%s copy for sensitive content before saving to a private checkout.\nDigest: %s\n", p.Format, p.Digest)
		return nil
	}
	if p.Digest != approval {
		return fmt.Errorf("export changed or approval does not match, preview again")
	}
	// A reviewed snapshot is a new file. Never overwrite a previous review,
	// follow a destination symlink, stage unrelated work or contact a remote.
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	name := id + "-" + p.Digest[:12] + "." + p.Format
	file, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, writeErr := file.WriteString(p.Content)
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		root.Remove(name)
		if writeErr != nil {
			return writeErr
		}
		return closeErr
	}
	fmt.Println("Saved", plain(filepath.Join(dir, name)))
	return nil
}

func (c *client) backlinks(id, offset string) error {
	if !nameRe.MatchString(id) {
		return fmt.Errorf("invalid artifact ID")
	}
	if n, err := strconv.Atoi(offset); offset != "" && (err != nil || n < 0) {
		return fmt.Errorf("invalid offset")
	}
	var data []byte
	if err := c.do("GET", "/api/a/"+url.PathEscape(id)+"/backlinks?offset="+offset, nil, &data); err != nil {
		return err
	}
	_, err := os.Stdout.Write(data)
	return err
}
