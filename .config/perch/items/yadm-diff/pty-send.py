#!/usr/bin/env python3
"""Write stdin bytes non-blockingly to an active pty-run.py FIFO."""
import os
import sys


def main() -> int:
    if len(sys.argv) < 2:
        return 2
    fifo_path = sys.argv[1]
    data = sys.stdin.buffer.read()
    try:
        fd = os.open(fifo_path, os.O_WRONLY | os.O_NONBLOCK)
    except OSError as exc:
        sys.stderr.write(f"no active input pipe: {exc}\n")
        return 1
    try:
        view = memoryview(data)
        offset = 0
        while offset < len(view):
            n = os.write(fd, view[offset:])
            if n <= 0:
                break
            offset += n
    finally:
        os.close(fd)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
