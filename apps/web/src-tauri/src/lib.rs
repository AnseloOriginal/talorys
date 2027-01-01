use futures_util::StreamExt;
use reqwest::{Client, Method, RequestBuilder, Url};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::State;
use tokio_util::sync::CancellationToken;

#[cfg(desktop)]
mod desktop;

#[derive(Default)]
struct DesktopStreamRegistry {
    active: Mutex<HashMap<String, CancellationToken>>,
}

const DEFAULT_API_BASE_URL: &str = "https://talorys.anselgames2021.workers.dev";
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
static HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn http_client() -> Result<Client, String> {
    if let Some(client) = HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("Could not initialize network client: {error}"))?;
    let _ = HTTP_CLIENT.set(client);
    HTTP_CLIENT
        .get()
        .cloned()
        .ok_or_else(|| "Could not initialize network client.".to_string())
}

fn api_base_url() -> &'static str {
    match option_env!("TALORYS_API_URL") {
        Some(value) if !value.trim().is_empty() => value,
        _ => DEFAULT_API_BASE_URL,
    }
}

#[derive(Serialize)]
struct DesktopApiResponse {
    status: u16,
    body: String,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum DesktopStreamMessage {
    Response { status: u16 },
    Chunk { bytes: Vec<u8> },
}

fn desktop_request_builder(
    path: &str,
    method: &str,
    body: Option<String>,
    token: Option<String>,
) -> Result<RequestBuilder, String> {
    let base = Url::parse(api_base_url()).map_err(|_| "Invalid Talorys server URL".to_string())?;
    if base.path() != "/" {
        return Err("TALORYS_API_URL must be a bare origin without a path.".into());
    }
    if base.scheme() != "https"
        && !(cfg!(debug_assertions)
            && base.scheme() == "http"
            && (base.host_str() == Some("localhost") || base.host_str() == Some("127.0.0.1")))
    {
        return Err("The Talorys server URL must use HTTPS".into());
    }
    if base.query().is_some()
        || base.fragment().is_some()
        || !base.username().is_empty()
        || base.password().is_some()
    {
        return Err("Invalid Talorys server URL".into());
    }
    if !path.starts_with("/api/")
        || path.starts_with("//")
        || path.contains("..")
        || path.chars().any(char::is_control)
    {
        return Err("Only Talorys API paths are allowed".into());
    }

    let url = base
        .join(path.trim_start_matches('/'))
        .map_err(|_| "Invalid API path".to_string())?;
    if url.origin() != base.origin() {
        return Err("API request cannot leave the configured Talorys server".into());
    }

    let method = method.to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PATCH" | "PUT" | "DELETE") {
        return Err("Unsupported HTTP method".into());
    }
    let method = Method::from_bytes(method.as_bytes()).map_err(|_| "Invalid HTTP method".to_string())?;

    let mut request = http_client()?.request(method, url)
        .header("x-talorys-client", "desktop")
        .header("x-talorys-request", "1")
        .header("accept", "application/json, text/event-stream");

    if let Some(token) = token.filter(|value| !value.is_empty()) {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.header("content-type", "application/json").body(body);
    }
    Ok(request)
}

/// Desktop requests use Rust's HTTP client so the WebView does not need cross-origin access.
#[tauri::command]
async fn desktop_api_request(
    path: String,
    method: String,
    body: Option<String>,
    token: Option<String>,
) -> Result<DesktopApiResponse, String> {
    let response = desktop_request_builder(&path, &method, body, token)?
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status().as_u16();
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| format!("Could not read the Talorys response: {error}"))?;
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err("The Talorys response was larger than the desktop client allows.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let body = String::from_utf8(bytes)
        .map_err(|_| "Talorys returned a non-text response.".to_string())?;
    Ok(DesktopApiResponse { status, body })
}

