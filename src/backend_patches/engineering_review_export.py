"""Build the engineering candidate checklist from one project or lot snapshot."""

from io import BytesIO
import re
from unicodedata import east_asian_width
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ENGINEERING_REVIEW_EXPORT_SIGNATURE = "engineering-review-export-v1"

_SHEET = "工程中标候选人公示核对表"
_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_DOC_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG = "http://schemas.openxmlformats.org/package/2006"
_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml"
_WIDTHS = (8, 25, 20, 13, 22, 11, 24, 25, 14)
_COLS = "ABCDEFGHI"
_PENDING = "待核"
_PRICING = {
    "amount": ("金额报价", "投标报价（元）"),
    "reduction": ("下浮率", "投标下浮率（%）"),
    "rate": ("费率", "投标费率（%）"),
}
_ELIGIBILITY = {"valid": "有效（人工确认）", "invalid": "无效（人工确认）"}
_TITLE, _NOTE, _LABEL, _TEXT, _CENTER, _QUOTE, _SECTION, _HEADING, _CHECK = range(1, 10)


def _display(value):
    if value is None or not str(value).strip():
        return _PENDING
    return str(value).replace("\r\n", "\n").replace("\r", "\n")


def _excel_text(value):
    # Preserve literal Excel escape sequences and encode XML 1.0 control characters.
    value = re.sub(r"_(?=[xX][0-9a-fA-F]{4}_)", "_x005F_", value)
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]",
                  lambda item: f"_x{ord(item[0]):04X}_", value)


def _chunks(text, width):
    """Bound printed row height while preserving all text, including line breaks."""
    start = used = 0
    lines = 1
    for index, char in enumerate(text):
        if char == "\n":
            lines += 1
            if lines > 12:
                yield text[start:index + 1], lines
                start, lines = index + 1, 1
            used = 0
            continue
        size = 2 if east_asian_width(char) in ("F", "W") else 1
        if char == "\t":
            size = 4
        if used + size > width:
            if lines == 12:
                yield text[start:index], lines
                start, lines = index, 1
            else:
                lines += 1
            used = 0
        used += size
    if start < len(text) or not text:
        yield text[start:], lines


class _ReviewSheet:
    def __init__(self):
        self.root = ET.Element("worksheet", xmlns=_NS)
        properties = ET.SubElement(self.root, "sheetPr")
        ET.SubElement(properties, "pageSetUpPr", fitToPage="1")
        views = ET.SubElement(self.root, "sheetViews")
        ET.SubElement(views, "sheetView", workbookViewId="0", showGridLines="0")
        columns = ET.SubElement(self.root, "cols")
        for index, width in enumerate(_WIDTHS, 1):
            ET.SubElement(columns, "col", min=str(index), max=str(index), width=str(width), customWidth="1")
        self.data = ET.SubElement(self.root, "sheetData")
        self.merges = ET.SubElement(self.root, "mergeCells")

    def row(self, *fields, min_height=23, carry=None):
        """Fields are (column span, value, style). Repeat the subject on a continuation."""
        positions = []
        start = 0
        for span, value, style in fields:
            width = max(4, int(sum(_WIDTHS[start:start + span]) * 0.83) - 2)
            positions.append((start, span, style, width, list(_chunks(value, width))))
            start += span
        for part in range(max(len(chunks) for *_, chunks in positions)):
            index = len(self.data) + 1
            row = ET.SubElement(self.data, "row", r=str(index), customHeight="1")
            height = min_height
            for field_index, (start, span, style, width, chunks) in enumerate(positions):
                if part < len(chunks):
                    value, lines = chunks[part]
                elif field_index == carry:
                    subject = chunks[0][0].split("\n")[0]
                    value = (subject if len(subject) <= 18 else subject[:18] + "…") + "（续）"
                    _, lines = next(_chunks(value, width))
                else:
                    value, lines = "", 1
                height = max(height, 16 * lines + 6)
                address = f"{_COLS[start]}{index}"
                cell_style = str(_CHECK if value == _PENDING else style)
                cell = ET.SubElement(row, "c", r=address, s=cell_style, t="inlineStr")
                inline = ET.SubElement(cell, "is")
                ET.SubElement(inline, "t", {"xml:space": "preserve"}).text = _excel_text(value)
                if span > 1:
                    end = start + span - 1
                    ET.SubElement(self.merges, "mergeCell", ref=f"{address}:{_COLS[end]}{index}")
                    for col in _COLS[start + 1:end + 1]:
                        ET.SubElement(row, "c", r=f"{col}{index}", s=cell_style)
            row.set("ht", str(height))

    def field(self, label, value):
        self.row((2, label, _LABEL), (7, _display(value), _TEXT), carry=0)

    def pair(self, label1, value1, label2, value2):
        self.row((2, label1, _LABEL), (2, _display(value1), _TEXT),
                 (1, label2, _LABEL), (4, _display(value2), _TEXT))

    def finish(self):
        self.merges.set("count", str(len(self.merges)))
        ET.SubElement(self.root, "printOptions", horizontalCentered="1")
        ET.SubElement(self.root, "pageMargins", left="0.28", right="0.28", top="0.32", bottom="0.45",
                      header="0.16", footer="0.18")
        ET.SubElement(self.root, "pageSetup", paperSize="9", orientation="landscape", fitToWidth="1", fitToHeight="0")
        footer = ET.SubElement(self.root, "headerFooter")
        ET.SubElement(footer, "oddFooter").text = f"&L{_SHEET}　·　内部核对稿&R第 &P 页 / 共 &N 页"
        return ET.tostring(self.root, encoding="utf-8", xml_declaration=True)


