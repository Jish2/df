#!/usr/bin/env python3
"""Reconcile one user's Spotlight Search Privacy list.

Uses the same private CoreServices entry points as System Settings. Only
paths previously recorded in our state file are ever removed, so manually
added Spotlight exclusions are preserved. Run as the user whose Mac needs
the exclusions, not as root.
"""

import argparse
import ctypes
import os
import sys

FRAMEWORK = "/System/Library/Frameworks/CoreServices.framework/CoreServices"
UTF8 = 0x08000100  # kCFStringEncodingUTF8


class ExclusionError(RuntimeError):
    pass


class SearchPrivacy:
    def __init__(self):
        self.cs = ctypes.CDLL(FRAMEWORK)
        self.cf = ctypes.CDLL(
            "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
        )
        self.cs._MDCopyExclusionList.argtypes = []
        self.cs._MDCopyExclusionList.restype = ctypes.c_void_p
        self.cs._MDSetExclusion.argtypes = [ctypes.c_void_p, ctypes.c_uint8]
        self.cs._MDSetExclusion.restype = ctypes.c_int32

        self.cf.CFRelease.argtypes = [ctypes.c_void_p]
        self.cf.CFRelease.restype = None
        self.cf.CFGetTypeID.argtypes = [ctypes.c_void_p]
        self.cf.CFGetTypeID.restype = ctypes.c_ulong
        self.cf.CFArrayGetTypeID.argtypes = []
        self.cf.CFArrayGetTypeID.restype = ctypes.c_ulong
        self.cf.CFArrayGetCount.argtypes = [ctypes.c_void_p]
        self.cf.CFArrayGetCount.restype = ctypes.c_long
        self.cf.CFArrayGetValueAtIndex.argtypes = [ctypes.c_void_p, ctypes.c_long]
        self.cf.CFArrayGetValueAtIndex.restype = ctypes.c_void_p
        self.cf.CFStringCreateWithCString.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.c_uint32,
        ]
        self.cf.CFStringCreateWithCString.restype = ctypes.c_void_p
        self.cf.CFStringGetTypeID.argtypes = []
        self.cf.CFStringGetTypeID.restype = ctypes.c_ulong
        self.cf.CFStringGetCStringPtr.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        self.cf.CFStringGetCStringPtr.restype = ctypes.c_char_p
        self.cf.CFStringGetLength.argtypes = [ctypes.c_void_p]
        self.cf.CFStringGetLength.restype = ctypes.c_long
        self.cf.CFStringGetMaximumSizeForEncoding.argtypes = [
            ctypes.c_long,
            ctypes.c_uint32,
        ]
        self.cf.CFStringGetMaximumSizeForEncoding.restype = ctypes.c_long
        self.cf.CFStringGetCString.argtypes = [
            ctypes.c_void_p,
            ctypes.c_char_p,
            ctypes.c_long,
            ctypes.c_uint32,
        ]
        self.cf.CFStringGetCString.restype = ctypes.c_bool

        self.array_type = self.cf.CFArrayGetTypeID()
        self.string_type = self.cf.CFStringGetTypeID()

    def cfstring(self, text):
        value = self.cf.CFStringCreateWithCString(None, text.encode("utf-8"), UTF8)
        if not value:
            raise ExclusionError(f"could not create CFString for {text}")
        return value

    def list(self):
        array = self.cs._MDCopyExclusionList()
        if not array:
            raise ExclusionError("_MDCopyExclusionList returned NULL")
        try:
            if self.cf.CFGetTypeID(array) != self.array_type:
                raise ExclusionError("Spotlight exclusions are not a CFArray")
            result = []
            for index in range(self.cf.CFArrayGetCount(array)):
                item = self.cf.CFArrayGetValueAtIndex(array, index)
                if self.cf.CFGetTypeID(item) != self.string_type:
                    raise ExclusionError("Spotlight exclusion is not a CFString")
                text = self.cf.CFStringGetCStringPtr(item, UTF8)
                if text is not None:
                    result.append(text.decode("utf-8"))
                    continue
                length = self.cf.CFStringGetMaximumSizeForEncoding(
                    self.cf.CFStringGetLength(item), UTF8
                ) + 1
                buffer = ctypes.create_string_buffer(length)
                if not self.cf.CFStringGetCString(item, buffer, length, UTF8):
                    raise ExclusionError("could not decode a Spotlight exclusion")
                result.append(buffer.value.decode("utf-8"))
            return result
        finally:
            self.cf.CFRelease(array)

    def exclude(self, path):
        value = self.cfstring(path)
        try:
            status = self.cs._MDSetExclusion(value, 1)
        finally:
            self.cf.CFRelease(value)
        if status != 0:
            raise ExclusionError(f"adding {path} failed with status {status}")
        if path not in self.list():
            raise ExclusionError(f"adding {path} did not appear in Search Privacy")

    def include(self, path):
        value = self.cfstring(path)
        try:
            status = self.cs._MDSetExclusion(value, 0)
        finally:
            self.cf.CFRelease(value)
        if status != 0:
            raise ExclusionError(f"removing {path} failed with status {status}")
        if path in self.list():
            raise ExclusionError(f"removing {path} did not update Search Privacy")


