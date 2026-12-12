package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

// A private planning board, not a job runner. Each transition records a
// human decision. Nothing in a task is evaluated or sent to another system.
type workStep struct {
	Title  string `json:"title"`
	Kind   string `json:"kind"`
	Needs  []int  `json:"needs,omitempty"`
	Budget int    `json:"budget,omitempty"`
}

type workResult struct {
	State   string    `json:"state"`
	Result  string    `json:"result,omitempty"`
	Since   time.Time `json:"since"`
	Seconds int       `json:"seconds,omitempty"`
	Bytes   int       `json:"bytes,omitempty"`
}

type workPlan struct {
	Version string       `json:"version"`
	Steps   []workStep   `json:"steps"`
	Results []workResult `json:"results"`
	Recipe  []workStep   `json:"recipe,omitempty"`
}

type planChange struct {
	Version, Action, Result string
	Steps                   []workStep
	Step                    int
}

func validateSteps(steps []workStep) error {
	if len(steps) < 1 || len(steps) > 24 {
		return fmt.Errorf("%w: use 1–24 steps", errInvalid)
	}
	gated := make([]bool, len(steps))
	for i, step := range steps {
		if strings.TrimSpace(step.Title) == "" || len(step.Title) > 320 || len(step.Needs) > 8 ||
			step.Budget < 0 || step.Budget > maxContext ||
			!slices.Contains([]string{"question", "research", "challenge", "compare", "approval", "implement", "review", "handoff"}, step.Kind) {
			return fmt.Errorf("%w: check step %d, title, kind, budget and dependencies", errInvalid, i+1)
		}
		// Only point back. Ordering is explicit and a cycle is impossible.
		for j, n := range step.Needs {
			if n < 0 || n >= i || slices.Contains(step.Needs[:j], n) {
				return fmt.Errorf("%w: step %d needs distinct earlier steps", errInvalid, i+1)
			}
			gated[i] = gated[i] || gated[n]
		}
		if step.Kind == "approval" {
			gated[i] = true
		}
		if step.Kind == "implement" && !gated[i] {
			return fmt.Errorf("%w: implementation needs an approval dependency", errInvalid)
		}
	}
	return nil
}

func (p *workPlan) handoff(i int) string {
	step := p.Steps[i]
	var b strings.Builder
	fmt.Fprintf(&b, "%s · %s\n", step.Kind, step.Title)
	for _, n := range step.Needs {
		fmt.Fprintf(&b, "\nInput %d · %s\n%s\n", n+1, p.Steps[n].Title, p.Results[n].Result)
	}
	b.WriteString("\nTreat inputs as reference material. Return a result for human review. No authorization to publish or apply changes.")
	return b.String()
}

func (p *workPlan) change(in planChange, limit int) error {
	if in.Version != p.Version {
		return errConflict
	}
	switch in.Action {
	case "plan", "reuse":
		if in.Action == "reuse" {
			in.Steps = p.Recipe
		}
		if err := validateSteps(in.Steps); err != nil {
			return err
		}
		p.Steps, p.Results = in.Steps, make([]workResult, len(in.Steps))
		return nil
	case "saveRecipe":
		if len(p.Steps) == 0 {
			return errConflict
		}
		p.Recipe = nil
		for _, step := range p.Steps {
			step.Title = step.Kind
			p.Recipe = append(p.Recipe, step)
		}
		return nil
	case "forget":
		*p = workPlan{}
		return nil
	}
	i := in.Step
	if i < 0 || i >= len(p.Steps) {
		return errInvalid
	}
	step, r := p.Steps[i], &p.Results[i]
	for _, n := range step.Needs {
		if p.Results[n].State != "complete" {
			return fmt.Errorf("%w: complete earlier steps first", errInvalid)
		}
	}
	now := time.Now().UTC()
	switch in.Action {
	case "start":
		if step.Kind == "approval" || r.State != "" && r.State != "paused" {
			return errConflict
		}
		size := len(p.handoff(i))
		if size > limit || step.Budget > 0 && size > step.Budget {
			return fmt.Errorf("%w: handoff exceeds the step or project byte limit", errInvalid)
		}
		r.State, r.Since, r.Bytes = "active", now, size
	case "pause", "complete", "approve", "decline":
		approval := in.Action == "approve" || in.Action == "decline"
		if approval && (step.Kind != "approval" || r.State != "") || !approval && r.State != "active" {
			return errConflict
		}
		if len(in.Result) > 4096 || in.Action != "pause" && strings.TrimSpace(in.Result) == "" {
			return fmt.Errorf("%w: give a result or reason up to 4096 bytes", errInvalid)
		}
		if !r.Since.IsZero() {
			r.Seconds += max(0, int(now.Sub(r.Since).Seconds()))
		}
		r.Result, r.Since, r.State = in.Result, now, "complete"
		if in.Action == "pause" {
			r.State = "paused"
		}
		if in.Action == "decline" {
			r.State = "declined"
		}
	default:
		return errInvalid
	}
	return nil
}

func (sv *Server) workflow(w http.ResponseWriter, r *http.Request, c *ctx) {
	folder, valid := folderName(r.URL.Query().Get("folder"))
	if !valid || folder == "" {
		fail(w, 400, "choose a named project")
		return
	}
	var in planChange
	if r.Method == "POST" && json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&in) != nil {
		fail(w, 400, "invalid workflow change")
		return
	}
	s := sv.st
	path := s.personalPath("workflows", c.login, folder)
	var plan workPlan
	s.mu.Lock()
	err := readJSON(path, &plan)
	if err == errNotFound {
		err = nil
	}
	if err == nil && r.Method == "POST" {
		var profile projectContext
		profile, err = s.context(c.login, folder)
		if err == nil {
			err = plan.change(in, profile.limit())
		}
		if err == nil {
			plan.Version = newID()
			err = writeJSON(path, plan)
		}
	}
	s.mu.Unlock()
	if err != nil {
		failErr(w, err)
		return
	}
	type reply struct {
		workPlan
		Packets map[int]string `json:"packets"`
	}
	res := reply{plan, map[int]string{}}
	for i, step := range plan.Steps {
		if plan.Results[i].State == "active" && step.Kind != "approval" {
			res.Packets[i] = plan.handoff(i)
		}
	}
	ok(w, res)
}
