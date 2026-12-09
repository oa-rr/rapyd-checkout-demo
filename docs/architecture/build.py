#!/usr/bin/env python3
"""Rebuilds the diagrams in this folder: python3 docs/architecture/build.py, then docs/architecture/render.sh for the PNGs."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _lib, overview, flows  # noqa: E401

here = Path(__file__).resolve().parent
overview.build(here / "overview.svg")
flows.build(here / "flows.svg")
print("\n".join(_lib.WARN) or "no fit warnings")
