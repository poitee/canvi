package main

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// An unknown option must never become an unconditional write or a wider read.
// Only switches without a value are confirmations. -- ends option parsing.
var switches = []string{"force", "replace", "all", "yes", "types", "archived", "undo", "attention", "reviews", "keep"}

type commandSpec struct {
	min, max int
	options  string
}

var commands = map[string]commandSpec{
	"serve":           {0, 0, "data addr url dev-user"},
	"publish":         {1, 1, "id title folder msg caps file copy rm replace force if"},
	"edit":            {2, 2, "old new all msg if"},
	"new":             {1, 1, "title folder"},
	"get":             {1, 2, "v dir"},
	"select":          {2, 9, ""},
	"handoff":         {0, 0, "folder include"},
	"refresh":         {2, 2, "approve keep"},
	"impact":          {0, 0, "folder sheet path cell board offset"},
	"summary":         {1, 1, "limit"},
	"changes":         {1, 1, "since limit"},
	"ls":              {0, 0, "q folder archived types"},
	"mv":              {2, -1, ""},
	"archive":         {1, 1, "undo"},
	"log":             {1, 1, ""},
	"restore":         {2, 2, "if"},
	"rm":              {1, 1, "yes"},
	"share":           {1, 1, "access grant revoke"},
	"inbox":           {0, 0, "folder artifact attention reviews limit offset snapshot since"},
	"doc ls":          {3, 3, ""},
	"doc get":         {3, 3, ""},
	"doc set":         {4, 4, "if"},
	"doc update":      {4, 4, "if"},
	"doc rm":          {3, 3, "if"},
	"doc load":        {4, 4, ""},
	"export":          {1, 1, "dir approve"},
	"backlinks":       {1, 1, "offset"},
	"site export":     {2, 2, "dir v"},
	"site github":     {2, 2, "repo branch cname v"},
	"chat ls":         {2, 2, ""},
	"chat reply":      {4, 4, ""},
	"comment ls":      {2, 2, ""},
	"comment add":     {3, 3, "on"},
	"comment reply":   {4, 4, ""},
	"comment resolve": {3, 3, ""},
	"comment send":    {3, 3, ""},
	"events":          {0, 0, "a since"},
	"node":            {0, 0, "project"},
	"backup":          {0, -1, ""},
	"doctor":          {0, 0, ""},
	"skill":           {0, 1, ""},
}

func parse(cmd string, args []string) ([]string, map[string][]string, error) {
	var pos []string
	fl := map[string][]string{}
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(a, "--") {
			pos = append(pos, a)
			continue
		}
		k, v, eq := strings.Cut(a[2:], "=")
		if slices.Contains(switches, k) {
			if eq {
				return nil, nil, fmt.Errorf("--%s takes no value. Omit it to leave it off", k)
			}
		} else if !eq {
			if i+1 >= len(args) || strings.HasPrefix(args[i+1], "--") {
				return nil, nil, fmt.Errorf("missing value for %s option --%s", cmd, k)
			}
			i++
			v = args[i]
		}
		fl[k] = append(fl[k], v)
	}
	return pos, fl, checkOptions(cmd, pos, fl)
}

func checkOptions(cmd string, pos []string, fl map[string][]string) error {
	// Each review operation validates its own positional arguments and options.
	if cmd == "review" {
		return nil
	}
	key := cmd
	if slices.Contains([]string{"doc", "site", "comment", "chat"}, cmd) && len(pos) > 0 {
		key += " " + pos[0]
	}
	spec, ok := commands[key]
	if !ok {
		return fmt.Errorf("unknown command %q. Run canvi help for usage", key)
	}
	if len(pos) < spec.min || spec.max >= 0 && len(pos) > spec.max {
		return fmt.Errorf("unexpected number of arguments to %s. Run canvi help for usage", key)
	}
	allowed := strings.Fields(spec.options)
	for k, values := range fl {
		if !slices.Contains(allowed, k) {
			return fmt.Errorf("unknown %s option --%s", key, k)
		}
		if len(values) > 1 && !slices.Contains([]string{"file", "copy", "rm", "grant", "revoke", "include"}, k) {
			return fmt.Errorf("repeated %s option --%s", key, k)
		}
		for _, v := range values {
			if strings.TrimSpace(v) == "" && !slices.Contains(switches, k) && !slices.Contains([]string{"new", "old", "folder", "title", "q", "msg", "caps"}, k) {
				return fmt.Errorf("empty %s option --%s", key, k)
			}
		}
		if k == "if" || k == "offset" || k == "v" || k == "limit" {
			n, err := strconv.Atoi(values[0])
			if err != nil || n < 0 || (k == "v" || k == "limit") && n == 0 {
				return fmt.Errorf("invalid number for --%s", k)
			}
		}
	}
	switch cmd {
	case "publish":
		if fl["id"] == nil && (fl["if"] != nil || fl["force"] != nil) {
			return fmt.Errorf("--if and --force require --id")
		}
		if fl["if"] != nil && fl["force"] != nil {
			return fmt.Errorf("choose either --if or --force")
		}
		if fl["id"] != nil && !nameRe.MatchString(first(fl, "id")) {
			return fmt.Errorf("invalid artifact ID")
		}
	case "edit":
		if fl["old"] == nil || fl["new"] == nil {
			return fmt.Errorf("edit requires both --old and --new. Use --new '' to remove text")
		}
	case "get":
		if len(pos) > 1 && fl["dir"] != nil {
			return fmt.Errorf("choose either a file or --dir")
		}
	case "restore":
		if n, err := strconv.Atoi(pos[1]); err != nil || n <= 0 {
			return fmt.Errorf("restore requires a positive version")
		}
	case "share":
		seen := map[string]bool{}
		for _, opt := range []string{"grant", "revoke"} {
			for _, value := range fl[opt] {
				who, role, hasRole := strings.Cut(value, "=")
				if who == "" || who != strings.TrimSpace(who) || (opt == "grant") != hasRole || hasRole && role == "" || seen[who] {
					return fmt.Errorf("specify each login once, with --grant login=role or --revoke login")
				}
				seen[who] = true
			}
		}
	case "refresh":
		if fl["keep"] != nil && fl["approve"] == nil {
			return fmt.Errorf("--keep requires --approve")
		}
	}
	return nil
}
