using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;

namespace TeamAgent.LocalFiles
{
    internal static partial class Office
    {
        private static readonly XNamespace W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        private static readonly XNamespace S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        private static readonly XNamespace P = "http://schemas.openxmlformats.org/presentationml/2006/main";
        private static readonly XNamespace A = "http://schemas.openxmlformats.org/drawingml/2006/main";
        private static readonly XNamespace R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        private static readonly XNamespace PR = "http://schemas.openxmlformats.org/package/2006/relationships";
        private static readonly XNamespace CT = "http://schemas.openxmlformats.org/package/2006/content-types";

        internal static string FileExtension(string tool)
        {
            switch (tool)
            {
                case "local_word": return ".docx";
                case "local_excel": return ".xlsx";
                case "local_powerpoint": return ".pptx";
                default: throw new FileRequestException("未知的 Office 工具");
            }
        }

        internal static Stream Template(string tool)
        {
            string name = tool == "local_word" ? "word" : tool == "local_excel" ? "excel" : "slides";
            return File.OpenRead(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "templates", name + FileExtension(tool)));
        }

        private static void Validate(ZipArchive archive)
        {
            Require(archive.Entries.Count <= 2500 && archive.Entries.Sum(item => item.Length) <= 96L * 1024 * 1024 &&
                archive.Entries.Select(item => item.FullName).Distinct(StringComparer.OrdinalIgnoreCase).Count() == archive.Entries.Count &&
                !archive.Entries.Any(item => item.FullName.EndsWith("vbaProject.bin", StringComparison.OrdinalIgnoreCase)),
                "文档结构超出处理范围或包含宏");
        }

        private static XDocument Xml(ZipArchive archive, string part)
        {
            var entry = archive.GetEntry(part);
            Require(entry != null, "Office 文档缺少必要内容");
            using (var stream = entry.Open())
            using (var reader = XmlReader.Create(stream, new XmlReaderSettings {
                DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 12 * 1024 * 1024,
            }))
                return XDocument.Load(reader, LoadOptions.PreserveWhitespace);
        }

        private static void SaveXml(ZipArchive archive, string part, XDocument xml)
        {
            var old = archive.GetEntry(part);
            if (old != null) old.Delete();
            using (var stream = archive.CreateEntry(part, CompressionLevel.Optimal).Open())
                xml.Save(stream, SaveOptions.DisableFormatting);
        }

        internal static object Read(Stream stream, Request request)
        {
            using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
            {
                Validate(archive);
                if (request.Tool == "local_word")
                    return ReadLines("Word 正文", Xml(archive, "word/document.xml").Descendants(W + "p")
                        .Select(p => String.Concat(p.Descendants(W + "t").Select(t => t.Value))), request.Number("offset"));
                return request.Tool == "local_excel" ? ReadExcel(archive, request) : ReadSlides(archive, request);
            }
        }

        internal static void Write(Stream source, string output, Request request)
        {
            using (source)
            using (var copy = new FileStream(output, FileMode.Truncate, FileAccess.ReadWrite, FileShare.None))
            {
                source.CopyTo(copy);
                copy.Position = 0;
                using (var archive = new ZipArchive(copy, ZipArchiveMode.Update, true))
                {
                    Validate(archive);
                    if (request.Tool == "local_word") WriteWord(archive, request);
                    else if (request.Tool == "local_excel") WriteExcel(archive, request);
                    else WriteSlides(archive, request);
                }
            }
        }

        private static object ReadLines(string name, IEnumerable<string> lines, int offset)
        {
            var items = lines.Skip(offset).Take(31).ToList();
            var page = new List<string>();
            int length = 0;
            foreach (var line in items.Take(30))
            {
                var visible = line.Length > 6500 ? line.Substring(0, 6500) + "…（本段已截断）" : line;
                if (length + visible.Length + 1 >= 7000) break;
                page.Add(visible);
                length += visible.Length + 1;
            }
            if (page.Count < items.Count) page.Add("下一页 offset=" + (offset + page.Count));
            return Files.Result(name, page);
        }

        private static IEnumerable<string> Lines(string value)
        {
            return value.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        }

        private static void Require(bool condition, string message)
        {
            if (!condition) throw new FileRequestException(message);
        }

        private static int ReplaceRuns(XElement paragraph, XName textName, string find, string replacement)
        {
            Require(find.Length > 0, "请提供需要替换的字符串");
            var nodes = paragraph.Descendants(textName).Where(item => item.Value.Length != 0).ToArray();
            var starts = new int[nodes.Length];
            for (int i = 1; i < nodes.Length; i++) starts[i] = starts[i - 1] + nodes[i - 1].Value.Length;
            string original = String.Concat(nodes.Select(item => item.Value));
            var matches = new List<int>();
            for (int i = original.IndexOf(find, StringComparison.Ordinal); i >= 0;
                i = original.IndexOf(find, i + find.Length, StringComparison.Ordinal))
            {
                matches.Add(i);
                Require((long)matches.Count * replacement.Length <= 1000000, "替换范围过大");
            }
            int last = nodes.Length - 1;
            for (int i = matches.Count - 1; i >= 0; i--)
            {
                int start = matches[i], end = start + find.Length - 1;
                while (starts[last] > end) last--;
                int first = last;
                while (starts[first] > start) first--;
                string prefix = nodes[first].Value.Substring(0, start - starts[first]);
                string suffix = nodes[last].Value.Substring(end - starts[last] + 1);
                nodes[first].Value = prefix + replacement + (first == last ? suffix : "");
                nodes[first].SetAttributeValue(XNamespace.Xml + "space", "preserve");
                if (first == last) continue;
                for (int j = first + 1; j < last; j++) nodes[j].Value = "";
                nodes[last].Value = suffix;
            }
            return matches.Count;
        }

        private static void WriteWord(ZipArchive archive, Request request)
        {
            const string part = "word/document.xml";
            var xml = Xml(archive, part);
            var body = xml.Root.Element(W + "body");
            Require(body != null, "Word 文档没有正文");
            var text = request.Text("text");
            if (request.Operation == "replace")
            {
                Require(request.Arguments.ContainsKey("text"), "请提供替换文字");
                var count = body.Descendants(W + "p").Sum(p => ReplaceRuns(p, W + "t", request.Text("find"), text));
                Require(count > 0, "没有找到要替换的文字");
            }
            else if (request.Operation == "create" || request.Operation == "append")
            {
                var section = body.Element(W + "sectPr");
                foreach (var line in Lines(text))
                {
                    var paragraph = new XElement(W + "p", new XElement(W + "r",
                        new XElement(W + "t", new XAttribute(XNamespace.Xml + "space", "preserve"), line)));
                    if (section == null) body.Add(paragraph); else section.AddBeforeSelf(paragraph);
                }
            }
            else throw new FileRequestException("未知的 Word 操作");
            SaveXml(archive, part, xml);
        }

        private static XElement Relationship(XDocument relationships, XElement reference)
        {
            return relationships.Root.Elements(PR + "Relationship").Single(item =>
                (string)item.Attribute("Id") == (string)reference.Attribute(R + "id"));
        }

        private static string Part(XElement relationship, string folder, string prefix)
        {
            var target = (string)relationship.Attribute("Target") ?? "";
            var part = target.StartsWith("/") ? target.Substring(1) : folder + "/" + target;
            Require((string)relationship.Attribute("TargetMode") != "External" &&
                Regex.IsMatch(part, @"\A" + prefix + @"/[a-zA-Z0-9_.-]+\.xml\z"), "Office 文档部件不受支持");
            return part;
        }
    }
}
