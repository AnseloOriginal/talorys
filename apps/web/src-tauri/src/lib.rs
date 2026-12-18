use futures_util::StreamExt;
use reqwest::{Client, Method, RequestBuilder, Url};
use serde::Serialize;
use std::time::Duration;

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
    base_url: &str,
    path: &str,
    method: &str,
    body: Option<String>,
    token: Option<String>,
) -> Result<RequestBuilder, String> {
    let base = Url::parse(base_url).map_err(|_| "Invalid Talorys server URL".to_string())?;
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

    let client = Client::builder()
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| format!("Could not initialize network client: {error}"))?;

    let mut request = client
        .request(method, url)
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
    base_url: String,
    path: String,
    method: String,
    body: Option<String>,
    token: Option<String>,
) -> Result<DesktopApiResponse, String> {
    let response = desktop_request_builder(&base_url, &path, &method, body, token)?
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status().as_u16();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("Could not read the Talorys response: {error}"))?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("The Talorys response was larger than the desktop client allows.".into());
    }
    let body = String::from_utf8(bytes.to_vec())
        .map_err(|_| "Talorys returned a non-text response.".to_string())?;
    Ok(DesktopApiResponse { status, body })
}

/// Streams chat response bytes to the WebView as they arrive, preserving the web chat UX.
#[tauri::command]
async fn desktop_api_stream(
    base_url: String,
    path: String,
    body: String,
    token: Option<String>,
    on_chunk: tauri::ipc::Channel<DesktopStreamMessage>,
) -> Result<(), String> {
    let response = desktop_request_builder(&base_url, &path, "POST", Some(body), token)?
        .send()
        .await
        .map_err(network_error)?;
    let status = response.status().as_u16();
    on_chunk
        .send(DesktopStreamMessage::Response { status })
        .map_err(|error| error.to_string())?;

    let mut stream = response.bytes_stream();
    let mut total = 0usize;
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|error| format!("The Talorys chat stream failed: {error}"))?;
        total += bytes.len();
        if total > 8 * 1024 * 1024 {
            return Err("The Talorys chat response was larger than the desktop client allows.".into());
        }
        on_chunk
            .send(DesktopStreamMessage::Chunk { bytes: bytes.to_vec() })
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "Talorys request timed out. Check your connection and try again.".to_string()
    } else {
        format!("Could not reach the Talorys server: {error}")
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![desktop_api_request, desktop_api_stream])
        .run(tauri::generate_context!())
        .expect("failed to run Talorys");
}
