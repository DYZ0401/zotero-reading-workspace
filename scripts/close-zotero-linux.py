#!/usr/bin/env python3
"""Request ordinary window closure for one verified Zotero process; never kill it."""
import argparse
import ctypes as C
import ctypes.util
import time
from pathlib import Path


class MessageData(C.Union):
    _fields_ = [("b", C.c_char * 20), ("s", C.c_short * 10), ("l", C.c_long * 5)]


class ClientMessage(C.Structure):
    _fields_ = [("type", C.c_int), ("serial", C.c_ulong), ("send_event", C.c_int),
                ("display", C.c_void_p), ("window", C.c_ulong), ("message_type", C.c_ulong),
                ("format", C.c_int), ("data", MessageData)]


class Event(C.Union):
    _fields_ = [("client", ClientMessage), ("pad", C.c_long * 24)]


def main(pid, inspect=False):
    path = Path(f"/proc/{pid}/cmdline")
    args = path.read_bytes().split(b"\0")
    if not args[0].endswith(b"/zotero-bin") or b"-contentproc" in args:
        raise SystemExit("Refusing to operate on a non-Zotero main process.")
    x = C.CDLL(ctypes.util.find_library("X11"))
    x.XOpenDisplay.restype = C.c_void_p
    x.XOpenDisplay.argtypes = [C.c_char_p]
    x.XDefaultRootWindow.restype = C.c_ulong
    x.XDefaultRootWindow.argtypes = [C.c_void_p]
    x.XInternAtom.restype = C.c_ulong
    x.XInternAtom.argtypes = [C.c_void_p, C.c_char_p, C.c_int]
    x.XGetWindowProperty.argtypes = [C.c_void_p, C.c_ulong, C.c_ulong, C.c_long, C.c_long,
                                   C.c_int, C.c_ulong, C.POINTER(C.c_ulong), C.POINTER(C.c_int),
                                   C.POINTER(C.c_ulong), C.POINTER(C.c_ulong), C.POINTER(C.POINTER(C.c_ubyte))]
    x.XFree.argtypes = [C.c_void_p]
    x.XSendEvent.argtypes = [C.c_void_p, C.c_ulong, C.c_int, C.c_long, C.POINTER(Event)]
    x.XFlush.argtypes = [C.c_void_p]
    x.XCloseDisplay.argtypes = [C.c_void_p]
    display = x.XOpenDisplay(None)
    if not display:
        raise SystemExit("No X11 display available; Zotero was left running.")
    def atom(name):
        return x.XInternAtom(display, name.encode(), False)
    def property32(window, name):
        typ, fmt, count, after, data = C.c_ulong(), C.c_int(), C.c_ulong(), C.c_ulong(), C.POINTER(C.c_ubyte)()
        status = x.XGetWindowProperty(display, window, atom(name), 0, 65536, False, 0,
                                     C.byref(typ), C.byref(fmt), C.byref(count), C.byref(after), C.byref(data))
        try:
            return list(C.cast(data, C.POINTER(C.c_ulong))[:count.value]) if status == 0 and fmt.value == 32 else []
        finally:
            if data:
                x.XFree(data)
    windows = property32(x.XDefaultRootWindow(display), "_NET_CLIENT_LIST")
    own = [w for w in windows if property32(w, "_NET_WM_PID") == [pid]]
    if inspect:
        print(f"Verified Zotero process {pid}; {len(own)} matching application windows; nothing closed.")
        x.XCloseDisplay(display)
        return
    if not own:
        x.XCloseDisplay(display)
        raise SystemExit("No matching Zotero windows found; no process was stopped.")
    for window in own:
        event = Event()
        event.client.type, event.client.display, event.client.window = 33, display, window
        event.client.message_type, event.client.format = atom("WM_PROTOCOLS"), 32
        event.client.data.l[0], event.client.data.l[1] = atom("WM_DELETE_WINDOW"), 0
        x.XSendEvent(display, window, False, 0, C.byref(event))
    x.XFlush(display)
    x.XCloseDisplay(display)
    for _ in range(200):
        if not path.exists():
            print("Zotero closed normally; ready to install.")
            return
        time.sleep(0.1)
    raise SystemExit("Zotero is still open, possibly waiting for a dialog. No forced termination was used.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pid", required=True, type=int)
    parser.add_argument("--inspect", action="store_true")
    args = parser.parse_args()
    main(args.pid, args.inspect)
