use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;

#[derive(Default)]
struct Catalog {
    steam: Vec<(PathBuf, Instant, Vec<(String, String)>)>,
    epic: Option<(Instant, Vec<(PathBuf, String)>)>,
}

static CATALOG: LazyLock<Mutex<Catalog>> = LazyLock::new(|| Mutex::new(Catalog::default()));
const REFRESH: Duration = Duration::from_secs(60);

fn same_component(part: &OsStr, expected: &str) -> bool {
    part.to_string_lossy().eq_ignore_ascii_case(expected)
}

fn valid_title(name: String) -> Option<String> {
    let name = name.trim();
    (!name.is_empty() && name.chars().count() <= 80 && !name.chars().any(char::is_control))
        .then(|| name.to_owned())
}

fn entries(dir: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
}

fn read_manifest(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut text = String::new();
    fs::File::open(path)
        .ok()?
        .take(256 * 1024)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

// Steam writes a quoted key and value on each manifest field line.
fn acf_field<'a>(manifest: &'a str, key: &str) -> Option<&'a str> {
    manifest.lines().find_map(|line| {
        let (field, tail) = line.trim().strip_prefix('"')?.split_once('"')?;
        if !field.eq_ignore_ascii_case(key) {
            return None;
        }
        let value = tail.trim_start().strip_prefix('"')?;
        value.strip_suffix('"')
    })
}

fn load_steam(steamapps: &Path) -> Vec<(String, String)> {
    entries(steamapps)
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?;
            let app_id = name.strip_prefix("appmanifest_")?.strip_suffix(".acf")?;
            app_id.parse::<u64>().ok()?;
            let manifest = read_manifest(&path)?;
            let folder = acf_field(&manifest, "installdir")?.to_lowercase();
            let title = acf_field(&manifest, "name")?.replace("\\\"", "\"");
            Some((folder, valid_title(title)?))
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct EpicItem {
    display_name: String,
    install_location: PathBuf,
    launch_executable: String,
    #[serde(default, rename = "bIsIncompleteInstall")]
    b_is_incomplete_install: bool,
}

fn load_epic() -> Vec<(PathBuf, String)> {
    let Some(data) = std::env::var_os("ProgramData") else {
        return Vec::new();
    };
    let manifests = PathBuf::from(data).join("Epic/EpicGamesLauncher/Data/Manifests");
    let mut games: Vec<_> = entries(&manifests)
        .filter_map(|path| {
            if path.extension()?.to_str()? != "item" {
                return None;
            }
            let item: EpicItem = serde_json::from_str(&read_manifest(&path)?).ok()?;
            if item.b_is_incomplete_install
                || item.launch_executable.is_empty()
                || !item.install_location.is_absolute()
                || item.install_location.parent().is_none()
            {
                return None;
            }
            Some((item.install_location, valid_title(item.display_name)?))
        })
        .collect();
    games.sort_unstable_by_key(|(path, _)| std::cmp::Reverse(path.components().count()));
    games
}

#[derive(Deserialize)]
struct GogItem {
    name: String,
}

pub(super) fn identify(exe: &Path) -> Option<String> {
    let exe_name = exe.file_stem()?.to_string_lossy().to_ascii_lowercase();
    if [
        "crashreport",
        "crashpad",
        "unins",
        "easyanticheat",
        "vc_redist",
        "dxsetup",
    ]
    .iter()
    .any(|prefix| exe_name.starts_with(prefix))
    {
        return None;
    }

    let mut catalog = CATALOG.lock().ok()?;
    if let Some(root) = exe.ancestors().find(|path| {
        path.parent()
            .and_then(Path::file_name)
            .is_some_and(|part| same_component(part, "common"))
            && path
                .parent()
                .and_then(Path::parent)
                .and_then(Path::file_name)
                .is_some_and(|part| same_component(part, "steamapps"))
    }) {
        let steamapps = root.parent()?.parent()?;
        catalog
            .steam
            .retain(|(_, timestamp, _)| timestamp.elapsed() < REFRESH);
        let index = match catalog
            .steam
            .iter()
            .position(|(path, _, _)| path == steamapps)
        {
            Some(index) => index,
            None => {
                catalog
                    .steam
                    .push((steamapps.to_owned(), Instant::now(), load_steam(steamapps)));
                catalog.steam.len() - 1
            }
        };
        let folder = root.file_name()?.to_string_lossy().to_lowercase();
        return catalog.steam[index]
            .2
            .iter()
            .find_map(|(dir, title)| (dir == &folder).then(|| title.clone()));
    }

    if catalog
        .epic
        .as_ref()
        .is_some_and(|(timestamp, _)| timestamp.elapsed() >= REFRESH)
    {
        catalog.epic = None;
    }
    let (_, epic) = catalog
        .epic
        .get_or_insert_with(|| (Instant::now(), load_epic()));
    if let Some((_, title)) = epic.iter().find(|(root, _)| {
        let mut exe = exe.components();
        root.components().all(|part| {
            exe.next().is_some_and(|next| {
                part.as_os_str().to_string_lossy().to_lowercase()
                    == next.as_os_str().to_string_lossy().to_lowercase()
            })
        }) && exe.next().is_some()
    }) {
        return Some(title.clone());
    }

    drop(catalog);
    // GOG puts a manifest next to the game files. Exclude drive roots and only inspect
    // a few ancestors to avoid looking at unrelated directories.
    exe.ancestors()
        .skip(1)
        .take(5)
        .filter(|path| path.parent().is_some())
        .find_map(|dir| {
            entries(dir).find_map(|path| {
                let name = path.file_name()?.to_str()?;
                let id = name.strip_prefix("goggame-")?.strip_suffix(".info")?;
                id.parse::<u64>().ok()?;
                let game: GogItem = serde_json::from_str(&read_manifest(&path)?).ok()?;
                valid_title(game.name)
            })
        })
}
