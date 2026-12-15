#include "processor.hpp"
#include <shlobj.h>
#include <algorithm>

namespace local {
namespace {
enum { ROOTS = 10, ADD, REMOVE, ALIAS, WRITE, DELETE_PERMISSION, APPLY, CLOSE_WINDOW, WORKSPACE };
constexpr auto WindowClass = L"TeamAgentLocalFileGrants";
constexpr UINT WorkspaceChanged = WM_APP + 41;
struct Dialog {
    string scope;
    std::vector<Root> roots;
    std::vector<Json> connections;
    HWND window{}, list{}, alias{}, writable{}, deletable{}, apply{}, remove{}, add_button{}, workspace{}, status{};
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
    void select_workspace() {
        auto index = static_cast<int>(SendMessageW(workspace, CB_GETCURSEL, 0, 0));
        if (index < 0 || index >= static_cast<int>(connections.size())) {
            scope.clear();
            roots.clear();
            EnableWindow(add_button, FALSE);
            SetWindowTextW(status, L"首次使用时，在已登录的工作台页从 Chrome 扩展菜单启用连接器。");
        } else {
            scope = hash_scope(connections[index]);
            roots = grants(scope);
            EnableWindow(add_button, TRUE);
            SetWindowTextW(status, L"选择要开放给此工作台的本机目录。新目录默认只读。");
        }
        refresh(-1);
    }
    void reload_workspaces() {
        auto active = scope;
        connections = workspaces();
        int selected = connections.empty() ? -1 : 0;
        SendMessageW(workspace, CB_RESETCONTENT, 0, 0);
        for (size_t i = 0; i < connections.size(); ++i) {
            const auto& connection = connections[i];
            string label = connection.at("origin").get<string>() + "    " + connection.at("account")[0].get<string>()
                + " / " + connection.at("account")[1].get<string>();
            SendMessageW(workspace, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(wide(label).c_str()));
            if (hash_scope(connection) == active) selected = static_cast<int>(i);
        }
        if (selected < 0) {
            SendMessageW(workspace, CB_ADDSTRING, 0, reinterpret_cast<LPARAM>(L"尚未连接工作台"));
            SendMessageW(workspace, CB_SETCURSEL, 0, 0);
        } else SendMessageW(workspace, CB_SETCURSEL, selected, 0);
        EnableWindow(workspace, selected >= 0);
        select_workspace();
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
        control(hwnd, L"STATIC", L"工作台", 0, 14, 16, 62, 22, 0);
        workspace = control(hwnd, L"COMBOBOX", L"", CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP, 80, 12, 632, 210, WORKSPACE);
        status = control(hwnd, L"STATIC", L"", 0, 14, 44, 698, 22, 0);
        list = control(hwnd, L"LISTBOX", L"", WS_BORDER | WS_VSCROLL | LBS_NOTIFY | WS_TABSTOP, 14, 70, 698, 180, ROOTS);
        control(hwnd, L"STATIC", L"目录别名", 0, 14, 268, 62, 20, 0);
        alias = control(hwnd, L"EDIT", L"", WS_BORDER | ES_AUTOHSCROLL | WS_TABSTOP, 82, 264, 225, 24, ALIAS);
        SendMessageW(alias, EM_SETLIMITTEXT, 60, 0);
        writable = control(hwnd, L"BUTTON", L"允许写入", BS_AUTOCHECKBOX | WS_TABSTOP, 322, 263, 96, 24, WRITE);
        deletable = control(hwnd, L"BUTTON", L"允许删除及移动", BS_AUTOCHECKBOX | WS_TABSTOP, 425, 263, 138, 24, DELETE_PERMISSION);
        apply = control(hwnd, L"BUTTON", L"保存权限", WS_TABSTOP, 587, 263, 125, 26, APPLY);
        add_button = control(hwnd, L"BUTTON", L"添加目录", WS_TABSTOP, 14, 304, 100, 29, ADD);
        remove = control(hwnd, L"BUTTON", L"撤销授权", WS_TABSTOP, 123, 304, 100, 29, REMOVE);
        control(hwnd, L"BUTTON", L"关闭", WS_TABSTOP, 620, 304, 92, 29, CLOSE_WINDOW);
        reload_workspaces();
    }
    static LRESULT CALLBACK dispatch(HWND hwnd, UINT message, WPARAM wp, LPARAM lp) {
        auto* context = reinterpret_cast<Dialog*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
        if (message == WM_CREATE) {
            context = static_cast<Dialog*>(reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(context));
            try { context->setup(hwnd); }
            catch (...) { return -1; }
            return 0;
        }
        if (message == WorkspaceChanged && context) {
            try { context->reload_workspaces(); } catch (...) {
                MessageBoxW(hwnd, L"无法读取已连接的工作台", L"本地文件处理器", MB_OK | MB_ICONWARNING);
            }
            return 0;
        }
        if (message == WM_COMMAND && context) {
            try {
                switch (LOWORD(wp)) {
                    case WORKSPACE: if (HIWORD(wp) == CBN_SELCHANGE) context->select_workspace(); break;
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
bool activate_settings() {
    HWND window = FindWindowW(WindowClass, nullptr);
    if (!window) return false;
    PostMessageW(window, WorkspaceChanged, 0, 0);
    ShowWindow(window, SW_RESTORE);
    if (!SetForegroundWindow(window)) FlashWindow(window, TRUE);
    return true;
}

void refresh_settings() {
    HWND window = FindWindowW(WindowClass, nullptr);
    if (window) PostMessageW(window, WorkspaceChanged, 0, 0);
}

void settings(const Json& message) {
    if (activate_settings()) return;
    Handle lock(CreateMutexW(nullptr, FALSE, L"Local\\TeamAgentLocalFilesDesktop"));
    if (!lock || GetLastError() == ERROR_ALREADY_EXISTS) return;
    Dialog context{};
    if (!message.is_null()) context.scope = hash_scope(message);
    WNDCLASSW klass{};
    klass.lpfnWndProc = Dialog::dispatch;
    klass.hInstance = GetModuleHandleW(nullptr);
    klass.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32512));
    klass.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
    klass.lpszClassName = WindowClass;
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
