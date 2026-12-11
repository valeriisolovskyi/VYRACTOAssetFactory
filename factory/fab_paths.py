"""One path-safety policy for every licensed third-party source under third_party/fab/.

Recipes name their sources with relative strings (`params.source_dir`, `params.model_glob`,
`params.materials.<rx>.<map>`, `texture_params.<set>.scan`). Those strings come from recipe JSON, so
they are treated as untrusted input. Every filesystem access to a Fab source goes through this
module, which fails closed:

  1. the value must be a non-empty relative path (str);
  2. absolute paths are rejected (POSIX "/x", Windows "C:\\x", "C:x", "\\\\server\\share", "\\x");
  3. backslashes, "~", NUL and control characters are rejected (write paths with "/");
  4. ".", ".." and empty segments are rejected anywhere in the path;
  5. the canonical (symlink-resolved) path is computed before anything is read;
  6. the canonical path must stay inside the canonical third_party/fab root, and must equal the
     lexical path: no directory between the root and the source may be a symlink (an alias would let
     one listing's recipe read another listing's files and record the wrong source);
  7. source isolation: symlinks anywhere inside a source directory must resolve inside THAT source
     directory (not just inside the root), so no listing can pull files from a sibling listing
     (nested links are found by walking the tree, without following directory links); every file a
     glob or a map path returns is checked the same way;
  8. a missing root, a missing source or a source of the wrong type is an error, not a skip.

Errors are FabPathError (a SystemExit, like the factory's other build errors, so a bad recipe stops
the build with a readable message and cannot be swallowed by a broad `except Exception`).
The storage root itself (third_party/fab) may be a symlink, e.g. to a data disk: it is canonicalised
once and everything is checked against that canonical root.
This module has no Blender dependency so it can be unit-tested anywhere (tests/test_fab_paths.py).
"""
from __future__ import annotations

import re
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parent.parent
FAB_ROOT = ROOT / "third_party" / "fab"

_DRIVE = re.compile(r"^[A-Za-z]:")
_CTRL = re.compile(r"[\x00-\x1f\x7f]")
_HINT = 'give a path relative to third_party/fab/ written with "/", e.g. "stucco_wall_thqifbfg" or "kits/brick set"'


class FabPathError(SystemExit):
    """A recipe path that is unsafe, malformed or missing. Message says what and how to fix it."""

    def __init__(self, what: str, value, problem: str, hint: str = _HINT):
        msg = f"Fab {what} {value!r} rejected: {problem}"
        if hint:
            msg += f"; {hint}"
        super().__init__(msg)
        self.what, self.value, self.problem = what, value, problem

    def __str__(self) -> str:   # SystemExit stores the message in .code
        return str(self.code)


class FabSourceMissing(FabPathError):
    """The path is well-formed and inside the root, but nothing is there."""


def validate_relative(value, what: str = "source_dir", allow_glob: bool = False) -> PurePosixPath:
    """Syntax rules 1-4. Returns the path as PurePosixPath. Does not touch the filesystem."""
    if not isinstance(value, str):
        raise FabPathError(what, value, f"must be a string, got {type(value).__name__}")
    if value.strip() == "":
        raise FabPathError(what, value, "empty path")
    if _CTRL.search(value):
        raise FabPathError(what, value, "contains NUL or control characters")
    if "\\" in value:
        if value.startswith("\\\\") or value.startswith("\\") or _DRIVE.match(value):
            raise FabPathError(what, value, "absolute Windows path")
        raise FabPathError(what, value, "backslash in path")
    if _DRIVE.match(value):
        raise FabPathError(what, value, "Windows drive prefix (absolute or drive-relative path)")
    if value.startswith("/"):
        raise FabPathError(what, value, "absolute path")
    if value.startswith("~"):
        raise FabPathError(what, value, "home-directory path")
    parts = value.split("/")
    if value.endswith("/"):
        parts = parts[:-1]          # one trailing slash on a directory is harmless
    for seg in parts:
        if seg == "..":
            raise FabPathError(what, value, "'..' traversal segment")
        if seg == ".":
            raise FabPathError(what, value, "'.' segment")
        if seg == "":
            raise FabPathError(what, value, "empty path segment ('//')")
        if seg != seg.strip():
            raise FabPathError(what, value, f"segment {seg!r} has leading or trailing whitespace")
        if not allow_glob and any(c in seg for c in "*?["):
            raise FabPathError(what, value, "glob characters are not allowed here")
    return PurePosixPath(*parts)


