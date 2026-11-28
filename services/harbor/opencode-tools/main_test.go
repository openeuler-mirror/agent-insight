// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func executeTool(t *testing.T, name string, input request) object {
	t.Helper()
	result, err := run(name, input)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return result
}

func TestFileTools(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "nested", "marker.txt")
	executeTool(t, "write", request{Path: file, Content: "中文 value.nano\nvalue.nano \n"})
	executeTool(t, "write", request{Path: filepath.Join(root, ".hidden.txt"), Content: "value.nano"})
	globbed := executeTool(t, "glob", request{Path: root, Pattern: "**/*.{txt,md}"})["output"].([]object)
	if len(globbed) != 1 || globbed[0]["path"] != file {
		t.Fatalf("glob: %#v", globbed)
	}
	insensitive := false
	grep := executeTool(t, "grep", request{Path: root, Pattern: "VALUE.NANO", CaseSensitive: &insensitive, Literal: true, Include: "*.txt", Limit: 1})["output"].([]object)
	if len(grep) != 1 {
		t.Fatalf("grep: %#v", grep)
	}
	hit := grep[0]["submatches"].([]object)[0]
	if hit["start"] != 7 || hit["end"] != 17 || hit["text"] != "value.nano" {
		t.Fatalf("UTF-8 byte offsets: %#v", hit)
	}
	page := executeTool(t, "read", request{Path: file, Offset: 2, Limit: 1})["output"].(object)
	if page["content"] != "value.nano " {
		t.Fatalf("read: %#v", page)
	}
	result := executeTool(t, "edit", request{Path: file, OldString: "value.nano", NewString: "updated", ReplaceAll: true})["output"].(object)
	if result["replacements"] != 2 {
		t.Fatalf("edit: %#v", result)
	}
	target := filepath.Join(root, "nested", "changed.txt")
	patch := fmt.Sprintf("*** Begin Patch\n*** Update File: %s\n*** Move to: %s\n@@ 中文 updated\n-updated \n+final\n*** End of File\n*** End Patch", file, target)
	executeTool(t, "patch", request{PatchText: patch})
	content, err := os.ReadFile(target)
	if err != nil || string(content) != "中文 updated\nfinal\n" {
		t.Fatalf("patch: %q %v", content, err)
	}
	if _, err = os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("patch should move source: %v", err)
	}
}

func TestShellUsesTrialWorkdirAndReturnsTimeout(t *testing.T) {
	root := t.TempDir()
	output := executeTool(t, "shell", request{Workdir: root, Command: "printf fixture > marker; exit 7"})["output"].(object)
	if output["exit"] != 7 {
		t.Fatalf("shell exit: %#v", output)
	}
	file, err := os.ReadFile(filepath.Join(root, "marker"))
	if err != nil || string(file) != "fixture" {
		t.Fatalf("shell workdir: %q %v", file, err)
	}
	output = executeTool(t, "shell", request{Workdir: root, Command: "sleep 2", Timeout: 20})["output"].(object)
	if output["timeout"] != true || output["exit"] != 124 || output["signal"] != "SIGKILL" {
		t.Fatalf("shell timeout: %#v", output)
	}
}
