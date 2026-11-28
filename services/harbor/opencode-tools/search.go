// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dlclark/regexp2"
)

var globToken = regexp.MustCompile(`\*\*/|\*\*|\*|\?|\[[^\]]+\]`)
var brace = regexp.MustCompile(`\{([^{}]+,[^{}]+)\}`)

func compileGlobs(pattern string) ([]*regexp.Regexp, error) {
	if indexes := brace.FindStringSubmatchIndex(pattern); indexes != nil {
		var patterns []*regexp.Regexp
		for _, value := range strings.Split(pattern[indexes[2]:indexes[3]], ",") {
			expanded, err := compileGlobs(pattern[:indexes[0]] + value + pattern[indexes[1]:])
			if err != nil {
				return nil, err
			}
			patterns = append(patterns, expanded...)
			if len(patterns) > 1024 {
				return nil, errors.New("too many glob alternatives")
			}
		}
		return patterns, nil
	}
	var expression strings.Builder
	expression.WriteString("^")
	position := 0
	for _, span := range globToken.FindAllStringIndex(pattern, -1) {
		expression.WriteString(regexp.QuoteMeta(pattern[position:span[0]]))
		token := pattern[span[0]:span[1]]
		switch token {
		case "**/":
			expression.WriteString("(?:.*/)?")
		case "**":
			expression.WriteString(".*")
		case "*":
			expression.WriteString("[^/]*")
		case "?":
			expression.WriteString("[^/]")
		default:
			expression.WriteString(token)
		}
		position = span[1]
	}
	expression.WriteString(regexp.QuoteMeta(pattern[position:]))
	expression.WriteString("$")
	compiled, err := regexp.Compile(expression.String())
	if err != nil {
		return nil, err
	}
	return []*regexp.Regexp{compiled}, nil
}

func matchesGlob(patterns []*regexp.Regexp, path string) bool {
	for _, p := range patterns {
		if p.MatchString(path) {
			return true
		}
	}
	return false
}

func walk(root string, hidden bool, visit func(string) error) error {
	info, err := os.Stat(root)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return visit(root)
	}
	var descend func(string) error
	descend = func(folder string) error {
		entries, err := os.ReadDir(folder)
		if err != nil {
			return nil
		}
		var dirs, files []string
		for _, entry := range entries {
			name := entry.Name()
			if (!hidden && strings.HasPrefix(name, ".")) || (name == ".git" && entry.IsDir()) {
				continue
			}
			path := filepath.Join(folder, name)
			if entry.IsDir() {
				dirs = append(dirs, path)
			} else {
				files = append(files, path)
			}
		}
		for _, group := range [][]string{dirs, files} {
			for _, path := range group {
				if err := visit(path); err != nil {
					return err
				}
			}
		}
		for _, path := range dirs {
			if err := descend(path); err != nil {
				return err
			}
		}
		return nil
	}
	return descend(root)
}

func entry(path string) object {
	kind := "file"
	if info, err := os.Stat(path); err == nil && info.IsDir() {
		kind = "directory"
	}
	return object{"type": kind, "path": path}
}

func search(tool, root string, a request) (object, error) {
	var globs []*regexp.Regexp
	var matcher *regexp2.Regexp
	var err error
	switch tool {
	case "glob":
		globs, err = compileGlobs(a.Pattern)
	case "grep":
		if a.Include != "" {
			globs, err = compileGlobs(a.Include)
			if err != nil {
				return nil, err
			}
		}
		pattern := a.Pattern
		if a.Literal {
			pattern = regexp2.Escape(pattern)
		}
		options := regexp2.None
		if a.CaseSensitive != nil && !*a.CaseSensitive {
			options = regexp2.IgnoreCase
		}
		matcher, err = regexp2.Compile(pattern, options)
		if err == nil {
			matcher.MatchTimeout = time.Second
		}
	}
	if err != nil {
		return nil, err
	}
	limit := a.Limit
	if limit == 0 {
		limit = 100
	}
	if limit < 0 {
		return nil, errors.New("limit must be positive")
	}
	out := []object{}
	display := []string{}
	err = walk(root, a.Hidden, func(path string) error {
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		if relative == "." {
			relative = filepath.Base(path)
		}
		if matcher == nil {
			if matchesGlob(globs, relative) {
				out = append(out, entry(path))
				display = append(display, path)
			}
		} else if info, err := os.Lstat(path); err == nil && info.Mode().IsRegular() && (len(globs) == 0 || matchesGlob(globs, relative) || matchesGlob(globs, filepath.Base(path))) {
			if err := grepFile(path, matcher, limit-len(out), func(row object, number int, line string) {
				out = append(out, row)
				display = append(display, fmt.Sprintf("%s:%d: %s", path, number, line))
			}); err != nil {
				return err
			}
		}
		if len(out) >= limit {
			return io.EOF
		}
		return nil
	})
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	content := strings.Join(display, "\n")
	if content == "" {
		content = "No matches found"
	}
	return object{"output": out, "content": content}, nil
}

func grepFile(path string, matcher *regexp2.Regexp, limit int, emit func(object, int, string)) error {
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	reader := bufio.NewReader(file)
	offset := 0
	for number := 1; limit > 0; number++ {
		raw, readErr := reader.ReadString('\n')
		if raw == "" || !utf8.ValidString(raw) || strings.ContainsRune(raw, 0) {
			break
		}
		line := strings.TrimRight(raw, "\r\n")
		hits := []object{}
		m, err := matcher.FindStringMatch(line)
		if err != nil {
			return err
		}
		if m != nil {
			positions := []int{}
			for byteOffset := range line {
				positions = append(positions, byteOffset)
			}
			positions = append(positions, len(line))
			for m != nil {
				hits = append(hits, object{"text": m.String(), "start": positions[m.Index], "end": positions[m.Index+m.Length]})
				m, err = matcher.FindNextMatch(m)
				if err != nil {
					return err
				}
			}
			emit(object{"entry": entry(path), "line": number, "offset": offset, "text": line, "submatches": hits}, number, line)
			limit--
		}
		if readErr != nil {
			break
		}
		offset += len(raw)
	}
	return nil
}
