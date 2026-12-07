"""ResearchVault layout extracted from verified formal notes; no paper text is copied."""
import copy
import hashlib
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET
import zipfile

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


def text(node):
    return "".join(n.text or "" for n in node.iter(f"{{{W}}}t"))


def xml(node):
    return ET.tostring(node, encoding="unicode") if node is not None else None


def properties(parent, tag):
    return parent.find(f"{{{W}}}{tag}") if parent is not None else None


def extract_contract(path):
    with zipfile.ZipFile(path) as archive:
        doc = ET.fromstring(archive.read("word/document.xml"))
        styles = ET.fromstring(archive.read("word/styles.xml"))
        settings = ET.fromstring(archive.read("word/settings.xml"))
        footer = ET.fromstring(archive.read("word/footer1.xml")) if "word/footer1.xml" in archive.namelist() else None
    body = properties(doc, "body")
    table = properties(body, "tbl")
    if table is None:
        raise ValueError("Reference Word has no reading table")
    rows = {}
    style_ids = set()
    for node in table.iter(f"{{{W}}}tblStyle"):
        style_ids.add(node.get(f"{{{W}}}val"))
    for row in table.findall(f"{{{W}}}tr"):
        cells = row.findall(f"{{{W}}}tc")
        if len(cells) != 2:
            continue
        label = text(cells[0]).strip()
        rows[label] = {"row": xml(properties(row, "trPr")), "cells": []}
        for cell in cells:
            paragraph = properties(cell, "p")
            run = properties(paragraph, "r")
            rows[label]["cells"].append({"cell": xml(properties(cell, "tcPr")),
                                         "paragraph": xml(properties(paragraph, "pPr")),
                                         "run": xml(properties(run, "rPr"))})
    title = properties(body, "p")
    if title is not None:
        for n in title.iter(f"{{{W}}}pStyle"):
            style_ids.add(n.get(f"{{{W}}}val"))
    available = {n.get(f"{{{W}}}styleId"): n for n in styles.findall(f"{{{W}}}style")}
    changed = True
    while changed:
        before = len(style_ids)
        for key in list(style_ids):
            for tag in ("basedOn", "next", "link"):
                target = properties(available.get(key), tag)
                if target is not None:
                    style_ids.add(target.get(f"{{{W}}}val"))
        changed = len(style_ids) != before
    section = copy.deepcopy(properties(body, "sectPr"))
    if section is not None:
        for node in list(section):
            if node.tag in (f"{{{W}}}footerReference", f"{{{W}}}headerReference"):
                section.remove(node)
    return {"schema": 1, "name": "ResearchVault 表格精读", "sections": list(rows),
            "section": xml(section), "table": xml(properties(table, "tblPr")),
            "grid": xml(properties(table, "tblGrid")), "rows": rows,
            "titleParagraph": xml(properties(title, "pPr")),
            "titleRun": xml(properties(properties(title, "r"), "rPr")),
            "settings": [xml(node) for node in settings if node.tag in (f"{{{W}}}compat", f"{{{W}}}defaultTabStop", f"{{{W}}}characterSpacingControl")],
            "footerParagraph": xml(properties(properties(footer, "p"), "pPr")),
            "footerRun": xml(properties(properties(properties(footer, "p"), "r"), "rPr")),
            "styles": [xml(available[key]) for key in sorted(style_ids) if key in available],
            "footerText": "文献记录  "}


def replace_properties(parent, tag, serialized):
    old = properties(parent, tag)
    if old is not None:
        parent.remove(old)
    if serialized:
        parent.insert(0, ET.fromstring(serialized))


