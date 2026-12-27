// Windows x64, Node-API v1. One function toggles notifications on our own
// BrowserWindow. No clipboard contents, subprocess, hooks or polling here.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

// Electron exports Node-API from the main executable. Resolve this tiny ABI
// at load time so the same DLL works for electron.exe and a renamed product.
typedef struct napi_env__ *Env;
typedef struct napi_value__ *Value;
typedef struct napi_callback_info__ *Info;
typedef Value (*Callback)(Env, Info);
static int (*get_args)(Env, Info, size_t *, Value *, Value *, void **);
static int (*buffer_info)(Env, Value, void **, size_t *);
static int (*read_bool)(Env, Value, bool *);
static int (*make_bool)(Env, bool, Value *);
static int (*make_function)(Env, const char *, size_t, Callback, void *, Value *);

static Value listen(Env env, Info info) {
    Value args[2], result = NULL;
    size_t count = 2, bytes = 0;
    void *data = NULL;
    bool enable = false, ok = false;
    if (!get_args(env, info, &count, args, NULL, NULL) && count == 2 &&
        !buffer_info(env, args[0], &data, &bytes) && bytes == sizeof(HWND) && data &&
        !read_bool(env, args[1], &enable)) {
        HWND hwnd = NULL;
        DWORD owner = 0;
        memcpy(&hwnd, data, sizeof(hwnd));
        if (IsWindow(hwnd) && GetWindowThreadProcessId(hwnd, &owner) && owner == GetCurrentProcessId()) {
            ok = enable ? !!AddClipboardFormatListener(hwnd) : !!RemoveClipboardFormatListener(hwnd);
        }
    }
    return make_bool(env, ok, &result) ? NULL : result;
}

__declspec(dllexport) Value napi_register_module_v1(Env env, Value exports) {
    HMODULE host = GetModuleHandleW(NULL);
    if (!host) return exports;
    get_args = (void *)GetProcAddress(host, "napi_get_cb_info");
    buffer_info = (void *)GetProcAddress(host, "napi_get_buffer_info");
    read_bool = (void *)GetProcAddress(host, "napi_get_value_bool");
    make_bool = (void *)GetProcAddress(host, "napi_get_boolean");
    make_function = (void *)GetProcAddress(host, "napi_create_function");
    if (!get_args || !buffer_info || !read_bool || !make_bool || !make_function) return exports;
    Value fn = NULL;
    if (make_function(env, "clipboardNotifications", (size_t)-1, listen, NULL, &fn)) return exports;
    return fn;
}
