#include "processor.hpp"
#include <shellapi.h>
#include <objbase.h>
#include <cstdio>
#include <regex>

namespace local {
namespace {
bool receive(HANDLE pipe, void* buffer, DWORD size) {
    auto* cursor = static_cast<char*>(buffer);
    while (size) {
        DWORD count{};
        if (!ReadFile(pipe, cursor, size, &count, nullptr) || !count) return false;
        cursor += count;
        size -= count;
    }
    return true;
}
void respond(const Json& data) {
    auto payload = data.dump(-1, ' ', false, Json::error_handler_t::replace);
    DWORD length = payload.size();
    DWORD written{};
    auto pipe = GetStdHandle(STD_OUTPUT_HANDLE);
    if (WriteFile(pipe, &length, sizeof length, &written, nullptr) && written == sizeof length)
        WriteFile(pipe, payload.data(), length, &written, nullptr);
}
ULONGLONG expiry(const string& value) {
    static const std::regex format(R"((\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(\.\d+)?(Z|[+-]\d\d:\d\d))");
    std::smatch match;
    require(value.size() <= 40 && std::regex_match(value, match, format), "任务有效期无效");
    SYSTEMTIME time{};
    time.wYear = std::stoi(match[1]); time.wMonth = std::stoi(match[2]); time.wDay = std::stoi(match[3]);
    time.wHour = std::stoi(match[4]); time.wMinute = std::stoi(match[5]); time.wSecond = std::stoi(match[6]);
    FILETIME stamp{}, now{};
    require(SystemTimeToFileTime(&time, &stamp), "任务有效期无效");
    GetSystemTimeAsFileTime(&now);
    auto ticks = [](FILETIME ft) { return (static_cast<ULONGLONG>(ft.dwHighDateTime) << 32) | ft.dwLowDateTime; };
    auto limit = ticks(stamp);
    auto zone = match[8].str();
    if (zone != "Z") {
        auto delta = (std::stoi(zone.substr(1, 2)) * 60 + std::stoi(zone.substr(4, 2))) * 600000000ULL;
        if (zone[0] == '-') limit += delta; else limit -= delta;
    }
    auto current = ticks(now);
    require(limit > current && limit - current <= 1200000000ULL, "任务已过期或本机时间未同步");
    return limit;
}
string hex_decode(const wstring& data) {
    require(data.size() % 2 == 0 && data.size() <= 4096, "目录授权请求无效");
    string text;
    for (size_t i = 0; i < data.size(); i += 2) text.push_back(static_cast<char>(std::stoi(data.substr(i, 2), nullptr, 16)));
    return text;
}
void launch_settings(const Json& message) {
    auto content = Json{{"origin", message.at("origin")}, {"account", message.at("account")}}.dump();
    static const wchar_t digits[] = L"0123456789abcdef";
    wstring args = L"\"" + executable().wstring() + L"\" --settings ";
    for (unsigned char c : content) { args += digits[c >> 4]; args += digits[c & 15]; }
    STARTUPINFOW start{};
    start.cb = sizeof start;
    PROCESS_INFORMATION child{};
    require(CreateProcessW(nullptr, args.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &start, &child),
        "无法打开本机授权窗口");
    CloseHandle(child.hThread);
    CloseHandle(child.hProcess);
}
Json execute(const Json& message) {
    auto scope = hash_scope(message);
    auto type = message.at("type").get<string>();
    if (type == "status") {
        auto connected = !grants(scope).empty();
        if (connected) remember_workspace(message);
        return {{"connected", connected}, {"version", version()}};
    }
    if (type == "settings") {
        remember_workspace(message);
        if (!activate_settings()) launch_settings(message);
        return {{"opened", true}};
    }
    require(type == "execute" && message.at("action") == "local_file", "未知的本机工具");
    auto id = message.at("job_id").get<string>();
    require(id.size() == 32 && std::regex_match(id, std::regex("[0-9a-f]+")), "任务标识无效");
    auto deadline = expiry(message.at("expires_at"));
    Handle lock(CreateMutexW(nullptr, FALSE, L"Local\\TeamAgentLocalFilesOperations"));
    require(bool(lock), "无法锁定本机文件操作");
    auto state = WaitForSingleObject(lock.value, 6000);
    require(state == WAIT_OBJECT_0 || state == WAIT_ABANDONED, "本机正在处理其他文件，请稍后重试");
    try {
        Request request{scope, message.at("tool"), message.at("arguments"), grants(scope), deadline};
        require(request.args.is_object(), "工具参数无效");
        request.check();
        auto result = run_file(request);
        ReleaseMutex(lock.value);
        return result;
    } catch (...) {
        ReleaseMutex(lock.value);
        throw;
    }
}
void native_exchange() {
    DWORD length{};
    auto pipe = GetStdHandle(STD_INPUT_HANDLE);
    try {
        if (!receive(pipe, &length, sizeof length)) return;
        require(length > 0 && length <= 128 * 1024, "本机工具请求过大");
        string message(length, '\0');
        if (!receive(pipe, message.data(), length)) return;
        respond(execute(Json::parse(message)));
    } catch (const Failure& error) { respond({{"error", error.what()}}); }
      catch (...) { respond({{"error", "本机工具无法处理此任务，请确认文件状态与请求参数"}}); }
}
}
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
    using namespace local;
    int count{};
    LPWSTR* args = CommandLineToArgvW(GetCommandLineW(), &count);
    if (!args) return 1;
    const wstring mode = count > 1 ? args[1] : L"";
    const wstring argument = count > 2 ? args[2] : L"";
    LocalFree(args);
    if (mode == L"chrome-extension://kelllbjpaknklfkgdloohkcohdceiknm/" ||
        mode == L"chrome-extension://kelllbjpaknklfkgdloohkcohdceiknm") {
        native_exchange();
        return 0;
    }
    HRESULT initialized = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    int status = 0;
    try {
        if (mode.empty() || mode == L"--install") {
            auto installed = home() / L"TeamAgent.LocalFiles.exe";
            if (_wcsicmp(executable().c_str(), installed.c_str()) || !fs::exists(home() / L"host.json")) install();
            settings();
        }
        else if (mode == L"--settings") settings(Json::parse(hex_decode(argument)));
        else status = 1;
    } catch (const Failure& error) {
        MessageBoxW(nullptr, wide(error.what()).c_str(), L"本地文件处理器", MB_OK | MB_ICONERROR);
        status = 1;
    } catch (...) {
        MessageBoxW(nullptr, L"无法完成安装或打开本机目录。", L"本地文件处理器", MB_OK | MB_ICONERROR);
        status = 1;
    }
    if (SUCCEEDED(initialized)) CoUninitialize();
    return status;
}
