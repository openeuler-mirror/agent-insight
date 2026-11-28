// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func startShell(command, workdir string, log *os.File) *exec.Cmd {
	interpreter := "/bin/sh"
	if _, err := os.Stat("/bin/bash"); err == nil {
		interpreter = "/bin/bash"
	}
	cmd := exec.Command(interpreter, "-c", command)
	cmd.Dir = workdir
	cmd.Stdout = log
	cmd.Stderr = log
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd
}

func waitShell(cmd *exec.Cmd, timeout time.Duration) (exit int, signal string, timedOut bool, err error) {
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	if timeout > 0 {
		timer := time.NewTimer(timeout)
		defer timer.Stop()
		select {
		case err = <-done:
		case <-timer.C:
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			<-done
			return 124, "SIGKILL", true, nil
		}
	} else {
		err = <-done
	}
	if err == nil {
		return 0, "", false, nil
	}
	var failure *exec.ExitError
	if !errors.As(err, &failure) {
		return 0, "", false, err
	}
	status := failure.Sys().(syscall.WaitStatus)
	if status.Signaled() {
		sig := status.Signal()
		names := map[syscall.Signal]string{syscall.SIGKILL: "SIGKILL", syscall.SIGTERM: "SIGTERM", syscall.SIGINT: "SIGINT", syscall.SIGHUP: "SIGHUP", syscall.SIGQUIT: "SIGQUIT", syscall.SIGPIPE: "SIGPIPE", syscall.SIGABRT: "SIGABRT", syscall.SIGSEGV: "SIGSEGV"}
		label := names[sig]
		if label == "" {
			label = sig.String()
		}
		return -int(sig), label, false, nil
	}
	return failure.ExitCode(), "", false, nil
}

func shell(a request) (object, error) {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	id[6] = (id[6] & 15) | 64
	id[8] = (id[8] & 63) | 128
	encoded := hex.EncodeToString(id[:])
	name := encoded[:8] + "-" + encoded[8:12] + "-" + encoded[12:16] + "-" + encoded[16:20] + "-" + encoded[20:]
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	file := filepath.Join(filepath.Dir(exe), name+".log")
	log, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	defer log.Close()
	result := object{"exit": 0, "signal": "", "shellID": name, "truncated": false, "timeout": false, "output": "", "status": "running"}
	timeout := time.Duration(a.Timeout) * time.Millisecond
	if a.Background {
		if timeout > 0 {
			cmd := exec.Command(exe, "--background-shell", strconv.Itoa(a.Timeout), a.Workdir, a.Command)
			cmd.Stdout, cmd.Stderr = log, log
			cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
			if err := cmd.Start(); err != nil {
				return nil, err
			}
			if err := cmd.Process.Release(); err != nil {
				return nil, err
			}
		} else {
			cmd := startShell(a.Command, a.Workdir, log)
			if err := cmd.Start(); err != nil {
				return nil, err
			}
			if err := cmd.Process.Release(); err != nil {
				return nil, err
			}
		}
		return object{"output": result, "content": fmt.Sprintf("Shell %s started. Output: %s", name, file)}, nil
	}
	if timeout <= 0 {
		timeout = 120 * time.Second
	}
	cmd := startShell(a.Command, a.Workdir, log)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	exit, signal, timedOut, err := waitShell(cmd, timeout)
	if err != nil {
		return nil, err
	}
	size, err := log.Seek(0, io.SeekEnd)
	if err != nil {
		return nil, err
	}
	if _, err = log.Seek(max(0, size-32000), io.SeekStart); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(log, 32000))
	if err != nil {
		return nil, err
	}
	output := strings.ToValidUTF8(string(data), "�")
	result["exit"], result["signal"], result["timeout"], result["output"], result["status"] = exit, signal, timedOut, output, "completed"
	result["truncated"] = size > 32000
	content := fmt.Sprintf("%s\nExit status: %d", output, exit)
	if size > 32000 {
		content += "\nFull output: " + file
	}
	return object{"output": result, "content": content}, nil
}

func backgroundShell() int {
	timeout, err := strconv.Atoi(os.Args[2])
	if err != nil || timeout <= 0 {
		return 1
	}
	cmd := startShell(os.Args[4], os.Args[3], os.Stdout)
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	exit, _, _, err := waitShell(cmd, time.Duration(timeout)*time.Millisecond)
	if err != nil {
		return 1
	}
	return exit
}
