#!/usr/bin/env python3
"""Run a shell command inside a real macOS PTY with a FIFO for interactive input."""
import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios


def set_winsize(fd: int, rows: int = 24, cols: int = 80) -> None:
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass


def write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    offset = 0
    while offset < len(view):
        try:
            n = os.write(fd, view[offset:])
            if n <= 0:
                break
            offset += n
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EINTR):
                select.select([], [fd], [], 0.05)
                continue
            break


def main() -> int:
    if len(sys.argv) < 3:
        sys.stderr.write("usage: pty-run.py <fifo-path> <cmd>\n")
        return 2

    fifo_path = sys.argv[1]
    cmd = sys.argv[2]

    os.makedirs(os.path.dirname(fifo_path), exist_ok=True)
    try:
        os.unlink(fifo_path)
    except FileNotFoundError:
        pass
    os.mkfifo(fifo_path, 0o600)
    fifo_inode = os.stat(fifo_path).st_ino
    fifo_fd = os.open(fifo_path, os.O_RDWR | os.O_NONBLOCK)

    pid, master_fd = pty.fork()
    if pid == 0:
        os.close(fifo_fd)
        if not os.environ.get("TERM") or os.environ.get("TERM") == "dumb":
            os.environ["TERM"] = "xterm-256color"
        shell = os.environ.get("SHELL") or "/bin/zsh"
        os.execv(shell, [shell, "-l", "-c", cmd])

    set_winsize(master_fd, rows=24, cols=80)
    flags = fcntl.fcntl(master_fd, fcntl.F_GETFL)
    fcntl.fcntl(master_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

    def forward_signal(signum: int, _frame: object) -> None:
        try:
            os.killpg(pid, signum)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, forward_signal)
    signal.signal(signal.SIGINT, forward_signal)

    status = None
    try:
        while True:
            rlist, _, _ = select.select([master_fd, fifo_fd], [], [], 0.2)
            if fifo_fd in rlist:
                try:
                    data = os.read(fifo_fd, 4096)
                    if data:
                        write_all(master_fd, data)
                except OSError as exc:
                    if exc.errno not in (errno.EAGAIN, errno.EINTR):
                        pass

            if master_fd in rlist:
                try:
                    chunk = os.read(master_fd, 4096)
                except OSError as exc:
                    if exc.errno == errno.EIO:
                        break
                    if exc.errno in (errno.EAGAIN, errno.EINTR):
                        continue
                    break
                if not chunk:
                    break
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()

            if status is None:
                done_pid, st = os.waitpid(pid, os.WNOHANG)
                if done_pid == pid:
                    status = st
                    # Drain any remaining buffered PTY output before exiting.
                    while True:
                        r, _, _ = select.select([master_fd], [], [], 0.05)
                        if not r:
                            break
                        try:
                            chunk = os.read(master_fd, 4096)
                        except OSError:
                            break
                        if not chunk:
                            break
                        sys.stdout.buffer.write(chunk)
                        sys.stdout.buffer.flush()
                    break

        if status is None:
            _, status = os.waitpid(pid, 0)
    finally:
        try:
            os.close(master_fd)
        except OSError:
            pass
        try:
            os.close(fifo_fd)
        except OSError:
            pass
        try:
            if os.stat(fifo_path).st_ino == fifo_inode:
                os.unlink(fifo_path)
        except OSError:
            pass

    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