/// Streams chat response bytes to the WebView as they arrive, preserving the web chat UX.
#[tauri::command]
async fn desktop_api_stream(
    path: String,
    body: String,
    token: Option<String>,
    request_id: String,
    on_chunk: tauri::ipc::Channel<DesktopStreamMessage>,
    registry: State<'_, DesktopStreamRegistry>,
) -> Result<(), String> {
    if request_id.is_empty() || request_id.len() > 128 {
        return Err("Invalid desktop request identifier.".into());
    }
    let cancellation = CancellationToken::new();
    {
        let mut active = registry
            .active
            .lock()
            .map_err(|_| "Desktop request registry is unavailable.".to_string())?;
        if active.contains_key(&request_id) {
            return Err("A desktop request with this identifier is already active.".into());
        }
        active.insert(request_id.clone(), cancellation.clone());
    }

    let result = async {
        let response = tokio::select! {
            _ = cancellation.cancelled() => return Err("The chat request was cancelled.".into()),
            response = desktop_request_builder(&path, "POST", Some(body), token)?
                .send() => response.map_err(network_error)?,
        };
        let status = response.status().as_u16();
        on_chunk
            .send(DesktopStreamMessage::Response { status })
            .map_err(|error| error.to_string())?;

        let mut stream = response.bytes_stream();
        let mut total = 0usize;
        loop {
            let next = tokio::select! {
                _ = cancellation.cancelled() => break,
                item = stream.next() => item,
            };
            let Some(chunk) = next else { break };
            let bytes = chunk.map_err(|error| format!("The Talorys chat stream failed: {error}"))?;
            total += bytes.len();
            if total > MAX_RESPONSE_BYTES {
                return Err("The Talorys chat response was larger than the desktop client allows.".into());
            }
            on_chunk
                .send(DesktopStreamMessage::Chunk { bytes: bytes.to_vec() })
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    }.await;

    if let Ok(mut active) = registry.active.lock() {
        active.remove(&request_id);
    }
    result
}

#[tauri::command]
fn desktop_api_cancel_stream(
    request_id: String,
    registry: State<'_, DesktopStreamRegistry>,
) {
    if let Ok(active) = registry.active.lock() {
        if let Some(cancellation) = active.get(&request_id) {
            cancellation.cancel();
        }
    }
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "Talorys request timed out. Check your connection and try again.".to_string()
    } else {
        format!("Could not reach the Talorys server: {error}")
    }
}


#[derive(serde::Serialize)]
struct ActivityWatchEvent {
    bucket_id: String,
    bucket_client: String,
    bucket_type: String,
    event_id: String,
    timestamp: String,
    duration: f64,
    data: serde_json::Value,
}

#[derive(serde::Serialize)]
struct ActivityWatchBatch {
    available: bool,
    events: Vec<ActivityWatchEvent>,
    latest_event_ids: HashMap<String, i64>,
    buckets: Vec<String>,
    error: Option<String>,
}

const FIRST_SYNC_EVENTS: usize = 500;
const MAX_BACKLOG_EVENTS: usize = 32_000;

fn event_id_of(row: &serde_json::Value) -> Option<i64> {
    let id = row.get("id")?;
    id.as_i64().or_else(|| id.as_str().and_then(|value| value.parse().ok()))
}

/// ActivityWatch returns the newest events first. Widen the request until it reaches
/// the cursor, so events recorded while Talorys was not running are not skipped.
async fn fetch_events(client: &Client, url: Url, cursor: i64) -> Option<Vec<serde_json::Value>> {
    let mut limit = FIRST_SYNC_EVENTS;
    loop {
        let mut page = url.clone();
        page.query_pairs_mut().append_pair("limit", &limit.to_string());
        let response = client.get(page).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let rows: Vec<serde_json::Value> = response.json().await.ok()?;
        let reached = cursor == 0
            || rows.len() < limit
            || rows.iter().filter_map(event_id_of).any(|id| id <= cursor);
        if reached || limit >= MAX_BACKLOG_EVENTS {
            return Some(rows);
        }
        limit *= 4;
    }
}

