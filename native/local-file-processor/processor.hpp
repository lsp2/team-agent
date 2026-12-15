#pragma once
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <vector>
#include "json.hpp"

namespace local {
namespace fs = std::filesystem;
using Json = nlohmann::json;
using std::string;
using std::wstring;
struct Failure : std::runtime_error { using std::runtime_error::runtime_error; };

struct Handle {
    HANDLE value = INVALID_HANDLE_VALUE;
    Handle() = default;
    explicit Handle(HANDLE handle) : value(handle) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    Handle(Handle&& other) noexcept : value(other.value) { other.value = INVALID_HANDLE_VALUE; }
    ~Handle() { if (value != INVALID_HANDLE_VALUE && value != nullptr) CloseHandle(value); }
    explicit operator bool() const { return value != INVALID_HANDLE_VALUE && value != nullptr; }
};

struct Root {
    string id;
    fs::path path;
    string alias;
    bool write = false;
    bool remove = false;
    bool skip_write_confirmation = false;
};

wstring wide(const string& text);
string utf8(const wstring& text);
void require(bool condition, const string& message);
fs::path home();
fs::path executable();
string identifier();
string hash_scope(const Json& message);
std::vector<Root> grants(const string& scope);
void save_grants(const string& scope, const std::vector<Root>& roots);
string resource(int id);
string version();
void install();
void remember_workspace(const Json& message);
std::vector<Json> workspaces();
bool activate_settings();
void refresh_settings();
void settings(const Json& message = Json());

struct Request {
    string scope;
    string tool;
    Json args;
    std::vector<Root> roots;
    ULONGLONG deadline;
    string text(const char* key, const char* fallback = "") const;
    int number(const char* key, int fallback = 0) const;
    void check() const;
    void confirm(const string& action, const string& path) const;
};

struct Directories {
    std::vector<Handle> handles;
    explicit Directories(const fs::path& path);
};
fs::path validate_root(const fs::path& path);
Json run_file(const Request& request);
Json office_read(const string& contents, const Request& request);
string office_write(const string& contents, const Request& request);
string office_extension(const Request& request);
int template_resource(const Request& request);

struct Zip {
    std::vector<std::pair<string, string>> entries;
    explicit Zip(const string& bytes, size_t max_size = 96 * 1024 * 1024);
    const string& get(const string& path) const;
    bool has(const string& path) const;
    void set(const string& path, string contents);
    void erase(const string& path);
    string pack() const;
};

Json result(const string& title, string details);
}
