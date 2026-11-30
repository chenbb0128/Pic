package vagaga

import (
	"encoding/json"
	"testing"
)

func TestWebTemplateDraftValidation(t *testing.T) {
	base := webTemplate{Code: "A14", Name: "新模板", Width: 144, Height: 210, DPI: 600,
		Layout: json.RawMessage(`{"template":{"w":1440,"h":2100,"slots":[{"x":1,"y":2,"w":3,"h":4}]},"states":[{"clip":false}]}`)}
	for _, tc := range []struct {
		name string
		edit func(*webTemplate)
	}{
		{"built-in code", func(d *webTemplate) { d.Code = "A13" }},
		{"wrong DPI", func(d *webTemplate) { d.DPI = 72 }},
		{"missing state", func(d *webTemplate) {
			d.Layout = json.RawMessage(`{"template":{"w":1,"h":1,"slots":[{}]},"states":[]}`)
		}},
		{"customer photos", func(d *webTemplate) {
			d.Layout = json.RawMessage(`{"template":{"w":1440,"h":2100,"slots":[{"x":1,"y":2,"w":3,"h":4}]},"states":[{}],"photos":["customer.png"]}`)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			draft := base
			tc.edit(&draft)
			if draft.valid(false) {
				t.Fatal("accepted invalid draft")
			}
		})
	}
	if !base.valid(false) {
		t.Fatal("rejected compatible PC layout")
	}
}
