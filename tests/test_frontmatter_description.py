"""Tests for the shared frontmatter `description` extraction used by both
core_blog_notes.py and esphome_blog_notes.py."""
from __future__ import annotations

import importlib.util
from pathlib import Path

_MODULE_PATH = (
    Path(__file__).resolve().parent.parent
    / "custom_components" / "update_manager" / "frontmatter_description.py"
)
_spec = importlib.util.spec_from_file_location("update_manager_frontmatter_description", _MODULE_PATH)
frontmatter_description = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(frontmatter_description)

extract_description = frontmatter_description.extract_description


class TestExtractDescription:
    def test_extracts_quoted_description(self):
        markdown = '---\ntitle: Foo\ndescription: "A short summary."\n---\n\nBody text.'
        assert extract_description(markdown) == "A short summary."

    def test_handles_escaped_quotes(self):
        markdown = '---\ndescription: "Supports \\"quoted\\" words."\n---\n'
        assert extract_description(markdown) == 'Supports \\"quoted\\" words.'

    def test_none_when_missing(self):
        assert extract_description("---\ntitle: Foo\n---\n\nBody text.") is None
