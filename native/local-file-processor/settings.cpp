#include "processor.hpp"
#include <shlobj.h>
#include <shellapi.h>
#include <algorithm>

namespace local {
namespace {
enum { ROOTS = 10, ADD, REMOVE, ALIAS, WRITE, DELETE_PERMISSION, APPLY, CLOSE_WINDOW, WORKSPACE, SKIP_WRITE_CONFIRMATION, SHOW_WINDOW, EXIT_PROCESS };
constexpr auto WindowClass = L"TeamAgentLocalFileGrants";
constexpr UINT WorkspaceChanged = WM_APP + 41;
constexpr UINT TrayEvent = WM_APP + 42;
constexpr UINT TrayIcon = 1;
struct Dialog {
    string scope;
    std::vector<Root> roots;
    std::vector<Json> connections;
    HWND window{}, list{}, alias{}, writable{}, deletable{}, apply{}, remove{}, add_button{}, workspace{}, status{}, skip_write_confirmation{};
    bool tray_available = false;
    UINT taskbar_created = 0;
    static HWND control(HWND window, const wchar_t* name, const wchar_t* label, DWORD style,
                        int x, int y, int width, int height, int id) {
        HWND control = CreateWindowExW(0, name, label, WS_CHILD | WS_VISIBLE | style, x, y, width, height,
                                       window, reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)), nullptr, nullptr);
        SendMessageW(control, WM_SETFONT, reinterpret_cast<WPARAM>(GetStockObject(DEFAULT_GUI_FONT)), TRUE);
        return control;
    }
    int selection() const { return static_cast<int>(SendMessageW(list, LB_GETCURSEL, 0, 0)); }
    void sync_write_confirmation() {
        const bool editable = selection() >= 0 && SendMessageW(writable, BM_GETCHECK, 0, 0) == BST_CHECKED;
        EnableWindow(skip_write_confirmation, editable);
        if (!editable) SendMessageW(skip_write_confirmation, BM_SETCHECK, BST_UNCHECKED, 0);
    }
    void edit() {
        int index = selection();
        bool selected = index >= 0 && index < static_cast<int>(roots.size());
        for (HWND child : {alias, writable, deletable, apply, remove}) EnableWindow(child, selected);
        SetWindowTextW(alias, selected ? wide(roots[index].alias).c_str() : L"");
        SendMessageW(writable, BM_SETCHECK, selected && roots[index].write ? BST_CHECKED : BST_UNCHECKED, 0);
        SendMessageW(deletable, BM_SETCHECK, selected && roots[index].remove ? BST_CHECKED : BST_UNCHECKED, 0);
        SendMessageW(skip_write_confirmation, BM_SETCHECK,
            selected && roots[index].skip_write_confirmation ? BST_CHECKED : BST_UNCHECKED, 0);
        sync_write_confirmation();
    }
    void refresh(int index) {
        SendMessageW(list, LB_RESETCONTENT, 0, 0);
        for (const auto& root : roots) {
            wstring item = wide(root.alias) + L"  [" + root.path.wstring() + L"]  读取";
            if (root.write) item += L"、写入";
            if (root.remove) item += L"、删除";
            if (root.write && root.skip_write_confirmation) item += L"、覆盖免确认";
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
        next[index].skip_write_confirmation = next[index].write &&
            SendMessageW(skip_write_confirmation, BM_GETCHECK, 0, 0) == BST_CHECKED;
        persist(std::move(next), index);
    }
    void revoke() {
        int index = selection();
        if (index < 0) return;
        auto next = roots;
        next.erase(next.begin() + index);
        persist(std::move(next), -1);
    }
    void add_tray_icon() {
        NOTIFYICONDATAW icon{};
        icon.cbSize = sizeof(icon);
        icon.hWnd = window;
        icon.uID = TrayIcon;
        icon.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        icon.uCallbackMessage = TrayEvent;
        icon.hIcon = LoadIconW(nullptr, MAKEINTRESOURCEW(32512));
        lstrcpynW(icon.szTip, L"本地文件处理器", ARRAYSIZE(icon.szTip));
        tray_available = Shell_NotifyIconW(NIM_ADD, &icon) != FALSE;
    }
    void remove_tray_icon() {
        NOTIFYICONDATAW icon{};
        icon.cbSize = sizeof(icon);
        icon.hWnd = window;
        icon.uID = TrayIcon;
        Shell_NotifyIconW(NIM_DELETE, &icon);
    }
    void show_window() {
        ShowWindow(window, SW_RESTORE);
        if (!SetForegroundWindow(window)) FlashWindow(window, TRUE);
    }
    void tray_menu() {
        HMENU menu = CreatePopupMenu();
        if (!menu) return;
        AppendMenuW(menu, MF_STRING, SHOW_WINDOW, L"打开");
        AppendMenuW(menu, MF_STRING, EXIT_PROCESS, L"退出");
        POINT cursor{};
        GetCursorPos(&cursor);
        SetForegroundWindow(window);
        UINT picked = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, cursor.x, cursor.y, 0, window, nullptr);
        DestroyMenu(menu);
        if (picked) PostMessageW(window, WM_COMMAND, picked, 0);
        PostMessageW(window, WM_NULL, 0, 0);
    }
    void setup(HWND hwnd) {
        window = hwnd;
        taskbar_created = RegisterWindowMessageW(L"TaskbarCreated");
        add_tray_icon();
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
        skip_write_confirmation = control(hwnd, L"BUTTON", L"覆盖文件免确认", BS_AUTOCHECKBOX | WS_TABSTOP,
            82, 295, 175, 24, SKIP_WRITE_CONFIRMATION);
        add_button = control(hwnd, L"BUTTON", L"添加目录", WS_TABSTOP, 14, 336, 100, 29, ADD);
        remove = control(hwnd, L"BUTTON", L"撤销授权", WS_TABSTOP, 123, 336, 100, 29, REMOVE);
        control(hwnd, L"BUTTON", L"关闭", WS_TABSTOP, 620, 336, 92, 29, CLOSE_WINDOW);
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
        if (context && message == context->taskbar_created) {
            context->add_tray_icon();
            if (!context->tray_available && !IsWindowVisible(hwnd)) context->show_window();
            return 0;
        }
        if (message == TrayEvent && context) {
            if (lp == WM_LBUTTONDBLCLK) context->show_window();
            else if (lp == WM_RBUTTONUP || lp == WM_CONTEXTMENU) context->tray_menu();
            return 0;
        }
        if (message == WM_CLOSE && context && context->tray_available) {
            ShowWindow(hwnd, SW_HIDE);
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
                    case WRITE: if (HIWORD(wp) == BN_CLICKED) context->sync_write_confirmation(); break;
                    case CLOSE_WINDOW: SendMessageW(hwnd, WM_CLOSE, 0, 0); break;
                    case SHOW_WINDOW: context->show_window(); break;
                    case EXIT_PROCESS: DestroyWindow(hwnd); break;
                }
            } catch (const Failure& error) {
                MessageBoxW(hwnd, wide(error.what()).c_str(), L"本地文件处理器", MB_OK | MB_ICONWARNING);
            } catch (...) {
                MessageBoxW(hwnd, L"无法更新本机目录授权", L"本地文件处理器", MB_OK | MB_ICONERROR);
            }
            return 0;
        }
        if (message == WM_DESTROY) {
            if (context) context->remove_tray_icon();
            PostQuitMessage(0);
            return 0;
        }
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
    int y = (GetSystemMetrics(SM_CYSCREEN) - 421) / 2;
    HWND window = CreateWindowExW(WS_EX_CONTROLPARENT, klass.lpszClassName, L"本地文件处理器 · 授权目录",
        WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU, x, y, 740, 421, nullptr, nullptr, klass.hInstance, &context);
    require(window != nullptr, "无法打开目录授权窗口");
    ShowWindow(window, SW_SHOW);
    MSG message_event;
    while (GetMessageW(&message_event, nullptr, 0, 0) > 0)
        if (!IsDialogMessageW(window, &message_event)) { TranslateMessage(&message_event); DispatchMessageW(&message_event); }
}
}