def _styles():
    # Font, fill, border and alignment for each style index above.
    definitions = ((0, 0, 0, "left"), (1, 2, 0, "center"), (0, 3, 0, "left"), (2, 3, 1, "left"),
                   (0, 0, 1, "left"), (0, 0, 1, "center"), (0, 0, 1, "right"), (2, 4, 1, "left"),
                   (2, 4, 1, "center"), (3, 0, 1, "center"))
    styles = "".join(
        f'<xf numFmtId="0" fontId="{font}" fillId="{fill}" borderId="{border}" xfId="0" '
        'applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">'
        f'<alignment horizontal="{align}" vertical="center" wrapText="1"/></xf>'
        for font, fill, border, align in definitions
    )
    fonts = "".join(
        f'<font>{bold}<sz val="{size}"/><color rgb="{color}"/><name val="微软雅黑"/></font>'
        for size, color, bold in ((11, "FF203549", ""), (17, "FFFFFFFF", "<b/>"),
                                  (11, "FF183D54", "<b/>"), (11, "FF874F17", ""))
    )
    fills = "".join(f'<fill><patternFill patternType="solid"><fgColor rgb="{color}"/>'
                    '<bgColor indexed="64"/></patternFill></fill>'
                    for color in ("FF24485F", "FFEFF4F6", "FFD8E6EA"))
    edges = "".join(f'<{side} style="thin"><color rgb="FFADBDC4"/></{side}>'
                    for side in ("left", "right", "top", "bottom"))
    return f'''<styleSheet xmlns="{_NS}">
      <fonts count="4">{fonts}</fonts>
      <fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>{fills}</fills>
      <borders count="2"><border/><border>{edges}<diagonal/></border></borders>
      <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="{len(definitions)}">{styles}</cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>'''


