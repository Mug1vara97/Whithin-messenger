//! Local-only microbench for Tauri screen source enumeration.
//! Not required for the app; used by scripts/bench-screen-share-perf.mjs

use std::time::Instant;

fn main() {
    let mut samples = Vec::new();
    for _ in 0..3 {
        let start = Instant::now();
        let screens = match xcap::Monitor::all() {
            Ok(list) => list.len(),
            Err(_) => 0,
        };
        let windows = match std::panic::catch_unwind(|| xcap::Window::all().map(|l| l.len()).unwrap_or(0))
        {
            Ok(n) => n,
            Err(_) => 0,
        };
        samples.push(serde_json::json!({
            "ms": start.elapsed().as_secs_f64() * 1000.0,
            "screens": screens,
            "windows": windows,
        }));
    }
    let avg = samples
        .iter()
        .map(|s| s["ms"].as_f64().unwrap_or(0.0))
        .sum::<f64>()
        / samples.len() as f64;
    println!(
        "{}",
        serde_json::json!({
            "sourceListAvgMs": (avg * 100.0).round() / 100.0,
            "samples": samples,
            "notes": [
                "Enumeration only (no thumbnails/JPEG). Picker thumbnails add extra cost in UI refresh.",
                "Capture path is WGC → I420/JPEG → WS → WebCodecs, separate from this listing bench."
            ]
        })
    );
}
