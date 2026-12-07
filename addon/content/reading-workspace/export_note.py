#!/usr/bin/env python3
"""Local native-OOXML note export. Requires Python 3.10+ and Pandoc, no model API."""
import argparse
import copy
import hashlib
import html
import io
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import uuid
import xml.etree.ElementTree as ET
import zipfile
sys.path.insert(0, str(Path(__file__).resolve().parent))
from reading_word_layout import apply_contract

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML = "http://www.w3.org/XML/1998/namespace"
CP = "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"
VT = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
ET.register_namespace("w", W)
ET.register_namespace("m", "http://schemas.openxmlformats.org/officeDocument/2006/math")


def w(tag, attrs=None, text=None):
    node = ET.Element(f"{{{W}}}{tag}", {f"{{{W}}}{k}": str(v) for k, v in (attrs or {}).items()})
    if text is not None:
        node.text = text
    return node


def serialize_xml(root, original):
    """Keep prefixes referenced by mc:Ignorable/Requires, which ElementTree omits."""
    namespaces = {}
    for _, (prefix, uri) in ET.iterparse(io.BytesIO(original), events=("start-ns",)):
        namespaces[prefix] = uri
        if prefix != "xml" and not re.fullmatch(r"ns\d+", prefix):
            ET.register_namespace(prefix, uri)
    current = ET.tostring(root, encoding="unicode").split(">", 1)[0]
    for prefix, uri in namespaces.items():
        if prefix and prefix != "xml" and f'xmlns:{prefix}=' not in current:
            root.set(f"xmlns:{prefix}", uri)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def decode(value):
    return json.loads(urllib.parse.unquote(value))


class PrepareHTML(HTMLParser):
    def __init__(self, allowed_assets):
        super().__init__(convert_charrefs=True)
        self.parts, self.citations, self.registry = [], [], []
        self.depth, self.pending, self.label = 0, None, []
        self.allowed_assets = {str(Path(p).resolve()) for p in allowed_assets}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if self.depth:
            if tag not in ("br", "img", "hr", "meta", "input", "link"):
                self.depth += 1
            return
        if tag == "div" and attrs.get("data-citation-items"):
            self.registry = decode(attrs["data-citation-items"])
        if tag == "span" and "citation" in attrs.get("class", "").split():
            if not attrs.get("data-citation"):
                raise ValueError("Citation is missing Zotero metadata")
            self.pending, self.label, self.depth = decode(attrs["data-citation"]), [], 1
            return
        if tag in ("script", "style", "iframe", "object", "embed"):
            raise ValueError("Unsupported active HTML content in note")
        if tag == "img":
            src = attrs.get("src", "")
            path = urllib.parse.unquote(urllib.parse.urlparse(src).path) if src.startswith("file:") else src
            if not path or str(Path(path).resolve()) not in self.allowed_assets:
                self.parts.append("<p>[图片请在原笔记查看]</p>")
                return
            attrs["src"] = path
        clean = {k: v for k, v in attrs.items() if k in ("class", "id", "href", "src", "alt", "colspan", "rowspan", "width", "height") and v is not None}
        self.parts.append("<" + tag + "".join(f' {k}="{html.escape(v, quote=True)}"' for k, v in clean.items()) + ">")

    def handle_endtag(self, tag):
        if self.depth:
            self.depth -= 1
            if self.depth == 0:
                self.citations.append({"citation": self.pending, "label": "".join(self.label).strip()})
                self.parts.append(f"RWZOTEROCITATION{len(self.citations)-1:06d}TOKEN")
            return
        if tag not in ("img", "br", "hr"):
            self.parts.append(f"</{tag}>")

    def handle_data(self, data):
        (self.label if self.depth else self.parts).append(data if self.depth else html.escape(data))


def normalize_math(value):
    if isinstance(value, list):
        return [normalize_math(v) for v in value]
    if not isinstance(value, dict):
        return value
    if value.get("t") in ("Plain", "Para"):
        tokens = value.get("c", [])
        if all(v.get("t") in ("Str", "Space", "SoftBreak", "LineBreak") for v in tokens):
            text = "".join(v["c"] if v.get("t") == "Str" else " " for v in tokens).strip()
            if text.startswith("$$") and text.endswith("$$") and len(text) > 4:
                return {"t": "Para", "c": [{"t": "Math", "c": [{"t": "DisplayMath"}, text[2:-2].strip()]}]}
    if value.get("t") == "CodeBlock" and "math" in value["c"][0][1]:
        latex = value["c"][1].strip().removeprefix("$$").removesuffix("$$").strip()
        return {"t": "Para", "c": [{"t": "Math", "c": [{"t": "DisplayMath"}, latex]}]}
    if value.get("t") == "Span" and "math" in value["c"][0][1]:
        text = "".join(v.get("c", " ") if v.get("t") == "Str" else " " for v in value["c"][1])
        return {"t": "Math", "c": [{"t": "InlineMath"}, text.strip().strip("$")]}
    return {k: normalize_math(v) for k, v in value.items()}


