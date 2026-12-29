"""Pure, lossless S-Expression parser & serializer for KiCad 8/9/10/11 .kicad_pcb files."""
from __future__ import annotations
from typing import Any


class QuotedStr(str):
    """Distinguishes quoted KiCad strings (e.g. "F.Cu") from unquoted symbols (e.g. layer)."""
    pass


def parse_sexpr(text: str) -> list[Any]:
    """Parse a KiCad S-expression document into nested Python lists."""
    stack: list[list[Any]] = [[]]
    n = len(text)
    i = 0

    while i < n:
        ch = text[i]
        if ch in " \t\r\n":
            i += 1
            continue
        if ch == "(":
            new_list: list[Any] = []
            stack[-1].append(new_list)
            stack.append(new_list)
            i += 1
            continue
        if ch == ")":
            if len(stack) == 1:
                raise ValueError(f"Unexpected ')' at offset {i}")
            stack.pop()
            i += 1
            continue
        if ch == '"':
            i += 1
            chars: list[str] = []
            while i < n:
                c = text[i]
                if c == "\\" and i + 1 < n:
                    nxt = text[i + 1]
                    if nxt == "n":
                        chars.append("\n")
                    elif nxt == "t":
                        chars.append("\t")
                    elif nxt == "r":
                        chars.append("\r")
                    else:
                        chars.append(nxt)
                    i += 2
                elif c == '"':
                    i += 1
                    break
                else:
                    chars.append(c)
                    i += 1
            stack[-1].append(QuotedStr("".join(chars)))
            continue

        # Unquoted atom
        start = i
        while i < n and text[i] not in ' \t\r\n()"':
            i += 1
        atom = text[start:i]
        stack[-1].append(atom)

    if len(stack) != 1:
        raise ValueError("Unclosed '(' in S-expression")
    if len(stack[0]) == 1 and isinstance(stack[0][0], list):
        return stack[0][0]
    return stack[0]


def _escape_quoted(s: str) -> str:
    escaped = (
        s.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
    )
    return f'"{escaped}"'


def dump_sexpr(node: Any, indent: int = 0) -> str:
    """Serialize a nested S-expression AST back into KiCad-valid text."""
    if isinstance(node, QuotedStr):
        return _escape_quoted(node)
    if not isinstance(node, list):
        return str(node)
    if not node:
        return "()"

    # Keep short leaf expressions inline for clean, compact KiCad output
    has_nested_list = any(isinstance(item, list) for item in node)
    if not has_nested_list or len(node) <= 3 and all(not isinstance(x, list) or len(x) <= 4 for x in node):
        inner = " ".join(dump_sexpr(item, indent) for item in node)
        if len(inner) < 100:
            return f"({inner})"

    head = dump_sexpr(node[0], indent)
    pad = "\t" * (indent + 1)
    parts = [f"({head}"]
    for item in node[1:]:
        if isinstance(item, list):
            parts.append(f"\n{pad}{dump_sexpr(item, indent + 1)}")
        else:
            parts.append(f" {dump_sexpr(item, indent + 1)}")
    close_pad = "\t" * indent
    parts.append(f"\n{close_pad})" if any(isinstance(x, list) for x in node[1:]) else ")")
    return "".join(parts)


def find_children(node: list[Any], tag: str) -> list[list[Any]]:
    return [child for child in node[1:] if isinstance(child, list) and child and child[0] == tag]


def find_first(node: list[Any], tag: str) -> list[Any] | None:
    for child in node[1:]:
        if isinstance(child, list) and child and child[0] == tag:
            return child
    return None
