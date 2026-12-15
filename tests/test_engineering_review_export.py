import unittest
from decimal import Decimal
from io import BytesIO
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from src.backend_patches.engineering_review_export import build_workbook
from tests.test_export_replacement import OOXML_NS, row_values


def bidder(registration_id, name, **changes):
    item = dict(registration_id=registration_id, name=name, candidate=True, rank=None,
                quote=None, manager="", certificate="", offered_days=None, offered_quality="",
                source="", eligibility="pending")
    item.update(changes)
    return item


def state(*bidders, ranked=True, pricing="amount"):
    return dict(lot_id=41, project_name="配套工程", project_number="GC-001",
                lot_name="管线标段", lot_number="01", revision=3,
                settings=dict(location="南区", scope="敷设配套管线", days="180",
                              quality="项目要求的质量标准", ceiling="1234567.8900",
                              pricing=pricing, document_ref="招标文件第二版，第37页", ranked=ranked),
                bidders=list(bidders))


def read_export(data):
    output = build_workbook(data)
    if not isinstance(output, BytesIO) or output.tell() != 0:
        raise AssertionError("下载接口需要可从头读取的 BytesIO")
    with ZipFile(output) as archive:
        parts = {name: archive.read(name) for name in archive.namelist()}
    sheet = ET.fromstring(parts["xl/worksheets/sheet1.xml"])
    rows = [row_values(sheet, int(row.get("r"))) for row in sheet.findall("x:sheetData/x:row", OOXML_NS)]
    return rows, sheet, parts