def text_run(text, rpr=None):
    run = w("r")
    if rpr is not None:
        run.append(copy.deepcopy(rpr))
    for index, part in enumerate(text.split("\n")):
        if index:
            run.append(w("br"))
        element = w("t", text=part)
        element.set(f"{{{XML}}}space", "preserve")
        run.append(element)
    return run


def field_runs(instruction, label, rpr=None):
    begin, code, separator, end = [w("r") for _ in range(4)]
    begin.append(w("fldChar", {"fldCharType": "begin"}))
    instr = w("instrText", text=instruction)
    instr.set(f"{{{XML}}}space", "preserve")
    code.append(instr)
    separator.append(w("fldChar", {"fldCharType": "separate"}))
    end.append(w("fldChar", {"fldCharType": "end"}))
    return [begin, code, separator, text_run(label, rpr), end]


def citation_field(entry, registry):
    citation = copy.deepcopy(entry["citation"])
    items = citation.get("citationItems")
    if not isinstance(items, list) or not items:
        raise ValueError("Citation has no referenced items")
    for item in items:
        uris = item.get("uris") or []
        if not uris or not all(re.match(r"https?://(?:www\.)?zotero\.org/", u) for u in uris):
            raise ValueError("Citation is not linked to a real Zotero URI")
        data = item.get("itemData")
        if not data:
            match = next((r for r in registry if set(r.get("uris", [])) & set(uris)), None)
            data = match.get("itemData") if match else None
        if not isinstance(data, dict) or not data.get("title"):
            raise ValueError("Citation item is missing its CSL metadata")
        item["itemData"] = data
        item["id"] = uris[0]
    citation["citationID"] = uuid.uuid4().hex[:12]
    citation["properties"] = {**citation.get("properties", {}), "formattedCitation": entry["label"], "plainCitation": entry["label"], "noteIndex": 0}
    citation["schema"] = "https://github.com/citation-style-language/schema/raw/master/csl-citation.json"
    return " ADDIN ZOTERO_ITEM CSL_CITATION " + json.dumps(citation, ensure_ascii=False, separators=(",", ":")) + " "


def replace_citations(document, citations, registry):
    count = 0
    for parent in document.iter():
        for run in list(parent):
            if run.tag != f"{{{W}}}r":
                continue
            text = "".join(n.text or "" for n in run.findall(f"{{{W}}}t"))
            if "RWZOTEROCITATION" not in text:
                continue
            pieces = re.split(r"(RWZOTEROCITATION\d{6}TOKEN)", text)
            offset = list(parent).index(run)
            parent.remove(run)
            rpr = run.find(f"{{{W}}}rPr")
            for piece in pieces:
                if not piece:
                    continue
                marker = re.fullmatch(r"RWZOTEROCITATION(\d{6})TOKEN", piece)
                nodes = field_runs(citation_field(citations[int(marker[1])], registry), citations[int(marker[1])]["label"], rpr) if marker else [text_run(piece, rpr)]
                if marker:
                    count += 1
                for node in nodes:
                    parent.insert(offset, node)
                    offset += 1
    if count != len(citations):
        raise ValueError("Some citation placeholders were lost during document conversion")


