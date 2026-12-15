#include "processor.hpp"
#include <shlobj.h>
#include <algorithm>

namespace local {
namespace {
enum { ROOTS = 10, ADD, REMOVE, ALIAS, WRITE, DELETE_PERMISSION, APPLY, CLOSE_WINDOW };
struct Dialog {
    string scope;
    std::vector<Root> roots;
    string heading;
    HWND window{}, list{}, alias{}, writable{}, deletable{}, apply{}, remove{};
    static HWND control(HWND window, const wchar_t* name, const wchar_t* label, DWORD style,
                        int x, int y, int width, int height, int id) {
        HWND control = CreateWindowExW(0, name, label, WS_CHILD | WS_VISIBLE | style, x, y, width, height,
                                       window, reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)), nullptr, nullptr);
        SendMessageW(control, WM_SETFONT, reinterpret_cast<WPARAM>(GetStockObject(DEFAULT_GUI_FONT)), TRUE);
        return control;
    }
    int selection() const { return static_cast<int>(SendMessageW(list, LB_GETCURSEL, 0, 0)); }
    void edit() {
        int index = selection();
        bool selected = index >= 0 && index < static_cast<int>(roots.size());
        for (HWND child : {alias, writable, deletable, apply, remove}) EnableWindow(child, selected);
        SetWindowTextW(alias, selected ? wide(roots[index].alias).c_str() : L"");
        SendMessageW(writable, BM_SETCHECK, selected && roots[index].write ? BST_CHECKED : BST_UNCHECKED, 0);
        SendMessageW(deletable, BM_SETCHECK, selected && roots[index].remove ? BST_CHECKED : BST_UNCHECKED, 0);
    }
    void refresh(int index) {
        SendMessageW(list, LB_RESETCONTENT, 0, 0);
        for (const auto& root : roots) {
            wstring item = wide(root.alias) + L"  [" + root.path.wstring() + L"]  读取";
            if (root.write) item += L"、写入";
            if (root.remove) item += L"、删除";
            SendMessageW(list, LB_ADDSTRING, 0, reinterpret_cast<LPARAM>(item.c_str()));
        }
        SendMessageW(list, LB_SETCURSEL, index, 0);
        edit();
    }
    void persist(std::vector<Root> next, int index) {
        save_grants(scope, next);
        roots = std::move(next);
        refresh(index);
    }
    void add() {
        require(roots.size() < 32, "最多授权 32 个目录");
        BROWSEINFOW picker{};
        picker.hwndOwner = window;
        picker.lpszTitle = L"选择要授权给智能体的本机目录";
        picker.ulFlags = BIF_RETURNONLYFSDIRS | BIF_USENEWUI;
        auto chosen = SHBrowseForFolderW(&picker);
        if (!chosen) return;
        wchar_t path[MAX_PATH];
        auto success = SHGetPathFromIDListW(chosen, path);
        CoTaskMemFree(chosen);
        require(success, "无法获取该目录");
        auto root = validate_root(path);
        auto compare = root.wstring() + L"\\";
        for (const auto& item : roots) {
            auto current = item.path.wstring() + L"\\";
            require(_wcsnicmp(compare.c_str(), current.c_str(), (std::min)(compare.size(), current.size())) != 0,
                    "请选择与现有授权不重叠的目录");
        }
        auto next = roots;
        next.push_back({identifier(), root, utf8(root.filename().wstring()), false, false});
        persist(std::move(next), static_cast<int>(roots.size()));
    }
    void apply_changes() {
        auto index = selection();
        if (index < 0) return;
        auto next = roots;
        wchar_t label[61]{};
        GetWindowTextW(alias, label, 61);
        auto text = wstring(label);
        auto first = text.find_first_not_of(L" \t\r\n");
        require(first != wstring::npos, "请输入目录别名");
        next[index].alias = utf8(text.substr(first, text.find_last_not_of(L" \t\r\n") - first + 1));
        next[index].write = SendMessageW(writable, BM_GETCHECK, 0, 0) == BST_CHECKED;
        next[index].remove = SendMessageW(deletable, BM_GETCHECK, 0, 0) == BST_CHECKED;
        persist(std::move(next), index);
    }
    void revoke() {
        int index = selection();
        if (index < 0) return;
        auto next = roots;
        next.erase(next.begin() + index);
        persist(std::move(next), -1);
    }
    void setup(HWND hwnd) {
        window = hwnd;
        control(hwnd, L"STATIC", wide(heading).c_str(), 0, 14, 12, 703, 40, 0);
        list = control(hwnd, L"LISTBOX", L"", WS_BORDER | WS_VSCROLL | LBS_NOTIFY | WS_TABSTOP, 14, 62, 698, 192, ROOTS);
        control(hwnd, L"STATIC", L"目录别名", 0, 14, 268, 62, 20, 0);
        alias = control(hwnd, L"EDIT", L"", WS_BORDER | ES_AUTOHSCROLL | WS_TABSTOP, 82, 264, 225, 24, ALIAS);
        SendMessageW(alias, EM_SETLIMITTEXT, 60, 0);
        writable = control(hwnd, L"BUTTON", L"允许写入", BS_AUTOCHECKBOX | WS_TABSTOP, 322, 263, 96, 24, WRITE);
        deletable = control(hwnd, L"BUTTON", L"允许删除及移动", BS_AUTOCHECKBOX | WS_TABSTOP, 425, 263, 138, 24, DELETE_PERMISSION);
        apply = control(hwnd, L"BUTTON", L"保存权限", WS_TABSTOP, 587, 263, 125, 26, APPLY);
        control(hwnd, L"BUTTON", L"添加目录", WS_TABSTOP, 14, 304, 100, 29, ADD);
        remove = control(hwnd, L"BUTTON", L"撤销授权", WS_TABSTOP, 123, 304, 100, 29, REMOVE);
        control(hwnd, L"BUTTON", L"关闭", WS_TABSTOP, 620, 304, 92, 29, CLOSE_WINDOW);
        refresh(-1);
    }
    static LRESULT CALLBACK dispatch(HWND hwnd, UINT message, WPARAM wp, LPARAM lp) {
        auto* context = reinterpret_cast<Dialog*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
        if (message == WM_CREATE) {
            context = static_cast<Dialog*>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(context));
            context->setup(hwnd);
            return 0;
        }
        if (message == WM_COMMAND && context) {
            try {
                switch (LOWORD(wp)) {
                    case ROOTS: if (HIWORD(wp) == LBN_SELCHANGE) context->edit(); break;
                    case ADD: context->add(); break;
                    case REMOVE: context->revoke(); break;
                    case APPLY: context->apply_changes(); break;
                    case CLOSE_WINDOW: DestroyWindow(hwnd); break;
                }
            } catch (const Failure& error) {
                MessageBoxW(hwnd, wide(error.what()).c_str(), L"本地文件处理器", MB_OK | MB_ICONWARNING);
            } catch (...) {
                MessageBoxW(hwnd, L"无法更新本机目录授权", L"本地文件处理器", MB_OK | MB_ICONERROR);
            }
            return 0;
        }
        if (message == WM_DESTROY) { PostQuitMessage(0); return 0; }
        return DefWindowProcW(hwnd, message, wp, lp);
    }
};
}
void settings(const Json& message) {
    auto scope = hash_scope(message);
    Handle lock(CreateMutexW(nullptr, FALSE, (L"Local\\TeamAgentLocalFilesSettings-" + wide(scope)).c_str()));
    if (!lock || GetLastError() == ERROR_ALREADY_EXISTS) return;
    Dialog context{};
    context.scope = scope;
    context.roots = grants(scope);
    context.heading = message["origin"].get<string>() + "   " + message["account"][0].get<string>() + " / "
        + message["account"][1].get<string>() + "\n添加要开放给此工作台账号的目录。默认只读，写入和删除可分别授权。";
    WNDCLASSW klass{};
    klass.lpfnWndProc = Dialog::dispatch;
    klass.hInstance = GetModuleHandleW(nullptr);
    klass.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32512));
    klass.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    klass.lpszClassName = L"TeamAgentLocalFileGrants";
    RegisterClassW(&klass);
    int x = (GetSystemMetrics(SM_CXSCREEN) - 740) / 2;
    int y = (GetSystemMetrics(SM_CYSCREEN) - 385) / 2;
    HWND window = CreateWindowExW(WS_EX_CONTROLPARENT, klass.lpszClassName, L"本地文件处理器 · 授权目录",
        WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU, x, y, 740, 385, nullptr, nullptr, klass.hInstance, &context);
    require(window != nullptr, "无法打开目录授权窗口");
    ShowWindow(window, SW_SHOW);
    MSG message_event;
    while (GetMessageW(&message_event, nullptr, 0, 0) > 0)
        if (!IsDialogMessageW(window, &message_event)) { TranslateMessage(&message_event); DispatchMessageW(&message_event); }
}
}
