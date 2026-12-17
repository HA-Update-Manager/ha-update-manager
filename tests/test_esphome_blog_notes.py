"""Tests for the pure, HA-independent ESPHome release-notes-blog parsing.

Fixtures are reconstructed from confirmed-live, verbatim fragments (frontmatter
field names/values, the changelog's own intro-link markup, 2026-12-17 against
esphome/esphome.io's real src/content/docs/{changelog,blog}/*.mdx files) --
not a byte-for-byte copy of either real file, but the exact shapes each
function actually depends on.
"""
from __future__ import annotations

import importlib.util
import sys
import types
from pathlib import Path

# esphome_blog_notes.py does `from .frontmatter_description import extract_description`
# (both pure, HA-independent modules, see each one's own docstring), so this
# needs the same minimal parent package registered in sys.modules as
# test_github_release_notes.py's own workaround, for that relative import to
# resolve.
_PKG_DIR = Path(__file__).resolve().parent.parent / "custom_components" / "update_manager"
_PKG_NAME = "update_manager_test_pkg_esphome_blog_notes"
if _PKG_NAME not in sys.modules:
    _pkg = types.ModuleType(_PKG_NAME)
    _pkg.__path__ = [str(_PKG_DIR)]
    sys.modules[_PKG_NAME] = _pkg


def _load(module_name):
    spec = importlib.util.spec_from_file_location(f"{_PKG_NAME}.{module_name}", _PKG_DIR / f"{module_name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


esphome_blog_notes = _load("esphome_blog_notes")

_CHANGELOG_EXCERPT = """---
description: "Changelog for ESPHome 2026.12.0."
title: "ESPHome 2026.12.0 - December 2026"
pagefind: false
slug: "changelog/2026.12.0"
---

Read the [ESPHome 2026.12.0 release notes](/blog/2026/12/16/esphome-2026-12/) on the blog for the release
overview, feature highlights, upgrade checklist, and breaking changes.

## Full list of changes

- [esp32] Something changed [esphome#23999](https://github.com/esphome/esphome/pull/23999) by [@someone](https://github.com/someone)
"""

_PATCH_CHANGELOG_EXCERPT = """---
description: "Changelog for ESPHome 2026.11.3."
title: "ESPHome 2026.11.3 - November 2026"
pagefind: false
slug: "changelog/2026.11.3"
---

## Full list of changes

- [wifi] Make the preferences once in setup() [esphome#23821](https://github.com/esphome/esphome/pull/23821) by [@someone](https://github.com/someone)
"""

_POST_FRONTMATTER = """---
title: "ESPHome 2026.12.0: ESP-IDF 6 by default and leaner ESP8266 builds"
description: "ESP32 builds move to ESP-IDF 6.1.1, ESP8266 firmware gets smaller and uses less memory, and a device can store its own configuration for recovery."
date: 2026-12-16
authors:
  - jonathan
tags:
  - Releases
excerpt: "ESP32 builds move to ESP-IDF 6.1.1, ESP8266 firmware gets smaller and uses less memory, and a device can store its own configuration for recovery."
---

import ImgTable from '../../../components/ImgTable.astro';

Short on time? Here's the quick version.
"""


class TestExtractBlogPath:
    def test_basic(self):
        assert esphome_blog_notes.extract_blog_path(_CHANGELOG_EXCERPT) == "/blog/2026/12/16/esphome-2026-12/"

    def test_none_when_link_missing(self):
        # A patch release's own changelog file has no blog post of its own.
        assert esphome_blog_notes.extract_blog_path(_PATCH_CHANGELOG_EXCERPT) is None


class TestBlogSourcePath:
    def test_basic(self):
        assert (
            esphome_blog_notes.blog_source_path("/blog/2026/12/16/esphome-2026-12/")
            == "src/content/docs/blog/2026/12/16/esphome-2026-12.mdx"
        )

    def test_different_publish_day_than_release_day(self):
        # ESPHome's monthly blog post's own publish day isn't derivable
        # from the version alone -- confirmed live, 2026.11's post landed
        # on the 18th, 2026.12's on the 16th.
        assert (
            esphome_blog_notes.blog_source_path("/blog/2026/11/18/esphome-2026-11/")
            == "src/content/docs/blog/2026/11/18/esphome-2026-11.mdx"
        )


class TestExtractDescription:
    def test_basic(self):
        description = esphome_blog_notes.extract_description(_POST_FRONTMATTER)
        assert description is not None
        assert description.startswith("ESP32 builds move to ESP-IDF 6.1.1")

    def test_none_when_missing(self):
        assert esphome_blog_notes.extract_description("---\ntitle: X\n---\n") is None
