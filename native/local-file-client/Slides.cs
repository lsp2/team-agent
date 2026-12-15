using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace TeamAgent.LocalFiles
{
    internal static partial class Office
    {
        private const string Publication = "ppt/presentation.xml";
        private const string PublicationRelationships = "ppt/_rels/presentation.xml.rels";

        private static object ReadSlides(ZipArchive archive, Request request)
        {
            var publication = Xml(archive, Publication);
            var relationships = Xml(archive, PublicationRelationships);
            var slides = publication.Descendants(P + "sldId").ToList();
            var selected = request.Number("slide");
            if (selected == 0)
                return Files.Result("PowerPoint 页码", new[] { "共 " + slides.Count + " 页，请指定 slide 页码读取" });
            Require(selected <= slides.Count, "幻灯片页码不存在");
            var part = Part(Relationship(relationships, slides[selected - 1]), "ppt", "ppt/slides");
            var lines = Xml(archive, part).Descendants(A + "p")
                .Select(paragraph => String.Concat(paragraph.Descendants(A + "t").Select(item => item.Value)));
            return ReadLines("PowerPoint 第 " + selected + " 页", lines, request.Number("offset"));
        }

        private static void WriteSlides(ZipArchive archive, Request request)
        {
            var publication = Xml(archive, Publication);
            var relationships = Xml(archive, PublicationRelationships);
            var slideList = publication.Root.Element(P + "sldIdLst");
            Require(slideList != null, "当前演示文稿没有幻灯片列表");
            var slides = slideList.Elements(P + "sldId").ToList();
            var selected = request.Number("slide");
            if (request.Operation == "create")
            {
                Require(slides.Count == 1, "演示文稿模板内容无效");
                var part = Part(Relationship(relationships, slides[0]), "ppt", "ppt/slides");
                SaveXml(archive, part, SetSlideText(Xml(archive, part), request.Text("text")));
                return;
            }
            if (request.Operation == "append")
            {
                AppendSlide(archive, publication, relationships, slideList, request.Text("text"));
                return;
            }
            Require(selected >= 1 && selected <= slides.Count, "请指定有效的幻灯片页码");
            var slide = slides[selected - 1];
            var relationship = Relationship(relationships, slide);
            var slidePart = Part(relationship, "ppt", "ppt/slides");
            if (request.Operation == "delete_slide")
            {
                Require(slides.Count > 1, "至少保留一张幻灯片");
                var id = (string)relationship.Attribute("Id");
                var packageRelationships = "ppt/slides/_rels/" + Path.GetFileName(slidePart) + ".rels";
                publication.Descendants(P + "sld").Where(item => (string)item.Attribute(R + "id") == id).Remove();
                slide.Remove();
                relationship.Remove();
                archive.GetEntry(slidePart).Delete();
                var oldRelationships = archive.GetEntry(packageRelationships);
                if (oldRelationships != null) oldRelationships.Delete();
                var types = Xml(archive, "[Content_Types].xml");
                types.Root.Elements(CT + "Override").Where(item => (string)item.Attribute("PartName") == "/" + slidePart).Remove();
                SaveXml(archive, "[Content_Types].xml", types);
                SaveXml(archive, Publication, publication);
                SaveXml(archive, PublicationRelationships, relationships);
            }
            else if (request.Operation == "replace")
            {
                Require(request.Arguments.ContainsKey("text"), "请提供替换文字");
                var xml = Xml(archive, slidePart);
                int count = xml.Descendants(A + "p").Sum(p => ReplaceRuns(p, A + "t", request.Text("find"), request.Text("text")));
                Require(count > 0, "幻灯片中没有找到要替换的文字");
                SaveXml(archive, slidePart, xml);
            }
            else throw new FileRequestException("未知的 PowerPoint 操作");
        }

        private static XDocument SetSlideText(XDocument document, string text)
        {
            var shapes = document.Descendants(P + "txBody").Take(2).ToArray();
            Require(shapes.Length == 2, "本机幻灯片模板缺少标题或正文");
            var lines = Lines(text).ToArray();
            for (int i = 0; i < 2; i++)
            {
                shapes[i].Elements(A + "p").Remove();
                var values = i == 0 ? lines.Take(1).ToArray() : lines.Skip(1).DefaultIfEmpty("").ToArray();
                foreach (var line in values)
                    shapes[i].Add(new XElement(A + "p", new XElement(A + "r", new XElement(A + "t", line))));
            }
            return document;
        }

        private static void AppendSlide(ZipArchive archive, XDocument publication, XDocument relationships, XElement slideList, string text)
        {
            var layout = archive.Entries.FirstOrDefault(item =>
                Regex.IsMatch(item.FullName, @"\Appt/slideLayouts/slideLayout[0-9]+\.xml\z"));
            Require(layout != null, "演示文稿没有可引用的版式");
            XDocument slide;
            using (var template = new ZipArchive(Template("local_powerpoint"), ZipArchiveMode.Read))
                slide = SetSlideText(Xml(template, "ppt/slides/slide1.xml"), text);
            var suffix = Guid.NewGuid().ToString("N");
            var name = "slide-team-" + suffix + ".xml";
            var target = "slides/" + name;
            var part = "ppt/" + target;
            var relationId = "rIdTeam" + suffix;
            var next = slideList.Elements(P + "sldId").Select(item => (uint)item.Attribute("id")).DefaultIfEmpty(255U).Max() + 1;
            slideList.Add(new XElement(P + "sldId", new XAttribute("id", next), new XAttribute(R + "id", relationId)));
            relationships.Root.Add(new XElement(PR + "Relationship", new XAttribute("Id", relationId),
                new XAttribute("Target", target), new XAttribute("Type", R.NamespaceName + "/slide")));
            var slideRelationships = new XDocument(new XElement(PR + "Relationships",
                new XElement(PR + "Relationship", new XAttribute("Id", "rId1"),
                    new XAttribute("Target", "../slideLayouts/" + Path.GetFileName(layout.FullName)),
                    new XAttribute("Type", R.NamespaceName + "/slideLayout"))));
            var types = Xml(archive, "[Content_Types].xml");
            types.Root.Add(new XElement(CT + "Override", new XAttribute("PartName", "/" + part),
                new XAttribute("ContentType", "application/vnd.openxmlformats-officedocument.presentationml.slide+xml")));
            SaveXml(archive, part, slide);
            SaveXml(archive, "ppt/slides/_rels/" + name + ".rels", slideRelationships);
            SaveXml(archive, "[Content_Types].xml", types);
            SaveXml(archive, Publication, publication);
            SaveXml(archive, PublicationRelationships, relationships);
        }
    }
}