def read_state(path):
    try:
        with open(path, encoding="utf-8") as state:
            return {line.rstrip("\n") for line in state if line.rstrip("\n")}
    except FileNotFoundError:
        return set()


def resolve(path, home):
    if path == "~":
        raw = home
    elif path.startswith("~/"):
        raw = os.path.join(home, path[2:])
    elif path.startswith("/"):
        raw = path
    else:
        print(f"warning: not an absolute path, skipping: {path}", file=sys.stderr)
        return None
    raw = os.path.normpath(raw)

    # Spotlight resolves a symlink to its target before storing it. Refusing a
    # leaf symlink avoids silently excluding a potentially much larger tree.
    if os.path.islink(raw):
        print(f"warning: path is a symlink, skipping: {raw}", file=sys.stderr)
        return None
    if not os.path.isdir(raw):
        return None
    return os.path.realpath(raw)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--home", required=True)
    parser.add_argument("--state", required=True)
    parser.add_argument("--paths-file", required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    try:
        privacy = SearchPrivacy()
        before = set(privacy.list())
    except (OSError, ExclusionError, AttributeError) as error:
        print(f"error: cannot read Spotlight Search Privacy: {error}", file=sys.stderr)
        return 1

    if args.check:
        for path in sorted(before):
            print(path)
        return 0

    previous = read_state(args.state)
    with open(args.paths_file, encoding="utf-8") as configured:
        wanted = {
            resolved
            for raw in configured
            if raw.strip()
            for resolved in [resolve(raw.rstrip("\n"), args.home)]
            if resolved
        }

    failures = 0
    for path in sorted(previous - wanted):
        if path not in before:
            continue
        try:
            privacy.include(path)
            print(f"removed: {path}")
        except ExclusionError as error:
            failures += 1
            print(f"warning: {error}", file=sys.stderr)

    for path in sorted(wanted):
        if path in before:
            continue
        try:
            privacy.exclude(path)
            print(f"added: {path}")
        except ExclusionError as error:
            failures += 1
            print(f"warning: {error}", file=sys.stderr)

    # Failed changes stay recorded, so the next activation retries them.
    # Exclusions not present in our state file are never removed.
    after = set(privacy.list())
    next_managed = (previous & after) | wanted

    os.makedirs(os.path.dirname(args.state), exist_ok=True)
    temporary = args.state + ".tmp"
    with open(temporary, "w", encoding="utf-8") as state:
        for path in sorted(next_managed):
            state.write(path + "\n")
    os.replace(temporary, args.state)

    if failures:
        print(f"warning: {failures} Spotlight exclusion change(s) failed", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
