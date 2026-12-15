#include "processor.hpp"
#include "miniz.h"
#include <algorithm>
#include <memory>
#include <set>

namespace local {
Zip::Zip(const string& bytes, size_t max_size) {
    mz_zip_archive archive{};
    require(mz_zip_reader_init_mem(&archive, bytes.data(), bytes.size(), 0), "ZIP 或 Office 文件格式无效");
    try {
        size_t expanded = 0;
        std::set<string> names;
        auto number = mz_zip_reader_get_num_files(&archive);
        require(number <= 2500, "Office 文档部件数量超限");
        for (mz_uint i = 0; i < number; i++) {
            mz_zip_archive_file_stat info{};
            require(mz_zip_reader_file_stat(&archive, i, &info) && !info.m_is_encrypted, "Office 部件损坏或已加密");
            if (info.m_is_directory) continue;
            auto path = string(info.m_filename);
            require(!path.empty() && names.insert(path).second &&
                info.m_uncomp_size <= max_size - expanded, "Office 文档展开大小超限或部件重复");
            require(path.size() < 250 && path.find("vbaProject.bin") == string::npos, "Office 部件不受支持");
            expanded += static_cast<size_t>(info.m_uncomp_size);
            size_t size{};
            std::unique_ptr<void, decltype(&mz_free)> data(mz_zip_reader_extract_to_heap(&archive, i, &size, 0), mz_free);
            require(bool(data) && size == info.m_uncomp_size, "无法读取 Office 部件或 CRC 无效");
            entries.emplace_back(path, string(static_cast<const char*>(data.get()), size));
        }
    } catch (...) { mz_zip_reader_end(&archive); throw; }
    mz_zip_reader_end(&archive);
}
const string& Zip::get(const string& path) const {
    auto part = std::find_if(entries.begin(), entries.end(), [&](const auto& item) { return item.first == path; });
    require(part != entries.end(), "Office 文档缺少必要部件");
    return part->second;
}
bool Zip::has(const string& path) const {
    return std::any_of(entries.begin(), entries.end(), [&](const auto& item) { return item.first == path; });
}
void Zip::set(const string& path, string contents) {
    auto part = std::find_if(entries.begin(), entries.end(), [&](const auto& item) { return item.first == path; });
    if (part == entries.end()) entries.emplace_back(path, std::move(contents));
    else part->second = std::move(contents);
}
void Zip::erase(const string& path) {
    entries.erase(std::remove_if(entries.begin(), entries.end(), [&](const auto& item) { return item.first == path; }), entries.end());
}
string Zip::pack() const {
    mz_zip_archive archive{};
    require(mz_zip_writer_init_heap(&archive, 0, 0), "无法创建 Office 文件");
    try {
        for (const auto& entry : entries)
            require(mz_zip_writer_add_mem(&archive, entry.first.c_str(), entry.second.data(), entry.second.size(), MZ_DEFAULT_COMPRESSION),
                    "无法写入 Office 部件");
        void* buffer{};
        size_t size{};
        require(mz_zip_writer_finalize_heap_archive(&archive, &buffer, &size), "无法保存 Office 文件");
        std::unique_ptr<void, decltype(&mz_free)> data(buffer, mz_free);
        string result(static_cast<const char*>(data.get()), size);
        mz_zip_writer_end(&archive);
        return result;
    } catch (...) { mz_zip_writer_end(&archive); throw; }
}
}
