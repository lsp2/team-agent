#include "processor.hpp"
#include <bcrypt.h>
#include <shlobj.h>
#include <objbase.h>
#include <algorithm>
#include <fstream>
#include <iomanip>
#include <regex>
#include <sstream>

namespace local {
void require(bool condition, const string& message) {
    if (!condition) throw Failure(message);
}
wstring wide(const string& text) {
    if (text.empty()) return {};
    int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), text.size(), nullptr, 0);
    require(size > 0, "文本编码无效");
    wstring result(size, L'\0');
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), text.size(), result.data(), size);
    return result;
}
string utf8(const wstring& text) {
    if (text.empty()) return {};
    int size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text.data(), text.size(), nullptr, 0, nullptr, nullptr);
    require(size > 0, "文件名编码无效");
    string result(size, '\0');
    WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text.data(), text.size(), result.data(), size, nullptr, nullptr);
    return result;
}
fs::path home() {
    wchar_t name[MAX_PATH];
    require(SUCCEEDED(SHGetFolderPathW(nullptr, CSIDL_LOCAL_APPDATA, nullptr, SHGFP_TYPE_CURRENT, name)), "无法获取用户目录");
    return fs::path(name) / L"TeamAgent" / L"LocalFiles";
}
fs::path executable() {
    wchar_t name[32768];
    DWORD n = GetModuleFileNameW(nullptr, name, 32768);
    require(n && n < 32768, "无法定位客户端");
    return fs::path(wstring(name, n));
}
string identifier() {
    GUID id;
    require(SUCCEEDED(CoCreateGuid(&id)), "无法创建标识");
    wchar_t guid[40];
    StringFromGUID2(id, guid, 40);
    auto value = utf8(wstring(guid).substr(1, 36));
    for (auto& c : value) if (c >= 'A' && c <= 'F') c += 'a' - 'A';
    return value;
}
string hash_scope(const Json& message) {
    auto origin = message.at("origin").get<string>();
    const auto& account = message.at("account");
    static const std::regex origin_regex(R"(https?://(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?)");
    static const std::regex account_regex("[A-Za-z0-9_-]{1,64}");
    require(origin.size() <= 500 && std::regex_match(origin, origin_regex) && account.is_array() && account.size() == 2,
        "工作台地址或账号无效");
    string value = origin;
    for (const auto& field : account) {
        auto identity = field.get<string>();
        require(std::regex_match(identity, account_regex), "工作台账号无效");
        value += "\n" + identity;
    }
    BCRYPT_ALG_HANDLE algorithm{};
    require(BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) == 0, "无法读取系统加密服务");
    unsigned char digest[32];
    BCRYPT_HASH_HANDLE hash{};
    DWORD size{}, transferred{};
    auto status = BCryptGetProperty(algorithm, BCRYPT_OBJECT_LENGTH, reinterpret_cast<PUCHAR>(&size),
                                    sizeof size, &transferred, 0);
    std::vector<unsigned char> storage(size);
    if (!status) status = BCryptCreateHash(algorithm, &hash, storage.data(), size, nullptr, 0, 0);
    if (!status) status = BCryptHashData(hash, reinterpret_cast<PUCHAR>(value.data()), value.size(), 0);
    if (!status) status = BCryptFinishHash(hash, digest, sizeof digest, 0);
    if (hash) BCryptDestroyHash(hash);
    BCryptCloseAlgorithmProvider(algorithm, 0);
    require(status == 0, "无法识别工作台账号");
    std::ostringstream result;
    result << std::hex << std::uppercase << std::setfill('0');
    for (auto byte : digest) result << std::setw(2) << int(byte);
    return result.str();
}
static fs::path scope_file(const string& scope) {
    return home() / L"grants" / (wide(scope) + L".json");
}
std::vector<Root> grants(const string& scope) {
    auto path = scope_file(scope);
    if (!fs::exists(path)) return {};
    require(fs::file_size(path) <= 128 * 1024, "本机授权文件无法读取");
    std::ifstream stream(path, std::ios::binary);
    auto data = Json::parse(stream);
    require(data.is_array() && data.size() <= 32, "本机授权文件无效");
    std::vector<Root> roots;
    for (const auto& item : data)
        roots.push_back({item.at("Id"), fs::path(wide(item.at("Path"))), item.at("Alias"),
                         item.value("Write", false), item.value("Delete", false), item.value("SkipWriteConfirmation", false)});
    return roots;
}
static void save(const fs::path& path, const string& data) {
    auto temporary = path;
    temporary += wide("." + identifier() + ".tmp");
    try {
        std::ofstream stream(temporary, std::ios::binary);
        stream.exceptions(std::ios::failbit | std::ios::badbit);
        stream.write(data.data(), data.size());
        stream.close();
        require(MoveFileExW(temporary.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH),
            "无法保存本机配置");
    } catch (...) {
        DeleteFileW(temporary.c_str());
        throw;
    }
}
void save_grants(const string& scope, const std::vector<Root>& roots) {
    auto path = scope_file(scope);
    fs::create_directories(path.parent_path());
    Json data = Json::array();
    for (const auto& root : roots)
        data.push_back({{"Id", root.id}, {"Path", utf8(root.path.wstring())}, {"Alias", root.alias},
                        {"Write", root.write}, {"Delete", root.remove}, {"SkipWriteConfirmation", root.skip_write_confirmation}});
    save(path, data.dump());
}
string resource(int id) {
    HRSRC entry = FindResourceW(nullptr, MAKEINTRESOURCEW(id), MAKEINTRESOURCEW(10));
    require(entry != nullptr, "客户端安装文件不完整");
    auto handle = LoadResource(nullptr, entry);
    auto bytes = static_cast<const char*>(LockResource(handle));
    require(bytes != nullptr, "客户端安装资源不可用");
    return {bytes, SizeofResource(nullptr, entry)};
}
string version() { return Json::parse(resource(5)).at("version"); }

