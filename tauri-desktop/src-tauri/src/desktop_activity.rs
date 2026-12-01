use serde::Serialize;

#[cfg(windows)]
mod installed_games;

#[derive(Clone, Serialize)]
pub(crate) struct DesktopActivity {
    name: String,
    kind: &'static str,
}

#[cfg(windows)]
const GAMES: &[(&str, &str)] = &[
    ("cs2.exe", "Counter-Strike 2"),
    ("dota2.exe", "Dota 2"),
    ("valorant-win64-shipping.exe", "VALORANT"),
    ("fortniteclient-win64-shipping.exe", "Fortnite"),
    ("league of legends.exe", "League of Legends"),
    ("overwatch.exe", "Overwatch"),
    ("rocketleague.exe", "Rocket League"),
    ("r5apex.exe", "Apex Legends"),
    ("deadbydaylight-win64-shipping.exe", "Dead by Daylight"),
    ("rainbowsix.exe", "Rainbow Six Siege"),
    ("terraria.exe", "Terraria"),
    ("stardew valley.exe", "Stardew Valley"),
    ("factorio.exe", "Factorio"),
    ("robloxplayerbeta.exe", "Roblox"),
    ("minecraft.windows.exe", "Minecraft for Windows"),
    ("eldenring.exe", "Elden Ring"),
    ("cyberpunk2077.exe", "Cyberpunk 2077"),
    ("bg3.exe", "Baldur’s Gate 3"),
    ("bg3_dx11.exe", "Baldur’s Gate 3"),
];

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
fn detect_activity() -> Result<Option<DesktopActivity>, String> {
    use std::path::PathBuf;
    use std::sync::Mutex;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    static LAST_INSTALLED_GAME: Mutex<Option<(u32, PathBuf, DesktopActivity)>> = Mutex::new(None);

    unsafe {
        let mut foreground_pid = 0;
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut foreground_pid));
        let mut own_session = 0;
        ProcessIdToSessionId(std::process::id(), &mut own_session).map_err(|e| e.to_string())?;

        let mut last_game = LAST_INSTALLED_GAME.lock().map_err(|e| e.to_string())?;
        if foreground_pid != 0 && foreground_pid != std::process::id() {
            if let Some(path) = process_image(foreground_pid) {
                if let Some(name) = installed_games::identify(&path) {
                    let game = DesktopActivity { name, kind: "game" };
                    *last_game = Some((foreground_pid, path, game.clone()));
                    return Ok(Some(game));
                }
            }
        }
        if last_game
            .as_ref()
            .is_some_and(|(pid, path, _)| process_image(*pid).as_ref() != Some(path))
        {
            *last_game = None;
        }
        let snapshot =
            CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).map_err(|e| e.to_string())?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut next = Process32FirstW(snapshot, &mut entry).is_ok();
        let game_window_pids = window_processes();
        let mut foreground = None;
        let mut background_games = last_game
            .as_ref()
            .map(|(_, _, game)| vec![game.name.clone()])
            .unwrap_or_default();
        while next {
            let len = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            let executable = String::from_utf16_lossy(&entry.szExeFile[..len]);
            if let Some((_, name)) = GAMES
                .iter()
                .find(|(file, _)| file.eq_ignore_ascii_case(&executable))
            {
                if entry.th32ProcessID == foreground_pid {
                    foreground = Some(DesktopActivity {
                        name: (*name).into(),
                        kind: "game",
                    });
                    break;
                }
                let mut session = 0;
                if ProcessIdToSessionId(entry.th32ProcessID, &mut session).is_ok()
                    && session == own_session
                    && !background_games.iter().any(|game| game.as_str() == *name)
                {
                    background_games.push((*name).into());
                }
            } else if entry.th32ProcessID == foreground_pid {
                foreground = APPS
                    .iter()
                    .find(|(file, _)| file.eq_ignore_ascii_case(&executable))
                    .map(|(_, name)| DesktopActivity {
                        name: (*name).into(),
                        kind: "app",
                    });
                if foreground.is_some() {
                    break;
                }
            } else if entry.th32ProcessID != std::process::id()
                && game_window_pids.contains(&entry.th32ProcessID)
            {
                // A minimized game can still own a visible window. Apps are only
                // considered in the foreground, and multiple game windows may
                // resolve to the same title.
                if let Some(name) = process_image(entry.th32ProcessID)
                    .as_deref()
                    .and_then(installed_games::identify)
                {
                    if !background_games.contains(&name) {
                        background_games.push(name);
                    }
                }
            }
            next = Process32NextW(snapshot, &mut entry).is_ok();
        }
        let _ = CloseHandle(snapshot);
        // Avoid showing an arbitrary game when several are open in the background.
        Ok(foreground.or_else(|| match background_games.as_slice() {
            [name] => Some(DesktopActivity {
                name: name.clone(),
                kind: "game",
            }),
            _ => None,
        }))
    }
}

#[cfg(not(windows))]
fn detect_activity() -> Result<Option<DesktopActivity>, String> {
    Ok(None)
}

#[tauri::command]
pub(crate) async fn current_desktop_activity(
    webview: tauri::Webview,
) -> Result<Option<DesktopActivity>, String> {
    if webview.label() != "main" {
        return Err("Desktop activity is only available in the main client".into());
    }
    tauri::async_runtime::spawn_blocking(detect_activity)
        .await
        .map_err(|error| error.to_string())?
}
