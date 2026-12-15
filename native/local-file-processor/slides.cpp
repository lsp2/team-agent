#include "office.hpp"
#include <algorithm>
#include <regex>

namespace local::office {
namespace {
const string presentation = "ppt/presentation.xml";
const string presentation_rels = "ppt/_rels/presentation.xml.rels";
const string relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
string part_for(Node related) { return target(related, "ppt", "ppt/slides/"); }

void populate_slide(pugi::xml_document& doc, const string& value) {
    auto shapes = descendants(doc.document_element(), "txBody");
    require(shapes.size() >= 2, "幻灯片模板缺少标题或正文");
    auto paragraphs = lines(value);
    for (int i = 0; i < 2; ++i) {
        for (auto paragraph : children(shapes[i], "p")) shapes[i].remove_child(paragraph);
        size_t start = i ? 1 : 0, stop = i ? paragraphs.size() : 1;
        for (; start < stop; ++start)
            shapes[i].append_child("a:p").append_child("a:r").append_child("a:t").text().set(paragraphs[start].c_str());
        if (i && paragraphs.size() == 1) shapes[i].append_child("a:p");
    }
}

void append(Zip& zip, pugi::xml_document& publication, pugi::xml_document& rels, Node slide_list,
            const string& text) {
    string layout;
    for (const auto& entry : zip.entries) {
        if (std::regex_match(entry.first, std::regex(R"(ppt/slideLayouts/slideLayout[0-9]+\.xml)"))) {
            layout = entry.first.substr(4);
            break;
        }
    }
    require(!layout.empty(), "演示文稿缺少可用版式");
    const Zip template_zip(resource(4));
    auto slide = xml(template_zip, "ppt/slides/slide1.xml");
    populate_slide(slide, text);
    auto id = identifier();
    auto file = "slide-team-" + id + ".xml";
    auto part = "ppt/slides/" + file;
    auto relationship_id = "rIdTeam" + id;
    unsigned numbered = 255;
    for (auto node : children(slide_list, "sldId")) numbered = (std::max)(numbered, node.attribute("id").as_uint());
    auto reference = slide_list.append_child("p:sldId");
    attribute(reference, "id", std::to_string(numbered + 1));
    attribute(reference, "r:id", relationship_id);
    auto entry = rels.document_element().append_child("Relationship");
    attribute(entry, "Id", relationship_id);
    attribute(entry, "Type", relationships + "slide");
    attribute(entry, "Target", "slides/" + file);
    pugi::xml_document slide_rels;
    auto part_root = slide_rels.append_child("Relationships");
    attribute(part_root, "xmlns", "http://schemas.openxmlformats.org/package/2006/relationships");
    auto relation = part_root.append_child("Relationship");
    attribute(relation, "Id", "rId1");
    attribute(relation, "Type", relationships + "slideLayout");
    attribute(relation, "Target", "../" + layout);
    auto types = xml(zip, "[Content_Types].xml");
    auto declaration = types.document_element().append_child("Override");
    attribute(declaration, "PartName", "/" + part);
    attribute(declaration, "ContentType", "application/vnd.openxmlformats-officedocument.presentationml.slide+xml");
    save_xml(zip, part, slide);
    save_xml(zip, "ppt/slides/_rels/" + file + ".rels", slide_rels);
    save_xml(zip, "[Content_Types].xml", types);
    save_xml(zip, presentation, publication);
    save_xml(zip, presentation_rels, rels);
}
}

Json read_slides(const Zip& zip, const Request& request) {
    auto publication = xml(zip, presentation);
    auto slides = descendants(publication.document_element(), "sldId");
    auto page_number = request.number("slide");
    if (!page_number) return result("PowerPoint 页码", "共 " + std::to_string(slides.size()) + " 页，请指定 slide 页码读取");
    require(size_t(page_number) <= slides.size(), "幻灯片页码不存在");
    auto rels = xml(zip, presentation_rels);
    auto slide = xml(zip, part_for(relationship(rels.document_element(), slides[page_number - 1].attribute("r:id").value())));
    std::vector<string> paragraphs;
    for (auto node : descendants(slide.document_element(), "p")) paragraphs.push_back(text_in(node, "t"));
    return page("PowerPoint 第 " + std::to_string(page_number) + " 页", paragraphs, request.number("offset"));
}
void write_slides(Zip& zip, const Request& request) {
    auto publication = xml(zip, presentation);
    auto rels = xml(zip, presentation_rels);
    auto slide_list = child(publication.document_element(), "sldIdLst");
    require(bool(slide_list), "演示文稿没有幻灯片列表");
    auto slides = children(slide_list, "sldId");
    auto action = request.text("operation");
    if (action == "append") return append(zip, publication, rels, slide_list, request.text("text"));
    auto selected = action == "create" ? 1 : request.number("slide");
    require(selected > 0 && size_t(selected) <= slides.size(), "请指定有效页码");
    auto reference = slides[selected-1];
    auto related = relationship(rels.document_element(), reference.attribute("r:id").value());
    auto part = part_for(related);
    if (action == "delete_slide") {
        require(slides.size() > 1, "至少保留一张幻灯片");
        auto id = string(reference.attribute("r:id").value());
        for (auto node : descendants(publication.document_element(), "sld"))
            if (node.attribute("r:id").value() == id) node.parent().remove_child(node);
        slide_list.remove_child(reference);
        rels.document_element().remove_child(related);
        auto file = part.substr(part.find_last_of('/') + 1);
        zip.erase(part);
        zip.erase("ppt/slides/_rels/" + file + ".rels");
        auto types = xml(zip, "[Content_Types].xml");
        for (auto item : children(types.document_element(), "Override"))
            if (item.attribute("PartName").value() == "/" + part) types.document_element().remove_child(item);
        save_xml(zip, "[Content_Types].xml", types);
        save_xml(zip, presentation, publication);
        save_xml(zip, presentation_rels, rels);
        return;
    }
    auto slide = xml(zip, part);
    if (action == "create") populate_slide(slide, request.text("text"));
    else {
        require(action == "replace" && request.args.contains("text"), "请指定 PowerPoint 操作和文本");
        size_t changes = 0;
        for (auto node : descendants(slide.document_element(), "p"))
            changes += replace_runs(node, request.text("find"), request.text("text"));
        require(changes > 0, "幻灯片中没有找到要替换的文字");
    }
    save_xml(zip, part, slide);
}
}