def apply_run_defaults(paragraph, serialized, w):
    if not serialized:
        return
    defaults = ET.fromstring(serialized)
    for run in paragraph.iter(f"{{{W}}}r"):
        rpr = properties(run, "rPr")
        if rpr is None:
            rpr = w("rPr")
            run.insert(0, rpr)
        for prop in defaults:
            # Keep intentional emphasis, code fonts, and hyperlink styling.
            if prop.tag in (f"{{{W}}}rFonts", f"{{{W}}}sz", f"{{{W}}}szCs"):
                present = rpr.find(prop.tag)
                if present is None:
                    rpr.append(copy.deepcopy(prop))
                elif prop.tag == f"{{{W}}}rFonts":
                    for key, value in prop.attrib.items():
                        present.attrib.setdefault(key, value)


def fit_cell_figures(cell, w):
    """Use the actual content-cell width, not Pandoc's whole-page image limit."""
    tcpr = properties(cell, "tcPr")
    width = properties(tcpr, "tcW")
    width = int(width.get(f"{{{W}}}w", "7913")) if width is not None else 7913
    margins = properties(tcpr, "tcMar")
    inset = 0
    for side in ("left", "right"):
        margin = properties(margins, side)
        inset += int(margin.get(f"{{{W}}}w", "100")) if margin is not None else 100
    maximum_width = max(1, width - inset) * 635  # twips -> EMU
    maximum_height = 5.8 * 914400
    paragraphs = list(cell.iter(f"{{{W}}}p"))
    for index, paragraph in enumerate(paragraphs):
        drawings = list(paragraph.iter(f"{{{W}}}drawing"))
        for drawing in drawings:
            extent = drawing.find(f".//{{{WP}}}extent")
            if extent is None:
                continue
            cx, cy = int(extent.get("cx", "0")), int(extent.get("cy", "0"))
            if cx <= 0 or cy <= 0:
                continue
            ratio = min(1, maximum_width / cx, maximum_height / cy)
            for shape in [extent, *drawing.findall(f".//{{{A}}}xfrm/{{{A}}}ext")]:
                shape.set("cx", str(round(cx * ratio)))
                shape.set("cy", str(round(cy * ratio)))
        if drawings and not text(paragraph).strip():
            ppr = properties(paragraph, "pPr")
            if ppr is None:
                ppr = w("pPr"); paragraph.insert(0, ppr)
            jc = properties(ppr, "jc")
            if jc is None:
                jc = w("jc"); ppr.append(jc)
            jc.set(f"{{{W}}}val", "center")
            if index + 1 < len(paragraphs) and re.match(r"^(?:图\s*\d|Fig(?:ure)?\.?\s*\d)", text(paragraphs[index + 1]).strip(), re.I):
                if properties(ppr, "keepNext") is None: ppr.append(w("keepNext"))


