use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopActivity {
    name: String,
    kind: &'static str,
    application_id: Option<String>,
    icon_hash: Option<String>,
}

#[cfg(windows)]
mod discord_catalog;

#[cfg(windows)]
const APPS: &[(&str, &str)] = &[
    ("code.exe", "Visual Studio Code"),
    ("devenv.exe", "Visual Studio"),
    ("rider64.exe", "JetBrains Rider"),
    ("idea64.exe", "IntelliJ IDEA"),
    ("pycharm64.exe", "PyCharm"),
    ("blender.exe", "Blender"),
    ("krita.exe", "Krita"),
    ("obs64.exe", "OBS Studio"),
    ("figma.exe", "Figma"),
    ("resolve.exe", "DaVinci Resolve"),
];

#[cfg(windows)]
fn process_image(pid: u32) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = vec![0u16; 32768];
        let mut length = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut length,
        );
        let _ = CloseHandle(process);
        result.ok()?;
        Some(std::ffi::OsString::from_wide(&buffer[..length as usize]).into())
    }
}

#[cfg(windows)]
fn window_processes() -> std::collections::HashSet<u32> {
    use std::collections::HashSet;
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsWindowVisible,
    };

    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd).as_bool() {
            let mut pid = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid != 0 {
                (&mut *(data.0 as *mut HashSet<u32>)).insert(pid);
            }
        }
        BOOL(1)
    }

    let mut processes = HashSet::new();
    // EnumWindows invokes the callback synchronously, so the set outlives every callback.
    let _ = unsafe {
        EnumWindows(
            Some(collect),
            LPARAM((&mut processes as *mut HashSet<u32>) as isize),
        )
    };
    processes
}

#[cfg(windows)]
fn detect_activity(catalog: &discord_catalog::Catalog) -> Result<Option<DesktopActivity>, String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    unsafe {
        let own_pid = std::process::id();
        let mut own_session = 0;
        ProcessIdToSessionId(own_pid, &mut own_session).map_err(|e| e.to_string())?;
        let mut foreground_pid = 0;
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut foreground_pid));
        let visible = window_processes();
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).map_err(|e| e.to_string())?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut next = Process32FirstW(snapshot, &mut entry).is_ok();
        let mut foreground = None;
        let mut games = std::collections::HashMap::new();
        while next {
            let pid = entry.th32ProcessID;
            if pid != own_pid && (pid == foreground_pid || visible.contains(&pid)) {
                let mut session = 0;
                if ProcessIdToSessionId(pid, &mut session).is_ok() && session == own_session {
                    let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
                    let executable = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                    let game = catalog.identify(&executable, || process_image(pid));
                    if pid == foreground_pid {
                        foreground = game.or_else(|| APPS.iter().find(|(file, _)| *file == executable).map(|(_, name)| DesktopActivity {
                            name: (*name).into(),
                            kind: "app",
                            application_id: None,
                            icon_hash: None,
                        }));
                        if foreground.is_some() {
                            break;
                        }
                    } else if let Some(game) = game {
                        games.insert(game.application_id.clone(), game);
                    }
                }
            }
            next = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        Ok(foreground.or_else(|| {
            if games.len() == 1 { games.into_values().next() } else { None }
        }))
    }
}

#[tauri::command]
pub(crate) async fn current_desktop_activity(
    webview: tauri::Webview,
) -> Result<Option<DesktopActivity>, String> {
    if webview.label() != "main" {
        return Err("Desktop activity is only available in the main client".into());
    }
    #[cfg(windows)]
    {
        let catalog = discord_catalog::get().await;
        tauri::async_runtime::spawn_blocking(move || detect_activity(&catalog))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    Ok(None)
}
