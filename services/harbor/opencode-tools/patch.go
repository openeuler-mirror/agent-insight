// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/pmezard/go-difflib/difflib"
)

func preview(path, before, after, status string) object {
	a, b := strings.SplitAfter(before, "\n"), strings.SplitAfter(after, "\n")
	if a[len(a)-1] == "" {
		a = a[:len(a)-1]
	}
	if b[len(b)-1] == "" {
		b = b[:len(b)-1]
	}
	patch, _ := difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: a, B: b, Context: 3})
	add, del := 0, 0
	for _, op := range difflib.NewMatcher(a, b).GetOpCodes() {
		if op.Tag != 'e' {
			del += op.I2 - op.I1
			add += op.J2 - op.J1
		}
	}
	out := object{"file": path, "patch": patch, "status": status, "additions": add, "deletions": del}
	if r := []rune(patch); len(r) > 16000 {
		out["patch"] = string(r[:16000])
		out["more"] = true
	}
	return out
}
func edit(path string, a request) (object, error) {
	before, err := textFile(path)
	if err != nil {
		return nil, err
	}
	count := strings.Count(before, a.OldString)
	if a.OldString == "" || a.OldString == a.NewString || count == 0 || count != 1 && !a.ReplaceAll {
		return nil, fmt.Errorf("expected distinct strings and a unique match, found %d at %s", count, path)
	}
	after := strings.ReplaceAll(before, a.OldString, a.NewString)
	if err = write(path, after); err != nil {
		return nil, err
	}
	return object{"output": object{"files": []object{preview(path, before, after, "modified")}, "replacements": count}, "content": fmt.Sprintf("Edited %s (%d replacements)", path, count)}, nil
}
func linesOf(text string) []string {
	if text == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(strings.ReplaceAll(text, "\r\n", "\n"), "\n"), "\n")
}
func joined(lines []string) string {
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, "\n") + "\n"
}
func hunks(before string, body []string) (string, error) {
	lines := linesOf(before)
	cursor := 0
	for len(body) > 0 {
		header := body[0]
		body = body[1:]
		if !strings.HasPrefix(header, "@@") {
			return "", errors.New("expected patch hunk")
		}
		if anchor := strings.TrimSpace(header[2:]); anchor != "" {
			i := slices.Index(lines[cursor:], anchor)
			if i < 0 {
				return "", errors.New("patch anchor not found")
			}
			cursor += i + 1
		}
		var old, newLines []string
		for len(body) > 0 && !strings.HasPrefix(body[0], "@@") && body[0] != "*** End of File" {
			line := body[0]
			body = body[1:]
			if line == "" || !strings.ContainsRune(" +-", rune(line[0])) {
				return "", errors.New("invalid patch hunk line")
			}
			if line[0] != '+' {
				old = append(old, line[1:])
			}
			if line[0] != '-' {
				newLines = append(newLines, line[1:])
			}
		}
		start := cursor
		if len(body) > 0 && body[0] == "*** End of File" {
			start = len(lines) - len(old)
			body = body[1:]
		}
		if start < cursor {
			return "", errors.New("patch context not found")
		}
		for start+len(old) <= len(lines) && !slices.Equal(lines[start:start+len(old)], old) {
			start++
		}
		if start+len(old) > len(lines) {
			return "", errors.New("patch context not found")
		}
		lines = slices.Replace(lines, start, start+len(old), newLines...)
		cursor = start + len(newLines)
	}
	return joined(lines), nil
}

type change struct{ op, source, target, before, after, status string }

func patch(text string) (object, error) {
	lines := linesOf(strings.Trim(strings.ReplaceAll(text, "\r\n", "\n"), "\n"))
	if len(lines) < 3 || lines[0] != "*** Begin Patch" || lines[len(lines)-1] != "*** End Patch" {
		return nil, errors.New("invalid OpenCode patch")
	}
	body := lines[1 : len(lines)-1]
	var changes []change
	seen := map[string]bool{}
	for len(body) > 0 {
		header := body[0]
		body = body[1:]
		op, src, ok := strings.Cut(strings.TrimPrefix(header, "*** "), " File: ")
		if !strings.HasPrefix(header, "*** ") || !ok || src == "" {
			return nil, errors.New("invalid patch file header")
		}
		source, err := filepath.Abs(src)
		if err != nil {
			return nil, err
		}
		c := change{op: strings.ToLower(op), source: source, target: source}
		if len(body) > 0 && strings.HasPrefix(body[0], "*** Move to: ") {
			if c.op != "update" {
				return nil, errors.New("only update may move a file")
			}
			c.target, err = filepath.Abs(strings.TrimPrefix(body[0], "*** Move to: "))
			if err != nil {
				return nil, err
			}
			body = body[1:]
		}
		if seen[source] || seen[c.target] {
			return nil, errors.New("duplicate patch path")
		}
		seen[source] = true
		seen[c.target] = true
		n := 0
		for n < len(body) && (!strings.HasPrefix(body[n], "*** ") || body[n] == "*** End of File") {
			n++
		}
		chunk := body[:n]
		body = body[n:]
		if c.op != "add" {
			c.before, err = textFile(source)
			if err != nil {
				return nil, err
			}
		}
		switch c.op {
		case "add":
			c.status = "added"
			var content []string
			for _, line := range chunk {
				if !strings.HasPrefix(line, "+") {
					return nil, errors.New("invalid added file contents")
				}
				content = append(content, line[1:])
			}
			c.after = joined(content)
		case "update":
			c.status = "modified"
			c.after, err = hunks(c.before, chunk)
			if err != nil {
				return nil, err
			}
		case "delete":
			c.status = "deleted"
			if len(chunk) != 0 {
				return nil, errors.New("unexpected delete body")
			}
		default:
			return nil, errors.New("invalid patch operation")
		}
		changes = append(changes, c)
	}
	var files, applied []object
	var descriptions []string
	for _, c := range changes {
		if c.op != "delete" {
			if err := write(c.target, c.after); err != nil {
				return nil, err
			}
		}
		if c.op == "delete" || c.target != c.source {
			if err := os.Remove(c.source); err != nil {
				return nil, err
			}
		}
		applied = append(applied, object{"type": c.op, "resource": c.source, "target": c.target})
		files = append(files, preview(c.target, c.before, c.after, c.status))
		descriptions = append(descriptions, c.op+": "+c.target)
	}
	return object{"content": strings.Join(descriptions, "\n"), "output": object{"applied": applied, "files": files}}, nil
}
