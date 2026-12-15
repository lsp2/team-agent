#include "office.hpp"
#include <algorithm>
#include <regex>

namespace local::office {
namespace {
struct Address {
    int row, column;
    explicit Address(const string& value) : row(0), column(0) {
        static const std::regex pattern("([A-Za-z]{1,3})([1-9][0-9]{0,6})");
        std::smatch matches;
        require(std::regex_match(value, matches, pattern), "请输入 A1 格式的单元格地址");
        row = std::stoi(matches[2].str());
        for (auto c : matches[1].str()) column = column * 26 + std::toupper(static_cast<unsigned char>(c)) - 'A' + 1;
        require(row <= 1048576 && column <= 16384, "单元格超出 Excel 范围");
    }
    Address(int row, int column) : row(row), column(column) {}
    string label() const {
        string value;
        for (int i = column; i > 0; i = (i - 1) / 26) value.insert(value.begin(), 'A' + (i - 1) % 26);
        return value + std::to_string(row);
    }
};
struct Region {
    Address begin, end;
    explicit Region(const string& value) : begin(value.substr(0, value.find(':'))),
        end(value.find(':') == string::npos ? value : value.substr(value.find(':') + 1)) { validate(end); }
    void validate(const Address& last) const {
        require(last.row >= begin.row && last.column >= begin.column && last.row <= 1048576 && last.column <= 16384 &&
            1LL * (last.row - begin.row + 1) * (last.column - begin.column + 1) <= 400, "一次最多处理 400 个有效单元格");
    }
    bool includes(const Address& point) const {
        return point.row >= begin.row && point.row <= end.row && point.column >= begin.column && point.column <= end.column;
    }
};
Node select_sheet(const pugi::xml_document& workbook, const string& requested) {
    for (auto item : descendants(workbook.document_element(), "sheet"))
        if (requested.empty() || !_wcsicmp(wide(item.attribute("name").value()).c_str(), wide(requested).c_str())) return item;
    throw Failure("找不到工作表，请先列出工作表");
}
string sheet_part(const Zip& zip, Node sheet) {
    auto rels = xml(zip, "xl/_rels/workbook.xml.rels");
    return target(relationship(rels.document_element(), sheet.attribute("r:id").value()), "xl", "xl/worksheets/");
}
string qualified(Node parent, const char* label) {
    string full = parent.name();
    auto colon = full.find(':');
    return (colon == string::npos ? "" : full.substr(0, colon + 1)) + label;
}
void clear_cell(Node cell) {
    for (auto key : {"v", "is", "f"}) cell.remove_child(child(cell, key));
    cell.remove_attribute("t");
}
void set_cell(Node data, Address address, const Json& value) {
    Node row;
    for (auto candidate : children(data, "row")) {
        int current = candidate.attribute("r").as_int();
        if (current == address.row) { row = candidate; break; }
        if (current > address.row) {
            row = data.insert_child_before(qualified(data, "row").c_str(), candidate);
            break;
        }
    }
    if (!row) row = data.append_child(qualified(data, "row").c_str());
    attribute(row, "r", std::to_string(address.row));
    Node cell;
    for (auto candidate : children(row, "c")) {
        auto current = Address(candidate.attribute("r").value());
        if (current.column == address.column) { cell = candidate; break; }
        if (current.column > address.column) {
            cell = row.insert_child_before(qualified(row, "c").c_str(), candidate);
            break;
        }
    }
    if (!cell) cell = row.append_child(qualified(row, "c").c_str());
    attribute(cell, "r", address.label());
    clear_cell(cell);
    if (value.is_null()) return;
    if (value.is_string()) {
        auto text = value.get<string>();
        require(wide(text).size() <= 8000 && text.find('\0') == string::npos, "单元格内容无效或过长");
        attribute(cell, "t", "inlineStr");
        auto inner = cell.prepend_child(qualified(cell, "is").c_str());
        auto entry = inner.append_child(qualified(inner, "t").c_str());
        attribute(entry, "xml:space", "preserve");
        entry.text().set(text.c_str());
    } else {
        require(value.is_number() || value.is_boolean(), "单元格仅支持文本、数值和布尔值");
        auto entry = cell.prepend_child(qualified(cell, "v").c_str());
        if (value.is_boolean()) {
            attribute(cell, "t", "b");
            entry.text().set(value.get<bool>() ? "1" : "0");
        } else entry.text().set(value.dump().c_str());
    }
}
}
Json read_excel(const Zip& zip, const Request& request) {
    auto workbook = xml(zip, "xl/workbook.xml");
    if (request.text("operation") == "sheets") {
        string names;
        for (auto sheet : descendants(workbook.document_element(), "sheet"))
            names += string(sheet.attribute("name").value()) + "\n";
        return result("Excel 工作表", names);
    }
    auto doc = xml(zip, sheet_part(zip, select_sheet(workbook, request.text("sheet"))));
    Region region(request.text("range", "A1:D20"));
    std::vector<string> shared;
    if (zip.has("xl/sharedStrings.xml")) {
        auto document = xml(zip, "xl/sharedStrings.xml");
        for (auto item : children(document.document_element(), "si")) shared.push_back(text_in(item, "t"));
    }
    string details;
    for (auto cell : descendants(child(doc.document_element(), "sheetData"), "c")) {
        Address address(cell.attribute("r").value());
        if (!region.includes(address)) continue;
        string value = child(cell, "v").text().get();
        string type = cell.attribute("t").value();
        if (type == "s" && !value.empty()) {
            size_t id = std::stoul(value);
            if (id < shared.size()) value = shared[id];
        } else if (type == "inlineStr") value = text_in(cell, "t");
        auto formula = child(cell, "f");
        if (formula) value = "=" + string(formula.text().get()) + " [缓存: " + value + "]";
        if (!value.empty()) details += address.label() + ": " + value + "\n";
    }
    return result("Excel 读取", details);
}
void write_excel(Zip& zip, const Request& request) {
    const string workbook_name = "xl/workbook.xml";
    auto workbook = xml(zip, workbook_name);
    auto action = request.text("operation");
    auto name = request.text("sheet");
    auto sheet = select_sheet(workbook, action == "create" ? "" : name);
    if (action == "create" && !name.empty()) {
        require(wide(name).size() <= 31 && name.find_first_of("/\\?*[]:") == string::npos, "工作表名称无效");
        attribute(sheet, "name", name);
    }
    if (action == "create" && !request.args.contains("values")) {
        save_xml(zip, workbook_name, workbook);
        return;
    }
    const auto part = sheet_part(zip, sheet);
    auto doc = xml(zip, part);
    auto root = doc.document_element();
    auto data = child(root, "sheetData");
    require(bool(data), "工作表没有单元格数据");
    auto range = request.text("range", action == "clear" ? "" : "A1");
    Region region(range);
    if (action == "clear") {
        for (auto cell : descendants(data, "c")) if (region.includes(Address(cell.attribute("r").value()))) clear_cell(cell);
    } else {
        require(action == "write" || action == "create", "未知的 Excel 操作");
        const auto& values = request.args.at("values");
        require(values.is_array() && !values.empty() && values.size() <= 100, "请提供二维 values");
        size_t width = 0;
        for (const auto& row : values) {
            require(row.is_array() && row.size() <= 400, "请提供二维 values");
            width = (std::max)(width, row.size());
        }
        Address last(region.begin.row + static_cast<int>(values.size()) - 1, region.begin.column + static_cast<int>(width) - 1);
        region.validate(last);
        if (range.find(':') != string::npos) require(region.includes(last), "values 超出指定范围");
        for (size_t i = 0; i < values.size(); ++i)
            for (size_t j = 0; j < values[i].size(); ++j)
                set_cell(data, {region.begin.row + static_cast<int>(i), region.begin.column + static_cast<int>(j)}, values[i][j]);
    }
    root.remove_child(child(root, "dimension"));
    auto calc = child(workbook.document_element(), "calcPr");
    if (calc) attribute(calc, "fullCalcOnLoad", "1");
    save_xml(zip, workbook_name, workbook);
    save_xml(zip, part, doc);
}
}