class EngineeringReviewExportTests(unittest.TestCase):
    def test_ranked_sheet_keeps_each_selected_bidder_with_its_own_facts(self):
        first = bidder(8, "甲方建设", rank=1, quote=Decimal("0.00"), manager="林工",
                       certificate="二建 粤000007", source="评标报告附件3，第12页", eligibility="valid")
        second = bidder(7, "乙方建设", rank=2, quote="12345678901234567890.00400",
                        offered_days="178", offered_quality="企业承诺优良", eligibility="pending")
        hidden = bidder(9, "未选建设公司", candidate=False, rank=1, source="不得带出的资料")
        last = bidder(1, "尚待确认名次", eligibility="invalid")
        rows, _, parts = read_export(state(second, hidden, last, first))

        visible = [row for row in rows if row.get("B") in (first["name"], second["name"], last["name"])]
        self.assertEqual([row["B"] for row in visible], [first["name"], second["name"], last["name"]])
        self.assertEqual([str(row["A"]) for row in visible], ["1", "2", "待核"])
        self.assertEqual(visible[0]["C"], "0.00")
        self.assertEqual(visible[1]["C"], "12345678901234567890.00400")
        self.assertEqual(visible[0]["D"], "林工")
        self.assertEqual(visible[0]["E"], "二建 粤000007")
        self.assertEqual(visible[0]["H"], "评标报告附件3，第12页")
        self.assertEqual((visible[0]["F"], visible[0]["G"]), ("待核", "待核"))
        self.assertEqual((visible[1]["F"], visible[1]["G"]), ("178", "企业承诺优良"))
        self.assertEqual([row["I"] for row in visible], ["有效（人工确认）", "待人工确认", "无效（人工确认）"])
        values = [value for row in rows for value in row.values()]
        for expected in ("管线标段", "01", "GC-001", "3", "项目要求的质量标准", "180", "招标文件第二版，第37页"):
            self.assertIn(expected, values)
        self.assertTrue(any("待核草稿" in str(value) for value in values))
        for secret in (hidden["name"], hidden["source"]):
            self.assertNotIn(secret.encode(), b"".join(parts.values()))

    def test_unranked_keeps_input_order_and_omits_rank_even_when_stored(self):
        rows, _, _ = read_export(state(bidder(2, "乙方建设", rank=2), bidder(1, "甲方建设", rank=1), ranked=False))
        values = [value for row in rows for value in row.values()]
        self.assertTrue(any("不排序" in str(value) for value in values))
        self.assertNotIn("名次", values)
        visible = [row for row in rows if row.get("A") in ("乙方建设", "甲方建设")]
        self.assertEqual([row["A"] for row in visible], ["乙方建设", "甲方建设"])
        self.assertFalse(any("1" in row.values() or "2" in row.values() for row in visible))

    def test_rate_quotes_have_a_literal_percent_and_preserve_decimal_places(self):
        cases = (("reduction", "0.0000", "0.0000%", "投标下浮率（%）"),
                 ("rate", "8.690%", "8.690%", "投标费率（%）"),
                 ("rate", "4.500％", "4.500％", "投标费率（%）"),
                 ("rate", 0, "0%", "投标费率（%）"),
                 ("reduction", "", "待核", "投标下浮率（%）"))
        for pricing, original, expected, heading in cases:
            with self.subTest(pricing=pricing, original=original):
                data = state(bidder(1, "合成建设", quote=original), pricing=pricing)
                data["settings"]["ceiling"] = Decimal("0.000")
                rows, _, _ = read_export(data)
                self.assertTrue(any(row.get("C") == heading for row in rows))
                self.assertEqual(next(row for row in rows if row.get("B") == "合成建设")["C"], expected)
                self.assertTrue(any("最高投标限价（元）" in row.values() and "0.000" in row.values() for row in rows))

    def test_formula_like_text_round_trips_as_text_including_project_and_sources(self):
        name = '=HYPERLINK("https://example.invalid/","A&B")'
        data = state(bidder(10, name, source="=1+2", certificate="<证书>&007"))
        data["project_name"] = "@甲方工程"
        data["settings"]["document_ref"] = "+校核底稿"
        rows, sheet, parts = read_export(data)
        values = [value for row in rows for value in row.values()]
        for expected in (name, "=1+2", "<证书>&007", "@甲方工程", "+校核底稿"):
            self.assertIn(expected, values)
        self.assertFalse(sheet.findall(".//x:f", OOXML_NS))
        self.assertFalse(sheet.findall(".//x:hyperlink", OOXML_NS))
        self.assertFalse(any(b'TargetMode="External"' in part for part in parts.values()))

    def test_empty_whole_project_scope_does_not_carry_another_lots_data(self):
        other = state(bidder(1, "同一报名的其他标段记录"))
        other_rows, _, _ = read_export(other)
        self.assertTrue(any("同一报名的其他标段记录" in row.values() for row in other_rows))
        data = state(bidder(1, "未选企业", candidate=False))
        data.update(lot_id=None, lot_name="其他标段名称", lot_number="其他标段编号", revision=0)
        rows, _, parts = read_export(data)
        values = [value for row in rows for value in row.values()]
        self.assertIn("项目整体", values)
        self.assertIn("0", values)
        self.assertTrue(any("尚未选定" in str(value) for value in values))
        for secret in ("未选企业", "其他标段名称", "其他标段编号", "同一报名的其他标段记录"):
            self.assertNotIn(secret.encode(), b"".join(parts.values()))

    def test_long_chinese_text_prints_in_wrapped_rows_with_repeating_headings(self):
        scope = "管线勘察、材料供应和道路恢复工程。" * 210
        quality = ("按约定的技术标准核对试验记录。" * 28 + "\n") * 2
        data = state(bidder(1, "工程建设", rank=1, offered_quality=quality))
        data["settings"]["scope"] = scope
        rows, sheet, parts = read_export(data)
        scope_rows = [row["C"] for row in rows if row.get("A", "").startswith("招标范围")]
        self.assertGreater(len(scope_rows), 1)
        self.assertEqual("".join(scope_rows), scope)
        quality_rows = [row for row in rows if row.get("B", "").startswith("工程建设")]
        self.assertEqual("".join(row["G"] for row in quality_rows), quality)
        setup = sheet.find("x:pageSetup", OOXML_NS)
        self.assertEqual((setup.get("orientation"), setup.get("fitToWidth"), setup.get("fitToHeight")),
                         ("landscape", "1", "0"))
        self.assertTrue(all(float(row.get("ht", 0)) <= 409 for row in sheet.findall("x:sheetData/x:row", OOXML_NS)))
        workbook = ET.fromstring(parts["xl/workbook.xml"])
        print_titles = workbook.find(".//x:definedName[@name='_xlnm.Print_Titles']", OOXML_NS)
        header_index = next(i for i, row in enumerate(rows, 1) if "候选人名称" in row.values())
        self.assertIn(f"${header_index}:${header_index}", print_titles.text)


if __name__ == "__main__":
    unittest.main()
