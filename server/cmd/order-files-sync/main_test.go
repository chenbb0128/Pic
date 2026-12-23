package main

import "testing"

func TestParseFilePathAndKey(t *testing.T) {
	meta, ok := parseFilePath(`C:\Users\user\Desktop\自动生图存图\2026-12-23\261222-467958505110508_第二版_最终打印图.png`)
	if !ok {
		t.Fatal("expected valid parse")
	}
	if meta.OrderNumber != "261222-467958505110508" || meta.Kind != "final" || meta.VersionNo != 2 || meta.VersionLabel != "第二版" || meta.BatchDate != "2026-12-23" {
		t.Fatalf("unexpected meta: %+v", meta)
	}
	key := buildObjectKey(meta.OrderNumber, "0123456789abcdef0000000000000000", meta.Kind, meta.VersionNo, meta.Ext)
	if key != "order-files/261222-467958505110508/0123456789abcdef_final_v2.png" {
		t.Fatalf("unexpected key: %s", key)
	}
}
