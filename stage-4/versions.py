"""Version text and order for the four ecosystems (stage-2 spec, "Versions").

`order(ecosystem, text)` gives a tuple that sorts in the ecosystem's order; two versions
are the same version exactly when their tuples are equal, however they are written.
Anything that is not a version of that ecosystem raises `ValueError`.
"""
from __future__ import annotations

import functools
import json
import re

ECOSYSTEMS = ("plain", "wren", "heron", "crane")
LONGEST = 64                      # characters of a version
NUMBER = r"(?:0|[1-9][0-9]{0,8})"  # a number: no leading zero, at most 9 digits

_PLAIN = re.compile(rf"({NUMBER})\.({NUMBER})\.({NUMBER})\Z")
_WREN = re.compile(rf"({NUMBER})\.({NUMBER})\.({NUMBER})"
                   r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
                   r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\Z")
_HERON = re.compile(rf"(?:({NUMBER})!)?({NUMBER}(?:\.{NUMBER}){{0,4}})"
                    rf"(?:(a|b|rc)({NUMBER})|\.(post|dev)({NUMBER}))?\Z")
_CRANE = re.compile(rf"(?:({NUMBER}):)?([0-9][0-9A-Za-z.+~]*)(?:-([0-9A-Za-z.+~]+))?\Z")

# The suffix order of heron: .dev < a < b < rc < no suffix < .post.
RANKS = {"dev": 0, "a": 1, "b": 2, "rc": 3, None: 4, "post": 5}
END_OF_PART = ((0,), 0)          # crane: the end of a part, older than any letter
_CRANE_WEIGHT = {"~": -1, ".": 300, "+": 301}
_TEN_DIGITS = re.compile(r"[0-9]{10}")


def order(ecosystem: str, text) -> tuple:
    """What a version of `ecosystem` sorts by; `ValueError` for anything else."""
    if not isinstance(ecosystem, str) or not isinstance(text, str):
        raise ValueError(f"not a version: {ecosystem!r} {text!r}")
    return _order(ecosystem, text)


@functools.lru_cache(maxsize=None)
def _order(ecosystem: str, text: str) -> tuple:
    """The parsed order of one version; parsing is the expensive part of a plan."""
    if ecosystem not in ECOSYSTEMS or not text.isascii() or len(text) > LONGEST:
        raise ValueError(f"not a {ecosystem} version: {text!r}")
    return _ORDERS[ecosystem](text)


def same(ecosystem: str, a: str, b: str) -> bool:
    """Whether `a` and `b` are the same version, however they are written."""
    return order(ecosystem, a) == order(ecosystem, b)


def inside(ecosystem: str, version: str, ranges: list[dict]) -> bool:
    """Whether `version` lies inside any of `ranges`, in the advisory's ecosystem."""
    at = order(ecosystem, version)
    return any((bound["introduced"] is None
                or at >= order(ecosystem, bound["introduced"]))
               and (bound["fixed"] is None or at < order(ecosystem, bound["fixed"]))
               for bound in ranges)


def key(ecosystem: str, text: str) -> str:
    """A stable identity for a version: equal keys mean the same version."""
    if not isinstance(ecosystem, str) or not isinstance(text, str):
        raise ValueError(f"not a version: {ecosystem!r} {text!r}")
    return _key(ecosystem, text)


@functools.lru_cache(maxsize=None)
def _key(ecosystem: str, text: str) -> str:
    return json.dumps(order(ecosystem, text), separators=(",", ":"))


def _plain(text: str) -> tuple:
    found = _PLAIN.fullmatch(text)
    if not found:
        raise ValueError(f"not a plain version: {text!r}")
    return tuple(int(part) for part in found.groups())


def _wren(text: str) -> tuple:
    found = _WREN.fullmatch(text)
    if not found:
        raise ValueError(f"not a wren version: {text!r}")
    core = tuple(int(part) for part in found.groups()[:3])
    pre = found.group(4)
    if pre is None:
        return core, 1, ()
    identifiers = []
    for identifier in pre.split("."):
        if identifier.isdigit():
            if not re.fullmatch(NUMBER, identifier):
                raise ValueError(f"not a wren version: {text!r}")
            identifiers.append((1, int(identifier)))     # numeric, newer than alphanumeric
        else:
            identifiers.append((0, identifier))
    return core, 0, tuple(identifiers)


def _heron(text: str) -> tuple:
    found = _HERON.fullmatch(text)
    if not found:
        raise ValueError(f"not a heron version: {text!r}")
    epoch, release, pre, pre_number, other, other_number = found.groups()
    numbers = [int(part) for part in release.split(".")]
    while numbers and numbers[-1] == 0:      # a shorter release is taken as followed by zeros
        numbers.pop()
    kind, number = (pre, pre_number) if pre else (other, other_number)
    return int(epoch or 0), tuple(numbers), RANKS[kind], int(number or 0)


def _weight(character: str) -> int:
    """crane: `~` < end of a run < letters < `.` < `+`."""
    return _CRANE_WEIGHT.get(character, ord(character))


def _part(text: str) -> tuple:
    """crane: alternating non-digit and digit runs, then the end of the part."""
    runs = []
    for letters, digits in re.findall(r"([^0-9]*)([0-9]*)", text):
        if letters or digits:
            runs.append((tuple(_weight(character) for character in letters) + (0,),
                         int(digits or 0)))
    runs.append(END_OF_PART)
    return tuple(runs)


def _crane(text: str) -> tuple:
    found = _CRANE.fullmatch(text)
    if not found or _TEN_DIGITS.search(text):
        raise ValueError(f"not a crane version: {text!r}")
    epoch, upstream, revision = found.groups()
    return int(epoch or 0), _part(upstream), _part(revision or "0")


_ORDERS = {"plain": _plain, "wren": _wren, "heron": _heron, "crane": _crane}