/// Reads ActivityWatch only through loopback. Raw records never leave this Rust command
/// unless the frontend explicitly forwards them to the authenticated Talorys API.
#[tauri::command]
async fn activitywatch_collect(
    after_event_ids: Option<HashMap<String, i64>>,
) -> Result<ActivityWatchBatch, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("Could not initialize ActivityWatch client: {error}"))?;

    let base = Url::parse("http://127.0.0.1:5600/api/0/")
        .map_err(|_| "Invalid ActivityWatch endpoint.".to_string())?;
    let info_url = base.join("info").map_err(|_| "Invalid ActivityWatch endpoint.".to_string())?;
    let info = match client.get(info_url).send().await {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            return Ok(ActivityWatchBatch {
                available: false,
                events: vec![],
                latest_event_ids: after_event_ids.unwrap_or_default(),
                buckets: vec![],
                error: Some(format!("ActivityWatch returned HTTP {}", response.status())),
            });
        }
        Err(error) => {
            return Ok(ActivityWatchBatch {
                available: false,
                events: vec![],
                latest_event_ids: after_event_ids.unwrap_or_default(),
                buckets: vec![],
                error: Some(if error.is_timeout() {
                    "ActivityWatch did not respond within five seconds.".to_string()
                } else {
                    "ActivityWatch is not reachable on localhost:5600.".to_string()
                }),
            });
        }
    };
    // Confirm the service is actually ActivityWatch before reading any buckets.
    let _info: serde_json::Value = info.json().await
        .map_err(|_| "ActivityWatch returned an invalid server-info response.".to_string())?;

    let buckets_url = base.join("buckets/").map_err(|_| "Invalid ActivityWatch endpoint.".to_string())?;
    let response = client.get(buckets_url).send().await
        .map_err(|_| "Could not list ActivityWatch buckets.".to_string())?;
    if !response.status().is_success() {
        return Ok(ActivityWatchBatch {
            available: false,
            events: vec![],
            latest_event_ids: after_event_ids.unwrap_or_default(),
            buckets: vec![],
            error: Some(format!("ActivityWatch bucket listing returned HTTP {}", response.status())),
        });
    }
    let bucket_map: HashMap<String, serde_json::Value> = response.json().await
        .map_err(|_| "ActivityWatch returned invalid bucket metadata.".to_string())?;

    let mut events = Vec::new();
    let mut latest_event_ids = after_event_ids.unwrap_or_default();
    let mut buckets = Vec::new();

    for (bucket_id, metadata) in bucket_map {
        let bucket_client = metadata.get("client").and_then(|value| value.as_str()).unwrap_or("").to_string();
        let bucket_type = metadata.get("type").and_then(|value| value.as_str()).unwrap_or("").to_string();
        // Watcher buckets contain activity signals (window, AFK, browser, etc.). Skip unrelated
        // buckets instead of assuming that every custom bucket is computer-usage data.
        let is_watcher = bucket_client.to_ascii_lowercase().contains("watcher")
            || bucket_id.to_ascii_lowercase().contains("aw-watcher");
        if !is_watcher {
            continue;
        }
        buckets.push(bucket_id.clone());

        let mut events_url = base.clone();
        {
            let mut segments = events_url.path_segments_mut()
                .map_err(|_| "Could not build ActivityWatch event URL.".to_string())?;
            segments.pop_if_empty();
            segments.push("buckets");
            segments.push(&bucket_id);
            segments.push("events");
        }
        let cursor = *latest_event_ids.get(&bucket_id).unwrap_or(&0);
        let Some(rows) = fetch_events(&client, events_url, cursor).await else { continue };
        let after_id = *latest_event_ids.get(&bucket_id).unwrap_or(&0);
        let mut highest_id = after_id;
        for row in rows {
            let Some(event_id) = event_id_of(&row) else { continue };
            // Re-send the cursor event too: ActivityWatch may have extended its duration.
            if event_id < after_id { continue; }
            let Some(timestamp) = row.get("timestamp").and_then(|value| value.as_str()) else { continue };
            let duration = row.get("duration").and_then(|value| value.as_f64()).unwrap_or(0.0);
            let data = row.get("data").cloned().unwrap_or(serde_json::Value::Null);
            highest_id = highest_id.max(event_id);
            events.push(ActivityWatchEvent {
                bucket_id: bucket_id.clone(),
                bucket_client: bucket_client.clone(),
                bucket_type: bucket_type.clone(),
                event_id: event_id.to_string(),
                timestamp: timestamp.to_string(),
                duration: duration.clamp(0.0, 86_400.0),
                data,
            });
        }
        latest_event_ids.insert(bucket_id, highest_id);
    }

    events.sort_by(|left, right| left.timestamp.cmp(&right.timestamp));
    Ok(ActivityWatchBatch {
        available: true,
        events,
        latest_event_ids,
        buckets,
        error: None,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Single instance must be the first plugin registered.
    #[cfg(desktop)]
    let builder = desktop::setup(builder);
    builder
        .manage(DesktopStreamRegistry::default())
        .invoke_handler(tauri::generate_handler![desktop_api_request, desktop_api_stream, desktop_api_cancel_stream, activitywatch_collect])
        .run(tauri::generate_context!())
        .expect("failed to run Talorys");
}
