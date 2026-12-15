#include "office.hpp"
#include <algorithm>
#include <sstream>

namespace local::office {
pugi::xml_document xml(const Zip& zip, const string& part) {
    pugi::xml_document document;
    const auto& bytes = zip.get(part);
    require(bytes.size() <= 12 * 1024 * 1024 &&
            document.load_buffer(bytes.data(), bytes.size(), pugi::parse_full | pugi::parse_ws_pcdata), "Office XML 内容损坏或过大");
    require(!document.document_element().empty(), "Office XML 部件为空");
    for (auto item : document.children()) require(item.type() != pugi::node_doctype, "Office 部件包含外部文档声明");
    return document;
}
void save_xml(Zip& zip, const string& part, const pugi::xml_document& document) {
    std::ostringstream output;
    document.save(output, "", pugi::format_raw, pugi::encoding_utf8);
    zip.set(part, output.str());
}
string name(Node node) {
    string value = node.name();
    auto index = value.find(':');
    return index == string::npos ? value : value.substr(index + 1);
}
Node child(Node parent, const char* type) {
    for (auto item : parent.children()) if (name(item) == type) return item;
    return {};
}
std::vector<Node> children(Node parent, const char* type) {
    std::vector<Node> found;
    for (auto item : parent.children()) if (name(item) == type) found.push_back(item);
    return found;
}
std::vector<Node> descendants(Node parent, const char* type) {
    std::vector<Node> found;
    for (auto item = parent.first_child(); item;) {
        if (name(item) == type) found.push_back(item);
        if (item.first_child()) { item = item.first_child(); continue; }
        while (item != parent && !item.next_sibling()) item = item.parent();
        if (item == parent) break;
        item = item.next_sibling();
    }
    return found;
}
Node relationship(Node root, const string& id) {
    for (auto item : children(root, "Relationship")) if (item.attribute("Id").value() == id) return item;
    throw Failure("找不到 Office 部件引用");
}
string target(Node relation, const string& root, const string& folder) {
    string name = relation.attribute("Target").value();
    if (!name.empty() && name.front() == '/') name.erase(0, 1);
    else name = root + "/" + name;
    require(name.compare(0, folder.size(), folder) == 0 && name.size() > folder.size() + 4 &&
            name.find('/', folder.size()) == string::npos && name.find('\\') == string::npos &&
            name.substr(name.size()-4) == ".xml" && string(relation.attribute("TargetMode").value()) != "External",
            "Office 部件引用不受支持");
    return name;
}
void attribute(Node node, const char* key, const string& value) {
    auto attr = node.attribute(key);
    if (!attr) attr = node.append_attribute(key);
    attr.set_value(value.c_str());
}
std::vector<string> lines(const string& text) {
    std::vector<string> result;
    size_t start = 0;
    for (size_t end = 0; end < text.size(); end++) {
        if (text[end] != '\r' && text[end] != '\n') continue;
        result.push_back(text.substr(start, end - start));
        if (text[end] == '\r' && end + 1 < text.size() && text[end + 1] == '\n') ++end;
        start = end + 1;
    }
    result.push_back(text.substr(start));
    return result;
}
string text_in(Node parent, const char* type) {
    string text;
    for (auto node : descendants(parent, type)) text += node.text().get();
    return text;
}
size_t replace_runs(Node parent, const string& find, const string& replacement) {
    require(!find.empty(), "请提供要替换的文字");
    std::vector<Node> nodes;
    std::vector<size_t> starts;
    string original;
    for (auto node : descendants(parent, "t")) {
        string text = node.text().get();
        if (text.empty()) continue;
        nodes.push_back(node);
        starts.push_back(original.size());
        original += text;
    }
    std::vector<size_t> matches;
    for (size_t offset = original.find(find); offset != string::npos; offset = original.find(find, offset + find.size())) {
        matches.push_back(offset);
        require(matches.size() <= 50000 && matches.size() * replacement.size() <= 1000000, "一次替换范围过大");
    }
    for (auto match = matches.rbegin(); match != matches.rend(); ++match) {
        auto stop = *match + find.size() - 1;
        auto first = std::upper_bound(starts.begin(), starts.end(), *match) - starts.begin() - 1;
        auto last = std::upper_bound(starts.begin(), starts.end(), stop) - starts.begin() - 1;
        auto prefix = string(nodes[first].text().get()).substr(0, *match - starts[first]);
        auto suffix = string(nodes[last].text().get()).substr(stop - starts[last] + 1);
        nodes[first].text().set((prefix + replacement + (first == last ? suffix : "")).c_str());
        attribute(nodes[first], "xml:space", "preserve");
        if (first != last) {
            for (auto i = first + 1; i < last; ++i) nodes[i].text().set("");
            nodes[last].text().set(suffix.c_str());
        }
    }
    return matches.size();
}
Json page(const string& title, const std::vector<string>& paragraphs, int offset) {
    string data;
    size_t index = offset;
    for (; index < paragraphs.size() && index < size_t(offset) + 30; ++index) {
        auto text = wide(paragraphs[index]);
        if (text.size() > 6500) {
            auto end = size_t(6500);
            if (text[end-1] >= 0xd800 && text[end-1] <= 0xdbff) --end;
            text = text.substr(0, end) + L"…";
        }
        if (wide(data).size() + text.size() > 7000) break;
        data += utf8(text) + "\n";
    }
    if (index < paragraphs.size()) data += "下一页 offset=" + std::to_string(index);
    return result(title, data);
}
void write_word(Zip& zip, const Request& request) {
    const string part = "word/document.xml";
    auto document = xml(zip, part);
    auto body = child(document.document_element(), "body");
    require(bool(body), "Word 文档没有正文");
    auto action = request.text("operation");
    if (action == "replace") {
        require(request.args.contains("text"), "请提供替换内容");
        size_t changes = 0;
        for (auto paragraph : descendants(body, "p"))
            changes += replace_runs(paragraph, request.text("find"), request.text("text"));
        require(changes > 0, "没有找到要替换的文字");
    } else {
        require(action == "create" || action == "append", "未知的 Word 操作");
        auto section = child(body, "sectPr");
        auto prefix = string(body.name());
        auto delimiter = prefix.find(':');
        prefix = delimiter == string::npos ? "" : prefix.substr(0, delimiter + 1);
        for (const auto& line : lines(request.text("text"))) {
            auto paragraph = section ? body.insert_child_before((prefix + "p").c_str(), section) : body.append_child((prefix + "p").c_str());
            auto text = paragraph.append_child((prefix + "r").c_str()).append_child((prefix + "t").c_str());
            attribute(text, "xml:space", "preserve");
            text.text().set(line.c_str());
        }
    }
    save_xml(zip, part, document);
}
}
namespace local {
string office_extension(const Request& request) {
    if (request.tool == "local_word") return ".docx";
    if (request.tool == "local_excel") return ".xlsx";
    if (request.tool == "local_powerpoint") return ".pptx";
    throw Failure("未知的 Office 工具");
}
int template_resource(const Request& request) {
    auto ext = office_extension(request);
    if (ext == ".docx") return 2;
    if (ext == ".xlsx") return 3;
    return 4;
}
Json office_read(const string& contents, const Request& request) {
    const Zip zip(contents);
    auto ext = office_extension(request);
    if (ext == ".xlsx") return office::read_excel(zip, request);
    if (ext == ".pptx") return office::read_slides(zip, request);
    auto document = office::xml(zip, "word/document.xml");
    std::vector<string> paragraphs;
    for (auto node : office::descendants(document.document_element(), "p"))
        paragraphs.push_back(office::text_in(node, "t"));
    return office::page("Word 正文", paragraphs, request.number("offset"));
}
string office_write(const string& contents, const Request& request) {
    Zip zip(contents);
    auto ext = office_extension(request);
    if (ext == ".xlsx") office::write_excel(zip, request);
    else if (ext == ".pptx") office::write_slides(zip, request);
    else office::write_word(zip, request);
    return zip.pack();
}
}
