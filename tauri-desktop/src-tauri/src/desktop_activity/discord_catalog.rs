use super::DesktopActivity;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const URL: &str = "https://whithin.ru/api/activity/catalog";

#[derive(Deserialize)]
struct Application {
    id: String,
    name: String,
    icon_hash: Option<String>,
    executables: Vec<String>,
}

struct Rule {
    suffix: String,
    activity: Arc<DesktopActivity>,
}

#[derive(Default)]
pub(super) struct Catalog {
    by_executable: HashMap<String, Vec<Rule>>,
}

impl Catalog {
    fn new(applications: Vec<Application>) -> Self {
        let mut catalog = Self::default();
        for app in applications {
            let activity = Arc::new(DesktopActivity {
                name: app.name,
                kind: "game",
                started_at_ms: None,
                application_id: Some(app.id),
                icon_hash: app.icon_hash,
            });
            for file in app.executables {
                let suffix = file.replace('\\', "/").to_ascii_lowercase();
                let executable = suffix.rsplit('/').next().unwrap_or(&suffix).to_owned();
                catalog.by_executable.entry(executable).or_default().push(Rule {
                    suffix,
                    activity: activity.clone(),
                });
            }
        }
        for rules in catalog.by_executable.values_mut() {
            rules.sort_unstable_by_key(|rule| std::cmp::Reverse(rule.suffix.len()));
        }
        catalog
    }

    pub(super) fn identify(
        &self,
        executable: &str,
        running_path: impl FnOnce() -> Option<PathBuf>,
    ) -> Option<DesktopActivity> {
        let rules = self.by_executable.get(executable)?;
        let path = if rules.iter().any(|rule| rule.suffix.contains('/')) {
            running_path().map(|value| value.to_string_lossy().replace('\\', "/").to_ascii_lowercase())
        } else {
            None
        };
        let mut candidates = rules.iter().filter(|rule| {
            if !rule.suffix.contains('/') {
                return true;
            }
            path.as_ref().is_some_and(|path| path.strip_suffix(&rule.suffix)
                .is_some_and(|prefix| prefix.is_empty() || prefix.ends_with('/')))
        });
        let winner = candidates.next()?;
        if candidates.take_while(|rule| rule.suffix.len() == winner.suffix.len())
            .any(|rule| rule.activity.application_id != winner.activity.application_id) {
            return None;
        }
        Some(winner.activity.as_ref().clone())
    }
}

#[derive(Default)]
struct Cache {
    catalog: Arc<Catalog>,
    refresh_after: Option<Instant>,
}

pub(super) async fn get() -> Arc<Catalog> {
    static CACHE: std::sync::LazyLock<Mutex<Cache>> =
        std::sync::LazyLock::new(|| Mutex::new(Cache::default()));
    let mut cached = CACHE.lock().await;
    if cached.refresh_after.is_some_and(|deadline| Instant::now() < deadline) {
        return cached.catalog.clone();
    }
    let entries = async {
        let client = reqwest::Client::builder().timeout(Duration::from_secs(8)).build().ok()?;
        let body = client.get(URL).send().await.ok()?.error_for_status().ok()?.bytes().await.ok()?;
        serde_json::from_slice::<Vec<Application>>(&body).ok()
    }.await;
    if let Some(entries) = entries.filter(|entries| !entries.is_empty()) {
        cached.catalog = Arc::new(Catalog::new(entries));
        cached.refresh_after = Some(Instant::now() + Duration::from_secs(24 * 60 * 60));
    } else {
        cached.refresh_after = Some(Instant::now() + Duration::from_secs(60));
    }
    cached.catalog.clone()
}
