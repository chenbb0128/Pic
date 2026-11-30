package vagaga

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"
)

type webTemplate struct {
	ID       string          `json:"id"`
	Code     string          `json:"code"`
	Name     string          `json:"name"`
	Width    float64         `json:"width"`
	Height   float64         `json:"height"`
	DPI      int             `json:"dpi"`
	Enabled  bool            `json:"enabled"`
	Version  int64           `json:"version"`
	Layout   json.RawMessage `json:"layout,omitempty"`
	imageRev string
}

var webTemplateCode = regexp.MustCompile(`^A[0-9]{2,11}$`)

func (d webTemplate) valid(updating bool) bool {
	if !webTemplateCode.MatchString(d.Code) || d.Name != strings.TrimSpace(d.Name) || d.Name == "" || utf8.RuneCountInString(d.Name) > 80 ||
		d.Width < 20 || d.Width > 1000 || d.Height < 20 || d.Height > 1000 ||
		(d.DPI != 150 && d.DPI != 300 && d.DPI != 500 && d.DPI != 600) {
		return false
	}
	if !updating && (d.Version != 0 || (len(d.Code) == 3 && d.Code >= "A01" && d.Code <= "A13")) || updating && d.Version <= 0 {
		return false
	}
	var layout struct {
		Template struct {
			W, H   float64
			Slots  []struct{ X, Y, W, H *float64 }
			Custom bool
		} `json:"template"`
		States     []json.RawMessage `json:"states"`
		CustomRows []json.RawMessage `json:"customRows"`
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(d.Layout, &fields) != nil || json.Unmarshal(d.Layout, &layout) != nil {
		return false
	}
	for key := range fields {
		if key != "template" && key != "states" && key != "customRows" {
			return false
		}
	}
	var template map[string]json.RawMessage
	if json.Unmarshal(fields["template"], &template) != nil || template["image"] != nil || template["text"] != nil {
		return false
	}
	t := layout.Template
	if t.W < 1 || t.H < 1 || t.W*t.H > 40e6 || len(t.Slots) == 0 || len(t.Slots) > 1000 || len(t.Slots) != len(layout.States) ||
		(t.Custom && (len(layout.CustomRows) < 1 || len(layout.CustomRows) > 20)) {
		return false
	}
	for i, slot := range t.Slots {
		var state map[string]json.RawMessage
		if slot.X == nil || slot.Y == nil || slot.W == nil || slot.H == nil || *slot.W <= 0 || *slot.H <= 0 ||
			json.Unmarshal(layout.States[i], &state) != nil || state == nil || state["motif"] != nil || state["image"] != nil {
			return false
		}
		var background map[string]json.RawMessage
		if bg := state["background"]; bg != nil && (json.Unmarshal(bg, &background) != nil || background["image"] != nil) {
			return false
		}
	}
	return true
}