def _canonical_root(root: Path) -> Path:
    try:
        return Path(root).resolve(strict=True)
    except (OSError, RuntimeError):
        raise FabSourceMissing("root", str(root), "third_party/fab root does not exist on this machine",
                               "download the sources from Fab into third_party/fab/ (docs/FAB.md)") from None


def _inside(path: Path, root_c: Path, what: str, value) -> Path:
    try:
        real = path.resolve(strict=False)
    except (OSError, RuntimeError) as e:     # symlink loop, permission problem
        raise FabPathError(what, value, f"cannot be resolved ({e.__class__.__name__}: {e})") from None
    if real != root_c and not real.is_relative_to(root_c):
        raise FabPathError(what, value, f"resolves outside third_party/fab (to {real}); symlink escape or traversal",
                           "replace the link with the real files inside third_party/fab/")
    return real


def _inside_source(path: Path, src_c: Path, root_c: Path, what: str, value) -> Path:
    real = _inside(path, root_c, what, value)
    if real != src_c and not real.is_relative_to(src_c):
        raise FabPathError(what, value, f"resolves into another source ({real.relative_to(root_c).as_posix()}), outside its own source {src_c.relative_to(root_c).as_posix()}",
                           "each Fab listing must be self-contained: copy the files instead of linking them")
    return real


def check_tree(src: Path, root_c: Path, what: str = "source_dir", value=None) -> None:
    """Rule 7: every symlink below src must resolve inside src itself. Directory links are not followed."""
    src_c = src.resolve(strict=True)
    for p in src.rglob("*"):
        if p.is_symlink():
            nested = p.relative_to(src).as_posix()
            if not p.exists():   # dangling link or loop: fail closed instead of guessing
                raise FabPathError(what, f"{value}: nested link {nested}", "dangling or looping symlink",
                                   "remove the link or replace it with the real file")
            _inside_source(p, src_c, root_c, what, f"{value}: nested link {nested}" if value is not None else nested)


def source_dir(value, root: Path = FAB_ROOT) -> Path:
    """Canonical directory of a Fab source (rules 1-8). Raises FabPathError / FabSourceMissing."""
    rel = validate_relative(value, "source_dir")
    root_c = _canonical_root(root)
    lexical = root_c / rel
    real = _inside(lexical, root_c, "source_dir", value)
    if real == root_c:
        raise FabPathError("source_dir", value, "points at the third_party/fab root itself")
    if real.exists() and real != lexical:
        raise FabPathError("source_dir", value, f"goes through a symlink (resolves to {real.relative_to(root_c).as_posix()})",
                           "use the real folder name; aliases break source isolation and provenance")
    if not real.exists():
        raise FabSourceMissing("source_dir", value, f"not found at {real}",
                               "download it from Fab into that folder (docs/FAB.md) or fix params.source_dir")
    if not real.is_dir():
        raise FabPathError("source_dir", value, "is not a directory")
    check_tree(real, root_c, "source_dir", value)
    return real


def source_file(src: Path, value, root: Path = FAB_ROOT, what: str = "map file") -> Path:
    """Canonical path of a file named relative to a (validated) source directory."""
    rel = validate_relative(value, what)
    root_c = _canonical_root(root)
    src_c = _inside(Path(src), root_c, "source_dir", str(src))
    real = _inside_source(src_c / rel, src_c, root_c, what, value)
    if not real.exists():
        raise FabSourceMissing(what, value, f"not found at {real}", "fix the file name in the recipe")
    if not real.is_file():
        raise FabPathError(what, value, "is not a regular file")
    return real


def source_glob(src: Path, pattern, root: Path = FAB_ROOT, what: str = "model_glob", recursive: bool = True) -> list[Path]:
    """Files under src matching a relative glob (rglob, or glob when recursive=False); every match is
    canonical and inside the root."""
    validate_relative(pattern, what, allow_glob=True)
    root_c = _canonical_root(root)
    src_c = _inside(Path(src), root_c, "source_dir", str(src))
    out = []
    for p in sorted(src_c.rglob(pattern) if recursive else src_c.glob(pattern)):
        real = _inside_source(p, src_c, root_c, what, f"{pattern} -> {p.relative_to(src_c).as_posix()}")
        if real.is_file():
            out.append(real)
    return out


def source_identity(src: Path, root: Path = FAB_ROOT) -> str:
    """Provenance: the canonical source folder relative to the canonical root (what was really read)."""
    return Path(src).resolve(strict=True).relative_to(_canonical_root(root)).as_posix()


def source_files(src: Path, root: Path = FAB_ROOT) -> list[Path]:
    """Every regular file below src, canonical and inside the root (symlink escapes raise)."""
    return source_glob(src, "*", root, "file")
