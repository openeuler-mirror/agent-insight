"""Limit a Skill subprocess inside the case's shared verifier container."""
import ctypes as c
import os
from pathlib import Path
import resource
import sys


def check_seccomp(code):
    if code < 0:
        raise OSError(-code, "Skill seccomp filter unavailable")


# Docker provides the filesystem boundary for the entire case.
libc = c.CDLL(None, use_errno=True)
if libc.prctl(38, 1, 0, 0, 0) < 0:  # PR_SET_NO_NEW_PRIVS
    raise OSError(c.get_errno(), "Cannot set no_new_privs")

sec = c.CDLL("libseccomp.so.2")
sec.seccomp_init.restype = c.c_void_p
ctx = c.c_void_p(sec.seccomp_init(0x7fff0000))
if not ctx:
    raise RuntimeError("seccomp unavailable")
for name in ("socket", "socketpair", "connect", "ptrace", "kill", "tkill", "tgkill",
             "pidfd_send_signal", "pidfd_getfd", "process_vm_readv", "process_vm_writev",
             "setsid", "setpgid", "unshare", "mount", "io_uring_setup", "bpf",
             "rt_sigqueueinfo", "rt_tgsigqueueinfo", "keyctl", "open_by_handle_at"):
    number = sec.seccomp_syscall_resolve_name(name.encode())
    if number >= 0:
        check_seccomp(sec.seccomp_rule_add(ctx, 0x50001, number, 0))
check_seccomp(sec.seccomp_load(ctx))
resource.setrlimit(resource.RLIMIT_CPU, (20, 20))
resource.setrlimit(resource.RLIMIT_FSIZE, (8388608, 8388608))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
command, script = sys.argv[1:]
os.environ["TMPDIR"] = str(Path("work").absolute())
# Node initializes OpenSSL on startup, even for an offline script.
os.environ["OPENSSL_CONF"] = "/dev/null"
os.chdir("bundle")
os.execvp(command, [command, script])
