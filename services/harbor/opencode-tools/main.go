// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

type object = map[string]any
type request struct {
	Path, Content, Pattern, Include, OldString, NewString, PatchText, Command, Workdir string
	ReplaceAll, Hidden, Literal, Background                                            bool
	CaseSensitive                                                                      *bool
	Offset, Limit, Timeout                                                             int
}

func run(tool string, a request) (object, error) {
	path, err := filepath.Abs(a.Path)
	if err != nil {
		return nil, err
	}
	switch tool {
	case "read":
		return read(path, a)
	case "write":
		_, err := os.Stat(path)
		existed := err == nil
		if err := write(path, a.Content); err != nil {
			return nil, err
		}
		return object{"content": "Wrote " + path, "output": object{"operation": "write", "resource": a.Path, "target": path, "existed": existed}}, nil
	case "edit":
		return edit(path, a)
	case "patch":
		return patch(a.PatchText)
	case "glob", "grep":
		return search(tool, path, a)
	case "shell":
		return shell(a)
	default:
		return nil, fmt.Errorf("unknown tool %q", tool)
	}
}
func write(path, content string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0777); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(content), 0666)
}
func textFile(path string) (string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(b) {
		return "", errors.New("file is not UTF-8 text")
	}
	return string(b), nil
}
func read(path string, a request) (object, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if a.Offset == 0 {
		a.Offset = 1
	}
	if a.Limit == 0 {
		a.Limit = 2000
	}
	if a.Offset < 1 || a.Limit < 1 {
		return nil, errors.New("offset and limit must be positive")
	}
	if info.IsDir() {
		entries, err := os.ReadDir(path)
		if err != nil {
			return nil, err
		}
		out := []object{}
		names := []string{}
		start := min(a.Offset-1, len(entries))
		end := start + min(a.Limit, len(entries)-start)
		for _, e := range entries[start:end] {
			kind, name := "file", e.Name()
			if e.Type()&os.ModeSymlink != 0 {
				kind = "symlink"
			} else if e.IsDir() {
				kind = "directory"
				name += "/"
			}
			names = append(names, name)
			out = append(out, object{"type": kind, "path": e.Name()})
		}
		page := object{"type": "list-page", "entries": out, "truncated": end < len(entries)}
		if end < len(entries) {
			page["next"] = end + 1
		}
		content := strings.Join(names, "\n")
		if content == "" {
			content = "Directory is empty"
		}
		return object{"output": page, "content": content}, nil
	}
	typ, _, _ := mime.ParseMediaType(mime.TypeByExtension(strings.ToLower(filepath.Ext(path))))
	switch strings.ToLower(filepath.Ext(path)) {
	case ".pdf":
		typ = "application/pdf"
	case ".png":
		typ = "image/png"
	case ".jpg", ".jpeg":
		typ = "image/jpeg"
	case ".webp":
		typ = "image/webp"
	case ".gif":
		typ = "image/gif"
	}
	switch typ {
	case "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp":
		if info.Size() > 20<<20 {
			return nil, errors.New("file exceeds media limit")
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		data := base64.StdEncoding.EncodeToString(b)
		media := object{"type": "file", "uri": "data:" + typ + ";base64," + data, "mime": typ, "name": filepath.Base(path)}
		out := object{"encoding": "base64", "content": data}
		for k, v := range media {
			out[k] = v
		}
		return object{"content": []object{media}, "output": out}, nil
	}
	if typ == "" {
		typ = "text/plain"
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	reader := bufio.NewReader(f)
	rows := []string{}
	size, next := 0, 0
	content := new(strings.Builder)
	fmt.Fprintf(content, "<path>%s</path>\n", path)
	for n := 1; ; n++ {
		raw, e := reader.ReadString('\n')
		if e != nil && e != io.EOF {
			return nil, e
		}
		if raw == "" && e == io.EOF {
			break
		}
		if n < a.Offset {
			continue
		}
		if n == 1 {
			raw = strings.TrimPrefix(raw, "\uFEFF")
		}
		if strings.ContainsRune(raw, 0) || !utf8.ValidString(raw) {
			return nil, errors.New("cannot read binary file as text")
		}
		line := []rune(strings.TrimRight(raw, "\r\n"))
		txt := string(line[:min(len(line), 2000)])
		size += len(txt) + 1
		if len(rows) >= a.Limit || size > 50*1024 {
			next = n
			break
		}
		if len(rows) > 0 {
			content.WriteByte('\n')
		}
		fmt.Fprintf(content, "%d: %s", n, txt)
		rows = append(rows, txt)
	}
	page := object{"type": "text-page", "content": strings.Join(rows, "\n"), "mime": typ, "offset": a.Offset, "truncated": next != 0}
	if next != 0 {
		page["next"] = next
		fmt.Fprintf(content, "\nContinue reading at offset %d.", next)
	}
	return object{"output": page, "content": content.String()}, nil
}
func invoke() (object, error) {
	if len(os.Args) < 2 {
		return nil, errors.New("missing tool name")
	}
	input := os.Stdin
	if len(os.Args) > 2 {
		f, err := os.Open(os.Args[2])
		if err != nil {
			return nil, err
		}
		defer f.Close()
		defer os.Remove(os.Args[2])
		input = f
	}
	var a request
	if err := json.NewDecoder(input).Decode(&a); err != nil {
		return nil, err
	}
	return run(os.Args[1], a)
}
func main() {
	if len(os.Args) == 5 && os.Args[1] == "--background-shell" {
		os.Exit(backgroundShell())
	}
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println("insight-tools/1")
		return
	}
	res, err := invoke()
	out := object{"ok": true, "result": res}
	if err != nil {
		out = object{"ok": false, "text": err.Error()}
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		os.Exit(1)
	}
}