def table_layout(body):
    children = list(body)
    sections, current, prefix = [], None, []
    for child in children:
        style = child.find(f"{{{W}}}pPr/{{{W}}}pStyle")
        if child.tag == f"{{{W}}}p" and style is not None and style.get(f"{{{W}}}val") == "Heading2":
            current = [child, []]
            sections.append(current)
        elif child.tag == f"{{{W}}}sectPr":
            continue
        elif current is not None:
            current[1].append(child)
        else:
            prefix.append(child)
    if not sections:
        return
    section_pr = body.find(f"{{{W}}}sectPr")
    for child in children:
        body.remove(child)
    body.extend(prefix)
    table, props, grid = w("tbl"), w("tblPr"), w("tblGrid")
    props.append(w("tblW", {"w": 9360, "type": "dxa"}))
    table.append(props)
    for width in (1900, 7460):
        grid.append(w("gridCol", {"w": width}))
    table.append(grid)
    for title, content in sections:
        row = w("tr")
        for width, paragraphs in ((1900, [title]), (7460, content or [w("p")])):
            cell, cell_pr = w("tc"), w("tcPr")
            cell_pr.append(w("tcW", {"w": width, "type": "dxa"}))
            cell_pr.append(w("vAlign", {"val": "center"}))
            if width == 1900:
                cell_pr.append(w("shd", {"fill": "E8F0FA"}))
                title_style = title.find(f"{{{W}}}pPr/{{{W}}}pStyle")
                if title_style is not None:
                    title_style.set(f"{{{W}}}val", "Normal")
            cell.append(cell_pr)
            cell.extend(paragraphs)
            if cell[-1].tag != f"{{{W}}}p":
                cell.append(w("p"))
            row.append(cell)
        table.append(row)
    body.append(table)
    if section_pr is not None:
        body.append(section_pr)


def materialize(path, parser, layout, style, reference=None, bibliography_text=""):
    with zipfile.ZipFile(path) as archive:
        files = {n: archive.read(n) for n in archive.namelist()}
    document = ET.fromstring(files["word/document.xml"])
    replace_citations(document, parser.citations, parser.registry)
    body = document.find(f"{{{W}}}body")
    sect = body.find(f"{{{W}}}sectPr")
    if sect is None:
        sect = w("sectPr")
        body.append(sect)
    if sect.find(f"{{{W}}}pgSz") is None:
        sect.append(w("pgSz", {"w": 12240, "h": 15840}))
    if sect.find(f"{{{W}}}pgMar") is None:
        sect.append(w("pgMar", {"top": 1440, "bottom": 1440, "left": 1440, "right": 1440, "header": 720, "footer": 720, "gutter": 0}))
    first = body.find(f"{{{W}}}p/{{{W}}}pPr/{{{W}}}pStyle")
    if first is not None and first.get(f"{{{W}}}val") == "Heading1":
        first.set(f"{{{W}}}val", "Title")
    if layout == "reading-table":
        table_layout(body)
    for table in document.iter(f"{{{W}}}tbl"):
        props = table.find(f"{{{W}}}tblPr")
        if props is None:
            props = w("tblPr")
            table.insert(0, props)
        existing = props.find(f"{{{W}}}tblBorders")
        if existing is not None:
            props.remove(existing)
        borders = w("tblBorders")
        for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
            borders.append(w(edge, {"val": "single", "sz": 4, "color": "D9D9D9"}))
        props.append(borders)
    if parser.citations:
        heading = w("p")
        heading.extend([w("pPr"), text_run("参考文献")])
        references = w("p")
        seen, labels = set(), []
        for entry in parser.citations:
            for item in entry["citation"]["citationItems"]:
                uri = item["uris"][0]
                if uri in seen:
                    continue
                seen.add(uri)
                data = item.get("itemData") or next(r["itemData"] for r in parser.registry if uri in r.get("uris", []))
                labels.append(f"[{len(labels)+1}] {data['title']}")
        references.extend(field_runs(' ADDIN ZOTERO_BIBL {"uncited":[],"omitted":[],"custom":[]} CSL_BIBLIOGRAPHY ', bibliography_text or "\n".join(labels)))
        idx = len(list(body)) - (1 if body.find(f"{{{W}}}sectPr") is not None else 0)
        if layout != "reading-table":
            body.insert(idx, heading)
            idx += 1
        body.insert(idx, references)
        props = ET.fromstring(files.get("docProps/custom.xml", f'<Properties xmlns="{CP}" xmlns:vt="{VT}"/>'.encode()))
        for old in list(props):
            if old.get("name") == "ZOTERO_PREF_1":
                props.remove(old)
        pid = max([int(p.get("pid", "1")) for p in props] + [1]) + 1
        prop = ET.SubElement(props, f"{{{CP}}}property", {"fmtid": "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}", "pid": str(pid), "name": "ZOTERO_PREF_1"})
        prefs = f'<data data-version="3" zotero-version="10.0.8"><session id="{uuid.uuid4().hex}"/><style id="{html.escape(style, quote=True)}" hasBibliography="1" bibliographyStyleHasBeenSet="1"/><prefs><pref name="fieldType" value="Field"/><pref name="automaticJournalAbbreviations" value="1"/></prefs></data>'
        ET.SubElement(prop, f"{{{VT}}}lpwstr").text = prefs
        files["docProps/custom.xml"] = serialize_xml(props, files.get("docProps/custom.xml", b"<root/>"))
        rels = ET.fromstring(files["_rels/.rels"])
        custom_type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties"
        if not any(r.get("Type") == custom_type for r in rels):
            ET.SubElement(rels, f"{{{REL}}}Relationship", {"Id": "rIdReadingWorkspaceCustom", "Type": custom_type, "Target": "docProps/custom.xml"})
        files["_rels/.rels"] = serialize_xml(rels, files["_rels/.rels"])
        content = ET.fromstring(files["[Content_Types].xml"])
        if not any(r.get("PartName") == "/docProps/custom.xml" for r in content):
            ET.SubElement(content, f"{{{CT}}}Override", {"PartName": "/docProps/custom.xml", "ContentType": "application/vnd.openxmlformats-officedocument.custom-properties+xml"})
        files["[Content_Types].xml"] = serialize_xml(content, files["[Content_Types].xml"])
    if layout == "reading-table":
        apply_contract(files, document, reference, w, serialize_xml)
    files["word/document.xml"] = serialize_xml(document, files["word/document.xml"])
    styles = ET.fromstring(files["word/styles.xml"])
    for st in styles.findall(f"{{{W}}}style"):
        rpr = st.find(f"{{{W}}}rPr")
        if rpr is None:
            rpr = w("rPr")
            st.append(rpr)
        color = rpr.find(f"{{{W}}}color")
        if color is None:
            color = w("color")
            rpr.append(color)
        name = st.find(f"{{{W}}}name")
        if name is None or "hyperlink" not in name.get(f"{{{W}}}val", "").lower():
            color.attrib.clear()
            color.set(f"{{{W}}}val", "000000")
        fonts = rpr.find(f"{{{W}}}rFonts")
        if fonts is None:
            fonts = w("rFonts")
            rpr.append(fonts)
        if layout != "reading-table":
            fonts.set(f"{{{W}}}eastAsia", "Noto Sans CJK SC")
    files["word/styles.xml"] = serialize_xml(styles, files["word/styles.xml"])
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(name, data)


