#include "processor.hpp"
#include <algorithm>
#include <fstream>
#include <cwctype>

namespace local {
namespace {
const wchar_t* trash = L".team-agent-trash";
constexpr long long copy_limit = 512LL * 1024 * 1024;
constexpr long long office_limit = 32LL * 1024 * 1024;

Handle open_checked(const fs::path& path, bool directory, DWORD access = FILE_READ_ATTRIBUTES) {
    Handle file(CreateFileW(path.c_str(), access, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
    BY_HANDLE_FILE_INFORMATION info{};
    require(file && GetFileInformationByHandle(file.value, &info), "目标文件或目录不可用");
    require(!(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
            bool(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == directory && (directory || info.nNumberOfLinks == 1),
            "仅允许访问普通文件和目录");
    return file;
}
DWORD attributes(const fs::path& path) { return GetFileAttributesW(path.c_str()); }
bool path_exists(const fs::path& path) { return attributes(path) != INVALID_FILE_ATTRIBUTES; }
bool path_is_directory(const fs::path& path) {
    auto flags = attributes(path);
    require(flags != INVALID_FILE_ATTRIBUTES, "目标不存在");
    return (flags & FILE_ATTRIBUTE_DIRECTORY) != 0;
}
const Root& root_for(const Request& request, const char* field) {
    auto id = request.text(field);
    auto item = std::find_if(request.roots.begin(), request.roots.end(), [&id](const Root& root) { return root.id == id; });
    require(item != request.roots.end(), "目录未授权，请先获取目录列表");
    return *item;
}
fs::path resolve(const Root& root, const string& name) {
    auto path = root.path;
    if (name.empty()) return path;
    auto value = wide(name);
    std::replace(value.begin(), value.end(), L'/', L'\\');
    size_t start = 0;
    while (start <= value.size()) {
        auto end = value.find(L'\\', start);
        auto part = value.substr(start, end == wstring::npos ? end : end - start);
        require(!part.empty() && part.back() != L'.' && part.back() != L' ' &&
                part.find_first_of(L"<>:\"|?*") == wstring::npos &&
                std::none_of(part.begin(), part.end(), [](wchar_t c) { return c < 32; }) &&
                _wcsicmp(part.c_str(), trash) != 0, "请在授权目录下填写相对路径");
        auto device = part.substr(0, part.find_first_of(L". "));
        for (auto& ch : device) ch = std::towupper(ch);
        require(device != L"CON" && device != L"PRN" && device != L"AUX" && device != L"NUL" &&
                device != L"CONIN$" && device != L"CONOUT$" &&
                !(device.size() == 4 && (device.compare(0, 3, L"COM") == 0 || device.compare(0, 3, L"LPT") == 0) &&
                  wstring(L"123456789¹²³").find(device.back()) != wstring::npos), "文件名是 Windows 保留名称");
        path /= part;
        if (end == wstring::npos) break;
        start = end + 1;
    }
    require(path.wstring().size() <= 230, "文件路径太长");
    return path;
}
string read(const fs::path& path, long long limit) {
    auto handle = open_checked(path, false, GENERIC_READ);
    LARGE_INTEGER size{};
    require(GetFileSizeEx(handle.value, &size) && size.QuadPart >= 0 && size.QuadPart <= limit, "文件超过处理上限");
    string data(static_cast<size_t>(size.QuadPart), '\0');
    DWORD loaded{};
    require(ReadFile(handle.value, data.data(), data.size(), &loaded, nullptr) && loaded == data.size(), "文件已变更，请重试");
    return data;
}
void write_file(const fs::path& path, const string& data) {
    std::ofstream output(path, std::ios::binary | std::ios::trunc);
    output.exceptions(std::ios::badbit | std::ios::failbit);
    output.write(data.data(), data.size());
    output.close();
}
FILETIME last_write(const fs::path& path) {
    auto handle = open_checked(path, false);
    FILETIME time{};
    require(GetFileTime(handle.value, nullptr, nullptr, &time), "无法获取文件版本");
    return time;
}
template <typename Writer>
Json save(const Request& request, const Root& root, const fs::path& path, Writer writer, bool allow_overwrite) {
    auto was_present = path_exists(path);
    FILETIME stamp{};
    if (was_present) {
        require(allow_overwrite, "目标位置已有文件或目录");
        stamp = last_write(path);
        if (!root.skip_write_confirmation) request.confirm("替换现有文件", request.text("path"));
    }
    auto temp = path.parent_path() / (L".ta-" + wide(identifier().substr(0, 12)) + L".tmp");
    {
        Handle initial(CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
        require(bool(initial), "无法创建临时文件");
    }
    try {
        writer(temp);
        request.check();
        if (was_present) {
            auto current = last_write(path);
            require(CompareFileTime(&stamp, &current) == 0, "文件已被其他程序修改，请重新读取");
            require(ReplaceFileW(path.c_str(), temp.c_str(), nullptr, 0, nullptr, nullptr), "文件正在使用或无法替换");
        } else {
            require(MoveFileW(temp.c_str(), path.c_str()), "目标已存在或无法写入");
        }
    } catch (...) { DeleteFileW(temp.c_str()); throw; }
    return result("已保存文件", utf8(path.filename().wstring()));
}
Json list(const fs::path& path, int offset) {
    Directories locks(path);
    std::vector<std::pair<wstring, bool>> entries;
    for (const auto& entry : fs::directory_iterator(path)) {
        auto name = entry.path().filename().wstring();
        auto flags = attributes(entry.path());
        if (_wcsicmp(name.c_str(), trash) && flags != INVALID_FILE_ATTRIBUTES && !(flags & FILE_ATTRIBUTE_REPARSE_POINT))
            entries.emplace_back(name, bool(flags & FILE_ATTRIBUTE_DIRECTORY));
    }
    std::sort(entries.begin(), entries.end(), [](const auto& left, const auto& right) { return _wcsicmp(left.first.c_str(), right.first.c_str()) < 0; });
    string returned;
    auto end = (std::min)(entries.size(), size_t(offset) + 20);
    for (size_t i = offset; i < end; i++) returned += (entries[i].second ? "目录  " : "文件  ") + utf8(entries[i].first) + "\n";
    if (entries.size() > end) returned += "下一页 offset=" + std::to_string(end);
    return result("目录内容", returned);
}
bool text_type(const fs::path& path) {
    auto value = path.extension().wstring();
    for (auto ext : {L".txt", L".md", L".csv", L".tsv", L".json", L".xml", L".log", L".ini", L".yaml", L".yml"})
        if (!_wcsicmp(ext, value.c_str())) return true;
    return false;
}
Json read_text(const fs::path& path, int offset) {
    auto text = read(path, 16 * 1024 * 1024);
    if (text.compare(0, 3, "\xef\xbb\xbf") == 0) text.erase(0, 3);
    wstring value;
    if (text.size() >= 2 && ((text[0] == '\xff' && text[1] == '\xfe') || (text[0] == '\xfe' && text[1] == '\xff'))) {
        bool le = text[0] == '\xff';
        require(text.size() % 2 == 0, "UTF-16 文本损坏");
        for (size_t i = 2; i < text.size(); i += 2)
            value += (static_cast<unsigned char>(text[i + (le ? 1 : 0)]) << 8) | static_cast<unsigned char>(text[i + (le ? 0 : 1)]);
    } else value = wide(text);
    require(value.find(L'\0') == wstring::npos, "该文件不是可读取的文本");
    size_t start = (std::min)(value.size(), size_t(offset));
    auto end = (std::min)(value.size(), start + 5500);
    if (end < value.size() && value[end - 1] >= 0xd800 && value[end - 1] <= 0xdbff) --end;
    auto visible = utf8(value.substr(start, end - start));
    if (end < value.size()) visible += "\n还有内容，下一次 offset=" + std::to_string(end);
    return result("读取文件", visible);
}
Json transfer(const Request& request, const Root& root, const fs::path& path, bool move) {
    auto destination = request.text("destination");
    const auto& target_root = request.text("destination_root").empty() ? root : root_for(request, "destination_root");
    require(!destination.empty() && target_root.write, "请选择可写的目标目录");
    auto target = resolve(target_root, destination);
    Directories folders(target.parent_path());
    require(!path_exists(target), "目标位置已有文件或目录");
    if (move) {
        require(root.remove, "源目录未授予移动权限");
        bool folder = path_is_directory(path);
        { auto guard = open_checked(path, folder); }
        request.confirm("移动到 " + target_root.alias, request.text("path") + " → " + destination);
        { auto guard = open_checked(path, folder); }
        require(MoveFileW(path.c_str(), target.c_str()), "无法移动，跨磁盘时请先复制");
        return result("已移动", destination);
    }
    auto source = open_checked(path, false, GENERIC_READ);
    LARGE_INTEGER size{};
    require(GetFileSizeEx(source.value, &size) && size.QuadPart <= copy_limit, "文件超过 512 MiB 复制上限");
    return save(request, target_root, target, [&](const fs::path& temp) {
        std::ofstream output(temp, std::ios::binary | std::ios::trunc);
        output.exceptions(std::ios::badbit | std::ios::failbit);
        char buffer[128 * 1024];
        long long total = 0;
        for (;;) {
            DWORD count{};
            require(ReadFile(source.value, buffer, sizeof buffer, &count, nullptr), "无法复制源文件");
            if (!count) break;
            total += count;
            require(total <= copy_limit, "文件超过 512 MiB 复制上限");
            request.check();
            output.write(buffer, count);
        }
    }, false);
}
}
Directories::Directories(const fs::path& directory) {
    auto path = directory.root_path();
    require(path.has_root_name() && path.native().size() == 3, "仅允许本机磁盘目录");
    auto type = GetDriveTypeW(path.c_str());
    require(type == DRIVE_FIXED || type == DRIVE_REMOVABLE, "仅支持本机固定或可移动磁盘");
    handles.push_back(open_checked(path, true));
    for (const auto& part : directory.relative_path()) {
        require(part != L"." && part != L"..", "不支持父级路径");
        path /= part;
        handles.push_back(open_checked(path, true));
    }
}
fs::path validate_root(const fs::path& input) {
    auto full = fs::absolute(input).lexically_normal();
    if (full.filename().empty()) full = full.parent_path();
    require(full != full.root_path() && full.wstring().size() <= 200, "请选择本机磁盘下的子目录");
    wchar_t windows[MAX_PATH]{};
    GetWindowsDirectoryW(windows, MAX_PATH);
    auto system = wstring(windows) + L"\\", selected = full.wstring() + L"\\";
    require(_wcsnicmp(system.c_str(), selected.c_str(), system.size()) != 0, "系统目录不可授权");
    Directories locks(full);
    return full;
}
Json run_file(const Request& request) {
    auto action = request.text("operation");
    if (request.tool == "local_file_manage" && action == "roots") {
        string details;
        for (const auto& root : request.roots) details += root.id + "  " + root.alias + "  读取" +
            (root.write ? "、写入" : "") + (root.remove ? "、删除/移动" : "") + "\n";
        return result("授权目录", details);
    }
    const auto& root = root_for(request, "root");
    auto relative = request.text("path");
    auto path = resolve(root, relative);
    if (action == "list" && request.tool == "local_file_manage") return list(path, request.number("offset"));
    require(!relative.empty(), "请指定相对路径");
    Directories guard(path.parent_path());
    if (request.tool != "local_file_manage") {
        require(!_wcsicmp(path.extension().c_str(), wide(office_extension(request)).c_str()), "请选择对应的 Office 文件格式");
        if (action == "read" || action == "sheets") return office_read(read(path, office_limit), request);
        require(root.write, "目录仅允许读取");
        bool create = action == "create";
        return save(request, root, path, [&](const fs::path& temp) {
            auto archive = create ? resource(template_resource(request)) : read(path, office_limit);
            write_file(temp, office_write(archive, request));
        }, !create);
    }
    if (action == "read") {
        require(text_type(path), "请选择文本文件，Office 文档请使用相应工具");
        return read_text(path, request.number("offset"));
    }
    if (action == "write") {
        require(root.write && text_type(path) && request.args.contains("text"), "仅可写入已授权的文本文件");
        return save(request, root, path, [&](const fs::path& temp) { write_file(temp, request.text("text")); }, true);
    }
    if (action == "mkdir") {
        require(root.write, "目录仅允许读取");
        request.check();
        require(CreateDirectoryW(path.c_str(), nullptr), "无法创建目录或目录已存在");
        return result("已创建目录", relative);
    }
    if (action == "move" || action == "copy") return transfer(request, root, path, action == "move");
    require(action == "delete" && root.remove, "未授权删除或未知操作");
    auto directory = path_is_directory(path);
    { auto guard_file = open_checked(path, directory); }
    request.confirm("移入目录内的可恢复区", root.alias + " / " + relative);
    auto bin = root.path / trash;
    if (!path_exists(bin)) require(CreateDirectoryW(bin.c_str(), nullptr), "无法创建可恢复区");
    Directories trash_lock(bin);
    bin /= wide(identifier().substr(0, 12));
    require(CreateDirectoryW(bin.c_str(), nullptr), "无法创建可恢复目录");
    Directories bin_lock(bin);
    { auto guard_file = open_checked(path, directory); }
    request.check();
    require(MoveFileW(path.c_str(), (bin / path.filename()).c_str()), "无法移动到可恢复区");
    return result("已移入可恢复区", relative);
}
}