def build_workbook(state) -> BytesIO:
    """Return a printable XLSX for the selected candidates in this snapshot."""
    settings = state["settings"]
    ranked = settings.get("ranked") is True
    pricing = settings.get("pricing")
    method, quote_heading = _PRICING.get(pricing, (_PENDING, "投标报价（单位待核）"))
    selected = [bidder for bidder in state["bidders"] if bidder.get("candidate") is True]
    if ranked:
        selected.sort(key=lambda bidder: (bidder.get("rank") is None, bidder.get("rank")))

    sheet = _ReviewSheet()
    sheet.row((9, _SHEET, _TITLE), min_height=36)
    sheet.row((9, "内部待核草稿　｜　请对照招标文件、投标文件和评标报告核对公示内容。", _NOTE))
    sheet.field("项目名称", state.get("project_name"))
    whole_project = state.get("lot_id") in (None, 0)
    sheet.pair("项目编号", state.get("project_number"), "适用范围", "项目整体" if whole_project else "本标段")
    if not whole_project:
        sheet.pair("标段名称", state.get("lot_name"), "标段编号", state.get("lot_number"))
    sheet.field("工程地点", settings.get("location"))
    sheet.field("招标范围", settings.get("scope"))
    sheet.pair("工期要求（日历天）", settings.get("days"), "最高投标限价（元）", settings.get("ceiling"))
    sheet.field("质量要求", settings.get("quality"))
    sheet.field("招标文件依据及版本", settings.get("document_ref"))
    sheet.pair("报价方式", method, "台账修订号", state.get("revision"))

    sheet.row((9, "中标候选人（按名次列示）" if ranked else "中标候选人（不排序）", _SECTION))
    headings = ([(1, "名次", _HEADING), (1, "候选人名称", _HEADING)] if ranked
                else [(2, "候选人名称", _HEADING)])
    headers = (quote_heading, "项目负责人", "负责人证书名称及编号", "承诺工期（日历天）",
               "承诺质量标准", "投标响应来源或核对依据", "投标有效性（人工确认）")
    print_title = len(sheet.data) + 1
    sheet.row(*headings, *((1, title, _HEADING) for title in headers), min_height=40)
    for bidder in selected:
        name = _display(bidder.get("name"))
        identity = ([(1, _display(bidder.get("rank")), _CENTER), (1, name, _TEXT)] if ranked
                    else [(2, name, _TEXT)])
        quote = _display(bidder.get("quote"))
        # Rates arrive as percentage points. Inline strings preserve their decimal places and large amounts.
        if pricing in ("reduction", "rate") and quote != _PENDING and not quote.endswith(("%", "％")):
            quote += "%"
        validity = _ELIGIBILITY.get(bidder.get("eligibility"), "待人工确认")
        sheet.row(*identity, (1, quote, _QUOTE), (1, _display(bidder.get("manager")), _CENTER),
                  (1, _display(bidder.get("certificate")), _TEXT), (1, _display(bidder.get("offered_days")), _CENTER),
                  (1, _display(bidder.get("offered_quality")), _TEXT), (1, _display(bidder.get("source")), _TEXT),
                  (1, validity, _CENTER if bidder.get("eligibility") == "valid" else _CHECK), carry=1 if ranked else 0)
    if not selected:
        sheet.row((9, "当前范围尚未选定中标候选人。", _NOTE))
    return _package(sheet, print_title)


def _package(sheet, print_title):
    content_types = f'''<Types xmlns="{_PKG}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="{_MIME}.sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="{_MIME}.styles+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="{_MIME}.worksheet+xml"/></Types>'''
    root_rels = f'''<Relationships xmlns="{_PKG}/relationships">
      <Relationship Id="rId1" Type="{_DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>'''
    workbook_rels = f'''<Relationships xmlns="{_PKG}/relationships">
      <Relationship Id="rId1" Type="{_DOC_REL}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="{_DOC_REL}/styles" Target="styles.xml"/></Relationships>'''
    workbook = f'''<workbook xmlns="{_NS}" xmlns:r="{_DOC_REL}">
      <sheets><sheet name="{_SHEET}" sheetId="1" r:id="rId1"/></sheets>
      <definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">'{_SHEET}'!$A$1:$I${len(sheet.data)}</definedName>
      <definedName name="_xlnm.Print_Titles" localSheetId="0">'{_SHEET}'!${print_title}:${print_title}</definedName></definedNames></workbook>'''
    parts = {"[Content_Types].xml": content_types, "_rels/.rels": root_rels, "xl/workbook.xml": workbook,
             "xl/_rels/workbook.xml.rels": workbook_rels, "xl/styles.xml": _styles(),
             "xl/worksheets/sheet1.xml": sheet.finish()}
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        for path, contents in parts.items():
            archive.writestr(ZipInfo(path), contents, compress_type=ZIP_DEFLATED)
    output.seek(0)
    return output