def export_note(payload, output, pandoc):
    parser = PrepareHTML(payload.get("assets", []))
    parser.feed(payload["html"])
    if parser.depth:
        raise ValueError("Incomplete citation markup")
    labels = payload.get("citationLabels")
    if labels is not None:
        if len(labels) != len(parser.citations) or any(not str(label).strip() for label in labels):
            raise ValueError("Citation formatter did not resolve every native citation")
        for entry, label in zip(parser.citations, labels):
            entry["label"] = str(label)
    source = "".join(parser.parts)
    ast_result = subprocess.run([pandoc, "--from=html", "--to=json"], input=source, text=True, capture_output=True, check=True, timeout=120)
    ast = normalize_math(json.loads(ast_result.stdout))
    subprocess.run([pandoc, "--from=json", "--to=docx", "--standalone", "--output", str(output)], input=json.dumps(ast), text=True, capture_output=True, check=True, timeout=120)
    materialize(output, parser, payload.get("layout", "free"), payload.get("citationStyle", "http://www.zotero.org/styles/ieee"), payload.get("reference"), payload.get("bibliographyText", ""))
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    return {"output": str(output), "sha256": digest, "citations": len(parser.citations), "dynamicCitationRefresh": "requires-word-zotero-verification"}


def main():
    arguments = argparse.ArgumentParser()
    arguments.add_argument("--input", required=True)
    arguments.add_argument("--output", required=True)
    arguments.add_argument("--pandoc", default=shutil.which("pandoc"))
    args = arguments.parse_args()
    if not args.pandoc:
        raise ValueError("Pandoc is not configured")
    target = Path(args.output).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    stem, suffix, index = target.stem, target.suffix, 1
    while True:
        try:
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.close(fd)
            break
        except FileExistsError:
            index += 1
            target = target.with_name(f"{stem}.v{index}{suffix}")
    try:
        print(json.dumps(export_note(json.loads(Path(args.input).read_text()), target, args.pandoc), ensure_ascii=False))
    except BaseException:
        target.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
