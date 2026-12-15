using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace TeamAgent.LocalFiles
{
    internal static partial class Office
    {
        private sealed class Address
        {
            internal readonly int Row;
            internal readonly int Col;
            internal Address(int row, int col) { Row = row; Col = col; }
            internal Address(string value)
            {
                var match = Regex.Match(value ?? "", @"\A([A-Za-z]{1,3})([1-9][0-9]{0,6})\z");
                Require(match.Success, "请输入有效的 A1 单元格地址");
                Row = Int32.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
                foreach (var letter in match.Groups[1].Value.ToUpperInvariant()) Col = 26 * Col + letter - 'A' + 1;
                Require(Row <= 1048576 && Col <= 16384, "单元格超出 Excel 范围");
            }
            public override string ToString()
            {
                var name = "";
                for (int col = Col; col > 0; col = (col - 1) / 26) name = (char)('A' + (col - 1) % 26) + name;
                return name + Row.ToString(CultureInfo.InvariantCulture);
            }
        }

        private static Address[] Bounds(string value)
        {
            var parts = value.Split(':');
            Require(parts.Length <= 2, "范围必须为 A1 或 A1:B2");
            var start = new Address(parts[0]);
            var end = new Address(parts.Length == 2 ? parts[1] : parts[0]);
            CheckBounds(start, end);
            return new[] { start, end };
        }

        private static void CheckBounds(Address start, Address end)
        {
            Require(end.Row >= start.Row && end.Row <= 1048576 && end.Col >= start.Col && end.Col <= 16384 &&
                (long)(end.Row - start.Row + 1) * (end.Col - start.Col + 1) <= 400,
                "一次最多处理 400 个有效单元格");
        }

        private static XElement FindSheet(XDocument workbook, string name)
        {
            var sheets = workbook.Descendants(S + "sheet").ToList();
            var sheet = name.Length == 0 ? sheets.FirstOrDefault() : sheets.FirstOrDefault(item =>
                String.Equals((string)item.Attribute("name"), name, StringComparison.OrdinalIgnoreCase));
            Require(sheet != null, "找不到工作表，请先列出工作表");
            return sheet;
        }

        private static string SheetPart(ZipArchive archive, XElement sheet)
        {
            return Part(Relationship(Xml(archive, "xl/_rels/workbook.xml.rels"), sheet), "xl", "xl/worksheets");
        }

        private static bool InBounds(Address address, Address[] bound)
        {
            return address.Row >= bound[0].Row && address.Row <= bound[1].Row &&
                address.Col >= bound[0].Col && address.Col <= bound[1].Col;
        }

        private static object ReadExcel(ZipArchive archive, Request request)
        {
            var workbook = Xml(archive, "xl/workbook.xml");
            if (request.Operation == "sheets")
                return Files.Result("Excel 工作表", workbook.Descendants(S + "sheet")
                    .Take(200).Select(item => (string)item.Attribute("name")));
            var region = Bounds(request.Text("range", "A1:D20"));
            var part = SheetPart(archive, FindSheet(workbook, request.Text("sheet")));
            var shared = archive.GetEntry("xl/sharedStrings.xml") == null ? new string[0] :
                Xml(archive, "xl/sharedStrings.xml").Descendants(S + "si")
                    .Select(item => String.Concat(item.Descendants(S + "t").Select(t => t.Value))).ToArray();
            var values = new List<string>();
            foreach (var cell in Xml(archive, part).Descendants(S + "c"))
            {
                var address = new Address((string)cell.Attribute("r"));
                if (!InBounds(address, region)) continue;
                var text = (string)cell.Element(S + "v") ?? "";
                var kind = (string)cell.Attribute("t");
                int index;
                if (kind == "s" && Int32.TryParse(text, out index) && index >= 0 && index < shared.Length) text = shared[index];
                if (kind == "inlineStr") text = String.Concat(cell.Descendants(S + "t").Select(t => t.Value));
                var formula = cell.Element(S + "f");
                if (formula != null) text = "=" + formula.Value + " [缓存: " + text + "]";
                values.Add(address + ": " + (text.Length > 500 ? text.Substring(0, 500) + "…" : text));
            }
            return Files.Result("Excel 读取", values);
        }

        private static void WriteExcel(ZipArchive archive, Request request)
        {
            const string workbookPart = "xl/workbook.xml";
            var workbook = Xml(archive, workbookPart);
            var name = request.Text("sheet");
            var create = request.Operation == "create";
            var sheet = FindSheet(workbook, create ? "" : name);
            if (create && name.Length > 0)
            {
                Require(name.Length <= 31 && name.IndexOfAny(new[] { '/', '\\', '?', '*', '[', ']', ':' }) < 0, "工作表名称无效");
                sheet.SetAttributeValue("name", name);
            }
            object raw;
            var provided = request.Arguments.TryGetValue("values", out raw);
            if (create && !provided) { SaveXml(archive, workbookPart, workbook); return; }
            var part = SheetPart(archive, sheet);
            var xml = Xml(archive, part);
            var data = xml.Root.Element(S + "sheetData");
            Require(data != null, "工作表缺少单元格数据");
            if (request.Operation == "clear")
            {
                var region = Bounds(request.Text("range"));
                foreach (var cell in data.Descendants(S + "c"))
                    if (InBounds(new Address((string)cell.Attribute("r")), region)) SetCell(cell, null);
            }
            else
            {
                Require(provided && raw is object[] && (create || request.Operation == "write"), "请提供二维 values");
                string range = request.Text("range", "A1");
                var region = Bounds(range);
                var start = region[0];
                var values = (object[])raw;
                Require(values.Length > 0 && values.Length <= 100 && values.All(item => item is object[]), "values 必须为二维数组");
                int width = values.Max(item => ((object[])item).Length);
                var end = new Address(start.Row + values.Length - 1, start.Col + width - 1);
                CheckBounds(start, end);
                Require(range.IndexOf(':') < 0 || (end.Row <= region[1].Row && end.Col <= region[1].Col), "values 超出指定范围");
                for (int i = 0; i < values.Length; i++)
                {
                    var line = (object[])values[i];
                    for (int j = 0; j < line.Length; j++) WriteCell(data, new Address(start.Row + i, start.Col + j), line[j]);
                }
            }
            var dimension = xml.Root.Element(S + "dimension");
            if (dimension != null) dimension.Remove();
            var calc = workbook.Root.Element(S + "calcPr");
            if (calc != null) calc.SetAttributeValue("fullCalcOnLoad", "1");
            SaveXml(archive, workbookPart, workbook);
            SaveXml(archive, part, xml);
        }

        private static void WriteCell(XElement data, Address address, object value)
        {
            var row = data.Elements(S + "row").FirstOrDefault(item => (int?)item.Attribute("r") == address.Row);
            if (row == null)
            {
                row = new XElement(S + "row", new XAttribute("r", address.Row));
                var after = data.Elements(S + "row").FirstOrDefault(item => (int?)item.Attribute("r") > address.Row);
                if (after == null) data.Add(row); else after.AddBeforeSelf(row);
            }
            string key = address.ToString();
            var cell = row.Elements(S + "c").FirstOrDefault(item => (string)item.Attribute("r") == key);
            if (cell == null)
            {
                cell = new XElement(S + "c", new XAttribute("r", key));
                var after = row.Elements(S + "c").FirstOrDefault(item => new Address((string)item.Attribute("r")).Col > address.Col);
                if (after == null) row.Add(cell); else after.AddBeforeSelf(cell);
            }
            SetCell(cell, value);
        }

        private static void SetCell(XElement cell, object value)
        {
            cell.Elements().Where(item => item.Name == S + "v" || item.Name == S + "is" || item.Name == S + "f").Remove();
            cell.SetAttributeValue("t", null);
            if (value == null) return;
            var text = value as string;
            if (text != null)
            {
                Require(text.Length <= 8000, "单元格文本过长");
                cell.SetAttributeValue("t", "inlineStr");
                cell.AddFirst(new XElement(S + "is", new XElement(S + "t",
                    new XAttribute(XNamespace.Xml + "space", "preserve"), text)));
            }
            else if (value is bool)
            {
                cell.SetAttributeValue("t", "b");
                cell.AddFirst(new XElement(S + "v", (bool)value ? 1 : 0));
            }
            else
            {
                Require(value is int || value is long || value is decimal || value is double, "单元格值必须为文本、布尔或数值");
                cell.AddFirst(new XElement(S + "v", Convert.ToString(value, CultureInfo.InvariantCulture)));
            }
        }
    }
}