void remember_workspace(const Json& message) {
    auto scope = hash_scope(message);
    auto directory = home() / L"workspaces";
    auto file = directory / (wide(scope) + L".json");
    if (fs::exists(file)) return;
    fs::create_directories(directory);
    save(file, Json{{"origin", message.at("origin")}, {"account", message.at("account")}}.dump());
    refresh_settings();
}

std::vector<Json> workspaces() {
    auto directory = home() / L"workspaces";
    std::vector<Json> result;
    if (!fs::is_directory(directory)) return result;
    for (const auto& entry : fs::directory_iterator(directory)) {
        if (entry.path().extension() != L".json" || !entry.is_regular_file() || entry.file_size() > 4096) continue;
        try {
            std::ifstream stream(entry.path(), std::ios::binary);
            auto message = Json::parse(stream);
            if (wide(hash_scope(message)) == entry.path().stem().wstring()) result.push_back(std::move(message));
        } catch (const std::exception&) {
            // A single damaged shortcut must not prevent access to other workspaces.
        }
    }
    std::sort(result.begin(), result.end(), [](const Json& first, const Json& second) {
        return first.dump() < second.dump();
    });
    return result;
}

void install() {
    auto base = home();
    fs::create_directories(base / L"extension");
    auto client = base / L"TeamAgent.LocalFiles.exe";
    auto source = executable();
    if (_wcsicmp(source.c_str(), client.c_str()) != 0) {
        auto temporary = base / (wide(identifier()) + L".exe");
        require(CopyFileW(source.c_str(), temporary.c_str(), TRUE), "无法复制客户端");
        if (!MoveFileExW(temporary.c_str(), client.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
            DeleteFileW(temporary.c_str());
            throw Failure("客户端正在使用，请结束文件操作后重试");
        }
    }

    save(base / L"THIRD-PARTY-NOTICES.txt", resource(6));
    const auto assets = Zip(resource(1), 4 * 1024 * 1024);
    for (const auto& entry : assets.entries) {
        require(std::regex_match(entry.first, std::regex("[A-Za-z0-9_-][A-Za-z0-9_.-]*")), "扩展安装文件无效");
        save(base / L"extension" / wide(entry.first), entry.second);
    }
    string extension = "chrome-extension://kelllbjpaknklfkgdloohkcohdceiknm/";
    const auto manifest = base / L"host.json";
    save(manifest, Json{{"name", "com.team_agent.local_files"}, {"description", "Team Agent Local Files"},
        {"path", utf8(client.wstring())}, {"type", "stdio"}, {"allowed_origins", Json::array({extension})}}.dump());
    HKEY key{};
    require(RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Google\\Chrome\\NativeMessagingHosts\\com.team_agent.local_files",
             0, nullptr, 0, KEY_SET_VALUE, nullptr, &key, nullptr) == ERROR_SUCCESS, "无法注册 Chrome 客户端");
    const auto path = manifest.wstring();
    auto result = RegSetValueExW(key, nullptr, 0, REG_SZ, reinterpret_cast<const BYTE*>(path.c_str()),
                                (path.size() + 1) * sizeof(wchar_t));
    RegCloseKey(key);
    require(result == ERROR_SUCCESS, "无法保存 Chrome 客户端注册信息");

}

string Request::text(const char* key, const char* fallback) const {
    auto it = args.find(key);
    if (it == args.end() || it->is_null()) return fallback;
    auto value = it->get<string>();
    require(value.size() <= 64000 && value.find('\0') == string::npos, "文本参数无效");
    return value;
}
int Request::number(const char* key, int fallback) const {
    auto it = args.find(key);
    if (it == args.end() || it->is_null()) return fallback;
    require(it->is_number_integer() && *it >= 0 && *it <= 1000000, "数值参数无效");
    return it->get<int>();
}
void Request::check() const {
    FILETIME now{};
    GetSystemTimeAsFileTime(&now);
    require(((static_cast<ULONGLONG>(now.dwHighDateTime) << 32) | now.dwLowDateTime) < deadline, "本机文件任务已过期");
    auto current = grants(scope);
    for (auto key : {"root", "destination_root"}) {
        auto id = text(key);
        if (id.empty()) continue;
        auto match = [&id](const Root& item) { return item.id == id; };
        auto before = std::find_if(roots.begin(), roots.end(), match);
        auto after = std::find_if(current.begin(), current.end(), match);
        require(before != roots.end() && after != current.end() && before->path == after->path &&
            before->write == after->write && before->remove == after->remove &&
            before->skip_write_confirmation == after->skip_write_confirmation, "目录授权已变更，请重新发送任务");
    }
}
void Request::confirm(const string& action, const string& path) const {
    check();
    require(MessageBoxW(nullptr, wide(action + "\n" + path).c_str(), L"确认本机文件操作",
        MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND) == IDYES, "用户取消了本机操作");
    check();
}
Json result(const string& title, string details) {
    auto characters = wide(details);
    if (characters.size() > 7500) {
        size_t end = 7500;
        if (characters[end-1] >= 0xd800 && characters[end-1] <= 0xdbff) --end;
        details = utf8(characters.substr(0, end)) + "\n结果已截断，请缩小读取范围";
    }
    return {{"name", title}, {"text", details}};
}
}