def apply_contract(files, document, reference, w, serialize_xml):
    if reference:
        path = Path(reference["path"])
        if hashlib.sha256(path.read_bytes()).hexdigest() != reference["sha256"]:
            raise ValueError("Word layout reference changed during export; retry against the current reference")
        contract = extract_contract(path)
    else:
        contract = json.loads(Path(__file__).with_name("reading-template-layout.json").read_text())
    body = properties(document, "body")
    sect = properties(body, "sectPr")
    if sect is not None:
        body.remove(sect)
    sect = ET.fromstring(contract["section"])
    body.append(sect)
    styles = ET.fromstring(files["word/styles.xml"])
    by_id = {style.get(f"{{{W}}}styleId"): style for style in styles.findall(f"{{{W}}}style")}
    for source in contract.get("styles", []):
        style = ET.fromstring(source)
        # The writer has its own default style; referenced style IDs remain explicit.
        style.attrib.pop(f"{{{W}}}default", None)
        key = style.get(f"{{{W}}}styleId")
        if key in by_id:
            styles.remove(by_id[key])
        styles.append(style)
    sample_row = next(iter(contract["rows"].values()))
    for style in styles.findall(f"{{{W}}}style"):
        name = properties(style, "name")
        if name is not None and name.get(f"{{{W}}}val") in ("Normal", "Body Text", "BodyText"):
            replace_properties(style, "rPr", sample_row["cells"][1]["run"])
    files["word/styles.xml"] = serialize_xml(styles, files["word/styles.xml"])
    if contract.get("settings"):
        settings = ET.fromstring(files["word/settings.xml"])
        for serialized in contract["settings"]:
            prop = ET.fromstring(serialized)
            existing = settings.find(prop.tag)
            if existing is not None: settings.remove(existing)
            settings.append(prop)
        files["word/settings.xml"] = serialize_xml(settings, files["word/settings.xml"])
    first = properties(body, "p")
    if first is not None:
        original_title = text(first)
        short = re.sub(r"^\d{4}_[^_]+_", "", original_title)
        if short != original_title:
            for child in list(first):
                if child.tag != f"{{{W}}}pPr":
                    first.remove(child)
            run = w("r")
            run.append(w("t", text=short if short.endswith("精读") else short + "精读"))
            first.append(run)
        replace_properties(first, "pPr", contract["titleParagraph"])
        apply_run_defaults(first, contract["titleRun"], w)
    for table in body.findall(f"{{{W}}}tbl"):
        replace_properties(table, "tblPr", contract["table"])
        old_grid = properties(table, "tblGrid")
        if old_grid is not None:
            table.remove(old_grid)
        table.insert(1, ET.fromstring(contract["grid"]))
        for row in table.findall(f"{{{W}}}tr"):
            cells = row.findall(f"{{{W}}}tc")
            if len(cells) != 2:
                continue
            source = contract["rows"].get(text(cells[0]).strip(), sample_row)
            replace_properties(row, "trPr", source["row"])
            for index, cell in enumerate(cells):
                shape = source["cells"][index]
                replace_properties(cell, "tcPr", shape["cell"])
                for paragraph in cell.iter(f"{{{W}}}p"):
                    old = properties(paragraph, "pPr")
                    numbering = copy.deepcopy(properties(old, "numPr"))
                    replace_properties(paragraph, "pPr", shape["paragraph"])
                    ppr = properties(paragraph, "pPr")
                    if numbering is not None and ppr is not None:
                        ppr.append(numbering)
                    apply_run_defaults(paragraph, shape["run"], w)
                fit_cell_figures(cell, w)
    footer = ET.Element(f"{{{W}}}ftr")
    paragraph = w("p")
    ppr = ET.fromstring(contract["footerParagraph"]) if contract.get("footerParagraph") else w("pPr")
    if properties(ppr, "jc") is None: ppr.append(w("jc", {"val": "right"}))
    paragraph.append(ppr)
    run = w("r")
    if contract.get("footerRun"): run.append(ET.fromstring(contract["footerRun"]))
    label = w("t", text=contract["footerText"]); label.set("{http://www.w3.org/XML/1998/namespace}space", "preserve"); run.append(label); paragraph.append(run)
    field = w("fldSimple", {"instr": " PAGE "}); run = w("r")
    if contract.get("footerRun"): run.append(ET.fromstring(contract["footerRun"]))
    run.append(w("t", text="1")); field.append(run); paragraph.append(field)
    footer.append(paragraph)
    filename = "reading-workspace-footer.xml"
    files["word/" + filename] = serialize_xml(footer, files["word/document.xml"])
    relationship = "rIdReadingWorkspaceFooter"
    node = w("footerReference", {"type": "default"}); node.set(f"{{{R}}}id", relationship); sect.insert(0, node)
    rels = ET.fromstring(files["word/_rels/document.xml.rels"])
    ET.SubElement(rels, f"{{{REL}}}Relationship", {"Id": relationship, "Type": R + "/footer", "Target": filename})
    files["word/_rels/document.xml.rels"] = serialize_xml(rels, files["word/_rels/document.xml.rels"])
    content = ET.fromstring(files["[Content_Types].xml"])
    ET.SubElement(content, f"{{{CT}}}Override", {"PartName": "/word/" + filename, "ContentType": "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"})
    files["[Content_Types].xml"] = serialize_xml(content, files["[Content_Types].xml"])
    return contract
