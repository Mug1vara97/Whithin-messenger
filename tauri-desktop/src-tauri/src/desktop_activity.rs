use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopActivity {
    name: String,
    started_at_ms: Option<u64>,
    kind: &'static str,
    application_id: Option<String>,
    icon_hash: Option<String>,
}

#[cfg(windows)]
mod discord_catalog;
#[cfg(windows)]
mod installed_games;

#[cfg(windows)]
fn process_start(pid: u32) -> Option<u64> {
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::Threading::{OpenProcess, GetProcessTimes, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut creation = FILETIME::default();
        let result = GetProcessTimes(handle, &mut creation, &mut FILETIME::default(),
            &mut FILETIME::default(), &mut FILETIME::default());
        let _ = CloseHandle(handle);
        result.ok()?;
        let ticks = (u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime);
        ticks.checked_sub(116_444_736_000_000_000).map(|value| value / 10_000)
    }
}

#[cfg(all(test, windows))]
#[test]
fn current_process_started_before_now() {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
    let start = process_start(std::process::id()).unwrap() as u128;
    assert!(start <= now && now - start < 86_400_000);
}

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
        let mut games = Vec::new();
        while next {
            let pid = entry.th32ProcessID;
            if pid != own_pid && (pid == foreground_pid || visible.contains(&pid)) {
                let mut session = 0;
                if ProcessIdToSessionId(pid, &mut session).is_ok() && session == own_session {
                    let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
                    let executable = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                    let game = catalog.identify(&executable, || process_image(pid))
                        .or_else(|| installed_games::identify(&process_image(pid)?).map(|name| DesktopActivity {
                            name, kind: "game", started_at_ms: None, application_id: None, icon_hash: None,
                        }))
                        .map(|mut game| {
                            game.started_at_ms = process_start(pid);
                            game
                        });
                    if pid == foreground_pid {
                        foreground = game.or_else(|| APPS.iter().find(|(file, _)| *file == executable).map(|(_, name)| DesktopActivity {
                            name: (*name).into(),
                            kind: "app",
                            started_at_ms: None,
                            application_id: None,
                            icon_hash: None,
                        }));
                        if foreground.as_ref().is_some_and(|item| item.kind == "game") {
                            break;
                        }
                    } else if let Some(game) = game {
                        games.push(game);
                    }
                }
            }
            next = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        Ok(match foreground {
            Some(item) if item.kind == "game" => Some(item),
            app => games.into_iter().max_by_key(|game| game.started_at_ms).or(app),
        })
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
